// ADR-109 C-05 / DESIGN-055 D-01, D-07 (PLAN-077 P2) — the queue-aware Force Search step of the Repair Guide, its pure
// rules: when Force Search reads the queue first, and the words for each thing it can find there (the plan's state, the
// Import Check's reason code, the download's progress) and for what happened after the press. The component
// (app/(app)/library/[id]/force-search-dialog.tsx) renders them; lib/__tests__/force-search-guide.test.ts proves them.
// Copy follows the owner's rules: plain and friendly, no em-dashes, no names, no time-grounding.
import { MEDIA_ACTIONS } from '@hnet/ui';
import type { RouterOutputs } from './trpc-client';
import { formatBytes, type ActionTarget } from './media';
import { andList } from './repair-guide';

/** What `fix.searchPlan` returns (DESIGN-055 D-07). */
export type SearchPlan = RouterOutputs['fix']['searchPlan'];
export type SearchPlanState = SearchPlan['state'];
export type SearchPlanCheck = NonNullable<SearchPlan['check']>;
export type SearchPlanDownload = NonNullable<SearchPlan['download']>;
/** The Import Check's reason codes (`ImportCheckReason` in @hnet/domain import-check.ts). */
export type ImportCheckReasonCode = SearchPlanCheck['reason'];
export type ForceSearchOutcome = RouterOutputs['fix']['forceSearch']['outcome'];

export type GuideArrKind = 'sonarr' | 'radarr';

/** The *arr that read the queue, by name (people see these names in the apps' own pages). */
const ARR_NAME: Record<GuideArrKind, string> = { sonarr: 'Sonarr', radarr: 'Radarr' };
export const arrName = (kind: GuideArrKind): string => ARR_NAME[kind];

/**
 * Whether a Force Search press reads the queue first: the `import_check` remedy is on and the target is one episode
 * (Sonarr) or the movie (Radarr). The client mirror of the domain's `queueAwareEligible`; anything else keeps today's
 * search-only dialog.
 */
export function readsQueueFirst(input: {
  arrKind: string;
  target: ActionTarget | null;
  importCheckOn: boolean;
}): boolean {
  if (!input.importCheckOn) return false;
  const t = input.target;
  if (input.arrKind === 'sonarr') return t !== null && t.scope === 'episode' && t.childId !== undefined;
  if (input.arrKind === 'radarr') return t === null || t.scope === 'item';
  return false;
}

// ---------------------------------------------------------------------------
// The download in the queue
// ---------------------------------------------------------------------------

/** The download's state in a few plain words, from the client status and the *arr's tracked state. */
export function downloadStatusText(d: Pick<SearchPlanDownload, 'status' | 'trackedState'>): string {
  const tracked = (d.trackedState ?? '').toLowerCase();
  const status = (d.status ?? '').toLowerCase();
  if (tracked === 'importing' || tracked === 'importpending') return 'Downloaded and being added to the library';
  if (status === 'delay') return 'Waiting a little while in case a better release turns up';
  if (status === 'queued') return 'Waiting its turn in the download queue';
  if (status === 'paused') return 'Paused in the download client';
  if (status === 'warning') return 'Stopped, or not getting any data';
  if (status === 'downloading' || tracked === 'downloading') return 'Downloading';
  if (status === 'completed') return 'Downloaded';
  return 'In the download queue';
}

/**
 * The *arr's `timeleft` (a .NET TimeSpan, `hh:mm:ss` or `d.hh:mm:ss`) as rough words: "about 12 minutes left".
 * Null when there is nothing to say.
 */
export function timeLeftText(timeLeft: string | null | undefined): string | null {
  if (!timeLeft) return null;
  const m = /^(?:(\d+)\.)?(\d{1,2}):(\d{2}):(\d{2})/.exec(timeLeft.trim());
  if (!m) return null;
  const seconds = Number(m[1] ?? 0) * 86_400 + Number(m[2]) * 3_600 + Number(m[3]) * 60 + Number(m[4]);
  if (seconds <= 0) return null;
  const about = (n: number, one: string, many: string) => `about ${n} ${n === 1 ? one : many} left`;
  if (seconds >= 86_400) return about(Math.round(seconds / 86_400), 'day', 'days');
  if (seconds >= 3_600) return about(Math.round(seconds / 3_600), 'hour', 'hours');
  if (seconds >= 60) return about(Math.round(seconds / 60), 'minute', 'minutes');
  return 'less than a minute left';
}

/** 0..1 as a whole percent, or null when the size is unknown. */
export function progressPercent(progress: number | null | undefined): number | null {
  if (progress === null || progress === undefined || !Number.isFinite(progress)) return null;
  return Math.max(0, Math.min(100, Math.round(progress * 100)));
}

/** The readout under the progress bar: "45% · about 12 minutes left". */
export function progressDetail(d: Pick<SearchPlanDownload, 'progress' | 'timeLeft'>): string {
  const pct = progressPercent(d.progress);
  return [pct !== null ? `${pct}%` : null, timeLeftText(d.timeLeft)].filter((p): p is string => p !== null).join(' · ');
}

// ---------------------------------------------------------------------------
// What it found: the Import Check's evidence
// ---------------------------------------------------------------------------

/** One fact about the finished download, each with where it came from (D-01 preview contract). */
export interface EvidenceFact {
  label: string;
  value: string;
}

/** The file the Import Check judged: name, size, quality, audio languages, release group (what is known). */
export function fileFacts(file: SearchPlanCheck['file']): EvidenceFact[] {
  if (!file) return [];
  const facts: EvidenceFact[] = [{ label: 'File', value: file.fileName }];
  if (file.sizeBytes !== null && file.sizeBytes > 0) facts.push({ label: 'Size', value: formatBytes(file.sizeBytes) });
  if (file.qualityName) facts.push({ label: 'Quality', value: file.qualityName });
  if (file.languages.length > 0) facts.push({ label: 'Audio', value: file.languages.join(', ') });
  if (file.releaseGroup) facts.push({ label: 'Release group', value: file.releaseGroup });
  return facts;
}

/** A message that is only a file or archive name (Sonarr titles each status message with the file it is about). */
const FILE_NAME_ONLY = /\.(?:mkv|mp4|m4v|avi|wmv|ts|mov|rar|zip|7z|nzb)$/i;

/**
 * The *arr's own words about the download (its status and error messages), without the lines that only name the file
 * or the download, which the evidence already shows.
 */
export function arrMessages(
  download: StoppedDownload | null,
  check: Pick<SearchPlanCheck, 'file'> | null,
): string[] {
  const skip = new Set([download?.title, check?.file?.fileName].filter((x): x is string => !!x));
  return (download?.messages ?? []).filter((m) => !skip.has(m) && !FILE_NAME_ONLY.test(m.trim()));
}

/** What the file's own name says about the title (Title Evidence, ADR-110): only the two verdicts an import rides on. */
export function titleEvidenceText(check: Pick<SearchPlanCheck, 'title'>, kind: GuideArrKind): string | null {
  const noun = kind === 'radarr' ? 'movie' : 'episode';
  switch (check.title?.verdict) {
    case 'agrees':
      return `The file name matches the ${noun} title`;
    case 'silent':
      return `The file name carries no ${noun} title`;
    default:
      return null;
  }
}

/**
 * The episodes a file lands on, by label: the target first, then the others the file holds (a multi-episode file).
 * `labelOf` looks an episode id up (the title's episode list); an unknown one reads "another episode".
 */
export function importTargetLabels(
  targetIds: readonly number[],
  target: { id: number | null; label: string },
  labelOf: (id: number) => string | null,
): string[] {
  if (targetIds.length <= 1) return [target.label];
  const ordered =
    target.id !== null && targetIds.includes(target.id)
      ? [target.id, ...targetIds.filter((id) => id !== target.id)]
      : [...targetIds];
  return ordered.map((id) =>
    id === target.id ? target.label : (labelOf(id) ?? 'another episode'),
  );
}

/** "A, B and C". */
export function joinLabels(labels: readonly string[]): string {
  if (labels.length <= 1) return labels[0] ?? '';
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

// ---------------------------------------------------------------------------
// The step's question, per state
// ---------------------------------------------------------------------------

/** OP1559 — a repair of the target is still open and nothing for it is in the queue: no download is stuck. */
export function openWithNothingQueued(plan: {
  state: SearchPlanState;
  activeRequest?: boolean;
  download?: SearchPlanDownload | null;
}): boolean {
  return plan.state === 'staff' && plan.activeRequest === true && plan.download === null;
}

/** The heading of the step for a plan. */
export function stepHeading(
  plan: Pick<SearchPlan, 'state' | 'removeWhy'> & {
    needsTargetCheck?: boolean;
    activeRequest?: boolean;
    download?: SearchPlanDownload | null;
  },
  targetLabel: string,
  ontoSuggested: string | null,
): string {
  switch (plan.state) {
    case 'search':
      return `Nothing for ${targetLabel} is in the download queue.`;
    case 'on_its_way':
      return plan.activeRequest ? 'A repair is already running' : 'Already on its way';
    case 'stopped':
      return 'A copy was found, but its download has stopped';
    case 'import':
      return plan.needsTargetCheck
        ? `Check this download for ${targetLabel}`
        : `A finished download for ${targetLabel} is waiting to be added`;
    case 'import_onto':
      return ontoSuggested !== null
        ? `This download's name says it is ${ontoSuggested}`
        : `This download's name does not match ${targetLabel}`;
    case 'remove_and_search':
      return plan.removeWhy === 'defect'
        ? `The download for ${targetLabel} is broken.`
        : `The last download for ${targetLabel} failed.`;
    case 'has_file':
      return `${targetLabel} has its file now`;
    case 'staff':
      if (openWithNothingQueued(plan)) return 'A repair is still open';
      return plan.activeRequest
        ? 'This repair needs staff'
        : `A download for ${targetLabel} needs staff`;
  }
}

/** A release defect, in plain words, from the *arr's own rejection text (`check.detail`). */
export function defectText(detail: string | null | undefined, kind: GuideArrKind): string | null {
  if (!detail) return null;
  const whole = kind === 'radarr' ? 'the movie' : 'the episode';
  if (/^sample\.?$/i.test(detail.trim())) return `It is only a short sample, not ${whole}.`;
  if (/unable to parse/i.test(detail)) return `${arrName(kind)} cannot read its file name.`;
  if (/password/i.test(detail)) return 'It is locked with a password.';
  if (/executable/i.test(detail)) return 'It holds a program file, not a video.';
  return `${arrName(kind)} says: “${detail}”`;
}

/** Why a stuck download needs staff, one plain sentence (or two) per Import Check reason. */
export function staffText(input: {
  check: Pick<SearchPlanCheck, 'reason' | 'detail' | 'title'> | null;
  targetLabel: string;
  kind: GuideArrKind;
  activeRequest?: boolean;
  /** The open repair is another episode's, and this download holds that one too (OP1572). */
  otherRepair?: boolean;
  /** False when an open repair has nothing in the queue. */
  hasDownload?: boolean;
}): string {
  const { check, targetLabel, kind } = input;
  const app = arrName(kind);
  const what = kind === 'radarr' ? 'movie' : 'episode';
  if (input.activeRequest && input.hasDownload === false)
    return `An earlier repair of ${targetLabel} is still being checked. No download for it is in the queue.`;
  if (input.activeRequest)
    return `A repair is already open for ${targetLabel}. Staff can check its progress and the download.`;
  if (input.otherRepair) return 'This download also holds an episode that is being repaired, so staff need to look at it.';
  if (!check)
    return `A download for ${targetLabel} is stuck in the queue, and it cannot be added on its own.`;
  const mismatch = `This download's name does not match ${targetLabel}, so it will not be added automatically.`;
  switch (check.reason) {
    case 'archive':
      return 'This download has to be unpacked before it can be added, and that needs staff for now.';
    case 'title_ambiguous':
    case 'title_disagrees':
    case 'mapping_conflict':
      return mismatch;
    case 'year_conflict': {
      const year = check.title?.conflictingYear ?? null;
      return year !== null ? `${mismatch} It names a ${kind === 'radarr' ? 'movie' : 'show'} from ${year}.` : mismatch;
    }
    case 'no_files':
      return 'This download has no video file to add.';
    case 'only_sample':
      return `This download holds only a short sample, not the whole ${what}.`;
    case 'have_better':
      return `The library already has this at the same or better quality, so ${app} will not add this download.`;
    case 'temporary':
      return `${app} cannot add this download yet because something about it is still in progress. Try again in a little while.`;
    case 'rejected':
      return check.detail ? `${app} turned this download down: “${check.detail}”` : `${app} turned this download down.`;
    case 'other_series':
      return kind === 'radarr' ? 'This download is for a different movie.' : 'This download is for a different show.';
    case 'no_file_for_target':
      return `None of the files in this download is for ${targetLabel}.`;
    case 'several_files':
      return `This download holds more than one file for ${targetLabel}, so someone has to pick the right one.`;
    case 'missing_quality':
      return `${app} could not tell this download's quality or language, so it cannot add it on its own.`;
    case 'no_mapping':
      return `${app} could not tell which ${what} this download is.`;
    case 'uncovered_targets':
      return 'This download was grabbed for more episodes than it has files for.';
    case 'defect':
      return defectText(check.detail, kind) ?? 'This download is broken.';
    case 'ok':
      return `A download for ${targetLabel} is stuck in the queue, and it cannot be added on its own.`;
  }
}

// ---------------------------------------------------------------------------
// The confirm, the "gone afterwards" line and the outcome
// ---------------------------------------------------------------------------

/** The confirm button names the action (D-01). `import` is the registry's "Import it" (MEDIA_ACTIONS.importDownload). */
export function confirmText(state: SearchPlanState, ontoLabel: string | null): string | null {
  switch (state) {
    case 'search':
      return 'Force search';
    case 'import':
      return MEDIA_ACTIONS.importDownload.label;
    case 'import_onto':
      return ontoLabel !== null ? `Import onto ${ontoLabel}` : null;
    case 'remove_and_search':
      return 'Remove it and search again';
    default:
      return null;
  }
}

/**
 * DESIGN-055 D-01 preview contract — the "gone afterwards" line for a file an import replaces: the *arr imports the
 * upgrade over the file on disk and deletes the old one, so the person ticks it before "Import it" works.
 */
export function replacedGoneLine(r: Pick<SearchPlan['replaces'][number], 'label' | 'qualityName' | 'sizeBytes'>): string {
  const about = [r.qualityName, r.sizeBytes !== null && r.sizeBytes > 0 ? formatBytes(r.sizeBytes) : null].filter(
    (x): x is string => x !== null && x !== '',
  );
  return `The current file of ${r.label}${about.length > 0 ? ` (${about.join(', ')})` : ''}, which this download replaces`;
}

/** The one line a removal makes gone for good. It must be ticked first and is never pre-ticked (D-01). */
export function removalGoneLine(download: Pick<SearchPlanDownload, 'title'> | null): string {
  return `Remove ${download?.title ?? 'this download'} and block that release so it is not downloaded again`;
}

/** The final line after the write, in plain words (D-07); it is also the Seerr resolve note later (D-10). */
export function outcomeText(input: {
  outcome: ForceSearchOutcome;
  removeWhy: 'failed' | 'defect' | null;
  targetLabel: string;
}): string {
  switch (input.outcome) {
    case 'imported':
      return 'Found a finished download and imported it.';
    case 'importing':
      return `Found a finished download and started the import. ${input.targetLabel} shows up here when it finishes.`;
    case 'removed_and_searched':
      return input.removeWhy === 'defect'
        ? 'Removed a bad download and searched again.'
        : 'Removed a failed download and searched again.';
    case 'on_its_way':
      return 'Already on its way.';
    case 'stopped':
      return 'A copy was found, but its download has stopped.';
    case 'searched':
      // OP1559: it stays on screen once the result is known, so it says only what the press did.
      return `Force Search asked for ${input.targetLabel}. The status below shows what it finds.`;
  }
}

/** Whether an outcome started a search the live progress view can follow (ADR-028). */
export function outcomeSearched(outcome: ForceSearchOutcome): boolean {
  return outcome === 'searched' || outcome === 'removed_and_searched';
}

// ---------------------------------------------------------------------------
// The staff path: a prefilled Helpdesk ticket
// ---------------------------------------------------------------------------

/** What a ticket needs to know of a stopped download. */
export type StoppedDownload = Pick<SearchPlanDownload, 'title'> & Partial<Pick<SearchPlanDownload, 'messages'>>;

/** DESIGN-055 D-07 (OP1559) — the ticket for a copy whose download is paused or stalled. */
export function stoppedTicketText(input: {
  targetLabel: string;
  download: StoppedDownload | null;
}): { subject: string; note: string } {
  const { targetLabel, download } = input;
  const lines = [
    `A copy of ${targetLabel} was found, but its download has stopped. Please get it going again, or remove it so another copy can be found.`,
  ];
  if (download?.title) lines.push('', `Download: ${download.title}`);
  for (const m of arrMessages(download, null)) lines.push(`The download client says: ${m}`);
  return { subject: `Stopped download: ${targetLabel}`, note: lines.join('\n') };
}

/** The ticket a stuck download prefills: a subject and a note that says what Force Search found. */
export function staffTicketText(input: {
  plan: Pick<SearchPlan, 'state' | 'check' | 'download' | 'activeRequest'>;
  targetLabel: string;
  kind: GuideArrKind;
  reasonLine: string;
}): { subject: string; note: string } {
  const { plan, targetLabel, kind } = input;
  if (openWithNothingQueued(plan)) return { subject: `Open repair: ${targetLabel}`, note: input.reasonLine };
  const lines = [`Force Search found a download for ${targetLabel} that it could not add on its own.`, '', input.reasonLine];
  if (plan.download?.title) lines.push('', `Download: ${plan.download.title}`);
  if (plan.check?.file?.fileName) lines.push(`File: ${plan.check.file.fileName}`);
  for (const m of arrMessages(plan.download, plan.check)) lines.push(`${arrName(kind)} says: ${m}`);
  return { subject: `Stuck download: ${targetLabel}`, note: lines.join('\n') };
}

// ---------------------------------------------------------------------------
// "Search again" that found a download instead
// ---------------------------------------------------------------------------

/** What a press found in the queue, and wrote nothing for. */
export interface FoundDownload {
  state: 'on_its_way' | 'stopped';
  download: SearchPlanDownload | null;
  /** When the press answered (epoch ms). It names this press's own readings, so none from before it is ever shown. */
  at: number;
  /** A season or show: there is no one download to follow, only what was not searched (OP1563). */
  searched?: SearchLeftOut;
}

// ---------------------------------------------------------------------------
// DESIGN-005 D-17 (OP1563): what a season or show search left out
// ---------------------------------------------------------------------------

export type SearchLeftOut = Pick<RouterOutputs['fix']['forceSearch'], 'leftOut' | 'unplaced' | 'missingOnly' | 'fixing' | 'failed'>;

/** Above this many, the episodes of a list are counted by season instead of named. */
const NAMED_AT_MOST = 6;

/**
 * The episodes a season or show search did not search, because a copy was already found or they are being repaired. `stopped`: whom "Ask staff" is
 * about on that line. `label` is the season or show, for a line about too many episodes to name.
 */
export function searchLeftOutLines(
  { leftOut = [], unplaced = [] }: SearchLeftOut,
  label: string,
): Array<{ text: string; stopped: { label: string; episodeId: number | null } | null }> {
  const names = (episodes: typeof leftOut) => {
    if (episodes.length <= NAMED_AT_MOST) return andList(episodes.map((e) => e.label));
    const count = new Map<number | null, number>();
    for (const e of episodes) count.set(e.seasonNumber, (count.get(e.seasonNumber) ?? 0) + 1);
    return andList([...count].map(([season, n]) => `${n} ${n === 1 ? 'episode' : 'episodes'} of Season ${season}`));
  };
  const coming = leftOut.filter((e) => e.state === 'on_its_way');
  const stopped = leftOut.filter((e) => e.state === 'stopped');
  const repaired = leftOut.filter((e) => e.state === 'being_repaired');
  return [
    ...(repaired.length > 0
      ? [{ text: `${names(repaired)} ${repaired.length === 1 ? 'is being repaired, so it was' : 'are being repaired, so they were'} not searched.`, stopped: null }]
      : []),
    ...(coming.length > 0
      ? [
          {
            text: `${names(coming)} already ${coming.length === 1 ? 'has a new copy on its way, so it was' : 'have new copies on their way, so they were'} not searched again.`,
            stopped: null,
          },
        ]
      : []),
    ...(stopped.length > NAMED_AT_MOST
      ? [
          {
            text: `New copies of ${names(stopped)} were found, but their downloads have stopped, so they were not searched again. Staff can get them going again.`,
            stopped: { label, episodeId: null },
          },
        ]
      : stopped.map((e) => ({
          text: `A new copy of ${e.label} was found, but its download has stopped, so it was not searched again. Staff can get it going again.`,
          stopped: { label: e.label, episodeId: e.episodeId },
        }))),
    ...unplaced.map((u) =>
      u.state === 'stopped'
        ? {
            text: `A download for ${u.label} has stopped, and the media manager does not say which episodes it holds, so ${u.label} was not searched. Staff can get it going again.`,
            stopped: { label: u.label, episodeId: null },
          }
        : {
            text: `A download for ${u.label} is on its way, but the media manager does not say which episodes it holds, so ${u.label} was not searched. Use Force Search again once it is in.`,
            stopped: null,
          },
    ),
  ];
}

/** What the press searched beside those, and which seasons' searches failed (one that timed out may still have started). */
export function searchNotes({ leftOut = [], missingOnly = [], fixing, failed = [] }: SearchLeftOut): string[] {
  const repaired = leftOut.filter((e) => e.state === 'being_repaired').length;
  const why = repaired === 0 ? 'a copy is in the queue' : repaired === leftOut.length ? 'an episode is being repaired' : 'a copy is in the queue or an episode is being repaired';
  return [
    ...(missingOnly.length > 0
      ? [`While ${why}, only missing episodes ${fixing ? 'and the ones being fixed ' : ''}are searched for in ${andList(missingOnly)}.`]
      : []),
    ...(failed.length > 0
      ? [
          `The ${failed.length === 1 ? 'search' : 'searches'} for ${andList(failed)} may not have started. Use Force Search on ${failed.length === 1 ? 'that season' : 'each of those seasons'} to try again.`,
        ]
      : []),
  ];
}

/**
 * DESIGN-055 D-07 (OP1559) — the found download as the queue has it now: still there (moving or stopped), gone from the
 * queue (the Fix that asked for it may still be open), in the library (`landed`), or waiting for a decision only Force
 * Search's own step can offer.
 * Until the queue is read again it is what the press found.
 */
export function followQueuedDownload(
  found: FoundDownload,
  now: Pick<SearchPlan, 'queueAware' | 'state' | 'download' | 'activeRequest'> | undefined,
): { state: FoundDownload['state'] | 'left' | 'landed' | 'needs_look'; download: SearchPlanDownload | null } {
  if (!now || !now.queueAware) return { state: found.state, download: found.download };
  if (now.state === 'on_its_way' || now.state === 'stopped') return { state: now.state, download: now.download };
  if (now.state === 'has_file') return { state: 'landed', download: null };
  if (now.state === 'search' || openWithNothingQueued(now)) return { state: 'left', download: null };
  return { state: 'needs_look', download: now.download };
}

/**
 * DESIGN-043 D-02 (OP1571): the titles a collection's "Search Missing" did not get to, and why; null when there are none.
 * "Search again" only where the next press does go on with them.
 */
export function collectionNotLookedAtText(
  outcome: { notLookedAt?: number; searchAgain?: boolean; rateLimited: boolean; queueUnread?: boolean },
  noun: string,
): string | null {
  const n = outcome.notLookedAt ?? 0;
  if (n === 0) return null;
  const one = n === 1;
  const titles = `${n} more missing ${noun}${one ? '' : 's'}`;
  if (outcome.queueUnread) return `The download queue could not be read for ${titles}, so ${one ? 'it was' : 'they were'} not searched. Try again in a bit.`;
  if (outcome.rateLimited) return `You hit the hourly search limit, so ${titles} ${one ? 'was' : 'were'} left for later.`;
  return `${titles} ${one ? 'was' : 'were'} not looked at this time.${outcome.searchAgain ? ` Search again to go on with ${one ? 'it' : 'them'}.` : ''}`;
}

/**
 * DESIGN-043 D-02 (OP1571): what a collection's "Search Missing" did not search, one line per title, in counts. Each reads
 * on from the title.
 */
export function collectionNotSearchedText(
  row: RouterOutputs['ledger']['forceSearchCollection']['notSearched'][number],
  isShow: boolean,
): string {
  if (!isShow) return row.stopped > 0 ? 'a new copy was found, but its download has stopped.' : 'a new copy is already on its way.';
  const { onItsWay, stopped, beingRepaired = 0, unplaced, failedSeasons } = row;
  const parts = [
    ...(onItsWay > 0
      ? [onItsWay === 1 ? '1 episode already has a new copy on its way.' : `${onItsWay} episodes already have new copies on their way.`]
      : []),
    ...(stopped > 0
      ? [stopped === 1 ? '1 episode has a copy whose download has stopped.' : `${stopped} episodes have copies whose downloads have stopped.`]
      : []),
    ...(beingRepaired > 0 ? [beingRepaired === 1 ? '1 episode is being repaired.' : `${beingRepaired} episodes are being repaired.`] : []),
    ...(unplaced !== null
      ? [`A download ${unplaced === 'stopped' ? 'that has stopped ' : ''}does not say which episodes it holds, so what it may hold was not searched.`]
      : []),
    ...(failedSeasons > 0
      ? [`The ${failedSeasons === 1 ? 'search for 1 season' : `searches for ${failedSeasons} seasons`} may not have started.`]
      : []),
  ];
  const text = parts.join(' ');
  return text.charAt(0).toLowerCase() + text.slice(1);
}
