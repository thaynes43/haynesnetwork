// DESIGN-055 D-07, D-15 — where one *arr queue record stands. Force Search and Fix read the same answer.
const FAILED_STATES = new Set(['failed', 'failedpending']);
const STUCK_STATES = new Set(['importblocked', 'importpending', 'importfailed']);

/** One queue record's place in the D-07 table. */
export function queueRecordState(r: {
  status?: string | null;
  trackedDownloadState?: string | null;
  trackedDownloadStatus?: string | null;
}): 'failed' | 'stuck' | 'on_its_way' {
  const state = (r.trackedDownloadState ?? '').toLowerCase();
  const status = (r.status ?? '').toLowerCase();
  const tracked = (r.trackedDownloadStatus ?? '').toLowerCase();
  if (FAILED_STATES.has(state) || status === 'failed' || tracked === 'error') return 'failed';
  if (STUCK_STATES.has(state)) return 'stuck';
  return 'on_its_way';
}
