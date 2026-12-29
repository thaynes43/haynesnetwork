// DESIGN-055 D-07, D-15 — where one *arr queue record stands. Force Search, the Fix's own queue check, the open request
// Force Search finds (owned-sonarr-import.ts) and the Release Pick all read the same answer; none keeps its own list.
// Five readers differ on purpose, because they answer another question: the janitor (queue-cleanup.ts: what it may
// remove, Lidarr's states included), the staff census of those same stuck imports (`queue-check` in
// packages/sync/src/scripts/repair-guide.ts, which must match the janitor's class), the live phase chip
// (action-progress.ts, ADR-028's phases), Activity's stages (activity/arr-adapter.ts, ADR-059) and the owned import's
// refusal of a failed download (owned-sonarr-import.ts).
const FAILED_STATES = new Set(['failed', 'failedpending']);
const STUCK_STATES = new Set(['importblocked', 'importpending', 'importfailed']);
const STOPPED_STATUSES = new Set(['paused', 'warning']);

/** `stopped`: a copy that was found, but whose download is not moving (paused, or stalled or in error in the client). */
export type QueueRecordState = 'failed' | 'stuck' | 'stopped' | 'on_its_way';

/** One queue record's place in the D-07 table. */
export function queueRecordState(r: {
  status?: string | null;
  trackedDownloadState?: string | null;
  trackedDownloadStatus?: string | null;
}): QueueRecordState {
  const state = (r.trackedDownloadState ?? '').toLowerCase();
  const status = (r.status ?? '').toLowerCase();
  const tracked = (r.trackedDownloadStatus ?? '').toLowerCase();
  if (FAILED_STATES.has(state) || status === 'failed' || tracked === 'error') return 'failed';
  // Finished, with nothing wrong: the *arr adds it on its next pass. With a warning on it, it is stuck.
  if (state === 'importpending' && tracked === 'ok') return 'on_its_way';
  if (STUCK_STATES.has(state)) return 'stuck';
  if (STOPPED_STATUSES.has(status)) return 'stopped';
  return 'on_its_way';
}

/**
 * What stands out when a target has several records: something on its way wins (a search would only be refused), then a
 * copy that has stopped (nothing is written beside it either), then a stuck one, then a failed one.
 */
export const QUEUE_STATE_ORDER: readonly QueueRecordState[] = ['on_its_way', 'stopped', 'stuck', 'failed'];

/** The state that stands out among some records; null when there are none. */
export function leadQueueState(records: ReadonlyArray<Parameters<typeof queueRecordState>[0]>): QueueRecordState | null {
  const states = records.map(queueRecordState);
  return QUEUE_STATE_ORDER.find((s) => states.includes(s)) ?? null;
}
