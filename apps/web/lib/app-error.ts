// DESIGN-003 D-13 — clients switch on the stable `appCode` the errorFormatter
// attaches, never on message text. Pure + structurally typed for unit tests.

const APP_CODE_COPY: Record<string, string> = {
  CATALOG_URL_INVALID: "That URL isn't valid — enter something like example.com.",
  REORDER_SET_MISMATCH: 'The catalog changed under you — refresh and reorder again.',
  // ADR-012 — role management codes.
  ROLE_NAME_CONFLICT: 'A role with that name already exists.',
  ROLE_IMMUTABLE: 'That role is a system role and can’t be changed.',
  LAST_ADMIN: 'You can’t remove the last Admin — assign another user to Admin first.',
  CONCURRENT_TRANSITION: 'That user’s role changed under you — refresh and try again.',
  // DESIGN-005 D-17 — media ledger / fix / restore codes.
  FIX_RATE_LIMIT_EXCEEDED: 'You have reached your hourly limit of media actions. Give it a little while and try again.',
  FIX_ALREADY_OPEN: 'A fix or repair that covers this, or part of it, is already open, so nothing was changed.',
  FIX_TARGET_REQUIRED: 'Pick the episode or album that needs fixing first.',
  LEDGER_ITEM_TOMBSTONED: 'This item is no longer in the media manager — nothing to fix.',
  // OP1559 — nothing about a record here: most of these failures happen before anything is written.
  ARR_UPSTREAM_UNAVAILABLE: 'The media manager did not respond. Try again in a little while.',
  FIX_RECORDED_FAILED:
    'The media manager did not respond, so this did not finish. The request was recorded as failed, and an admin can see the details.',
  RESTORE_PROFILE_UNMAPPED:
    'A recorded quality profile has no match on the live instance — see the per-item report.',
  // ADR-017 / DESIGN-007 D-05 — Plex library self-service codes.
  LIBRARY_NOT_ALLOWED: 'Your role doesn’t include that library.',
  PLEX_ACCOUNT_UNMATCHED:
    'Your account isn’t a Plex friend of this server yet — ask an admin to add you on Plex first.',
  PLEX_SERVER_UNAVAILABLE: 'Plex didn’t respond. Nothing changed — try again in a bit.',
  // ADR-022 D-02 / DESIGN-009 — the Ledger bulk Add-&-search cap (indexer safety).
  ARR_ADD_SEARCH_CAP_EXCEEDED:
    'Monitor & search is capped at 1000 items per run — narrow the filter set and run in batches.',
  // ADR-023 / DESIGN-010 D-09 — Trash / Maintainerr codes. Expedite handles MAINTAINERR_UNSAFE
  // specially (the "no longer pending — refreshed" Modal state); this copy is the fallback for
  // the other write paths (rules, save).
  MAINTAINERR_UNSAFE:
    'Maintainerr isn’t in a safe state — nothing was deleted. Check the Trash safety banner.',
  MAINTAINERR_UNAVAILABLE: 'Maintainerr didn’t respond. Nothing changed — try again in a bit.',
  // ADR-093 / DESIGN-052 D-25av / D-25bu — Expedite's Release Block identity reads failed (Radarr or Sonarr down):
  // nothing was recorded or deleted. Its own code, never ARR_UPSTREAM_UNAVAILABLE (that copy does not say what was deleted).
  RELEASE_BLOCK_ARR_UNAVAILABLE:
    'Radarr or Sonarr did not answer, so nothing was deleted. Try again when the media apps respond normally.',
  // ADR-093 / DESIGN-052 D-25cc — Expedite and Expire now are held while watchlist protection is verified (PLAN-072
  // S4..S6); nothing was deleted.
  TRASH_WEB_DELETES_HELD:
    'Deleting from Trash is on hold while watchlist protection is being verified. Nothing was deleted.',
  TRASH_MUSIC_UNSUPPORTED: 'Music can’t be deleted or restored through Trash.',
  // DESIGN-035 D-17 — the non-admin collection size cap. The composer catches this appCode and opens
  // the over-cap Modal (which files the admin-override ticket), so this copy is only a fallback.
  COLLECTION_SIZE_CAP_EXCEEDED:
    'This collection is too large for your role — ask an admin to approve a larger bound.',
  // DESIGN-042 D-04 — a Movies/TV (Kometa) collection reference that failed shape validation.
  KOMETA_RECIPE_INVALID: 'Check the collection reference — it isn’t a valid list URL or id.',
};

/** The machine-readable appCode riding on a TRPCClientError, if any. */
export function appCodeOf(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  const data = (err as { data?: unknown }).data;
  if (typeof data !== 'object' || data === null) return undefined;
  const appCode = (data as { appCode?: unknown }).appCode;
  return typeof appCode === 'string' ? appCode : undefined;
}

/** Friendly copy for a failed mutation: appCode mapping first, message fallback. */
export function describeMutationError(err: unknown): string {
  const code = appCodeOf(err);
  if (code && APP_CODE_COPY[code]) return APP_CODE_COPY[code];
  if (typeof err === 'object' && err !== null) {
    const message = (err as { message?: unknown }).message;
    if (typeof message === 'string' && message.length > 0) return message;
  }
  return 'Something went wrong. Try again.';
}

/** Codes whose server message is written for the person reading it (DESIGN-055 D-09). */
const PLAIN_MESSAGE_CODES = new Set(['FIX_REFUSED', 'FIX_PLAN_CHANGED', 'FIX_RATE_LIMIT_EXCEEDED', 'SUBTITLE_FIX_UNSUPPORTED']);

const isNotFound = (err: unknown) =>
  typeof err === 'object' && err !== null && (err as { data?: { code?: unknown } | null }).data?.code === 'NOT_FOUND';

/**
 * DESIGN-055 D-01 (OP1559) — a failed read or press in the Repair Guide and Force Search, for the person: the code's own
 * copy, a message written for people, or a plain sentence. Never a raw message, which can carry ids and API paths.
 */
export function describeGuideError(err: unknown): string {
  const code = appCodeOf(err);
  if (code && (APP_CODE_COPY[code] || PLAIN_MESSAGE_CODES.has(code))) return describeMutationError(err);
  if (isNotFound(err)) return 'This is no longer in the media manager. Reload the page to see what is there now.';
  return 'Something went wrong. Try again in a little while.';
}

/**
 * DESIGN-005 D-15 (OP1559) — a Fix refused because a copy is already in the queue: on its way, or found with its download
 * stopped, which is staff's to fix, or because what a season Fix covers is being repaired. None is a failure, and pressing again would only give the same answer.
 */
export function copyInQueue(err: unknown): 'on_its_way' | 'download_stopped' | 'being_repaired' | null {
  if (typeof err !== 'object' || err === null) return null;
  const refusal = (err as { data?: { refusal?: unknown } | null }).data?.refusal;
  return refusal === 'on_its_way' || refusal === 'download_stopped' || refusal === 'being_repaired' ? refusal : null;
}

/** Whether pressing the same thing again can help: not when the answer would be the same until something else changes. */
export function canTryAgain(err: unknown): boolean {
  const code = appCodeOf(err);
  if (isNotFound(err)) return false;
  return !['FIX_ALREADY_OPEN', 'FIX_RATE_LIMIT_EXCEEDED', 'FIX_REFUSED', 'LEDGER_ITEM_TOMBSTONED'].includes(code ?? '');
}
