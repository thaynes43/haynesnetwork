// DESIGN-055 D-07, D-15 — where one *arr queue record stands. Force Search and Fix read the same answer.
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
