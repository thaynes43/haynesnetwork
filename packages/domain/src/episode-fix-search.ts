import type { SonarrClient } from '@hnet/arr/read';
import type { ArrKind, FixActionEntry, FixPath, FixReason, FixRequestReason, FixStatus, FixTargetScope } from '@hnet/db';

export type EpisodeFixSearchReader = Pick<
  SonarrClient,
  'getCommand' | 'listCommands' | 'getEpisodeGrabHistory'
>;

interface FixTarget {
  arrKind: ArrKind;
  arrItemId: number;
  targetScope: FixTargetScope;
  targetArrChildId: number | null;
  reason: FixRequestReason;
  pathTaken: FixPath | null;
  createdAt: Date;
  actionsTaken: FixActionEntry[];
}

/**
 * DESIGN-055 D-15 (OP1559) — the reasons whose episode Fix runs one EpisodeSearch. Subtitles go to Bazarr, and a
 * wrong-content Fix belongs to staff's Second-Copy Fix or Wrong-Content Replace, which close on their own evidence.
 */
export const OBSERVED_EPISODE_FIX_REASONS: readonly FixReason[] = [
  'wont_play_corrupt',
  'wrong_version_quality',
  'wrong_language',
  'other',
];

/** Only a Fix that recorded its search is observed: a Language Replace grabs a release instead and has no search. */
export function isObservedEpisodeFix<T extends FixTarget>(
  fix: T,
): fix is T & { targetArrChildId: number } {
  return (
    fix.arrKind === 'sonarr' &&
    fix.targetScope === 'episode' &&
    fix.targetArrChildId !== null &&
    (OBSERVED_EPISODE_FIX_REASONS as readonly FixRequestReason[]).includes(fix.reason) &&
    fix.actionsTaken.some((action) => action.step === 'trigger_search' && action.ok === true) &&
    (fix.pathTaken === null ||
      fix.pathTaken === 'blocklist_search' ||
      fix.pathTaken === 'delete_search')
  );
}

const OBSERVATION_WINDOW_MS = 15 * 60 * 1000;
const EMPTY_RESULT_GRACE_MS = 10_000;
const SEARCH_RESULT = /^Episode search completed\. (\d+) reports downloaded\.$/i;
const FAILED_COMMAND_STATUSES = new Set(['failed', 'aborted', 'cancelled', 'canceled', 'orphaned']);
const KNOWN_GRAB_SOURCES = new Set([
  'UserInvokedSearch',
  'InteractiveSearch',
  'User',
  'Rss',
  'Search',
  'ReleasePush',
]);
const OBSERVE_STEP = 'observe_episode_search';

const SEARCH_END_MESSAGES = {
  no_download: 'This episode was not fixed. Sonarr searched and did not start a download.',
  search_failed: 'This episode was not fixed. Sonarr could not finish the search.',
  no_confirmed_download:
    'Sonarr finished searching, but did not confirm whether a download started. A new copy may still arrive, so check back later.',
  unconfirmed:
    'Sonarr did not confirm how this search ended. A new copy may still arrive, so check back later.',
  delegated_unconfirmed:
    'Sonarr runs this search itself and has not confirmed a new copy. One may still arrive, so check back later.',
  download_failed: 'The replacement download failed.',
  import_unconfirmed:
    'Sonarr started a download, but the new file could not be confirmed. Check the episode before you report it again.',
} as const;
const SWEPT_MESSAGE = 'Nothing was confirmed in 48 hours, so this fix was closed.';
const CLOSED_MESSAGE = 'This fix was closed before a new copy was confirmed.';
const RETRY_MESSAGE = 'If the episode is still wrong, search again or report it again.';
type SearchEnd = keyof typeof SEARCH_END_MESSAGES;
const SEARCH_END_LABELS: Record<SearchEnd, string> = {
  no_download: 'No download',
  no_confirmed_download: 'Not confirmed',
  search_failed: 'Search failed',
  unconfirmed: 'Not confirmed',
  delegated_unconfirmed: 'Not confirmed',
  download_failed: 'Download failed',
  import_unconfirmed: 'Import unconfirmed',
};

interface SearchGrab {
  downloadId: string;
  grabbedAt: Date;
  grabHistoryId: number;
}

type SearchObservation =
  | { outcome: 'checking' }
  | { outcome: 'searching' }
  | { outcome: 'delegated' }
  | ({ outcome: 'grabbed'; commandId: number } & SearchGrab)
  | { outcome: SearchEnd; commandId?: number };

/** Sonarr said the search brought nothing. Every other end leaves room for a download, so it never offers a retry. */
function isDefinitiveSearchEnd(outcome: SearchEnd): boolean {
  return outcome === 'no_download' || outcome === 'search_failed';
}

/**
 * DESIGN-055 D-15 — an end that proves nothing is recorded, but the Fix stays open: the one-open-fix rule then refuses a
 * second Fix on the episode until the 48-hour sweep (expireStaleFixRequests) closes it.
 */
export function endLeavesFixOpen(outcome: unknown): boolean {
  return (
    outcome === 'no_confirmed_download' || outcome === 'unconfirmed' || outcome === 'delegated_unconfirmed'
  );
}

/** Only what the Fix recorded: `hadFile` is set when the episode had a file and the Fix left it alone. */
function fileAfterFix(actions: FixActionEntry[]): string {
  const removal = actions.find((action) => action.step === 'delete_file' && action.ok === true);
  if (!removal) return actions.some((action) => action.hadFile === true) ? ' Your current file was not changed.' : '';
  return removal.skipped === true ? '' : ' The old file was removed, so the episode is missing for now.';
}

export function episodeFixSearchEnd(outcome: SearchEnd, actions: FixActionEntry[]) {
  const definitive = isDefinitiveSearchEnd(outcome);
  const failed = outcome === 'search_failed' || outcome === 'download_failed';
  return {
    phase: outcome === 'no_download' ? ('nothing_found' as const) : failed ? ('failed' as const) : ('stalled' as const),
    label: SEARCH_END_LABELS[outcome],
    message: SEARCH_END_MESSAGES[outcome] + (definitive ? fileAfterFix(actions) : ''),
    retryAllowed: definitive,
  };
}

/** The end this Fix recorded, if any. */
export function savedEpisodeFixSearchOutcome(actions: FixActionEntry[]): SearchEnd | null {
  const end = actions.find(
    (action) =>
      (action.step === OBSERVE_STEP ||
        action.step === 'settle_episode_search' ||
        action.step === 'timed_out') &&
      action.ok === false,
  );
  switch (end?.outcome) {
    case 'no_download':
    case 'no_confirmed_download':
    case 'search_failed':
    case 'unconfirmed':
    case 'delegated_unconfirmed':
    case 'download_failed':
    case 'import_unconfirmed':
      return end.outcome;
    default:
      return null;
  }
}

/**
 * What the recorded end means now. While the Fix is open, an unproved end asks the viewer to wait. Once the Fix is closed
 * (the 48-hour sweep, `fix.close`, or the pre-OP1559 settle to failed) the episode is free, so it offers the retry; a
 * completed Fix has no end left to explain.
 */
export function savedEpisodeFixSearchEnd(actions: FixActionEntry[], status: FixStatus) {
  const outcome = savedEpisodeFixSearchOutcome(actions);
  if (outcome === null || status === 'completed') return null;
  const end = episodeFixSearchEnd(outcome, actions);
  if (!endLeavesFixOpen(outcome)) return end;
  if (status === 'timed_out') return { ...end, message: `${SWEPT_MESSAGE} ${RETRY_MESSAGE}`, retryAllowed: true };
  if (status === 'closed_manually' || status === 'failed')
    return { ...end, message: `${CLOSED_MESSAGE} ${RETRY_MESSAGE}`, retryAllowed: true };
  return end;
}

export function savedEpisodeSearchGrab(actions: FixActionEntry[]): SearchGrab | null {
  const grab = actions.find(
    (action) => action.step === OBSERVE_STEP && action.outcome === 'grabbed',
  );
  if (
    !grab ||
    typeof grab.downloadId !== 'string' ||
    !grab.downloadId ||
    typeof grab.grabbedAt !== 'string' ||
    !Number.isFinite(Date.parse(grab.grabbedAt)) ||
    typeof grab.grabHistoryId !== 'number' ||
    !Number.isInteger(grab.grabHistoryId)
  )
    return null;
  return {
    downloadId: grab.downloadId,
    grabbedAt: new Date(grab.grabbedAt),
    grabHistoryId: grab.grabHistoryId,
  };
}

export function episodeSearchObservationAction(
  observation: Exclude<SearchObservation, { outcome: 'checking' | 'searching' | 'delegated' }>,
  now: Date,
  actions: FixActionEntry[],
): FixActionEntry {
  const { outcome, commandId } = observation;
  return {
    step: OBSERVE_STEP,
    at: now.toISOString(),
    outcome,
    ...(commandId !== undefined ? { commandId } : {}),
    ...(outcome === 'grabbed'
      ? {
          ok: true,
          downloadId: observation.downloadId,
          grabbedAt: observation.grabbedAt.toISOString(),
          grabHistoryId: observation.grabHistoryId,
        }
      : { ok: false, note: episodeFixSearchEnd(outcome, actions).message }),
  };
}

/** The release a Language Replace tried to grab without a clear answer: Sonarr may hold it although the Fix searched. */
function uncertainGrabTitle(actions: FixActionEntry[]): string | null {
  const grab = actions.find((action) => action.step === 'language_grab' && action.uncertain === true);
  return typeof grab?.title === 'string' && grab.title ? grab.title : null;
}

/**
 * DESIGN-055 D-15 — the grab behind an import that may complete a Fix whose own search end proved nothing. Sonarr must
 * have grabbed that download for this episode since the Fix was opened, by a search (`Search` is the one Redownload
 * Failed runs) and not by hand or from the feed. A Language Replace's own unanswered grab counts by its release name.
 */
export async function findHeldFixGrab(
  fix: FixTarget & { targetArrChildId: number },
  downloadId: string,
  sonarr: Pick<EpisodeFixSearchReader, 'getEpisodeGrabHistory'>,
): Promise<SearchGrab | null> {
  const history = await sonarr.getEpisodeGrabHistory(fix.targetArrChildId).catch(() => null);
  // Sonarr reports whole seconds.
  const since = Math.floor(fix.createdAt.getTime() / 1000) * 1000;
  const ownTitle = uncertainGrabTitle(fix.actionsTaken);
  const record = history?.records.find(
    (r) =>
      r.eventType === 'grabbed' &&
      r.seriesId === fix.arrItemId &&
      r.episodeId === fix.targetArrChildId &&
      r.downloadId === downloadId &&
      Date.parse(r.date) >= since &&
      (r.data?.releaseSource === 'UserInvokedSearch' ||
        r.data?.releaseSource === 'Search' ||
        (ownTitle !== null && r.sourceTitle === ownTitle)),
  );
  return record ? { downloadId, grabbedAt: new Date(record.date), grabHistoryId: record.id } : null;
}

/**
 * A receipt gives this Fix one command and a bounded opportunity to confirm its download. While an earlier grab of this
 * Fix is unanswered, an empty or failed search proves nothing: Sonarr skips a release it already has in its queue.
 */
export async function observeEpisodeFixSearch(
  ...input: Parameters<typeof observeSearchCommand>
): Promise<SearchObservation> {
  const observation = await observeSearchCommand(...input);
  if (uncertainGrabTitle(input[0].actionsTaken) === null) return observation;
  if (observation.outcome === 'no_download') return { ...observation, outcome: 'no_confirmed_download' };
  if (observation.outcome === 'search_failed') return { ...observation, outcome: 'unconfirmed' };
  return observation;
}

async function observeSearchCommand(
  fix: FixTarget & { targetArrChildId: number },
  sonarr: EpisodeFixSearchReader,
  now: Date,
  onReadError?: (operation: string, error: unknown) => void,
  signal?: AbortSignal,
): Promise<SearchObservation> {
  const receipt = fix.actionsTaken.find((a) => a.step === 'trigger_search' && a.ok === true);
  const age = now.getTime() - fix.createdAt.getTime();
  if (receipt?.skipped === true && receipt.searchedBy === 'sonarr') {
    return age < OBSERVATION_WINDOW_MS
      ? { outcome: 'delegated' }
      : { outcome: 'delegated_unconfirmed' };
  }
  const commandId =
    receipt?.commandName === 'EpisodeSearch' &&
    typeof receipt.commandId === 'number' &&
    Number.isInteger(receipt.commandId) &&
    receipt.commandId > 0
      ? receipt.commandId
      : undefined;
  const inconclusive: SearchObservation =
    age < OBSERVATION_WINDOW_MS ? { outcome: 'checking' } : { outcome: 'unconfirmed', commandId };
  if (commandId === undefined) return inconclusive;

  const command = await sonarr.getCommand(commandId, signal).catch((error: unknown) => {
    if (!signal?.aborted) onReadError?.('command', error);
    return null;
  });
  if (
    signal?.aborted ||
    !command ||
    command.id !== commandId ||
    command.name !== 'EpisodeSearch' ||
    command.trigger !== 'manual' ||
    command.body?.episodeIds?.length !== 1 ||
    command.body.episodeIds[0] !== fix.targetArrChildId
  )
    return inconclusive;

  // Command timestamps and history share Sonarr's clock. The request timestamp additionally
  // rejects a coalesced command queued before this Fix, at the precision Sonarr reported.
  const requestedAt =
    typeof receipt?.requestedAt === 'string'
      ? Date.parse(receipt.requestedAt)
      : fix.createdAt.getTime();
  const queuedAt = Date.parse(command.queued ?? '');
  const reportedPrecision = /:\d{2}(?:Z|[+-]\d{2}:\d{2})$/i.test(command.queued ?? '') ? 1000 : 1;
  if (!(queuedAt >= Math.floor(requestedAt / reportedPrecision) * reportedPrecision))
    return inconclusive;

  const status = command.status.toLowerCase();
  if (FAILED_COMMAND_STATUSES.has(status)) return { outcome: 'search_failed', commandId };
  if (status === 'started' && age < OBSERVATION_WINDOW_MS) return { outcome: 'searching' };
  if (status !== 'completed') return inconclusive;

  const startedAt = Date.parse(command.started ?? '');
  const endedAt = Date.parse(command.ended ?? '');
  if (!(startedAt >= queuedAt && endedAt >= startedAt)) return inconclusive;
  const count = SEARCH_RESULT.exec(command.message ?? '')?.[1];
  if (count === '0') return { outcome: 'no_download', commandId };

  const history = await sonarr
    .getEpisodeGrabHistory(fix.targetArrChildId, signal)
    .catch((error: unknown) => {
      if (!signal?.aborted) onReadError?.('grab history', error);
      return null;
    });
  if (!history || signal?.aborted) return inconclusive;
  const dated = history.records.map((record) => ({ record, time: Date.parse(record.date) }));
  // The endpoint is newest first. A truncated page must cross the lower time bound.
  if (
    dated.some(({ time }) => !Number.isFinite(time)) ||
    (history.totalRecords > dated.length && !dated.some(({ time }) => time < startedAt))
  )
    return inconclusive;
  const grabs = dated.filter(
    ({ record, time }) =>
      record.eventType === 'grabbed' &&
      record.seriesId === fix.arrItemId &&
      record.episodeId === fix.targetArrChildId &&
      time >= startedAt &&
      time <= endedAt,
  );
  if (
    grabs.some(
      ({ record }) =>
        typeof record.data?.releaseSource !== 'string' ||
        !KNOWN_GRAB_SOURCES.has(record.data.releaseSource),
    )
  )
    return inconclusive;
  const matches = grabs.filter(({ record }) => record.data?.releaseSource === 'UserInvokedSearch');
  if (matches.length === 1 && count === '1') {
    const { record, time } = matches[0]!;
    if (
      record.downloadId &&
      time >= requestedAt &&
      (await hasExclusiveSearchWindow(sonarr, fix, commandId, startedAt, endedAt, onReadError, signal))
    ) {
      return {
        outcome: 'grabbed',
        commandId,
        downloadId: record.downloadId,
        grabbedAt: new Date(time),
        grabHistoryId: record.id,
      };
    }
  }
  if (count === undefined && matches.length === 0) {
    return now.getTime() - endedAt >= EMPTY_RESULT_GRACE_MS
      ? { outcome: 'no_confirmed_download', commandId }
      : inconclusive;
  }
  return inconclusive;
}

async function hasExclusiveSearchWindow(
  sonarr: EpisodeFixSearchReader,
  fix: FixTarget & { targetArrChildId: number },
  commandId: number,
  startedAt: number,
  endedAt: number,
  onReadError?: (operation: string, error: unknown) => void,
  signal?: AbortSignal,
): Promise<boolean> {
  const commands = await sonarr.listCommands(signal).catch((error: unknown) => {
    if (!signal?.aborted) onReadError?.('command list', error);
    return null;
  });
  if (!commands?.some((command) => command.id === commandId)) return false;
  return !commands.some((command) => {
    if (
      command.id === commandId ||
      command.status === 'queued' ||
      (command.trigger != null && command.trigger !== 'manual')
    )
      return false;
    const mayTargetEpisode =
      command.name === 'EpisodeSearch'
        ? (command.body?.episodeIds?.includes(fix.targetArrChildId) ?? true)
        : [
            'SeasonSearch',
            'SeriesSearch',
            'MissingEpisodeSearch',
            'CutoffUnmetEpisodeSearch',
          ].includes(command.name) &&
          (command.body?.seriesId == null || command.body.seriesId === fix.arrItemId);
    if (!mayTargetEpisode) return false;
    const otherStart = Date.parse(command.started ?? '');
    const otherEnd = Date.parse(command.ended ?? '');
    return !(otherStart > endedAt || otherEnd < startedAt);
  });
}
