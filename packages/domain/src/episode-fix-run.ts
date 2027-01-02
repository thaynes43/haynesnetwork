// ADR-130 (Proposed) / DESIGN-055 D-16 (OpenProject #1562) — THE FIX RUN'S SINGLE WRITER: every write to
// episode_fix_runs and episode_fix_attempts, each with its entry in the Fix Request's `actions_taken` in the same
// transaction (hard rule 6). Two kinds of write have no entry, because they decide nothing: the lease (claim, renew,
// release) and the ticks of a download (its progress, and since when a list does not show it). It calls no *arr; the state
// machine that does is episode-fix-engine.ts.
//
// A worker owns a run through its lease. Every write made for a pass names the lease's owner and is refused once the
// lease is lost, so a worker that slept through its lease cannot act on a run another one has taken over.
//
// The Fix Request stays at `actioned` for as long as the run is open: `completeFixRequests` closes only
// `search_triggered` requests, and an import on the Staging Episode must never close one.
import { sameFileQuality, type ManualImportQuality } from '@hnet/arr';
import {
  EPISODE_FIX_OPEN_STATES,
  episodeFixAttempts,
  episodeFixRuns,
  fixRequests,
  ledgerEvents,
  tickets,
  type DbClient,
  type EpisodeFixAttemptOutcome,
  type EpisodeFixAttemptRow,
  type EpisodeFixCall,
  type EpisodeFixEnding,
  type EpisodeFixFinalState,
  type EpisodeFixKeepMark,
  type EpisodeFixOpenState,
  type EpisodeFixRunRow,
  type EpisodeFixSafeCopy,
  type EpisodeFixState,
  type FixStatus,
  type Transaction,
} from '@hnet/db';
import { and, arrayOverlaps, asc, desc, eq, gte, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { getAppSetting } from './app-settings';
import { inTransaction, resolveDb } from './db-client';
import { InvalidFixTransitionError, NotFoundError } from './errors';
import { normalizeReleaseName } from './fix-guards';
import { getFixStagingShow, lockStagingShow, readStagingShowUser } from './fix-staging-show';
import { assertNothingOpen, createFixRequest, lockForNewRequest, lockTitleRequests, OPEN_FIX_STATUSES, recordFixAction } from './fix-requests';
import { seenDownloads, type SeenDownload } from './episode-fix-waiting';
import { addTicketReply, createTicket } from './tickets';

/** Time per press (D-16's bounds, starting values). */
export const EPISODE_FIX_DEADLINE_MS = 24 * 3_600_000;
/**
 * How long a worker owns a run without renewing. Every wait inside a pass renews it, and so does every write to Sonarr when
 * its intent is saved: the longest of those calls, a delete in SABnzbd, gives up after a minute. Leases are compared with
 * the database's own clock, so workers with different clocks agree on who owns a run.
 */
export const EPISODE_FIX_LEASE_MS = 5 * 60_000;
export const EPISODE_FIX_BOUND_WINDOW_MS = 30 * 24 * 3_600_000;

/** Another worker owns the run now, or it has ended. The pass stops at once; nothing was written. */
export class EpisodeFixLeaseLostError extends Error {
  readonly code = 'EPISODE_FIX_LEASE_LOST' as const;
}

/** Where a run may go from each state. A run may end from any open state; only `cleaning` ends in `completed`. */
const NEXT: Record<EpisodeFixOpenState, readonly EpisodeFixOpenState[]> = {
  diagnosing: ['remedy', 'choosing'],
  remedy: ['diagnosing', 'choosing'],
  choosing: ['grabbing'],
  grabbing: ['downloading', 'choosing'],
  downloading: ['staging', 'choosing'],
  staging: ['checking', 'choosing'],
  checking: ['exchanging', 'rejecting'],
  rejecting: ['choosing'],
  exchanging: ['cleaning', 'rejecting'],
  cleaning: ['exchanging'],
};

const isOpenState = (s: EpisodeFixState): s is EpisodeFixOpenState => (EPISODE_FIX_OPEN_STATES as readonly string[]).includes(s);

/** One run with every release it tried. `current` is the attempt it is working on. */
export interface EpisodeFixRunRecord {
  run: EpisodeFixRunRow;
  attempts: EpisodeFixAttemptRow[];
  current: EpisodeFixAttemptRow | null;
  fix: { id: string; status: FixStatus; requesterId: string | null; targetLabel: string | null };
}

interface Owned {
  db?: DbClient;
  runId: string;
  /** The lease's owner. */
  owner: string;
  now?: Date;
}

async function audit(tx: Transaction, run: Pick<EpisodeFixRunRow, 'id' | 'fixRequestId'>, step: string, at: Date, detail: Record<string, unknown> = {}): Promise<void> {
  const entry = [{ step: `fix_run_${step}`, at: at.toISOString(), runId: run.id, ...detail }];
  await tx
    .update(fixRequests)
    .set({ actionsTaken: sql`${fixRequests.actionsTaken} || ${JSON.stringify(entry)}::jsonb`, updatedAt: at })
    .where(eq(fixRequests.id, run.fixRequestId));
}

/** What takes a run. An older image sets only the owner, and the database refuses that for a run on the Staging Show (decision 16). */
const leaseOf = (owner: string) => ({ leaseOwner: owner, leaseKnows: owner, leaseUntil: newLease() });
/** A lease that starts now, by the database's clock. */
const newLease = () => sql`clock_timestamp() + ${EPISODE_FIX_LEASE_MS / 1000} * interval '1 second'`;
/** Read after the row is locked, so the time spent waiting for the lock counts. */
async function databaseTime(tx: Transaction): Promise<Date> {
  const { rows } = await tx.execute<{ now: string }>(sql`SELECT (extract(epoch FROM clock_timestamp()) * 1000)::text AS now`);
  return new Date(Number(rows[0]!.now));
}

/** The run, locked, open and owned by this worker. */
async function owned(tx: Transaction, input: Owned): Promise<EpisodeFixRunRow> {
  const [run] = await tx.select().from(episodeFixRuns).where(eq(episodeFixRuns.id, input.runId)).for('update');
  if (!run) throw new NotFoundError(`Fix run ${input.runId} not found`);
  if (run.finishedAt !== null || run.leaseOwner !== input.owner || run.leaseUntil === null || run.leaseUntil <= (await databaseTime(tx))) {
    throw new EpisodeFixLeaseLostError(`Fix run ${run.id} is not this worker's any more`);
  }
  return run;
}

async function currentAttempt(tx: Transaction, runId: string): Promise<EpisodeFixAttemptRow> {
  const [row] = await tx
    .select()
    .from(episodeFixAttempts)
    .where(and(eq(episodeFixAttempts.runId, runId), isNull(episodeFixAttempts.outcome)))
    .for('update');
  if (!row) throw new InvalidFixTransitionError(`Fix run ${runId} has no release it is working on`);
  return row;
}

// ---------------------------------------------------------------------------------------------------------------------
// Starting, reading, stopping
// ---------------------------------------------------------------------------------------------------------------------

export interface StartEpisodeFixRunInput {
  db?: DbClient;
  mediaItemId: string;
  /** Null: started by staff from the in-cluster tool. */
  requesterId: string | null;
  requesterIsAdmin?: boolean;
  seriesId: number;
  seasonNumber: number;
  /** The episode Fix was pressed on. */
  episodeId: number;
  /** Every episode of its file, in episode order. */
  episodeIds: readonly number[];
  /** The file as it is now: the only file this run may ever delete, beside the ones it staged itself. */
  oldFile: { id: number; path: string; size: number } | null;
  label: string;
  /** The Seerr report the person came from (`createFixRequest`). */
  seerrIssueId?: number | null;
  now?: Date;
}

/**
 * A press of Fix: one Fix Request and its run, or the open run of the same file (a second press joins it). The Fix
 * Request's own guards apply: the hourly budget and nothing else open on any episode of the file. The run is committed with
 * its request, under the title's lock, so a Fix or a repair that waited for that lock sees both.
 */
export async function startEpisodeFixRun(input: StartEpisodeFixRunInput): Promise<{ runId: string; fixRequestId: string; joined: boolean }> {
  const now = input.now ?? new Date();
  const leadEpisodeId = Math.min(...input.episodeIds);
  if (!input.episodeIds.includes(input.episodeId)) throw new Error('startEpisodeFixRun: the episode is not one of its file');
  return inTransaction(input.db, async (tx) => {
    await lockForNewRequest(tx, input);
    const [open] = await tx
      .select({ id: episodeFixRuns.id, fixRequestId: episodeFixRuns.fixRequestId })
      .from(episodeFixRuns)
      .where(
        and(
          eq(episodeFixRuns.seriesId, input.seriesId),
          isNull(episodeFixRuns.finishedAt),
          arrayOverlaps(episodeFixRuns.episodeIds, [...input.episodeIds]),
        ),
      )
      .orderBy(asc(episodeFixRuns.createdAt))
      .limit(1);
    if (open) {
      await audit(tx, { id: open.id, fixRequestId: open.fixRequestId }, 'joined', now, { requesterId: input.requesterId });
      return { runId: open.id, fixRequestId: open.fixRequestId, joined: true };
    }
    const fix = await createFixRequest({
      db: tx,
      mediaItemId: input.mediaItemId,
      requesterId: input.requesterId,
      requesterIsAdmin: input.requesterIsAdmin,
      scope: 'episode',
      targetArrChildId: input.episodeId,
      // A file is of one season, so only a Fix of that season is in its way.
      episodeSeasons: new Map(input.episodeIds.map((id) => [id, input.seasonNumber])),
      fileEpisodeIds: input.episodeIds,
      targetLabel: input.label,
      reason: 'auto',
      seerrIssueId: input.seerrIssueId,
    });
    const [run] = await tx
      .insert(episodeFixRuns)
      .values({
        fixRequestId: fix.fixRequestId,
        mediaItemId: input.mediaItemId,
        seriesId: input.seriesId,
        seasonNumber: input.seasonNumber,
        leadEpisodeId,
        episodeIds: [...input.episodeIds],
        oldFileId: input.oldFile?.id ?? null,
        oldPath: input.oldFile?.path ?? null,
        oldSize: input.oldFile?.size ?? null,
        stateAt: now,
        deadlineAt: new Date(now.getTime() + EPISODE_FIX_DEADLINE_MS),
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!run) throw new Error('episode_fix_runs insert returned no row');
    await recordFixAction({
      db: tx,
      fixRequestId: fix.fixRequestId,
      transition: 'actioned',
      pathTaken: 'checked_swap',
      actions: [
        {
          step: 'fix_run_started',
          at: now.toISOString(),
          runId: run.id,
          episodeIds: run.episodeIds,
          oldFile: input.oldFile,
        },
      ],
    });
    return { runId: run.id, fixRequestId: fix.fixRequestId, joined: false };
  });
}

/**
 * OpenProject #1615 — a press on a show that no Fix can repair: the request, its run and its end `not_fixed` with the ticket, in
 * one transaction, so the person reads the answer at once and the worker never sees it. `about` stays in `diagnosis.refused`.
 */
export async function recordRefusedEpisodeFixRun(
  input: StartEpisodeFixRunInput & { about: 'show' | 'episode'; reason: string; report: EpisodeFixReport; hasFile: boolean; adminEmail?: string },
): Promise<{ runId: string; fixRequestId: string; joined: boolean }> {
  const now = input.now ?? new Date();
  return inTransaction(input.db, async (tx) => {
    const started = await startEpisodeFixRun({ ...input, db: tx, now });
    if (started.joined) return started;
    const owner = `press:${started.runId}`;
    await tx
      .update(episodeFixRuns)
      .set({ ...leaseOf(owner), diagnosis: { refused: input.about } })
      .where(eq(episodeFixRuns.id, started.runId));
    await finishEpisodeFixRun({ db: tx, runId: started.runId, owner, now, state: 'not_fixed', reason: input.reason, report: input.report, hasFile: input.hasFile, adminEmail: input.adminEmail });
    return started;
  });
}

export async function readEpisodeFixRun(input: { db?: DbClient; runId: string }): Promise<EpisodeFixRunRecord> {
  const db = resolveDb(input.db);
  const [row] = await db
    .select({
      run: episodeFixRuns,
      fix: { id: fixRequests.id, status: fixRequests.status, requesterId: fixRequests.requesterId, targetLabel: fixRequests.targetLabel },
    })
    .from(episodeFixRuns)
    .innerJoin(fixRequests, eq(fixRequests.id, episodeFixRuns.fixRequestId))
    .where(eq(episodeFixRuns.id, input.runId));
  if (!row) throw new NotFoundError(`Fix run ${input.runId} not found`);
  const attempts = await db
    .select()
    .from(episodeFixAttempts)
    .where(eq(episodeFixAttempts.runId, input.runId))
    .orderBy(asc(episodeFixAttempts.attemptNo));
  return { ...row, attempts, current: attempts.find((a) => a.outcome === null) ?? null };
}

/** The newest runs, open ones first. */
export async function listEpisodeFixRuns(input: { db?: DbClient; openOnly?: boolean; limit?: number } = {}): Promise<EpisodeFixRunRow[]> {
  return resolveDb(input.db)
    .select()
    .from(episodeFixRuns)
    .where(input.openOnly ? isNull(episodeFixRuns.finishedAt) : undefined)
    .orderBy(sql`${episodeFixRuns.finishedAt} IS NOT NULL`, desc(episodeFixRuns.createdAt))
    .limit(input.limit ?? 20);
}

/**
 * End a run that no worker has begun: no release, no mark, no staging show, nobody holds it, so nothing of it can be anywhere. False: it is not one of those.
 * The row is locked from the look to the end, and a worker that wants it waits for that lock and then finds the run ended.
 */
export async function endUntouchedEpisodeFixRun(input: Omit<Owned, 'owner'> & { state: 'stopped' | 'not_fixed' | 'superseded'; reason: string; report: EpisodeFixReport | null; hasFile?: boolean; adminEmail?: string }): Promise<boolean> {
  return inTransaction(input.db, async (tx) => {
    const [run] = await tx.select().from(episodeFixRuns).where(eq(episodeFixRuns.id, input.runId)).for('update');
    if (!run) throw new NotFoundError(`Fix run ${input.runId} not found`);
    const held = run.leaseUntil !== null && run.leaseUntil > (await databaseTime(tx));
    if (run.finishedAt !== null || run.ending !== null || run.keepMark !== null || run.stagingSeriesId !== null || held) return false;
    if ((await tx.$count(episodeFixAttempts, eq(episodeFixAttempts.runId, run.id))) > 0) return false;
    const owner = `end:${run.id}`;
    await tx.update(episodeFixRuns).set(leaseOf(owner)).where(eq(episodeFixRuns.id, run.id));
    await finishEpisodeFixRun({ ...input, db: tx, owner });
    return true;
  });
}

/**
 * Ask an open run to stop. One that no worker has begun ends here and now: it may wait for hours behind another Fix of its show. Any other is
 * the worker's to stop; once the exchange has started it finishes instead.
 */
export async function requestEpisodeFixStop(input: { db?: DbClient; runId: string; actorId: string | null; now?: Date }): Promise<{ state: EpisodeFixState; alreadyAsked: boolean }> {
  const now = input.now ?? new Date();
  return inTransaction(input.db, async (tx) => {
    const [run] = await tx.select().from(episodeFixRuns).where(eq(episodeFixRuns.id, input.runId)).for('update');
    if (!run) throw new NotFoundError(`Fix run ${input.runId} not found`);
    if (run.finishedAt !== null) throw new InvalidFixTransitionError(`Fix run ${run.id} has already ended (${run.state})`);
    if (run.stopRequestedAt !== null) return { state: run.state, alreadyAsked: true };
    await tx.update(episodeFixRuns).set({ stopRequestedAt: now, updatedAt: now }).where(eq(episodeFixRuns.id, run.id));
    await audit(tx, run, 'stop_requested', now, { actorId: input.actorId, state: run.state });
    const ended = await endUntouchedEpisodeFixRun({ db: tx, runId: run.id, now, state: 'stopped', reason: 'Stopped by a person before it had begun.', report: null });
    return { state: ended ? 'stopped' : run.state, alreadyAsked: false };
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// The lease
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Take the next run to advance. Only the oldest open run of a series is ever active, so two runs never use one show's
 * spare episodes or commands at the same time. A run another worker owns is left alone, and so are the series behind it.
 */
export async function claimEpisodeFixRun(input: { db?: DbClient; owner: string; except?: ReadonlySet<string>; now?: Date }): Promise<string | null> {
  return inTransaction(input.db, async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('episode_fix_runs'), hashtext('claim'))`);
    const open = await tx
      .select({ id: episodeFixRuns.id, seriesId: episodeFixRuns.seriesId, leaseUntil: episodeFixRuns.leaseUntil })
      .from(episodeFixRuns)
      .where(isNull(episodeFixRuns.finishedAt))
      .orderBy(asc(episodeFixRuns.createdAt), asc(episodeFixRuns.id));
    const now = await databaseTime(tx);
    const seen = new Set<number>();
    for (const run of open) {
      if (seen.has(run.seriesId)) continue;
      seen.add(run.seriesId);
      if (input.except?.has(run.id) || (run.leaseUntil !== null && run.leaseUntil > now)) continue;
      await tx
        .update(episodeFixRuns)
        .set({ ...leaseOf(input.owner), seenAt: input.now ?? new Date() })
        .where(eq(episodeFixRuns.id, run.id));
      return run.id;
    }
    return null;
  });
}

export async function renewEpisodeFixLease(input: Owned): Promise<void> {
  await inTransaction(input.db, async (tx) => {
    const run = await owned(tx, input);
    await tx.update(episodeFixRuns).set({ leaseUntil: newLease(), seenAt: input.now ?? new Date() }).where(eq(episodeFixRuns.id, run.id));
  });
}

/** Give the run back at the end of a pass. A lease that is already someone else's is left alone. */
export async function releaseEpisodeFixLease(input: Owned): Promise<void> {
  await resolveDb(input.db)
    .update(episodeFixRuns)
    .set({ leaseOwner: null, leaseUntil: null })
    .where(and(eq(episodeFixRuns.id, input.runId), eq(episodeFixRuns.leaseOwner, input.owner)));
}

/**
 * When a worker last held any run, or null. A worker that is alive holds at least one of the open runs and renews it within
 * `EPISODE_FIX_LEASE_MS`. The lease counts as well: the job of an older image writes no `seen_at`.
 */
export async function episodeFixWorkerSeenAt(db?: DbClient): Promise<Date | null> {
  const [row] = await resolveDb(db)
    .select({ at: sql<string | null>`(extract(epoch FROM max(greatest(${episodeFixRuns.seenAt}, ${episodeFixRuns.leaseUntil} - ${EPISODE_FIX_LEASE_MS / 1000} * interval '1 second'))) * 1000)::text` })
    .from(episodeFixRuns);
  return row?.at ? new Date(Number(row.at)) : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Moving on
// ---------------------------------------------------------------------------------------------------------------------

export interface EpisodeFixRunPatch {
  diagnosis?: Record<string, unknown>;
  stagingEpisodeIds?: number[];
  /** The old file's new id after this run itself linked it again. Its size never changes. */
  oldFileId?: number;
  /** Only when the safe copy was put back (decision 16): Sonarr gives it a name of its own then. `safeCopy.from` keeps the first one. */
  oldPath?: string;
}

/** A new diagnosis never drops what the run has seen waiting for its episode: one look may be all the evidence there is. */
const withSeen = (run: EpisodeFixRunRow, set: EpisodeFixRunPatch = {}): EpisodeFixRunPatch =>
  set.diagnosis && run.diagnosis.seen !== undefined ? { ...set, diagnosis: { ...set.diagnosis, seen: run.diagnosis.seen } } : set;

/** Other downloads that were seen waiting for the episode (`episode-fix-waiting.ts`). They stay on the record: nothing takes one off. A later look only
 * brings its time, and that is no news of the run: the page goes by `updatedAt` for how long a run has been quiet. */
export async function noteEpisodeFixSeen(input: Owned & { seen: SeenDownload[] }): Promise<void> {
  const now = input.now ?? new Date();
  await inTransaction(input.db, async (tx) => {
    const run = await owned(tx, input);
    const first = input.seen.filter((x) => !seenDownloads(run).some((s) => s.id === x.id));
    const seen = [...seenDownloads(run).filter((s) => !input.seen.some((x) => x.id === s.id)), ...input.seen];
    await tx.update(episodeFixRuns).set({ diagnosis: { ...run.diagnosis, seen }, ...(first.length > 0 ? { updatedAt: now } : {}) }).where(eq(episodeFixRuns.id, run.id));
    if (first.length > 0) await audit(tx, run, 'facts', now, { seen: first });
  });
}

/** Move the run to another open state. */
export async function moveEpisodeFixRun(input: Owned & { to: EpisodeFixOpenState; set?: EpisodeFixRunPatch; note?: Record<string, unknown> }): Promise<void> {
  const now = input.now ?? new Date();
  await inTransaction(input.db, async (tx) => {
    const run = await owned(tx, input);
    if (!isOpenState(run.state) || !NEXT[run.state].includes(input.to)) {
      throw new InvalidFixTransitionError(`Fix run ${run.id} cannot go '${run.state}' → '${input.to}'`);
    }
    await tx.update(episodeFixRuns).set({ ...withSeen(run, input.set), state: input.to, stateAt: now, updatedAt: now }).where(eq(episodeFixRuns.id, run.id));
    await audit(tx, run, 'state', now, { from: run.state, to: input.to, ...input.set, ...input.note });
  });
}

/** Record facts without changing the state. */
export async function patchEpisodeFixRun(input: Owned & { set: EpisodeFixRunPatch }): Promise<void> {
  const now = input.now ?? new Date();
  await inTransaction(input.db, async (tx) => {
    const run = await owned(tx, input);
    await tx.update(episodeFixRuns).set({ ...withSeen(run, input.set), updatedAt: now }).where(eq(episodeFixRuns.id, run.id));
    await audit(tx, run, 'facts', now, { ...input.set });
  });
}

/** Decision 16: another run uses the Staging Show, or has left its safe copy there. */
export class StagingShowInUseError extends Error {
  readonly code = 'STAGING_SHOW_IN_USE' as const;
  constructor(readonly by: { runId: string; open: boolean }) {
    super(`The staging show is in use by Fix run ${by.runId}`);
  }
}

/**
 * Decision 16: take the Staging Show for this run alone, before anything is sent, and go on to `choosing`. No other run may use it until it was
 * read empty again (`StagingShowInUseError`). A run that already checks its copies somewhere cannot change that.
 */
export async function reserveStagingShow(input: Owned & { seriesId: number; folder: string; stagingEpisodeIds: number[]; safeEpisodeIds: number[]; diagnosis?: Record<string, unknown> }): Promise<void> {
  const now = input.now ?? new Date();
  await inTransaction(input.db, async (tx) => {
    const run = await owned(tx, input);
    if (run.state !== 'diagnosing' && run.state !== 'choosing') throw new InvalidFixTransitionError(`Fix run ${run.id} cannot take the staging show while ${run.state}`);
    if (run.stagingSeriesId !== null || (await tx.$count(episodeFixAttempts, eq(episodeFixAttempts.runId, run.id))) > 0) throw new InvalidFixTransitionError(`Fix run ${run.id} cannot change where it checks its copies`);
    await lockStagingShow(tx);
    await assertStagingShowOn(tx, input.seriesId);
    const user = await readStagingShowUser(tx);
    if (user) throw new StagingShowInUseError({ runId: user.run.id, open: user.run.finishedAt === null });
    const { seriesId: stagingSeriesId, folder: stagingFolder, stagingEpisodeIds, safeEpisodeIds, diagnosis } = input;
    await tx.update(episodeFixRuns).set({ ...withSeen(run, diagnosis ? { diagnosis } : {}), state: 'choosing', stateAt: now, updatedAt: now, stagingSeriesId, stagingFolder, stagingEpisodeIds, safeEpisodeIds }).where(eq(episodeFixRuns.id, run.id));
    await audit(tx, run, 'state', now, { from: run.state, to: 'choosing', stagingShow: { seriesId: stagingSeriesId, folder: stagingFolder, safeEpisodeIds }, stagingEpisodeIds, ...(diagnosis ? { diagnosis } : {}) });
  });
}

/**
 * Save the next release, before anything is sent for it. The run is then `grabbing`, and holds its Staging Episodes: refused
 * (`FixAlreadyOpenError`) when a Fix or a repair was opened on one since the plan was made. Those of the Staging Show it has already.
 */
export async function openEpisodeFixAttempt(
  input: Owned & {
    stagingEpisodeIds: number[];
    /** Of a spare episode of the show itself. Null: they are of the Staging Show that the run has taken. */
    stagingSeasonNumber: number | null;
    release: { guid: string; indexerId: number; title: string; body: Record<string, unknown> };
    note?: Record<string, unknown>;
  },
): Promise<void> {
  const now = input.now ?? new Date();
  await inTransaction(input.db, async (tx) => {
    // The title's lock comes before any row (`lockForNewRequest`), and a run never changes its title.
    const [title] = await tx.select({ mediaItemId: episodeFixRuns.mediaItemId }).from(episodeFixRuns).where(eq(episodeFixRuns.id, input.runId));
    if (!title) throw new NotFoundError(`Fix run ${input.runId} not found`);
    await lockTitleRequests(tx, title.mediaItemId);
    const run = await owned(tx, input);
    if (run.state !== 'choosing') throw new InvalidFixTransitionError(`Fix run ${run.id} is not choosing`);
    const withShow = input.stagingSeasonNumber === null;
    if (withShow !== (run.stagingSeriesId !== null)) throw new InvalidFixTransitionError(`Fix run ${run.id} cannot change where it checks its copies`);
    if (withShow) await assertStagingShowOn(tx, run.stagingSeriesId!);
    const episodeSeasons = new Map(input.stagingEpisodeIds.map((id) => [id, input.stagingSeasonNumber ?? run.seasonNumber]));
    // Nobody can ask for a Fix or a repair of the Staging Show: this app does not have it.
    for (const targetArrChildId of withShow ? [] : input.stagingEpisodeIds) {
      await assertNothingOpen(tx, { mediaItemId: run.mediaItemId, scope: 'episode', targetArrChildId, seasonNumber: null, reason: 'auto', episodeSeasons, askingRunId: run.id });
    }
    const [last] = await tx
      .select({ no: sql<number>`coalesce(max(${episodeFixAttempts.attemptNo}), 0)::int` })
      .from(episodeFixAttempts)
      .where(eq(episodeFixAttempts.runId, run.id));
    const attemptNo = (last?.no ?? 0) + 1;
    await tx.insert(episodeFixAttempts).values({
      runId: run.id,
      attemptNo,
      guid: input.release.guid,
      indexerId: input.release.indexerId,
      releaseTitle: input.release.title,
      normalizedTitle: normalizeReleaseName(input.release.title),
      release: input.release.body,
      createdAt: now,
      updatedAt: now,
    });
    await tx
      .update(episodeFixRuns)
      .set({ state: 'grabbing', stateAt: now, updatedAt: now, stagingEpisodeIds: input.stagingEpisodeIds, stagingSeasonNumber: input.stagingSeasonNumber })
      .where(eq(episodeFixRuns.id, run.id));
    await audit(tx, run, 'state', now, {
      from: run.state,
      to: 'grabbing',
      attemptNo,
      release: input.release.title,
      stagingEpisodeIds: input.stagingEpisodeIds,
      ...input.note,
    });
  });
}

export interface EpisodeFixAttemptPatch {
  grabbed?: boolean;
  downloadId?: string;
  downloadedAt?: Date;
  progressAt?: Date;
  progressLeft?: number | null;
  missingSince?: Date | null;
  unlistedSince?: Date | null;
  downloadSize?: number;
  stagedFileId?: number | null;
  stagedPath?: string | null;
  stagedSize?: number | null;
  checks?: Record<string, unknown>;
}

/** Facts about the current release. A bare progress tick (how much is left, not listed since) leaves no audit entry. */
export async function patchEpisodeFixAttempt(input: Owned & { set: EpisodeFixAttemptPatch }): Promise<void> {
  const now = input.now ?? new Date();
  await inTransaction(input.db, async (tx) => {
    const run = await owned(tx, input);
    const attempt = await currentAttempt(tx, run.id);
    await tx.update(episodeFixAttempts).set({ ...input.set, updatedAt: now }).where(eq(episodeFixAttempts.id, attempt.id));
    const { progressAt: _at, progressLeft: _left, missingSince: _missing, unlistedSince: _unlisted, ...facts } = input.set;
    if (Object.keys(facts).length > 0) await audit(tx, run, 'facts', now, { attemptNo: attempt.attemptNo, ...facts });
  });
}

/**
 * Not sent: the switch went off, or a person asked the run to stop, after this step had begun. The pass looks again.
 */
export class EpisodeFixHeldBackError extends Error {
  readonly code = 'EPISODE_FIX_HELD_BACK' as const;
}

/** Decision 16: its own switch is on, and for the show that this run uses. */
async function assertStagingShowOn(tx: Transaction, seriesId: number): Promise<void> {
  const show = await getFixStagingShow(tx);
  if (!show.enabled || show.seriesId !== seriesId) throw new EpisodeFixHeldBackError('the staging show is off');
}
async function assertGoesForward(tx: Transaction, run: EpisodeFixRunRow, exchanged: boolean): Promise<void> {
  if ((await getAppSetting(tx, 'episode_fix_engine')) !== true) throw new EpisodeFixHeldBackError('the engine is off');
  if (run.stagingSeriesId !== null) await assertStagingShowOn(tx, run.stagingSeriesId);
  if (run.stopRequestedAt !== null && !exchanged) throw new EpisodeFixHeldBackError('a person asked the run to stop');
}

/**
 * Save what is about to be sent. The returned id names the call in `settleEpisodeFixCall`. `forward`: a call that starts
 * something (a grab, a staging import, the first exchange, the delete of the old file). It is not saved, and so not sent,
 * while the switch is off or, before the exchange, after a Stop. What finishes or takes back a started step is never held.
 * `fresh`: the new file and its own quality, saved with the call that writes the mark over it.
 */
export async function beginEpisodeFixCall(input: Owned & { kind: string; intent: Record<string, unknown>; forward?: boolean; fresh?: EpisodeFixKeepMark['fresh'] }): Promise<string> {
  const now = input.now ?? new Date();
  return inTransaction(input.db, async (tx) => {
    const run = await owned(tx, input);
    const attempt = await currentAttempt(tx, run.id);
    if (input.forward) await assertGoesForward(tx, run, attempt.calls.some((c) => c.kind === 'exchange'));
    const id = `${input.kind}-${attempt.calls.length + 1}`;
    const call: EpisodeFixCall = { id, kind: input.kind, at: now.toISOString(), intent: input.intent };
    await tx
      .update(episodeFixAttempts)
      .set({ calls: [...attempt.calls, call], updatedAt: now })
      .where(eq(episodeFixAttempts.id, attempt.id));
    await tx.update(episodeFixRuns).set({ leaseUntil: newLease(), ...(input.fresh && run.keepMark ? { keepMark: { ...run.keepMark, fresh: input.fresh } } : {}) }).where(eq(episodeFixRuns.id, run.id));
    await audit(tx, run, 'call', now, { attemptNo: attempt.attemptNo, call: id, intent: input.intent });
    return id;
  });
}

/** Save what the read-back found. A call keeps its first result. */
export async function settleEpisodeFixCall(input: Owned & { callId: string; result: Record<string, unknown> }): Promise<void> {
  const now = input.now ?? new Date();
  await inTransaction(input.db, async (tx) => {
    const run = await owned(tx, input);
    const attempt = await currentAttempt(tx, run.id);
    if (!attempt.calls.some((c) => c.id === input.callId && c.result === undefined)) return;
    await tx
      .update(episodeFixAttempts)
      .set({
        calls: attempt.calls.map((c) => (c.id === input.callId ? { ...c, result: input.result, resultAt: now.toISOString() } : c)),
        updatedAt: now,
      })
      .where(eq(episodeFixAttempts.id, attempt.id));
    await audit(tx, run, 'result', now, { attemptNo: attempt.attemptNo, call: input.callId, result: input.result });
  });
}

/** What a run keeps of its safe copy, before its first call about it. */
const safeCopyOf = (run: EpisodeFixRunRow): EpisodeFixSafeCopy => run.safeCopy ?? { from: run.oldPath!, file: null, calls: [] };
/**
 * Decision 16: save a write to the safe copy that is about to be sent. `save` makes it and goes `forward`. `delete_safe` takes it away at the
 * end of a run whose episode has its old file. `look` is a scan of the Staging Show while the run has no release that it could be written to.
 */
export async function beginEpisodeFixSafeCall(input: Owned & { kind: 'save' | 'delete_safe' | 'look'; intent: Record<string, unknown> }): Promise<string> {
  const now = input.now ?? new Date();
  return inTransaction(input.db, async (tx) => {
    const run = await owned(tx, input);
    if (run.stagingSeriesId === null) throw new InvalidFixTransitionError(`Fix run ${run.id} does not use the staging show`);
    if (input.kind === 'save') await assertGoesForward(tx, run, false);
    const was = safeCopyOf(run);
    const id = `${input.kind}-${was.calls.length + 1}`;
    await tx.update(episodeFixRuns).set({ leaseUntil: newLease(), safeCopy: { ...was, calls: [...was.calls, { id, kind: input.kind, at: now.toISOString(), intent: input.intent }] }, updatedAt: now }).where(eq(episodeFixRuns.id, run.id));
    await audit(tx, run, 'call', now, { call: id, intent: input.intent });
    return id;
  });
}
/** Save what the read-back of it found. `file`: the copy is there and complete. A call keeps its first result. */
export async function settleEpisodeFixSafeCall(input: Owned & { callId: string; result: Record<string, unknown>; file?: NonNullable<EpisodeFixSafeCopy['file']> }): Promise<void> {
  const now = input.now ?? new Date();
  await inTransaction(input.db, async (tx) => {
    const run = await owned(tx, input);
    const was = safeCopyOf(run);
    if (!was.calls.some((c) => c.id === input.callId && c.result === undefined)) return;
    const calls = was.calls.map((c) => (c.id === input.callId ? { ...c, result: input.result, resultAt: now.toISOString() } : c));
    await tx.update(episodeFixRuns).set({ safeCopy: { ...was, ...(input.file ? { file: input.file } : {}), calls }, updatedAt: now }).where(eq(episodeFixRuns.id, run.id));
    await audit(tx, run, 'result', now, { call: input.callId, result: input.result, ...(input.file ? { file: input.file } : {}) });
  });
}

async function appendMarkCall(tx: Transaction, run: EpisodeFixRunRow, kind: 'mark' | 'unmark', intent: Record<string, unknown>, now: Date, set?: Omit<EpisodeFixKeepMark, 'calls'>): Promise<string> {
  // The old file can be marked again after the exchange was sent, and what is saved about the new one stays.
  const mark = set ? { ...(run.keepMark?.fresh ? { fresh: run.keepMark.fresh } : {}), ...(run.keepMark?.oldId ? { oldId: run.keepMark.oldId } : {}), ...set } : run.keepMark;
  if (!mark) throw new InvalidFixTransitionError(`Fix run ${run.id} has no mark to take off`);
  const calls = run.keepMark?.calls ?? [];
  const id = `${kind}-${calls.length + 1}`;
  const keepMark: EpisodeFixKeepMark = { ...mark, calls: [...calls, { id, kind, at: now.toISOString(), intent }] };
  await tx.update(episodeFixRuns).set({ keepMark, updatedAt: now }).where(eq(episodeFixRuns.id, run.id));
  await audit(tx, run, 'call', now, { call: id, intent });
  return id;
}
/** The own quality of one of the run's two files. */
export const ownQualityOf = (r: Pick<EpisodeFixRunRow, 'keepMark'>, which: MarkedFile): Record<string, unknown> => (which === 'fresh' ? r.keepMark!.fresh!.original : r.keepMark!.original);
/** Is it the same file: by its size, and its id or its path? */
export const sameOldFile = (r: Pick<EpisodeFixRunRow, 'oldFileId' | 'oldPath' | 'oldSize'>, f: { id: number | null; path: string | null; size: number | null }) =>
  r.oldSize !== null && r.oldSize === f.size && (r.oldFileId === f.id || r.oldPath === f.path);
/** The two files a run marks: the one it started with, and the copy it puts in its place. */
export type MarkedFile = 'old' | 'fresh';
/** The name of a mark's quality in a file's name, as a rename writes it there. */
export function keepMarkInName({ marks }: Pick<EpisodeFixKeepMark, 'marks'>, path: string): string | undefined {
  const name = path.slice(path.lastIndexOf('/'));
  return marks.map((m) => (m as ManualImportQuality).quality.name ?? '').find((n) => n !== '' && name.includes(n));
}
/**
 * Which of its two files is this one, if either? By Sonarr's id, which a rename keeps; by path and size, which a scan keeps that makes the
 * record again; and when both have changed, by the size together with the mark, on the file or in its name. When the two files have one
 * size, that says nothing. Null for a marked file means that nobody knows whose it is, and then its own quality is not known either.
 */
export function fileOfRun(r: Pick<EpisodeFixRunRow, 'oldFileId' | 'oldPath' | 'oldSize' | 'keepMark'>, f: { id: number | null; path: string | null; size: number | null; quality?: unknown }): MarkedFile | null {
  const mark = r.keepMark;
  const fresh = mark?.fresh;
  if (fresh?.id !== undefined && fresh.id === f.id) return 'fresh';
  if (sameOldFile(r, f) || (mark?.oldId !== undefined && mark.oldId === f.id && r.oldSize === f.size)) return 'old';
  if (!mark || !fresh || f.size === null) return null;
  if (fresh.path === f.path && fresh.size === f.size) return 'fresh';
  if (fresh.size === r.oldSize || !(mark.marks.some((m) => sameFileQuality(m, f.quality as ManualImportQuality | null | undefined)) || (f.path !== null && keepMarkInName(mark, f.path)))) return null;
  return f.size === fresh.size ? 'fresh' : f.size === r.oldSize ? 'old' : null;
}
/** Sonarr's ids for the two files after the exchange, or after a scan that has made their records again. */
export async function rememberEpisodeFixFiles(input: Owned & { old?: number; fresh?: number; /** Where the new file lies since it left the Staging Show. */ freshPath?: string }): Promise<void> {
  await inTransaction(input.db, async (tx) => {
    const run = await owned(tx, input);
    const was = run.keepMark;
    if (!was) return;
    const keepMark = { ...was, ...(input.old !== undefined ? { oldId: input.old } : {}), ...(was.fresh && input.fresh !== undefined ? { fresh: { ...was.fresh, id: input.fresh, ...(input.freshPath ? { path: input.freshPath } : {}) } } : {}) };
    if (keepMark.oldId === was.oldId && keepMark.fresh?.id === was.fresh?.id && keepMark.fresh?.path === was.fresh?.path) return;
    const now = input.now ?? new Date();
    await tx.update(episodeFixRuns).set({ keepMark, updatedAt: now }).where(eq(episodeFixRuns.id, run.id));
    await audit(tx, run, 'facts', now, { fileIds: { old: keepMark.oldId ?? null, fresh: keepMark.fresh?.id ?? null }, ...(input.freshPath ? { freshPath: input.freshPath } : {}) });
  });
}
/** Which of its files still have the mark at its end, as far as this app has written down? */
function keptMarks(r: Pick<EpisodeFixRunRow, 'finishedAt' | 'keepMark' | 'state'>): MarkedFile[] {
  if (r.finishedAt === null || r.keepMark === null) return [];
  // An image from before the mark ends a run without a word about it. A completed run has deleted the old file.
  return [...((r.keepMark.kept ?? r.state !== 'completed') ? (['old'] as const) : []), ...(r.keepMark.fresh?.kept === true ? (['fresh'] as const) : [])];
}
const withKept = (mark: EpisodeFixKeepMark, which: MarkedFile, kept: boolean): EpisodeFixKeepMark => (which === 'old' ? { ...mark, kept } : { ...mark, ...(mark.fresh ? { fresh: { ...mark.fresh, kept } } : {}) });
/** Ended runs that left their mark on this file have nothing left there: another run has taken it over, or it is off. */
async function closeKeptMarks(tx: Transaction, run: EpisodeFixRunRow, by: 'taken_over' | 'off', now: Date, file: { id: number | null; path: string | null; size: number | null } = { id: run.keepMark?.oldId ?? run.oldFileId, path: run.oldPath, size: run.oldSize }): Promise<void> {
  const rows = await tx.select().from(episodeFixRuns).where(and(eq(episodeFixRuns.seriesId, run.seriesId), isNotNull(episodeFixRuns.keepMark), isNotNull(episodeFixRuns.finishedAt)));
  for (const r of runsThatKeptTheirMark(rows).filter((x) => x.id !== run.id)) {
    const which = fileOfRun(r, file);
    if (!which || !keptMarks(r).includes(which)) continue;
    await tx.update(episodeFixRuns).set({ keepMark: withKept(r.keepMark!, which, false), updatedAt: now }).where(eq(episodeFixRuns.id, r.id));
    await audit(tx, r, 'mark_closed', now, { by, otherRunId: run.id });
  }
}
/** A call keeps its first result. */
async function settleMarkCall(tx: Transaction, run: EpisodeFixRunRow, callId: string, result: Record<string, unknown>, now: Date): Promise<void> {
  const mark = run.keepMark;
  if (!mark?.calls.some((c) => c.id === callId && c.result === undefined)) return;
  const calls = mark.calls.map((c) => (c.id === callId ? { ...c, result, resultAt: now.toISOString() } : c));
  await tx.update(episodeFixRuns).set({ keepMark: { ...mark, calls }, updatedAt: now }).where(eq(episodeFixRuns.id, run.id));
  await audit(tx, run, 'result', now, { call: callId, result });
}

/**
 * Save a write of the Keep Mark that is about to be sent (decision 14). `set`: what the mark is from now on, saved with it, so the
 * file's own quality is on record before anything is written over it. Setting it goes `forward`; taking it off never waits, and
 * neither does setting it `again` on a file that lost it inside a started exchange.
 */
export async function beginEpisodeFixMarkCall(
  input: Owned & { intent: Record<string, unknown> } & ({ kind: 'mark'; set: Omit<EpisodeFixKeepMark, 'calls'>; again?: boolean } | { kind: 'unmark'; set?: never; again?: never }),
): Promise<string> {
  return inTransaction(input.db, async (tx) => {
    const run = await owned(tx, input);
    if (input.kind === 'mark' && !input.again) await assertGoesForward(tx, run, false);
    await tx.update(episodeFixRuns).set({ leaseUntil: newLease() }).where(eq(episodeFixRuns.id, run.id));
    // From here on this run answers for the mark, also for one that an earlier run left there.
    if (input.kind === 'mark') await closeKeptMarks(tx, run, 'taken_over', input.now ?? new Date());
    return appendMarkCall(tx, run, input.kind, input.intent, input.now ?? new Date(), input.set);
  });
}

/** Save what the read-back of that write found. */
export async function settleEpisodeFixMarkCall(input: Owned & { callId: string; result: Record<string, unknown> }): Promise<void> {
  await inTransaction(input.db, async (tx) => settleMarkCall(tx, await owned(tx, input), input.callId, input.result, input.now ?? new Date()));
}

interface StaffUnmark {
  db?: DbClient;
  runId: string;
  now?: Date;
}
/** An ended run, locked. While one is open on the show, the marks there are the worker's alone. */
async function endedRun(tx: Transaction, runId: string): Promise<EpisodeFixRunRow> {
  const [run] = await tx.select().from(episodeFixRuns).where(eq(episodeFixRuns.id, runId)).for('update');
  if (!run) throw new NotFoundError(`Fix run ${runId} not found`);
  if (run.finishedAt === null) throw new InvalidFixTransitionError(`Fix run ${run.id} is still open`);
  return run;
}
/** Staff take off a mark that an ended run left (`repair-guide.ts fix-unmark`): the same record and audit trail as the run's own calls. */
export async function beginStaffUnmark(input: StaffUnmark & { intent: Record<string, unknown> }): Promise<string> {
  return inTransaction(input.db, async (tx) => {
    const run = await endedRun(tx, input.runId);
    const [open] = await tx.select({ id: episodeFixRuns.id }).from(episodeFixRuns).where(and(eq(episodeFixRuns.seriesId, run.seriesId), isNull(episodeFixRuns.finishedAt))).limit(1);
    if (open) throw new InvalidFixTransitionError(`Fix run ${open.id} of the same show is open`);
    return appendMarkCall(tx, run, 'unmark', { ...input.intent, by: 'staff' }, input.now ?? new Date());
  });
}
export async function settleStaffUnmark(input: StaffUnmark & { callId: string; which: MarkedFile; result: Record<string, unknown> }): Promise<void> {
  await inTransaction(input.db, async (tx) => {
    const run = await endedRun(tx, input.runId);
    const kept = input.result.off !== true;
    await settleMarkCall(tx, run.keepMark ? { ...run, keepMark: withKept(run.keepMark, input.which, kept) } : run, input.callId, input.result, input.now ?? new Date());
    const fresh = run.keepMark?.fresh;
    if (!kept) await closeKeptMarks(tx, run, 'off', input.now ?? new Date(), input.which === 'fresh' && fresh ? { id: null, ...fresh } : undefined);
  });
}
/** What an ended run says about its end. One that an older image ended has said nothing. */
const endingOf = (run: EpisodeFixRunRow): EpisodeFixEnding => run.ending ?? { state: run.state as EpisodeFixFinalState, reason: run.outcomeReason ?? '', tellStaff: true, at: run.finishedAt!.toISOString() };
/**
 * The mark an ended run left is not on these of its files any more, or they are gone: nothing is written to Sonarr, and its record is
 * closed. `gone`: the ones that the show does not have any more. A person still has to look for a marked file that is gone, so the
 * run asks for one until `fix-close`.
 */
export async function closeStaffMark(input: StaffUnmark & { which: readonly MarkedFile[]; gone: readonly MarkedFile[]; found: Record<string, unknown> }): Promise<void> {
  await inTransaction(input.db, async (tx) => {
    const run = await endedRun(tx, input.runId);
    const now = input.now ?? new Date();
    const gone = keptMarks(run).filter((w) => input.which.includes(w) && input.gone.includes(w));
    const { closedAt: _, ...ending } = endingOf(run);
    await tx.update(episodeFixRuns).set({ keepMark: input.which.reduce((m, which) => withKept(m, which, false), run.keepMark!), ...(gone.length > 0 ? { ending: { ...ending, oldFileInDoubt: true } } : {}), updatedAt: now }).where(eq(episodeFixRuns.id, run.id));
    await audit(tx, run, 'mark_closed', now, { by: 'staff', files: input.which, found: input.found, ...(gone.length > 0 ? { gone } : {}) });
    if (input.which.includes('old')) await closeKeptMarks(tx, run, 'off', now);
  });
}
/** Ended runs with a file that still has the mark, as far as this app has written down. `fix-marks` reads what Sonarr has. */
export function runsThatKeptTheirMark(runs: readonly EpisodeFixRunRow[]): EpisodeFixRunRow[] {
  return runs.filter((r) => keptMarks(r).length > 0);
}

/**
 * What an ended run left for a person to look at. The mark is closed by `fix-unmark`, what is on the Staging Show by `staging-clear`, the other
 * two by `fix-close`.
 */
export type EpisodeFixLeftover = 'mark_left' | 'needs_staff' | 'old_file' | 'staging_show';
export function leftForAPerson(r: EpisodeFixRunRow): EpisodeFixLeftover[] {
  if (r.finishedAt === null) return [];
  const looked = r.ending?.closedAt !== undefined;
  return [
    ...(keptMarks(r).length > 0 ? (['mark_left'] as const) : []),
    ...(r.state === 'needs_staff' && !looked ? (['needs_staff'] as const) : []),
    ...(r.ending?.oldFileInDoubt === true && !looked ? (['old_file'] as const) : []),
    ...(r.stagingSeriesId !== null && r.stagingClearedAt === null ? (['staging_show'] as const) : []),
  ];
}
/** The ended runs that left something for a person, the oldest first. */
export async function listEpisodeFixRunsLeftForAPerson(db?: DbClient): Promise<EpisodeFixRunRow[]> {
  const rows = await resolveDb(db)
    .select()
    .from(episodeFixRuns)
    .where(
      and(
        isNotNull(episodeFixRuns.finishedAt),
        or(
          eq(episodeFixRuns.state, 'needs_staff'),
          and(isNotNull(episodeFixRuns.stagingSeriesId), isNull(episodeFixRuns.stagingClearedAt)),
          sql`${episodeFixRuns.ending} ->> 'oldFileInDoubt' = 'true'`,
          // Nearly every run has marked a file, so the ones whose marks are off stay in the database. `kept` absent: see keptMarks.
          and(isNotNull(episodeFixRuns.keepMark), sql`(${episodeFixRuns.keepMark} ->> 'kept' = 'true' OR (${episodeFixRuns.keepMark} ->> 'kept' IS NULL AND ${episodeFixRuns.state} <> 'completed') OR ${episodeFixRuns.keepMark} -> 'fresh' ->> 'kept' = 'true')`),
        ),
      ),
    )
    .orderBy(asc(episodeFixRuns.finishedAt));
  return rows.filter((r) => leftForAPerson(r).length > 0);
}
/**
 * Staff have looked at what an ended run left (`repair-guide.ts fix-close`), so nothing asks for a person about it any more. It is not
 * for a mark: that has to come off first, and `fix-unmark` closes it. Without `apply` it only says what it would close.
 */
export async function closeEpisodeFixRun(input: StaffUnmark & { apply: boolean }): Promise<{ closes: EpisodeFixLeftover[] }> {
  return inTransaction(input.db, async (tx) => {
    const run = await endedRun(tx, input.runId);
    const left = leftForAPerson(run);
    if (left.includes('mark_left')) throw new InvalidFixTransitionError(`Fix run ${run.id} left a file marked. Take the mark off first: fix-unmark --run ${run.id} --apply`);
    if (left.includes('staging_show')) throw new InvalidFixTransitionError(`Fix run ${run.id} left ${run.safeCopy?.file ? 'the safe copy of the old file' : 'something'} on the staging show, or nobody could look there. First see to the episode, then: staging-clear --apply`);
    if (left.length === 0 || !input.apply) return { closes: left };
    const now = input.now ?? new Date();
    await tx.update(episodeFixRuns).set({ ending: { ...endingOf(run), closedAt: now.toISOString() }, updatedAt: now }).where(eq(episodeFixRuns.id, run.id));
    await audit(tx, run, 'closed_by_staff', now, { closed: left });
    return { closes: left };
  });
}

/**
 * Staff clear what an ended run left on the Staging Show (`repair-guide.ts staging-clear`). Each delete is on record before it is sent, and
 * the show is free for the next run once it was read empty.
 */
export async function recordStagingClear(input: StaffUnmark & ({ step: 'delete'; file: { id: number; path: string; size: number }; givenUp?: true } | { step: 'cleared'; episodeHas: { path: string; size: number | null } | null })): Promise<void> {
  await inTransaction(input.db, async (tx) => {
    const run = await endedRun(tx, input.runId);
    if (run.stagingSeriesId === null || run.stagingClearedAt !== null) throw new InvalidFixTransitionError(`Fix run ${run.id} has nothing on the staging show`);
    const now = input.now ?? new Date();
    if (input.step === 'delete') return audit(tx, run, 'staging_delete', now, { by: 'staff', file: input.file, ...(input.givenUp ? { givenUp: true } : {}) });
    await tx.update(episodeFixRuns).set({ stagingClearedAt: now, updatedAt: now }).where(eq(episodeFixRuns.id, run.id));
    await audit(tx, run, 'staging_cleared', now, { by: 'staff', episodeHas: input.episodeHas });
  });
}

/** The Staging Shows that runs about this show have used: their downloads are in those shows' history. */
export async function stagingShowsOfRuns(db: DbClient | undefined, seriesId: number): Promise<number[]> {
  const rows = await resolveDb(db).selectDistinct({ id: episodeFixRuns.stagingSeriesId }).from(episodeFixRuns).where(and(eq(episodeFixRuns.seriesId, seriesId), isNotNull(episodeFixRuns.stagingSeriesId)));
  return rows.map((r) => r.id!);
}

/** Every run that has marked a file, the newest first. */
export async function listMarkedEpisodeFixRuns(db?: DbClient): Promise<EpisodeFixRunRow[]> {
  return resolveDb(db).select().from(episodeFixRuns).where(isNotNull(episodeFixRuns.keepMark)).orderBy(desc(episodeFixRuns.createdAt));
}

/**
 * The quality this file had before a run marked it, from the newest run that did. For a mark that was left behind: an older image
 * ends a run without taking it off, and a run can end while it has to stay.
 */
export async function qualityBeforeMark(input: { db?: DbClient; seriesId: number; file: { id: number; path: string; size: number; quality?: unknown } }): Promise<{ runId: string; original: Record<string, unknown> } | null> {
  const rows = await resolveDb(input.db)
    .select()
    .from(episodeFixRuns)
    .where(and(eq(episodeFixRuns.seriesId, input.seriesId), isNotNull(episodeFixRuns.keepMark)))
    .orderBy(desc(episodeFixRuns.createdAt));
  for (const r of rows) {
    const which = fileOfRun(r, input.file);
    if (which) return { runId: r.id, original: ownQualityOf(r, which) };
  }
  return null;
}

export interface SameFile {
  fileId: number;
  path: string;
  /** The episodes Sonarr has it on now. */
  episodeIds: readonly number[];
}
/**
 * What every run about this file or these episodes sent for (`also`: what the file is and where it is now, when that differs), the
 * older ones and the newer ones. A copy that another one left behind is imported over the file just like one of this run.
 */
export async function attemptsOnSameFile(input: { db?: DbClient; run: EpisodeFixRunRow; also?: SameFile }): Promise<EpisodeFixAttemptRow[]> {
  const { run, also } = input;
  const db = resolveDb(input.db);
  const runs = await db.select().from(episodeFixRuns).where(eq(episodeFixRuns.seriesId, run.seriesId));
  const now = (r: EpisodeFixRunRow) => also !== undefined && (r.oldFileId === also.fileId || r.oldPath === also.path || r.episodeIds.some((id) => also.episodeIds.includes(id)));
  const about = runs.filter((r) => r.id === run.id || r.episodeIds.some((id) => run.episodeIds.includes(id)) || (run.oldFileId !== null && r.oldFileId === run.oldFileId) || (run.oldPath !== null && r.oldPath === run.oldPath) || now(r));
  return db.select().from(episodeFixAttempts).where(inArray(episodeFixAttempts.runId, about.map((r) => r.id)));
}

/** This release is done with; the run chooses again. Only the final `used` leaves the run where it is (see finish). */
export async function closeEpisodeFixAttempt(input: Owned & { outcome: Exclude<EpisodeFixAttemptOutcome, 'used'>; reason: string }): Promise<void> {
  const now = input.now ?? new Date();
  await inTransaction(input.db, async (tx) => {
    const run = await owned(tx, input);
    if (!isOpenState(run.state) || !NEXT[run.state].includes('choosing')) {
      throw new InvalidFixTransitionError(`Fix run ${run.id} cannot go '${run.state}' → 'choosing'`);
    }
    const attempt = await currentAttempt(tx, run.id);
    await tx
      .update(episodeFixAttempts)
      .set({ outcome: input.outcome, outcomeReason: input.reason, updatedAt: now })
      .where(eq(episodeFixAttempts.id, attempt.id));
    await tx.update(episodeFixRuns).set({ state: 'choosing', stateAt: now, updatedAt: now }).where(eq(episodeFixRuns.id, run.id));
    await audit(tx, run, 'state', now, { from: run.state, to: 'choosing', attemptNo: attempt.attemptNo, outcome: input.outcome, reason: input.reason });
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Ending
// ---------------------------------------------------------------------------------------------------------------------

/** Decide how the run ends. The first decision stands; the run ends once nothing of its own is left in Sonarr. */
export async function setEpisodeFixEnding(input: Owned & { ending: Omit<EpisodeFixEnding, 'at'> }): Promise<EpisodeFixEnding> {
  const now = input.now ?? new Date();
  return inTransaction(input.db, async (tx) => {
    const run = await owned(tx, input);
    if (run.ending) return run.ending;
    const ending: EpisodeFixEnding = { ...input.ending, at: now.toISOString() };
    await tx.update(episodeFixRuns).set({ ending, updatedAt: now }).where(eq(episodeFixRuns.id, run.id));
    await audit(tx, run, 'ending', now, { from: run.state, to: ending.state, reason: ending.reason });
    return ending;
  });
}

/** Decision 16: the safe copy stays when the run ends, and why. The first reason stands. */
export async function keepSafeCopyAtEnd(input: Owned & { why: string }): Promise<void> {
  const now = input.now ?? new Date();
  await inTransaction(input.db, async (tx) => {
    const run = await owned(tx, input);
    if (!run.ending || run.stagingSeriesId === null) throw new InvalidFixTransitionError(`Fix run ${run.id} is not at its end, or has no safe copy`);
    if (run.ending.keepsSafeCopy) return;
    await tx.update(episodeFixRuns).set({ ending: { ...run.ending, keepsSafeCopy: input.why }, updatedAt: now }).where(eq(episodeFixRuns.id, run.id));
    await audit(tx, run, 'facts', now, { keepsSafeCopy: input.why });
  });
}

const FIX_STATUS: Record<EpisodeFixFinalState, FixStatus> = {
  completed: 'completed',
  not_fixed: 'failed',
  superseded: 'failed',
  needs_staff: 'failed',
  stopped: 'closed_manually',
};

/** What staff should read about a run. */
export interface EpisodeFixReport {
  title: string;
  /** For admins, with every name and path. It stays on the run and is shown on /admin/fixes. */
  body: string;
  /** For the Helpdesk, which other members read too: what happened and what staff can do, and nothing of the above (episode-fix-ticket.ts). */
  ticket: string;
  season: number;
  episode: number;
}

/**
 * The episode's open ticket gets a reply; else a new one is filed, both in the name of the person who pressed Fix. A run
 * staff started from the tool has no such person and files no ticket, because a ticket is never written under an account
 * whose owner did not ask for it: staff read the report on the run instead.
 */
async function fileTicket(tx: Transaction, run: EpisodeFixRunRow, fix: typeof fixRequests.$inferSelect, report: EpisodeFixReport, now: Date, adminEmail?: string): Promise<string | null> {
  const authorId = fix.requesterId;
  if (authorId === null) return null;
  const [open] = await tx
    .select({ id: tickets.id })
    .from(tickets)
    .where(
      and(
        eq(tickets.mediaItemId, run.mediaItemId),
        eq(tickets.targetKind, 'episode'),
        inArray(tickets.targetChildId, run.episodeIds),
        inArray(tickets.status, ['open', 'in_progress']),
      ),
    )
    .orderBy(asc(tickets.createdAt))
    .limit(1);
  if (open) {
    await addTicketReply({ db: tx, ticketId: open.id, authorId, body: report.ticket, now });
    return open.id;
  }
  const ticket = await createTicket({
    db: tx,
    authorId,
    title: report.title,
    body: report.ticket,
    category: 'other',
    mediaItemId: run.mediaItemId,
    target: { kind: 'episode', childId: fix.targetArrChildId ?? run.leadEpisodeId, season: report.season, episode: report.episode, label: fix.targetLabel ?? '' },
    now,
    adminEmail,
  });
  return ticket.id;
}

/** Tell staff once about a run that is past its end and still open. The run goes on as before. */
export async function tellStaffOfOpenEpisodeFixRun(input: Owned & { report: EpisodeFixReport; adminEmail?: string }): Promise<void> {
  const now = input.now ?? new Date();
  await inTransaction(input.db, async (tx) => {
    const run = await owned(tx, input);
    if (run.report !== null) return;
    const [fix] = await tx.select().from(fixRequests).where(eq(fixRequests.id, run.fixRequestId)).for('update');
    if (!fix) throw new NotFoundError(`Fix request ${run.fixRequestId} not found`);
    const ticketId = await fileTicket(tx, run, fix, input.report, now, input.adminEmail);
    await tx.update(episodeFixRuns).set({ report: input.report.body, ticketId, updatedAt: now }).where(eq(episodeFixRuns.id, run.id));
    await audit(tx, run, 'told_staff', now, { state: run.state, ticketId });
  });
}

/**
 * End the run: its report, its ticket, its attempt and its Fix Request in one transaction, so "we've told the staff" is
 * never shown without a ticket (see fileTicket). A Fix Request someone closed meanwhile keeps the state they gave it.
 */
export async function finishEpisodeFixRun(
  input: Owned & {
    state: EpisodeFixFinalState;
    reason: string;
    /** What staff should read about this run, when they should read about it. */
    report: EpisodeFixReport | null;
    /** Which of its two files keep the Keep Mark (decision 14). */
    markKept?: { old: boolean; fresh: boolean };
    /** The run had begun to act and does not know where the old file is. */
    oldFileInDoubt?: boolean;
    /** Did the episode have a file when a run without a new copy ended? Undefined: nobody could look. */
    hasFile?: boolean;
    /** Decision 16: the Staging Show was read empty right before this, so the next run may use it. */
    stagingCleared?: boolean;
    /** Another download of the episode was there, or nobody could look, and nothing keeps it off that file. */
    otherWaits?: boolean;
    adminEmail?: string;
  },
): Promise<{ ticketId: string | null }> {
  const now = input.now ?? new Date();
  return inTransaction(input.db, async (tx) => {
    const run = await owned(tx, input);
    if (input.state === 'completed' && run.state !== 'cleaning') {
      throw new InvalidFixTransitionError(`Fix run ${run.id} cannot go '${run.state}' → 'completed'`);
    }
    const [fix] = await tx.select().from(fixRequests).where(eq(fixRequests.id, run.fixRequestId)).for('update');
    if (!fix) throw new NotFoundError(`Fix request ${run.fixRequestId} not found`);

    const ticketId = input.report ? await fileTicket(tx, run, fix, input.report, now, input.adminEmail) : null;
    const ending: EpisodeFixEnding = {
      ...(run.ending ?? { state: input.state, reason: input.reason, tellStaff: input.report !== null, at: now.toISOString() }),
      ...(input.oldFileInDoubt ? { oldFileInDoubt: true as const } : {}),
      ...(input.hasFile === undefined ? {} : { hasFile: input.hasFile, ...(input.otherWaits ? { otherWaits: true as const } : {}) }),
    };

    await tx
      .update(episodeFixAttempts)
      .set({ outcome: input.state === 'completed' ? 'used' : 'abandoned', outcomeReason: input.reason, updatedAt: now })
      .where(and(eq(episodeFixAttempts.runId, run.id), isNull(episodeFixAttempts.outcome)));
    await tx
      .update(episodeFixRuns)
      .set({ ...(run.keepMark ? { keepMark: withKept(withKept(run.keepMark, 'old', input.markKept?.old === true), 'fresh', input.markKept?.fresh === true) } : {}), ...(input.oldFileInDoubt || input.hasFile !== undefined ? { ending } : {}), state: input.state, stateAt: now, updatedAt: now, finishedAt: now, outcomeReason: input.reason, report: input.report?.body ?? null, ticketId, leaseOwner: null, leaseKnows: null, leaseUntil: null, ...(run.stagingSeriesId !== null && input.stagingCleared ? { stagingClearedAt: now } : {}) })
      .where(eq(episodeFixRuns.id, run.id));
    await audit(tx, run, 'ended', now, { from: run.state, to: input.state, reason: input.reason, ticketId, ...(input.oldFileInDoubt ? { oldFileInDoubt: true } : {}), ...(run.stagingSeriesId !== null ? { stagingCleared: input.stagingCleared === true } : {}) });
    if ((OPEN_FIX_STATUSES as readonly string[]).includes(fix.status)) {
      await tx.update(fixRequests).set({ status: FIX_STATUS[input.state], updatedAt: now }).where(eq(fixRequests.id, fix.id));
      if (input.state !== 'stopped') {
        await tx.insert(ledgerEvents).values({
          mediaItemId: run.mediaItemId,
          eventType: input.state === 'completed' ? 'fix_completed' : 'fix_failed',
          source: 'app',
          occurredAt: now,
          // Every member reads the Ledger, so the run's id is not in it.
          payload: { fixRequestId: fix.id, outcome: input.state },
        });
      }
    }
    return { ticketId };
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// What earlier runs did
// ---------------------------------------------------------------------------------------------------------------------

type Tried = Pick<EpisodeFixAttemptRow, 'calls' | 'grabbed' | 'checks' | 'outcome'>;
const grabSays = (a: Pick<Tried, 'calls'>, says: (result: Record<string, unknown>) => boolean) => a.calls.some((c) => c.kind === 'grab' && c.result !== undefined && says(c.result));
/** Sonarr no longer had the release from its search. Nobody was asked for it. */
export const fixReleaseForgotten = (a: Tried) => !a.grabbed && grabSays(a, (r) => r.forgotten === true);
/**
 * Sonarr answered a grab with a 5xx. Something may have been sent all the same, so it is looked for, and this is kept beside
 * it. Not the text: Sonarr quotes the address of its download client in it, key included.
 */
export interface FixGrabError {
  status: number;
  /** Sonarr said that its download client was at fault, not the indexer. */
  client: boolean;
}
export const fixGrabError = (a: Pick<Tried, 'checks'>) => (a.checks.grabError as FixGrabError | undefined) ?? null;
/**
 * Sonarr answered the grab with an error (4xx or 5xx) that does not name the download client, and neither its queue and
 * history nor the client showed a download.
 */
export const fixReleaseRefused = (a: Tried) =>
  !a.grabbed && a.outcome === 'failed' && !fixReleaseForgotten(a) && (grabSays(a, (r) => r.ok === false && typeof r.error === 'string') || fixGrabError(a)?.client === false);
/**
 * The worker died with the grab: it wrote down that it would send it, and nothing after that. Then nothing showed a download, so
 * nobody knows of anything against the release. Not so when the worker was there and Sonarr gave it no answer (`noAnswer`).
 */
export const fixGrabUnseen = (a: Tried) => !a.grabbed && a.outcome === 'failed' && fixGrabError(a) === null && a.checks.noAnswer !== true && grabSays(a, (r) => r.found === false);
/** So often one run asks for the same release when its worker dies with the grab. Each time costs 10 minutes of looking. */
export const FIX_UNSEEN_GRABS = 2;
/** Its download was taken out only because Sonarr did not answer. Nothing is known against it, and nobody has it in full. */
const unanswered = (a: Tried) => grabSays(a, (r) => r.unanswered === true);
/** Does it count as a copy that was downloaded? Not when the client refused it as a duplicate. */
export const fixCopyTried = (a: Tried) => a.grabbed && !unanswered(a) && a.checks.duplicate !== true;

/**
 * The Copy Check found it far too long, and nothing says that it holds something else: a right copy can also be as long as the last one, or
 * have a picture that many screens cannot show. Not one that names another episode, nor one that is a file we have, such as the current one.
 */
const fixCopyTooLong = (a: { checks: Record<string, unknown> }) => {
  const failed = new Set(((a.checks as { failed?: Array<{ check: string }> }).failed ?? []).map((f) => f.check));
  return failed.has('length') && !failed.has('name') && !failed.has('same_file');
};

/**
 * Every release tried for these episodes in the last 30 days, by any run, the asking one (`runId`) included. Not one that may
 * be tried again: its download was taken out only because Sonarr did not answer, or Sonarr had forgotten it. One that was
 * refused stays out for the run that asked for it, and no longer: the next press may find the indexer working. One whose grab died
 * with the worker stays out for that run from the second time on.
 * `tooLong`: the copies that were far too long, without those that hold something else by their name, or are a file we have.
 */
export async function recentEpisodeFixAttempts(input: { db?: DbClient; seriesId: number; episodeIds: readonly number[]; runId?: string; now?: Date }): Promise<{ titles: string[]; guids: string[]; downloads: number; tooLong: number }> {
  const since = new Date((input.now ?? new Date()).getTime() - EPISODE_FIX_BOUND_WINDOW_MS);
  const found = await resolveDb(input.db)
    .select({
      runId: episodeFixAttempts.runId,
      title: episodeFixAttempts.releaseTitle,
      guid: episodeFixAttempts.guid,
      grabbed: episodeFixAttempts.grabbed,
      calls: episodeFixAttempts.calls,
      checks: episodeFixAttempts.checks,
      outcome: episodeFixAttempts.outcome,
    })
    .from(episodeFixAttempts)
    .innerJoin(episodeFixRuns, eq(episodeFixRuns.id, episodeFixAttempts.runId))
    .where(
      and(
        eq(episodeFixRuns.seriesId, input.seriesId),
        arrayOverlaps(episodeFixRuns.episodeIds, [...input.episodeIds]),
        gte(episodeFixAttempts.createdAt, since),
      ),
    );
  const mine = (r: (typeof found)[number]) => r.runId === input.runId;
  const unseen = found.filter((r) => mine(r) && fixGrabUnseen(r));
  const maySendAgain = (r: (typeof found)[number]) => fixGrabUnseen(r) && (!mine(r) || unseen.filter((u) => u.title === r.title).length < FIX_UNSEEN_GRABS);
  const rows = found.filter((r) => !unanswered(r) && !fixReleaseForgotten(r) && !maySendAgain(r) && (mine(r) || !fixReleaseRefused(r)));
  // A stuck download that was cleared out of the way counts as tried too.
  const cleared = found.flatMap((r) => r.calls.filter((c) => c.kind === 'clear_queue' && typeof c.intent.title === 'string').map((c) => c.intent.title as string));
  return { titles: [...rows.map((r) => r.title), ...cleared], guids: rows.map((r) => r.guid), downloads: rows.filter(fixCopyTried).length, tooLong: rows.filter(fixCopyTooLong).length };
}
