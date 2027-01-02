// ADR-130 / DESIGN-055 D-16 step 3 (OpenProject #1615) — WHAT A VIEWER MEETS OF A FIX RUN: the press, the live answer and
// Stop. The run is episode-fix-run.ts's and episode-fix-engine.ts's; nothing here writes to a table or to an *arr itself.
//
// Three rules hold for every word this file gives out:
// - it says what the run has saved or what Sonarr said just now, and nothing else (ADR-130 C-05). "Your current copy is
//   still there" is left out from the moment the exchange is sent, and "we've told the staff" needs a saved ticket;
// - no Sonarr terms, no release names, no spare episode;
// - an open run belongs to everyone who can see the episode, so its progress has no name in it.
import type { SonarrQueueRecord } from '@hnet/arr';
import { episodeFixRuns, fixRequests, mediaItems, ticketReplies, tickets, users, type DbClient, type EpisodeFixAttemptRow } from '@hnet/db';
import { and, arrayOverlaps, asc, desc, eq, gte, inArray, isNotNull, isNull, or } from 'drizzle-orm';
import { getAppSetting, setAppSetting } from './app-settings';
import type { ActionPhase, ActionProgress } from './action-progress';
import type { ArrClientBundle } from './arr-clients';
import { inTransaction, resolveDb } from './db-client';
import { fixClientRefusalPasses, type FixClientAddress } from './episode-fix-client';
import { EpisodeFixRefusedError, episodeFixEngineOn, episodeFixWaitsForSwitch, FIX_DOWNLOADS_PER_EPISODE, startEpisodeFix } from './episode-fix-engine';
import { planEpisodeFix, type EpisodeFixPlan, type SeerrRequestReader } from './episode-fix-plan-read';
import { EPISODE_FIX_BOUND_WINDOW_MS, episodeFixWorkerSeenAt, readEpisodeFixRun, recentEpisodeFixAttempts, recordRefusedEpisodeFixRun, requestEpisodeFixStop, type EpisodeFixRunRecord } from './episode-fix-run';
import { fixRefusedTicket, type FixHurdle, type FixLaterCause } from './episode-fix-ticket';
import { FixAlreadyOpenError, FixRateLimitError, InvalidFixTransitionError, NotFoundError } from './errors';
import { lockForNewRequest, mediaActionBudgetSpent } from './fix-requests';
import { listMediaChildren } from './media-children';
import { effectiveMediaActionBudget } from './media-action-budgets';
import { noteTryLater, openSettingNotice, tellOfASetting } from './one-press-obstacle';
import { queueRecordState } from './queue-state';
import { addTicketReply, createTicket } from './tickets';

/** How long a run may go unwritten before the answer says that it takes longer, and whether the library answers at all. */
export const ONE_PRESS_QUIET_MS = 10 * 60_000;
/** Before that, a copy that is on its way by itself is named: the run waits for it and saves nothing meanwhile. */
const ON_ITS_WAY_MS = 2 * 60_000;
/**
 * So long without any worker, and an open run says that it is not moving. A healthy job is never silent for that long, however long it
 * works: every wait renews the lease of its run, which lasts 5 minutes (`EPISODE_FIX_LEASE_MS`), and the next job starts within 2 minutes of
 * the last one's end, or within 5 more when the cluster is slow. That is 12 minutes at most, and the rest is for a node that is being moved.
 * It is the job that is looked for and not this run: with four slow runs before it, a new one can rightly wait 3.5 hours for its first pass.
 */
export const ONE_PRESS_NO_WORKER_MS = 30 * 60_000;
/** How long an ended run's answer stays with its episode. */
export const ONE_PRESS_ENDED_SHOWN_MS = 24 * 60 * 60_000;

export async function onePressFixOn(db?: DbClient): Promise<boolean> {
  return (await getAppSetting(db, 'one_press_fix')) === true;
}
/** Audited. It changes only what the Fix button does: the engine has its own switch. */
export function setOnePressFix(input: { db?: DbClient; on: boolean; actorId: string | null }) {
  return setAppSetting({ db: input.db, key: 'one_press_fix', value: input.on, actorId: input.actorId });
}

// ---------------------------------------------------------------------------------------------------------------------
// The words
// ---------------------------------------------------------------------------------------------------------------------

export const ONE_PRESS_PHASES = [
  'finding', 'on_its_way', 'their_turn', 'sound', 'subtitles', 'adding', 'looking', 'downloading', 'checking', 'another', 'swapping',
  'stopping', 'finishing', 'slow', 'not_answering', 'paused', 'no_worker',
  'completed', 'not_fixed', 'cannot_fix', 'stopped', 'superseded', 'changed', 'needs_staff',
] as const;
export type OnePressPhase = (typeof ONE_PRESS_PHASES)[number];

const PRESS_AGAIN = "If it still isn't right, press Fix again and we'll try a different copy.";
/** `chip`: a few words for the episode's row. `as`: the chip's look, one of ADR-028's phases. */
const WORDS: Record<OnePressPhase, { chip: string; text: string; as: ActionPhase }> = {
  finding: { chip: 'Checking', text: "Finding out what's wrong.", as: 'checking' },
  on_its_way: { chip: 'Copy on its way', text: 'A new copy is already on its way. We wait for that one first.', as: 'queued' },
  their_turn: { chip: 'Waiting', text: 'Another episode of this show is being fixed first. This one comes after it.', as: 'queued' },
  sound: { chip: 'Fixing the sound', text: 'Fixing the sound.', as: 'searching' },
  subtitles: { chip: 'Finding subtitles', text: 'Looking for subtitles.', as: 'searching' },
  adding: { chip: 'Adding a copy', text: 'Adding the copy we already have.', as: 'importing' },
  looking: { chip: 'Looking', text: 'Looking for a better copy.', as: 'searching' },
  downloading: { chip: 'Downloading', text: 'Downloading a new copy.', as: 'downloading' },
  checking: { chip: 'Checking the copy', text: 'Checking the new copy.', as: 'importing' },
  another: { chip: 'Trying another', text: "That copy wasn't right. Trying another.", as: 'searching' },
  swapping: { chip: 'Swapping it in', text: 'Swapping it in.', as: 'importing' },
  stopping: { chip: 'Stopping', text: 'Stopping. This can take a few minutes.', as: 'queued' },
  finishing: { chip: 'Finishing up', text: 'Finishing up.', as: 'queued' },
  slow: { chip: 'Still working', text: "This takes longer than usual. We're still on it.", as: 'queued' },
  not_answering: { chip: 'Waiting', text: "The library isn't answering right now. We'll finish this when it's back.", as: 'queued' },
  paused: { chip: 'On hold', text: 'This is on hold right now. It goes on by itself later.', as: 'queued' },
  no_worker: { chip: 'Not moving', text: 'This is not moving right now. It goes on by itself once repairs run again.', as: 'queued' },
  completed: { chip: 'Replaced', text: 'Replaced. Play it to make sure.', as: 'completed' },
  not_fixed: { chip: 'Not fixed', text: "We couldn't fix this one.", as: 'failed' },
  cannot_fix: { chip: 'Not fixed', text: "We can't fix episodes of this show by ourselves yet.", as: 'failed' },
  stopped: { chip: 'Stopped', text: 'Stopped. Nothing was changed.', as: 'nothing_found' },
  superseded: { chip: 'Newer copy', text: 'A newer copy arrived while we were working. Play it to make sure.', as: 'completed' },
  changed: { chip: 'File changed', text: 'The file changed while we were working.', as: 'nothing_found' },
  needs_staff: { chip: 'Needs staff', text: 'This one needs a person to finish it.', as: 'failed' },
};
const COPY_IS_THERE = 'Your current copy is still there.';
const TOLD_STAFF = "We've told the staff.";
/** The phases whose sentence says that the current copy is there, for as long as that is certain. */
const REASSURE: ReadonlySet<OnePressPhase> = new Set(['their_turn', 'on_its_way', 'slow', 'not_answering', 'paused', 'no_worker', 'not_fixed', 'cannot_fix']);

function sentence(phase: OnePressPhase, o: { copyIsThere: boolean; told: boolean }): string {
  const [first, ...rest] = WORDS[phase].text.split(/(?<=\.) /);
  return [first!, ...(o.copyIsThere && REASSURE.has(phase) ? [COPY_IS_THERE] : []), ...rest, ...(o.told ? [TOLD_STAFF] : [])].join(' ');
}

// ---------------------------------------------------------------------------------------------------------------------
// One run, as the viewer sees it
// ---------------------------------------------------------------------------------------------------------------------

export interface OnePressRun {
  runId: string;
  fixRequestId: string;
  /** Every episode of the file: Fix on any of them is this run. */
  episodeIds: number[];
  /** Missing episodes that an open run keeps out of every search meanwhile: Force Search on one shows this run. */
  alsoHeld: number[];
  label: string;
  phase: OnePressPhase;
  /** The look of it: one of ADR-028's phases. */
  look: ActionPhase;
  chip: string;
  text: string;
  /** Said after `text`, where Fix is there to be pressed again. */
  again: string | null;
  /** Of the download, by what is still to come. Null: not downloading, or not known just now. */
  percent: number | null;
  open: boolean;
  /** Nothing works on it right now, so nothing on the page moves for it. */
  still: boolean;
  /** This person may stop it, and it can still be stopped. */
  canStop: boolean;
  startedAt: Date;
  endedAt: Date | null;
}

export interface OnePressReader {
  db?: DbClient;
  arr: Pick<ArrClientBundle, 'read'>;
  userId: string;
  userIsAdmin?: boolean;
  now?: Date;
}

const exchangeSent = (a: EpisodeFixAttemptRow | null) => a !== null && a.calls.some((c) => c.kind === 'exchange');
const isPerson = (o: Pick<OnePressReader, 'userId' | 'userIsAdmin'>, requesterId: string | null) => o.userIsAdmin === true || requesterId === o.userId;

/** Sonarr's queue for the show, read at most once for one answer. `null`: it did not answer. */
function queueOf(arr: Pick<ArrClientBundle, 'read'>, seriesId: number): () => Promise<SonarrQueueRecord[] | null> {
  let read: Promise<SonarrQueueRecord[] | null> | undefined;
  return () => (read ??= arr.read.sonarr.getQueue(seriesId).catch(() => null));
}

const REMEDY: Record<string, OnePressPhase> = { audio_preference: 'sound', subtitle_search: 'subtitles', import_check: 'adding' };
const STATE = { choosing: 'looking', grabbing: 'looking', downloading: 'downloading', staging: 'checking', checking: 'checking', rejecting: 'another', exchanging: 'swapping', cleaning: 'swapping' } as const;
/** The states that end within minutes when all is well. The other two can rightly take hours. */
const SOON_OVER: ReadonlySet<OnePressPhase> = new Set(['finding', 'sound', 'subtitles', 'adding', 'checking', 'another', 'swapping', 'stopping', 'finishing']);

async function openPhase(rec: EpisodeFixRunRecord, o: { engineOn: boolean; behindAnother: boolean; workerSeenAt: Date | null; queue: () => Promise<SonarrQueueRecord[] | null>; now: Date }): Promise<{ phase: OnePressPhase; percent: number | null }> {
  const { run, current } = rec;
  const says = (phase: OnePressPhase) => ({ phase, percent: null });
  const quiet = o.now.getTime() - Math.max(run.updatedAt.getTime(), current?.updatedAt.getTime() ?? 0);
  const held = !o.engineOn && episodeFixWaitsForSwitch(rec, o.now);
  if (!held && o.now.getTime() - Math.max(run.createdAt.getTime(), o.workerSeenAt?.getTime() ?? 0) >= ONE_PRESS_NO_WORKER_MS) return says('no_worker');
  // A Stop that was asked for comes before whose turn it is.
  if (o.behindAnother && run.stopRequestedAt === null && run.ending === null) return says('their_turn');
  if (held) return says('paused');

  const remedy = run.state === 'remedy' ? REMEDY[String((run.diagnosis as { remedy?: unknown }).remedy)] : undefined;
  const at: OnePressPhase = run.ending
    ? run.ending.state === 'stopped' ? 'stopping' : 'finishing'
    : run.stopRequestedAt !== null && !exchangeSent(current)
      ? 'stopping'
      : (remedy ?? (run.state in STATE ? STATE[run.state as keyof typeof STATE] : 'finding'));

  // An ending is saved once and then waits for what is still to be taken out, so it counts from when it was decided.
  const since = run.ending ? o.now.getTime() - new Date(run.ending.at).getTime() : quiet;
  if (since >= ONE_PRESS_QUIET_MS && (await o.queue()) === null) return says('not_answering');
  if (at === 'downloading') return { phase: at, percent: percentOf(await o.queue(), current?.downloadId ?? null) };
  if (at === 'finding' && quiet >= ON_ITS_WAY_MS) {
    const waits = (await o.queue())?.some((q) => q.episodeId != null && run.episodeIds.includes(q.episodeId) && queueRecordState(q) === 'on_its_way');
    if (waits) return says('on_its_way');
  }
  return says(since >= ONE_PRESS_QUIET_MS && SOON_OVER.has(at) ? 'slow' : at);
}

function percentOf(queue: readonly SonarrQueueRecord[] | null, downloadId: string | null): number | null {
  const q = downloadId === null ? undefined : queue?.find((r) => r.downloadId === downloadId);
  if (!q?.size || q.sizeleft == null) return null;
  // It is not here before the next step says so.
  return Math.max(0, Math.min(99, Math.floor(((q.size - q.sizeleft) / q.size) * 100)));
}

/** An ended run's phase is its state, but for the show that could not be repaired at all, and a file that went away with no newer copy. */
const endPhase = (run: Pick<EpisodeFixRunRecord['run'], 'state' | 'diagnosis' | 'ending'>): OnePressPhase =>
  (run.diagnosis as { refused?: unknown }).refused === 'show'
    ? 'cannot_fix'
    : run.state === 'superseded' && run.ending?.hasFile !== true
      ? 'changed'
      : (run.state as OnePressPhase);

async function describeRun(o: OnePressReader, rec: EpisodeFixRunRecord, engineOn: boolean, queue: () => Promise<SonarrQueueRecord[] | null>): Promise<OnePressRun> {
  const { run, fix, current } = rec;
  const now = o.now ?? new Date();
  const open = run.finishedAt === null;
  let at: { phase: OnePressPhase; percent: number | null };
  if (open) {
    // The worker takes one run of a show at a time, the oldest first.
    const [before] = await resolveDb(o.db)
      .select({ id: episodeFixRuns.id })
      .from(episodeFixRuns)
      .where(and(eq(episodeFixRuns.seriesId, run.seriesId), isNull(episodeFixRuns.finishedAt)))
      .orderBy(asc(episodeFixRuns.createdAt), asc(episodeFixRuns.id))
      .limit(1);
    at = await openPhase(rec, { engineOn, behindAnother: before !== undefined && before.id !== run.id, workerSeenAt: await episodeFixWorkerSeenAt(o.db), queue, now });
  } else {
    at = { phase: endPhase(run), percent: null };
  }
  const words = WORDS[at.phase];
  return {
    runId: run.id,
    fixRequestId: fix.id,
    episodeIds: run.episodeIds,
    alsoHeld: open ? run.stagingEpisodeIds : [],
    label: fix.targetLabel ?? '',
    phase: at.phase,
    look: words.as,
    chip: words.chip,
    text: sentence(at.phase, { copyIsThere: open ? !exchangeSent(current) : run.ending?.hasFile === true && run.ending.otherWaits !== true, told: !open && run.ticketId !== null }),
    again: at.phase === 'completed' ? PRESS_AGAIN : null,
    percent: at.percent,
    open,
    still: at.phase === 'no_worker' || at.phase === 'paused',
    canStop: open && run.ending === null && run.stopRequestedAt === null && !exchangeSent(current) && isPerson(o, fix.requesterId),
    startedAt: run.createdAt,
    endedAt: run.finishedAt,
  };
}

/** The same answer in the words of ADR-028's live phase, for My Fixes and every other place that shows a Fix by its id. */
export async function onePressFixProgress(o: OnePressReader & { fixRequestId: string }): Promise<ActionProgress | null> {
  const [row] = await resolveDb(o.db)
    .select({ id: episodeFixRuns.id, seriesId: episodeFixRuns.seriesId, mediaItemId: episodeFixRuns.mediaItemId, episodeIds: episodeFixRuns.episodeIds, requesterId: fixRequests.requesterId })
    .from(episodeFixRuns)
    .innerJoin(fixRequests, eq(fixRequests.id, episodeFixRuns.fixRequestId))
    .where(eq(episodeFixRuns.fixRequestId, o.fixRequestId));
  // A person's own Fix keeps its words when the switch goes off meanwhile. Staff's have them only with the switch on.
  if (!row || (row.requesterId === null && !(await onePressFixOn(o.db)))) return null;
  const engineOn = await episodeFixEngineOn(o.db);
  const run = await describeRun(o, await readEpisodeFixRun({ db: o.db, runId: row.id }), engineOn, queueOf(o.arr, row.seriesId));
  const again =
    run.again !== null && (await onePressFixOn(o.db)) && (await whyNotOffered(o, row.mediaItemId, engineOn)) === null && !(await onlyStaffCanHelp(resolveDb(o.db), row.seriesId, row.episodeIds, o.now ?? new Date()))
      ? ` ${run.again}`
      : '';
  return { phase: run.look, label: run.chip, message: `${run.text}${again}`, retryAllowed: false, ...(run.still ? { still: true as const } : {}), ...(run.percent !== null ? { progressPct: run.percent } : {}) };
}

/**
 * The Fixes of these that a person started with one press, each in the dialog's words. An open one only has "Working on it"
 * here: where it stands takes a look at Sonarr's queue (`onePressFixProgress`).
 */
export async function onePressFixLabels(input: { db?: DbClient; fixRequestIds: readonly string[] }): Promise<Map<string, string>> {
  if (input.fixRequestIds.length === 0) return new Map();
  const rows = await resolveDb(input.db)
    .select({ id: fixRequests.id, state: episodeFixRuns.state, diagnosis: episodeFixRuns.diagnosis, ending: episodeFixRuns.ending, finishedAt: episodeFixRuns.finishedAt })
    .from(episodeFixRuns)
    .innerJoin(fixRequests, eq(fixRequests.id, episodeFixRuns.fixRequestId))
    .where(and(inArray(fixRequests.id, [...input.fixRequestIds]), isNotNull(fixRequests.requesterId)));
  return new Map(rows.map((r) => [r.id, r.finishedAt === null ? 'Working on it' : WORDS[endPhase(r)].chip]));
}

// ---------------------------------------------------------------------------------------------------------------------
// A title's episodes
// ---------------------------------------------------------------------------------------------------------------------

/** Why Fix is not offered here: a press could only be refused. */
export type OnePressBlock = 'off' | 'budget' | 'cannot';
const BLOCKED: Record<OnePressBlock, string> = {
  off: "Fix isn't available right now. Try again later.",
  budget: "You've used all your fixes for this hour. Try again later.",
  cannot: "We can't fix episodes of this show by ourselves yet. The staff know.",
};

export interface OnePressStatus {
  /** Off: the page is as it was before this switch, and nothing else here counts. */
  on: boolean;
  blocked: { why: OnePressBlock; text: string } | null;
  /** Episodes where only a person can help now (`onlyStaffCanHelp`). */
  forStaff: number[];
  /** Every open run of the show, and the last one of each episode that ended within a day. */
  runs: OnePressRun[];
}
const OFF: OnePressStatus = { on: false, blocked: null, forStaff: [], runs: [] };

const isWithStaff = (ticket: string | null) => ticket === 'open' || ticket === 'in_progress';
/** Staff still have the ticket of a refusal that was about the whole show, and no later run got any further. */
async function showIsRefused(db: DbClient, mediaItemId: string): Promise<{ runId: string } | null> {
  const [last] = await db
    .select({ runId: episodeFixRuns.id, diagnosis: episodeFixRuns.diagnosis, ticket: tickets.status })
    .from(episodeFixRuns)
    .leftJoin(tickets, eq(tickets.id, episodeFixRuns.ticketId))
    .where(eq(episodeFixRuns.mediaItemId, mediaItemId))
    .orderBy(desc(episodeFixRuns.createdAt), desc(episodeFixRuns.id))
    .limit(1);
  return last && isWithStaff(last.ticket) && (last.diagnosis as { refused?: unknown }).refused === 'show' ? { runId: last.runId } : null;
}

/** Why nobody, or not this person, is offered Fix on this show now. */
async function whyNotOffered(o: OnePressReader, mediaItemId: string, engineOn: boolean): Promise<OnePressBlock | null> {
  const db = resolveDb(o.db);
  if (!engineOn) return 'off';
  // Looked at only while staff have the notice, and then for as long as the setting is wrong: nobody has to close anything first.
  if ((await openSettingNotice(db)) !== null && (await fixSettings(o.arr).then((s) => s.some((x) => x.everywhere), () => true))) return 'off';
  if ((await showIsRefused(db, mediaItemId)) !== null) return 'cannot';
  return !o.userIsAdmin && (await mediaActionBudgetSpent({ db, requesterId: o.userId })) ? 'budget' : null;
}

export async function readOnePressStatus(o: OnePressReader & { mediaItemId: string }): Promise<OnePressStatus> {
  if (!(await onePressFixOn(o.db))) return OFF;
  const db = resolveDb(o.db);
  const now = o.now ?? new Date();
  const [item] = await db.select({ arrKind: mediaItems.arrKind, arrItemId: mediaItems.arrItemId }).from(mediaItems).where(eq(mediaItems.id, o.mediaItemId));
  if (item?.arrKind !== 'sonarr') return OFF;

  const since = new Date(now.getTime() - ONE_PRESS_ENDED_SHOWN_MS);
  const rows = await db
    .select({ id: episodeFixRuns.id, episodeIds: episodeFixRuns.episodeIds, finishedAt: episodeFixRuns.finishedAt })
    .from(episodeFixRuns)
    .leftJoin(tickets, eq(tickets.id, episodeFixRuns.ticketId))
    // An older run changes nothing here, unless staff still have its ticket. The page asks every few seconds during a run.
    .where(
      and(
        eq(episodeFixRuns.mediaItemId, o.mediaItemId),
        or(isNull(episodeFixRuns.finishedAt), gte(episodeFixRuns.finishedAt, new Date(now.getTime() - EPISODE_FIX_BOUND_WINDOW_MS)), inArray(tickets.status, ['open', 'in_progress'])),
      ),
    )
    .orderBy(desc(episodeFixRuns.createdAt), desc(episodeFixRuns.id));
  // The newest run of an episode is the one that counts; the open one of a file always is.
  const seen = new Set<number>();
  const newest = rows.filter((r) => {
    if (r.finishedAt !== null && r.episodeIds.some((id) => seen.has(id))) return false;
    for (const id of r.episodeIds) seen.add(id);
    return true;
  });
  const engineOn = await episodeFixEngineOn(db);
  const queue = queueOf(o.arr, item.arrItemId);
  const runs: OnePressRun[] = [];
  const forStaff = new Set<number>();
  for (const r of newest) {
    if (r.finishedAt === null || r.finishedAt >= since) runs.push(await describeRun({ ...o, now }, await readEpisodeFixRun({ db, runId: r.id }), engineOn, queue));
    if (r.finishedAt !== null && (await onlyStaffCanHelp(db, item.arrItemId, r.episodeIds, now))) for (const id of r.episodeIds) forStaff.add(id);
  }
  const why = await whyNotOffered(o, o.mediaItemId, engineOn);
  // Nobody is told to press what is not there.
  const said = runs.map((r) => (why === null && !r.episodeIds.some((id) => forStaff.has(id)) ? r : { ...r, again: null }));
  return { on: true, blocked: why === null ? null : { why, text: BLOCKED[why] }, forStaff: [...forStaff], runs: said };
}

/** The episode's last run needs a person, was refused for this episode alone, or found that the file may be right and only long, and staff still have its ticket; or its downloads of 30 days are used up. */
async function onlyStaffCanHelp(db: DbClient, seriesId: number, episodeIds: readonly number[], now: Date): Promise<boolean> {
  const [last] = await db
    .select({ state: episodeFixRuns.state, ending: episodeFixRuns.ending, diagnosis: episodeFixRuns.diagnosis, ticket: tickets.status })
    .from(episodeFixRuns)
    .leftJoin(tickets, eq(tickets.id, episodeFixRuns.ticketId))
    .where(and(eq(episodeFixRuns.seriesId, seriesId), arrayOverlaps(episodeFixRuns.episodeIds, [...episodeIds])))
    .orderBy(desc(episodeFixRuns.createdAt), desc(episodeFixRuns.id))
    .limit(1);
  if (!last) return false;
  const mayBeFine = last.state === 'not_fixed' && last.ending?.longAfterAll === true;
  if ((last.state === 'needs_staff' || mayBeFine || (last.diagnosis as { refused?: unknown }).refused === 'episode') && isWithStaff(last.ticket)) return true;
  return (await recentEpisodeFixAttempts({ db, seriesId, episodeIds, now })).downloads >= FIX_DOWNLOADS_PER_EPISODE;
}

// ---------------------------------------------------------------------------------------------------------------------
// The press
// ---------------------------------------------------------------------------------------------------------------------

export type OnePressRefusal = OnePressBlock | 'later' | 'busy' | 'no_file' | 'not_answering' | 'for_staff' | 'told_staff';
const REFUSED: Record<OnePressRefusal, string> = {
  ...BLOCKED,
  // Also said without a look at the episode, so not a word about its copy.
  cannot: BLOCKED.cannot,
  later: `We can't fix this one right now. ${COPY_IS_THERE} Try again later.`,
  busy: 'Something else is working on this episode right now. Try again when it is done.',
  no_file: 'This episode has no copy yet, so there is nothing to fix. Force Search looks for one.',
  not_answering: "The library isn't answering right now. Nothing was started. Try again in a few minutes.",
  for_staff: "Only a person can help with this one now. Report a problem if the staff don't know about it yet.",
  told_staff: `${WORDS.not_fixed.text} ${COPY_IS_THERE} ${TOLD_STAFF}`,
};

/** `runId`: the run to show. A refusal has one when it was saved for staff. */
export type OnePressResult = { outcome: 'started' | 'joined'; runId: string } | { outcome: 'refused'; why: OnePressRefusal; text: string; runId: string | null };
const refuse = (why: OnePressRefusal, runId: string | null = null): OnePressResult => ({ outcome: 'refused', why, text: REFUSED[why], runId });

export interface PressOnePressFixInput {
  db?: DbClient;
  arr: Pick<ArrClientBundle, 'read'>;
  seerr: SeerrRequestReader | null;
  clientAddresses: readonly FixClientAddress[];
  mediaItemId: string;
  /** Sonarr's episode id. */
  episodeId: number;
  requesterId: string;
  requesterIsAdmin?: boolean;
  seerrIssueId?: number | null;
  now?: Date;
}

/** What stands in the way, and what a press does about it. Only `staff` is saved: a ticket, and Fix is not offered there meanwhile. */
type InTheWay = { then: 'not_answering' } | { then: 'later'; cause: FixLaterCause; why: string } | { then: 'setting'; why: string } | { then: 'staff'; about: 'show' | 'episode'; why: string; hurdle: FixHurdle };

/** A setting of Sonarr's that Fix cannot work with. `everywhere`: for no show at all, and not only for some. */
export interface FixSettingInTheWay {
  why: string;
  everywhere: boolean;
}
const SETTINGS = {
  redownload: { why: 'Sonarr\'s own "Redownload Failed" is on. With it, a copy that is turned away would make Sonarr search for the spare episode.', everywhere: true },
  mediaInfo: { why: 'Sonarr does not read media info, so a new copy could not be checked.', everywhere: true },
  unmonitors: { why: 'Sonarr stops monitoring an episode whose file is deleted ("Unmonitor Deleted Episodes" is on), so a show whose spare episodes are all monitored cannot be fixed.', everywhere: false },
} satisfies Record<string, FixSettingInTheWay>;

/** The same settings, read by themselves. It throws when Sonarr does not answer. */
export async function fixSettings(arr: Pick<ArrClientBundle, 'read'>): Promise<FixSettingInTheWay[]> {
  const [management, downloads] = await Promise.all([arr.read.sonarr.getMediaManagement(), arr.read.sonarr.getDownloadClientConfig()]);
  return [...(downloads.autoRedownloadFailed ? [SETTINGS.redownload] : []), ...(management.mediaInfoOn === false ? [SETTINGS.mediaInfo] : []), ...(management.unmonitorsDeleted === true ? [SETTINGS.unmonitors] : [])];
}

/**
 * Null: nothing. The worker looks again before each download, so this only has to be right at the press. `seerrFailed`: the rules for the
 * spare episode are stricter while Seerr is not read. `otherOpen`: another Fix of the show is at work, so what it uses is free again after it.
 */
function inTheWayOf(plan: EpisodeFixPlan, o: { seerrFailed: boolean; otherOpen: boolean }): InTheWay | null {
  if (plan.settings.searchesAfterFailure) return { then: 'setting', why: SETTINGS.redownload.why };
  if (plan.settings.mediaInfoOn === false) return { then: 'setting', why: SETTINGS.mediaInfo.why };
  if (plan.diagnosis.cause === 'show_filed_wrong') return { then: 'staff', about: 'show', why: `Nearly every file of this show belongs to another one: ${plan.diagnosis.evidence[0]!.finding}. Put the show right as a whole; a new copy of one episode would only mix the two.`, hurdle: 'wrong_show' };
  if ('why' in plan.downloadClient) return fixClientRefusalPasses(plan.downloadClient) ? { then: 'not_answering' } : { then: 'staff', about: 'show', why: plan.downloadClient.why, hurdle: 'downloads' };
  // `show` with another run on it: this one waits for its turn.
  if (plan.place.kind !== 'none') return null;
  const { because, why } = plan.place;
  // `show` too: the other one may have taken the spare episode between two of these reads. The worker decides when its turn comes.
  if (o.otherOpen && (because === 'soon' || because === 'show')) return null;
  const left = plan.sparesLeftOut;
  const leftOut = Object.entries(left).map(([reason, n]) => `${n} ${reason.replaceAll('_', ' ')}`).join(', ');
  if (because === 'soon') return { then: 'later', cause: 'busy', why: `Every spare episode is taken or left out for now: ${leftOut}.` };
  // Nothing is wrong with this show, and staff have the ticket of the Fix that left something there.
  if (because === 'staging') return { then: 'later', cause: 'staging', why };
  if (because === 'setting') return { then: 'setting', why: SETTINGS.unmonitors.why };
  if (o.seerrFailed && left.would_complete_season) return { then: 'not_answering' };
  if (because === 'later') {
    // Seerr that is read and unclear stays so until the request is done. It is never the show's own fault.
    return left.would_complete_season || left.season_awaited_in_seerr
      ? { then: 'later', cause: 'asked_for', why: `What people wait for in Seerr: ${plan.seerrRequests ?? 'not known'}. Left out: ${leftOut}.` }
      : { then: 'later', cause: 'airs', why: `Every spare episode airs about now or is left out: ${leftOut}.` };
  }
  return because === 'file'
    ? { then: 'staff', about: 'episode', why: `There is no place where a new copy of this file could be checked first: ${why}.`, hurdle: 'no_place_here' }
    : { then: 'staff', about: 'show', why: `This show has no spare episode where a new copy could be checked first. ${why}`, hurdle: 'no_place' };
}

/** Sonarr or its connection failed, and not something this app decided. */
const didNotAnswer = (err: unknown) => (err instanceof TypeError && err.message === 'fetch failed') || String((err as { code?: unknown } | null)?.code ?? '').startsWith('ARR_');

/**
 * One press of Fix by a person, on one episode with a file. It reads only, then either starts the run, or joins the one
 * that is there, or says at once why there is none. A second press is always the first one's run: the open run is looked for
 * before anything else, so that also works while Sonarr is down, and again under the title's lock when it is started.
 */
export async function pressOnePressFix(input: PressOnePressFixInput): Promise<OnePressResult> {
  const db = resolveDb(input.db);
  if (!(await onePressFixOn(db))) return refuse('off');
  const [open] = await db
    .select({ id: episodeFixRuns.id })
    .from(episodeFixRuns)
    .where(and(eq(episodeFixRuns.mediaItemId, input.mediaItemId), isNull(episodeFixRuns.finishedAt), arrayOverlaps(episodeFixRuns.episodeIds, [input.episodeId])))
    .limit(1);
  if (open) return { outcome: 'joined', runId: open.id };
  if (!(await episodeFixEngineOn(db))) return refuse('off');
  const known = await showIsRefused(db, input.mediaItemId);
  if (known) return refuse('cannot', known.runId);
  if (!input.requesterIsAdmin && (await mediaActionBudgetSpent({ db, requesterId: input.requesterId }))) return refuse('budget');

  try {
    const children = await listMediaChildren({ db, arr: input.arr, mediaItemId: input.mediaItemId });
    const target = children.find((c) => c.arrChildId === input.episodeId);
    if (!target || target.seasonNumber === null) throw new NotFoundError(`Episode ${input.episodeId} not found`);
    if (!target.hasFile || !target.episodeFileId) return refuse('no_file');
    const [item] = await db.select({ title: mediaItems.title, arrKind: mediaItems.arrKind, arrItemId: mediaItems.arrItemId }).from(mediaItems).where(eq(mediaItems.id, input.mediaItemId));
    if (item?.arrKind !== 'sonarr') throw new NotFoundError(`Episode ${input.episodeId} not found`);
    const file = children.filter((c) => c.hasFile && c.episodeFileId === target.episodeFileId);
    const episodeIds = file.map((c) => c.arrChildId);
    if (await onlyStaffCanHelp(db, item.arrItemId, episodeIds, input.now ?? new Date())) return refuse('for_staff');

    let seerrFailed = false;
    const seerr = input.seerr && {
      getRequests: (page: { take: number; skip: number }) =>
        input.seerr!.getRequests(page).catch((err: unknown) => {
          seerrFailed = true;
          throw err;
        }),
    };
    const plan = await planEpisodeFix({ db, arr: input.arr, seerr, mediaItemId: input.mediaItemId, episodeId: input.episodeId, clientAddresses: input.clientAddresses, search: false, now: input.now });
    const otherOpen = (await db.$count(episodeFixRuns, and(eq(episodeFixRuns.mediaItemId, input.mediaItemId), isNull(episodeFixRuns.finishedAt)))) > 0;
    let stop = inTheWayOf(plan, { seerrFailed, otherOpen });
    if (stop === null) {
      try {
        const started = await startEpisodeFix({ db, arr: input.arr, mediaItemId: input.mediaItemId, episodeId: input.episodeId, clientAddresses: input.clientAddresses, requesterId: input.requesterId, requesterIsAdmin: input.requesterIsAdmin, seerrIssueId: input.seerrIssueId, now: input.now });
        return { outcome: started.joined ? 'joined' : 'started', runId: started.runId };
      } catch (err) {
        if (!(err instanceof EpisodeFixRefusedError)) throw err;
        // The switch can go off, and the file away, between the two looks.
        if (!(await episodeFixEngineOn(db))) return refuse('off');
        stop = err.about === 'setting' ? { then: 'setting', why: err.message } : { then: 'staff', about: err.about, why: err.message, hurdle: err.about === 'show' ? 'show_setting' : 'file' };
      }
    }
    if (stop.then === 'setting') {
      await tellOfASetting({ ...input, why: stop.why });
      return refuse('off');
    }
    if (stop.then !== 'staff') {
      if (stop.then === 'later') await noteTryLater({ ...input, cause: stop.cause, why: stop.why });
      return refuse(stop.then);
    }
    const { why, about, hurdle } = stop;
    return await inTransaction(db, async (tx) => {
      await lockForNewRequest(tx, input);
      // Two people at once: the second one reads the first one's answer.
      const first = await showIsRefused(tx, input.mediaItemId);
      if (first) return refuse('cannot', first.runId);
      const saved = await recordRefusedEpisodeFixRun({
        db: tx,
        mediaItemId: input.mediaItemId,
        requesterId: input.requesterId,
        requesterIsAdmin: input.requesterIsAdmin,
        seerrIssueId: input.seerrIssueId,
        seriesId: item.arrItemId,
        seasonNumber: target.seasonNumber!,
        episodeId: input.episodeId,
        episodeIds,
        oldFile: null,
        label: target.label,
        now: input.now,
        about,
        reason: `Nothing was downloaded. ${why}`,
        hasFile: true,
        report: {
          title: `Fix needs a person: ${item.title} ${target.label}`,
          body: [
            `Someone pressed Fix on this episode, and Fix cannot repair ${about === 'show' ? 'this show' : 'it'}. Nothing was downloaded or changed.`,
            why,
            '',
            'What was read:',
            ...plan.diagnosis.evidence.map((e) => `- ${e.finding} (${e.proves})`),
            '',
            `While its ticket is open, Fix is not offered on ${about === 'show' ? 'this show' : 'this episode'}. Close the ticket once the cause is gone.`,
          ].join('\n'),
          ticket: fixRefusedTicket({ about, hurdle }),
          season: target.seasonNumber!,
          episode: target.episodeNumber ?? 0,
        },
      });
      return saved.joined ? { outcome: 'joined' as const, runId: saved.runId } : refuse(about === 'show' ? 'cannot' : 'told_staff', saved.runId);
    });
  } catch (err) {
    if (err instanceof FixRateLimitError) return refuse('budget');
    if (err instanceof FixAlreadyOpenError) return refuse('busy');
    if (didNotAnswer(err)) return refuse('not_answering');
    throw err;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Stop
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The person who pressed Fix, or an admin, stops the run. Refused once the exchange is sent: the engine would only finish it.
 * The run is locked from the look to the write, and the engine takes the same lock to save an exchange, so one of the two is
 * first and the other sees it.
 */
export async function stopOnePressFix(input: { db?: DbClient; runId: string; userId: string; userIsAdmin?: boolean; now?: Date }): Promise<{ ended: boolean }> {
  return inTransaction(input.db, async (tx) => {
    const [run] = await tx.select({ id: episodeFixRuns.id, finishedAt: episodeFixRuns.finishedAt, fixRequestId: episodeFixRuns.fixRequestId }).from(episodeFixRuns).where(eq(episodeFixRuns.id, input.runId)).for('update');
    const [fix] = run ? await tx.select({ requesterId: fixRequests.requesterId }).from(fixRequests).where(eq(fixRequests.id, run.fixRequestId)) : [];
    if (!run || !fix || !isPerson(input, fix.requesterId)) throw new NotFoundError(`Fix run ${input.runId} not found`);
    if (run.finishedAt !== null) throw new InvalidFixTransitionError('This Fix has already ended.');
    const { current } = await readEpisodeFixRun({ db: tx, runId: run.id });
    if (exchangeSent(current)) throw new InvalidFixTransitionError('The new copy is already being put in place, so this Fix cannot be stopped any more.');
    return { ended: (await requestEpisodeFixStop({ db: tx, runId: run.id, actorId: input.userId, now: input.now })).state === 'stopped' };
  });
}

/**
 * The open run of a Fix Request, for "Close" on it: that is Stop, also while one-press Fix is off and for a run of staff. The engine
 * does not look at the request, so one that is closed under it would only say that nothing happens any more.
 */
export async function openOnePressRunOf(input: { db?: DbClient; fixRequestId: string }): Promise<string | null> {
  const [run] = await resolveDb(input.db).select({ id: episodeFixRuns.id }).from(episodeFixRuns).where(and(eq(episodeFixRuns.fixRequestId, input.fixRequestId), isNull(episodeFixRuns.finishedAt)));
  return run?.id ?? null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Report a problem
// ---------------------------------------------------------------------------------------------------------------------

/**
 * "Report a problem" on an episode: the person's own words to staff, for what Fix cannot settle (DESIGN-055 D-16, "Where the
 * old choices go"). The app files it, as it files a failed Fix's ticket, so it needs no `post` grant. An episode has one
 * open ticket at most: a second report is a reply on it. In an hour a person can post as often here as they can press Fix.
 */
export async function reportEpisodeProblem(input: { db?: DbClient; arr: Pick<ArrClientBundle, 'read'>; mediaItemId: string; episodeId: number; authorId: string; text: string; now?: Date; adminEmail?: string }): Promise<{ ticketId: string; added: boolean }> {
  const db = resolveDb(input.db);
  if (!(await onePressFixOn(db))) throw new NotFoundError('Report a problem is not available');
  const target = (await listMediaChildren({ db, arr: input.arr, mediaItemId: input.mediaItemId })).find((c) => c.arrChildId === input.episodeId);
  const [item] = await db.select({ title: mediaItems.title, arrKind: mediaItems.arrKind }).from(mediaItems).where(eq(mediaItems.id, input.mediaItemId));
  if (item?.arrKind !== 'sonarr' || !target || target.seasonNumber === null) throw new NotFoundError(`Episode ${input.episodeId} not found`);
  return inTransaction(db, async (tx) => {
    // The lock every new request on this title takes: a Fix that fails just now files its ticket before or after this.
    await lockForNewRequest(tx, { mediaItemId: input.mediaItemId, requesterId: input.authorId });
    const [author] = await tx.select({ roleId: users.roleId }).from(users).where(eq(users.id, input.authorId));
    const limit = await effectiveMediaActionBudget({ db: tx, roleId: author?.roleId ?? null });
    const hour = new Date((input.now ?? new Date()).getTime() - 60 * 60_000);
    const posted =
      (await tx.$count(tickets, and(eq(tickets.authorUserId, input.authorId), gte(tickets.createdAt, hour)))) +
      (await tx.$count(ticketReplies, and(eq(ticketReplies.authorUserId, input.authorId), gte(ticketReplies.createdAt, hour))));
    if (limit !== null && posted >= limit) throw new FixRateLimitError("You've sent the staff a lot in the last hour. Try again later.");
    const [open] = await tx
      .select({ id: tickets.id })
      .from(tickets)
      .where(and(eq(tickets.mediaItemId, input.mediaItemId), eq(tickets.targetKind, 'episode'), eq(tickets.targetChildId, input.episodeId), inArray(tickets.status, ['open', 'in_progress'])))
      .orderBy(asc(tickets.createdAt))
      .limit(1);
    if (open) {
      await addTicketReply({ db: tx, ticketId: open.id, authorId: input.authorId, body: input.text, now: input.now });
      return { ticketId: open.id, added: true };
    }
    const ticket = await createTicket({
      db: tx,
      authorId: input.authorId,
      title: `Problem with ${item.title} ${target.label}`.slice(0, 200),
      body: input.text,
      category: 'other',
      mediaItemId: input.mediaItemId,
      target: { kind: 'episode', childId: input.episodeId, season: target.seasonNumber!, episode: target.episodeNumber ?? 0, label: target.label },
      now: input.now,
      adminEmail: input.adminEmail,
    });
    return { ticketId: ticket.id, added: false };
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// The Feed
// ---------------------------------------------------------------------------------------------------------------------

/** Tautulli's word for "recently added" in our template (`{action}`), and the ones a person may have typed there. */
const ADDED = new Set(['created', 'recently_added', 'recently added', 'added']);
const FEED_AFTER_MS = 60 * 60_000;
/** Tautulli's title of an episode or season is "Show - Its title", and a show's own name can have a dash as well. */
const names = (title: string, show: string) => title.split(' - ').some((_, i, parts) => plain(parts.slice(0, i + 1).join(' - ')) === plain(show));
const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * DESIGN-055 D-16, Notifications point 4: a new copy lies on a spare episode for a moment, and Plex can list it there as a new
 * episode. Tautulli's webhook says only which show, so "recently added" news of that show is dropped from the first copy a run
 * put there until an hour after its end. Other news, and other shows, are not touched.
 */
export async function isNewsOfAFixRun(input: { db?: DbClient; type: string; title: string; mediaType: string | null; mediaItemId: string | null; at: Date }): Promise<boolean> {
  if (input.mediaType === 'movie' || !ADDED.has(input.type.trim().toLowerCase())) return false;
  const rows = await resolveDb(input.db)
    .select({ id: episodeFixRuns.id, mediaItemId: episodeFixRuns.mediaItemId, show: mediaItems.title })
    .from(episodeFixRuns)
    .innerJoin(mediaItems, eq(mediaItems.id, episodeFixRuns.mediaItemId))
    .where(or(isNull(episodeFixRuns.finishedAt), gte(episodeFixRuns.finishedAt, new Date(input.at.getTime() - FEED_AFTER_MS))));
  const about = rows.filter((r) => (input.mediaItemId !== null ? r.mediaItemId === input.mediaItemId : input.mediaType === 'tv' && names(input.title, r.show)));
  for (const r of about) {
    const { attempts } = await readEpisodeFixRun({ db: input.db, runId: r.id });
    if (attempts.some((a) => a.calls.some((c) => c.kind === 'stage'))) return true;
  }
  return false;
}
