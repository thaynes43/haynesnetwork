import type { SonarrClient } from '@hnet/arr/read';
import type { ArrKind, FixActionEntry, FixPath, FixReason, FixTargetScope } from '@hnet/db';

export type EpisodeFixSearchReader = Pick<SonarrClient, 'getCommand' | 'getEpisodeGrabHistory'>;

interface FixTarget {
  arrKind: ArrKind;
  arrItemId: number;
  targetScope: FixTargetScope;
  targetArrChildId: number | null;
  reason: FixReason;
  pathTaken: FixPath | null;
  createdAt: Date;
  actionsTaken: FixActionEntry[];
}

export function isObservedEpisodeFix<T extends FixTarget>(fix: T): fix is T & { targetArrChildId: number } {
  return fix.arrKind === 'sonarr' && fix.targetScope === 'episode' && fix.targetArrChildId !== null &&
    fix.reason === 'other' && (fix.pathTaken === null || fix.pathTaken === 'blocklist_search' || fix.pathTaken === 'delete_search');
}

const OBSERVATION_WINDOW_MS = 15 * 60 * 1000;
const SEARCH_RESULT = /^Episode search completed\. (\d+) reports downloaded\.$/i;
const FAILED_COMMAND_STATUSES = new Set(['failed', 'aborted', 'cancelled', 'canceled', 'orphaned']);
const OBSERVE_STEP = 'observe_episode_search';

const SEARCH_END_MESSAGES = {
  no_download: 'Sonarr finished searching and did not start a replacement download.',
  no_confirmed_download: 'Sonarr finished searching. No replacement download was confirmed.',
  search_failed: 'Sonarr could not finish this search.',
  unconfirmed: 'Sonarr did not confirm the outcome of this search.',
} as const;
type SearchEnd = keyof typeof SEARCH_END_MESSAGES;

interface SearchGrab {
  downloadId: string;
  grabbedAt: Date;
  grabHistoryId: number;
}

type SearchObservation =
  | { outcome: 'checking' }
  | { outcome: 'searching' }
  | ({ outcome: 'grabbed'; commandId: number } & SearchGrab)
  | { outcome: SearchEnd; commandId?: number };

export function episodeFixSearchEnd(outcome: SearchEnd): { phase: 'nothing_found' | 'failed'; label: string; message: string } {
  const noDownload = outcome === 'no_download' || outcome === 'no_confirmed_download';
  return {
    phase: noDownload ? 'nothing_found' : 'failed',
    label: outcome === 'no_confirmed_download' ? 'No download confirmed' : noDownload ? 'No download' : outcome === 'search_failed' ? 'Search failed' : 'Unconfirmed',
    message: SEARCH_END_MESSAGES[outcome],
  };
}

export function savedEpisodeFixSearchEnd(actions: FixActionEntry[]) {
  const end = actions.find((action) => action.step === OBSERVE_STEP && action.ok === false);
  switch (end?.outcome) {
    case 'no_download':
    case 'no_confirmed_download':
    case 'search_failed':
    case 'unconfirmed':
      return episodeFixSearchEnd(end.outcome);
    default:
      return null;
  }
}

export function savedEpisodeSearchGrab(actions: FixActionEntry[]): SearchGrab | null {
  const grab = actions.find((action) => action.step === OBSERVE_STEP && action.outcome === 'grabbed');
  if (!grab || typeof grab.downloadId !== 'string' || !grab.downloadId ||
    typeof grab.grabbedAt !== 'string' || !Number.isFinite(Date.parse(grab.grabbedAt)) ||
    typeof grab.grabHistoryId !== 'number' || !Number.isInteger(grab.grabHistoryId)) return null;
  return { downloadId: grab.downloadId, grabbedAt: new Date(grab.grabbedAt), grabHistoryId: grab.grabHistoryId };
}

export function episodeSearchObservationAction(
  observation: Exclude<SearchObservation, { outcome: 'checking' | 'searching' }>,
  now: Date,
): FixActionEntry {
  const { outcome, commandId } = observation;
  return {
    step: OBSERVE_STEP,
    at: now.toISOString(),
    outcome,
    ...(commandId !== undefined ? { commandId } : {}),
    ...(outcome === 'grabbed'
      ? { ok: true, downloadId: observation.downloadId, grabbedAt: observation.grabbedAt.toISOString(), grabHistoryId: observation.grabHistoryId }
      : { ok: false, note: SEARCH_END_MESSAGES[outcome] }),
  };
}

/** A receipt gives this Fix one command and a bounded opportunity to confirm its download. */
export async function observeEpisodeFixSearch(
  fix: FixTarget & { targetArrChildId: number },
  sonarr: EpisodeFixSearchReader,
  now: Date,
): Promise<SearchObservation> {
  const receipt = fix.actionsTaken.find((a) => a.step === 'trigger_search' && a.ok === true && a.commandName === 'EpisodeSearch');
  const commandId = typeof receipt?.commandId === 'number' && Number.isInteger(receipt.commandId) && receipt.commandId > 0
    ? receipt.commandId : undefined;
  const age = now.getTime() - fix.createdAt.getTime();
  const inconclusive: SearchObservation = age < OBSERVATION_WINDOW_MS
    ? { outcome: 'checking' }
    : { outcome: 'unconfirmed', commandId };
  if (commandId === undefined) return inconclusive;

  const command = await sonarr.getCommand(commandId).catch(() => null);
  if (!command || command.id !== commandId || command.name !== 'EpisodeSearch' ||
    command.trigger !== 'manual' || command.body?.episodeIds?.length !== 1 ||
    command.body.episodeIds[0] !== fix.targetArrChildId) return inconclusive;

  // Command timestamps and history share Sonarr's clock. The request timestamp additionally
  // rejects a coalesced command queued before this Fix, at the precision Sonarr reported.
  const requestedAt = typeof receipt?.requestedAt === 'string' ? Date.parse(receipt.requestedAt) : fix.createdAt.getTime();
  const queuedAt = Date.parse(command.queued ?? '');
  const reportedPrecision = /:\d{2}(?:Z|[+-]\d{2}:\d{2})$/i.test(command.queued ?? '') ? 1000 : 1;
  if (!(queuedAt >= Math.floor(requestedAt / reportedPrecision) * reportedPrecision)) return inconclusive;

  const status = command.status.toLowerCase();
  if (FAILED_COMMAND_STATUSES.has(status)) return { outcome: 'search_failed', commandId };
  if (status === 'started' && age < OBSERVATION_WINDOW_MS) return { outcome: 'searching' };
  if (status !== 'completed') return inconclusive;

  const startedAt = Date.parse(command.started ?? '');
  const endedAt = Date.parse(command.ended ?? '');
  if (!(startedAt >= queuedAt && endedAt >= startedAt)) return inconclusive;
  const count = SEARCH_RESULT.exec(command.message ?? '')?.[1];
  if (count === '0') return { outcome: 'no_download', commandId };

  const history = await sonarr.getEpisodeGrabHistory(fix.targetArrChildId).catch(() => null);
  if (!history) return inconclusive;
  const dated = history.records.map((record) => ({ record, time: Date.parse(record.date) }));
  // The endpoint is newest first. A truncated page must cross the lower time bound.
  if (dated.some(({ time }) => !Number.isFinite(time)) ||
    (history.totalRecords > dated.length && !dated.some(({ time }) => time < startedAt))) return inconclusive;
  const grabs = dated.filter(({ record, time }) =>
    record.eventType === 'grabbed' && record.seriesId === fix.arrItemId &&
    record.episodeId === fix.targetArrChildId && time >= startedAt && time <= endedAt,
  );
  if (grabs.some(({ record }) => typeof record.data?.releaseSource !== 'string' || !record.data.releaseSource))
    return inconclusive;
  const matches = grabs.filter(({ record }) => record.data?.releaseSource === 'UserInvokedSearch');
  if (matches.length === 1 && (count === undefined || count === '1')) {
    const { record, time } = matches[0]!;
    if (record.downloadId) {
      return { outcome: 'grabbed', commandId, downloadId: record.downloadId, grabbedAt: new Date(time), grabHistoryId: record.id };
    }
  }
  if (count === undefined && matches.length === 0) {
    return { outcome: 'no_confirmed_download', commandId };
  }
  return inconclusive;
}
