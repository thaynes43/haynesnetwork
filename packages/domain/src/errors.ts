// DESIGN-003 D-13 — typed domain errors. packages/api maps these to TRPCError codes via
// mapDomainErrors; the `code` field is the stable appCode clients switch on.

/** ADR-013: catalog URL failed normalize/validate — not a well-formed http(s) URL
 * (url-assert.ts). BRANCH-A: no host rules, so any well-formed link is accepted. */
export class InvalidCatalogUrlError extends Error {
  readonly code = 'CATALOG_URL_INVALID' as const;
}

/** roles.create / roles.update hit an existing role name (ADR-012). */
export class RoleNameConflictError extends Error {
  readonly code = 'ROLE_NAME_CONFLICT' as const;
}

/** ADR-012: attempt to edit/rename/delete a locked system role (Admin fully; Default's
 * name/existence). Admin is a superuser with an implicit all-apps grant. */
export class SystemRoleImmutableError extends Error {
  readonly code = 'ROLE_IMMUTABLE' as const;
}

/** ADR-012: assigning a user off the Admin role when they are the last Admin — refused so
 * the instance can never be locked out of its own admin console. */
export class LastAdminError extends Error {
  readonly code = 'LAST_ADMIN' as const;
}

/** catalog.reorder received a stale or partial id set. */
export class ReorderMismatchError extends Error {
  readonly code = 'REORDER_SET_MISMATCH' as const;
}

/** Optimistic-concurrency guard tripped in transitionRole (donor pattern). */
export class ConcurrentTransitionError extends Error {
  readonly code = 'CONCURRENT_TRANSITION' as const;
}

/** The target row (user/app/tag) does not exist. */
export class NotFoundError extends Error {
  readonly code = 'NOT_FOUND' as const;
}

/** ADR-080 C-02: a media-action budget must be a whole number 0..1000 (defense-in-depth behind
 * the API zod edge). Maps to BAD_REQUEST. */
export class MediaActionBudgetRangeError extends Error {
  readonly code = 'MEDIA_ACTION_BUDGET_RANGE' as const;
}

/**
 * ADR-082 C-04: the MAM governor config write violated an invariant (0 ≤ resumeFloor < edge,
 * edge = limit − buffer > 0, limit ≤ 200, trendPauseDelta ≥ 1). Thrown by setMamGovernorConfig BEFORE
 * any row is written (defense-in-depth behind the API zod edge), so an unsatisfiable floor can never be
 * stored and the governor can never wedge on it (the ADR-077 C-03 hazard class). Maps to BAD_REQUEST. */
export class GovernorConfigInvalidError extends Error {
  readonly code = 'GOVERNOR_CONFIG_INVALID' as const;
}

/**
 * ADR-083 / DESIGN-046 D-05 (PLAN-065 — *arr queue janitor): the queue-cleanup config write violated an
 * invariant (an unknown key, a bad mode, or a knob out of range — maxActionsPerRun 1..100, minItemAgeHours
 * 0..168, retryEscalateRuns 1..48). Thrown by setArrQueueCleanupConfig BEFORE any row is written
 * (defense-in-depth behind the API zod edge), so a malformed config can never be stored. Maps to BAD_REQUEST. */
export class QueueCleanupConfigInvalidError extends Error {
  readonly code = 'QUEUE_CLEANUP_CONFIG_INVALID' as const;
}

/** ADR-111 C-03 / DESIGN-055 D-10 (PLAN-077 P7): a Seerr Issue bridge setting that cannot be stored (a switch on with no
 * bridge user, or a bridge user that is Seerr user 1, the owner). Thrown before any row is written. Maps to BAD_REQUEST. */
export class SeerrBridgeConfigInvalidError extends Error {
  readonly code = 'SEERR_BRIDGE_CONFIG_INVALID' as const;
}

// ---------------------------------------------------------------------------
// DESIGN-005 Phase 2 — media ledger / fix / sync errors (D-09, D-14, D-17).
// ---------------------------------------------------------------------------

/** R-47 / ADR-080: requester hit their role's effective hourly media-action budget (admins bypass). */
export class FixRateLimitError extends Error {
  readonly code = 'FIX_RATE_LIMIT_EXCEEDED' as const;
}

/** D-09: an open fix (pending/actioned/search_triggered) already targets this item+child. */
export class FixAlreadyOpenError extends Error {
  readonly code = 'FIX_ALREADY_OPEN' as const;
}

/** D-15: sonarr fixes need an episode target, lidarr an album target, radarr none. */
export class FixTargetRequiredError extends Error {
  readonly code = 'FIX_TARGET_REQUIRED' as const;
}

/** D-17: fix.create on a tombstoned item — nothing to fix in the *arr. */
export class LedgerItemTombstonedError extends Error {
  readonly code = 'LEDGER_ITEM_TOMBSTONED' as const;
}

/**
 * ADR-016 / D-19: a missing_subtitles Fix reached a kind Bazarr cannot cover (lidarr —
 * no music subtitle integration). Defense in depth: the reason is not offered for Music
 * (fixReasonsForKind) and thrown BEFORE any fix_requests row is created (no orphan pending).
 */
export class SubtitleFixUnsupportedError extends Error {
  readonly code = 'SUBTITLE_FIX_UNSUPPORTED' as const;
}

/**
 * ADR-109 C-03 / DESIGN-055 D-08, D-09 (PLAN-077 P1) — a guarded Fix refused before anything was written (no Fix
 * Request row, no budget used). `reason` says why, for the guide:
 * - `same_release`: the delete would download the same release again (T-308);
 * - `no_replacement`: nothing acceptable would replace the deleted file;
 * - `language_present`: the wanted audio language is already in the file (D-08 rule 3);
 * - `pack`: the blocklist would also cost other episodes' pack, and the person did not choose that;
 * - `nothing_safe`: a season Fix where every chosen episode was held back or refused.
 * - `needs_guide` (DESIGN-055 D-07, PLAN-077 P2): a queue-aware Force Search found a stuck download that only a person
 *   can act on after seeing it (an import, a removal), or one that needs staff.
 * - `remap_refused` (DESIGN-055 D-04, PLAN-077 P4): an Episode Re-map that would displace a file it does not move, split
 *   a two-episode file, swap files, or race a download; or the switch is off. Nothing was written.
 */
export type FixRefusalReason =
  | 'same_release'
  | 'no_replacement'
  | 'language_present'
  | 'pack'
  | 'nothing_safe'
  /** DESIGN-005 D-15 (OP1559): a copy of the episode is already in the download queue. */
  | 'on_its_way'
  /** DESIGN-005 D-15 (OP1559): a copy was found, but its download is paused or stalled. Staff can get it going. */
  | 'download_stopped'
  /** DESIGN-055 D-16: a season Fix with nothing left beside the episodes that open Fix Runs hold. */
  | 'being_repaired'
  | 'needs_guide'
  | 'remap_refused'
  /** DESIGN-055 P4 decision 25: the staff second-copy Fix refused (staff tool only). */
  | 'copy_refused'
  /**
   * DESIGN-055 D-08 (PLAN-077 P6): the Audio Preference may not be set (the wanted language is not the title's original
   * language, the title is a movie, Plex has no value for it, or the file lacks it). Nothing was written.
   */
  | 'audio_preference_refused'
  /** DESIGN-055 D-08 rule 4 (PLAN-077 P6): no release in the wanted language the library would take. Nothing removed. */
  | 'no_language_release'
  /** DESIGN-055 D-08 (PLAN-077 P6): a season's files lack the wanted language; each episode is fixed on its own. */
  | 'language_by_episode';

export class FixRefusedError extends Error {
  readonly code = 'FIX_REFUSED' as const;
  constructor(
    readonly reason: FixRefusalReason,
    message: string,
  ) {
    super(message);
  }
}

/**
 * DESIGN-055 D-01 (preview contract) — the plan computed just before acting differs from the one the person confirmed
 * (a file moved, a grab landed, a release appeared). Nothing was written; the guide shows the new plan.
 */
export class FixPlanChangedError extends Error {
  readonly code = 'FIX_PLAN_CHANGED' as const;
}

/** D-09 lifecycle (DDD-001 T-43): the requested status transition is not legal. */
export class InvalidFixTransitionError extends Error {
  readonly code = 'FIX_INVALID_TRANSITION' as const;
}

/**
 * D-17: an *arr/Seerr call failed while serving a request (fix orchestration,
 * ledger.children live proxy, restore diff/execute) — surfaced to the client as
 * BAD_GATEWAY. The original ArrError rides along as `cause`.
 */
export class ArrUpstreamError extends Error {
  readonly code: 'ARR_UPSTREAM_UNAVAILABLE' | 'FIX_RECORDED_FAILED';
  /** `recorded`: a Fix stopped after its row was written, and that row now says `failed`. Otherwise nothing says so. */
  constructor(message: string, options?: { cause?: unknown; recorded?: boolean }) {
    super(message, options);
    this.code = options?.recorded ? 'FIX_RECORDED_FAILED' : 'ARR_UPSTREAM_UNAVAILABLE';
  }
}

/**
 * D-16/D-17: a ledger profile-name snapshot has no match on the live target *arr —
 * never silently defaulted; per-item failure recorded in restore_runs.results.
 */
export class RestoreProfileUnmappedError extends Error {
  readonly code = 'RESTORE_PROFILE_UNMAPPED' as const;
}

/**
 * ADR-022 D-02: a Ledger bulk Add-&-search (`executeArrAdd`, reason 'ledger_add', searches ON)
 * was asked to act on more than ARR_ADD_SEARCH_CAP items. The *arrs queue search commands
 * internally, but indexers rate-limit, so a single run is capped; the UI guides the user to
 * batch (e.g. by vote tier). Thrown BEFORE any *arr write, so nothing partial happens.
 */
export class SearchCapExceededError extends Error {
  readonly code = 'ARR_ADD_SEARCH_CAP_EXCEEDED' as const;
  constructor(
    message: string,
    readonly detail: { requested: number; cap: number },
  ) {
    super(message);
  }
}

/**
 * D-14 mass-tombstone guard: the tombstone pass would exceed
 * SYNC_TOMBSTONE_GUARD_PCT of the instance's live rows (and the 10-row minimum) —
 * a wiped/fresh *arr looks exactly like a mass deletion, and blindly tombstoning
 * would corrupt the very ledger Restore needs (R-50). No tombstones are written;
 * the caller records the sync run as 'aborted' and an admin re-runs with force
 * (--force-tombstones) after confirming reality (Q-03).
 */
export class MassTombstoneAbortedError extends Error {
  readonly code = 'SYNC_MASS_TOMBSTONE_ABORTED' as const;
  constructor(
    message: string,
    readonly detail: { wouldTombstone: number; liveCount: number },
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// ADR-017 / DESIGN-007 Phase 3 — Plex library self-service errors (D-04/D-05).
// ---------------------------------------------------------------------------

/**
 * ADR-017 D-04: a user tried to self-share a library their Role does not grant. The domain
 * re-derives the fresh allowed set INSIDE the share transaction (TOCTOU guard) and throws
 * this BEFORE any Plex write — so a stale/forged client can never widen access.
 */
export class LibraryNotAllowedError extends Error {
  readonly code = 'LIBRARY_NOT_ALLOWED' as const;
}

/**
 * ADR-017 D-01: the app user's OIDC email has no matching Plex friend on the target server's
 * account, so there is no Plex account id to share to. NOT an invite flow (out of scope,
 * Q-06) — the user must already be a Plex friend of the server owner. Surfaced as
 * UNPROCESSABLE_CONTENT with an actionable message.
 */
export class PlexAccountUnmatchedError extends Error {
  readonly code = 'PLEX_ACCOUNT_UNMATCHED' as const;
}

/**
 * ADR-017 D-04/D-05: a Plex read/write (registry refresh, friend lookup, share apply) failed
 * upstream — surfaced to the client as BAD_GATEWAY. The original PlexError rides as `cause`.
 * The token is never echoed (the PlexError taxonomy keeps it header-only).
 */
export class PlexServerUnavailableError extends Error {
  readonly code = 'PLEX_SERVER_UNAVAILABLE' as const;
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
  }
}

/**
 * ADR-024 (live-validated 2026-07-06): a per-library add/remove was attempted while the user's
 * account is currently in the plex.tv all-libraries state (`allLibraries="1"` — share-everything
 * incl. future libraries). Applying an explicit single-library change would silently + permanently
 * demote the superset grant (new libraries would stop auto-appearing). No silent demotion ever:
 * `applyShare` throws this BEFORE any Plex write and the message directs the user to LEAVE All
 * first (`plex.setServerAll { on:false }` seeds the explicit list with their current full set — no
 * access loss), then manage individual libraries. Surfaced as UNPROCESSABLE_CONTENT.
 */
export class PlexAllStateError extends Error {
  readonly code = 'PLEX_ALL_STATE' as const;
}

// ---------------------------------------------------------------------------
// ADR-023 / DESIGN-010 — Trash section (Maintainerr) errors.
// ---------------------------------------------------------------------------

/**
 * ADR-023 D-04: a DESTRUCTIVE Trash path (expedite) re-ran the preflight `auditMaintainerr` and
 * the install did NOT look safe — a required integration is down, or the service is unreachable.
 * The orchestrator refuses BEFORE any Maintainerr write (fail closed). Surfaced as
 * PRECONDITION_FAILED with the failing checks named (never a raw error).
 */
export class MaintainerrUnsafeError extends Error {
  readonly code = 'MAINTAINERR_UNSAFE' as const;
  constructor(
    message: string,
    readonly detail?: { integrations?: Record<string, boolean>; reachable?: boolean },
  ) {
    super(message);
  }
}

/**
 * ADR-023 D-04: a Maintainerr read/write failed upstream (unreachable, non-2xx, schema drift) —
 * surfaced to the client as BAD_GATEWAY, exactly like ArrUpstreamError. The original ArrError
 * (the shared @hnet/arr HTTP taxonomy) rides along as `cause`. Fail closed.
 */
export class MaintainerrUpstreamError extends Error {
  readonly code = 'MAINTAINERR_UNAVAILABLE' as const;
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
  }
}

/**
 * ADR-023 / R-87: a Trash action reached a music (Lidarr) target. Music is NEVER deletable via
 * Trash — Maintainerr has no Lidarr integration and the estate keeps music undeletable. Rejected
 * at the orchestrator (defence in depth beneath the UI, which hides the shield for Lidarr items).
 */
export class TrashMusicUnsupportedError extends Error {
  readonly code = 'TRASH_MUSIC_UNSUPPORTED' as const;
}

// ---------------------------------------------------------------------------
// ADR-093 / DESIGN-052 D-07 (PLAN-072) — the Registry Gate refused a deletion.
// ---------------------------------------------------------------------------

/** Why the Registry Gate refused a `delete` (D-07): no ok refresh within 30 minutes, or a readable source of a
 *  current account is `never_read` or has been failing past its 24-hour carry. */
export type RegistryGateRefusal = 'stale' | 'account_unverified';

/** The Registry Gate refusal's user-facing wording (the Trash banner's `gate` copy, D-10 / D-25u). */
export const WATCHLIST_GATE_PAUSED_MESSAGE = 'Deletions are paused until watchlists can be checked.';

/**
 * ADR-093 C-04 / DESIGN-052 D-07: a destructive Trash path (the batch sweep, the manual Expire now, Expedite item and
 * all) asked the Registry Gate for a `delete` snapshot and the watchlists could not be verified. Nothing is deleted.
 * The scheduled sweep catches it and returns a clean `paused` report (D-14); every other path surfaces it as
 * PRECONDITION_FAILED with the banner's wording (the reason stays on the error and the gate's log line). `blocking` counts the sources that blocked (`account_unverified`); `ageMin` is
 * the newest ok refresh's age (null when there is none). Never carries a name or a title.
 */
export class WatchlistRegistryUnverifiedError extends Error {
  readonly code = 'WATCHLIST_REGISTRY_UNVERIFIED' as const;
  constructor(
    readonly reason: RegistryGateRefusal,
    readonly detail: { ageMin: number | null; blocking: number },
  ) {
    // D-25u / D-25bv — the message IS the banner's wording, nothing more: the reason and its detail ride on the error's
    // fields and on the gate's own log line (`[watchlist-registry] gate {reason, ageMin, blocking}`), never in the copy.
    super(WATCHLIST_GATE_PAUSED_MESSAGE);
  }
}

/** D-25cc — the copy the user sees when the web delete paths are held (PLAN-072 S4..S6). */
export const TRASH_WEB_DELETES_HELD_MESSAGE =
  'Deleting from Trash is on hold while watchlist protection is being verified. Nothing was deleted.';

/**
 * ADR-093 / DESIGN-052 D-25cc / PLAN-072 S4: Expedite (item and all) and the manual Expire now refuse while the web pod
 * runs with `TRASH_WEB_DELETES_HELD` set, the web half of holding every real deletion until the live verification (S6)
 * is green; the sweep CronJob is suspended for the other half. Nothing was read or deleted. PRECONDITION_FAILED.
 */
export class TrashWebDeletesHeldError extends Error {
  readonly code = 'TRASH_WEB_DELETES_HELD' as const;
  constructor() {
    super(TRASH_WEB_DELETES_HELD_MESSAGE);
  }
}

/** D-25cc — `TRASH_WEB_DELETES_HELD` is on for `1`, `true` or `yes` (any case); anything else, or absent, is off. */
export function trashWebDeletesHeldFromEnv(env: Record<string, string | undefined> = process.env): boolean {
  const v = env.TRASH_WEB_DELETES_HELD?.trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

/** D-25av — Expedite's *arr-down refusal, the copy the user sees. */
export const RELEASE_IDENTITY_UNAVAILABLE_MESSAGE =
  'Radarr or Sonarr did not answer, so nothing was deleted. Try again when the media apps respond normally.';

/**
 * ADR-093 C-07 / DESIGN-052 D-14 / D-25ai / D-25bu: Expedite's identity reads failed three times in a row (Radarr or
 * Sonarr did not answer), so nothing was recorded, blocked or deleted. Its own appCode (never the Fix path's
 * ARR_UPSTREAM_UNAVAILABLE, whose copy is the media manager's); BAD_GATEWAY on the wire.
 */
export class ReleaseIdentityUnavailableError extends Error {
  readonly code = 'RELEASE_BLOCK_ARR_UNAVAILABLE' as const;
  constructor() {
    super(RELEASE_IDENTITY_UNAVAILABLE_MESSAGE);
  }
}

/**
 * DESIGN-052 D-14 — the web `expire` mutation (the manual Expire now) ran a sweep that PAUSED cleanly: the Registry
 * Gate refused (`gate`), or — PLAN-072 S2 part 2 — the Release Block could not be written and read back
 * (`release_block`). Nothing was deleted and no status row was written (the scheduled sweep owns it). Surfaced as
 * PRECONDITION_FAILED with the banner's wording; `step` is the reason code.
 */
export class TrashSweepPausedError extends Error {
  readonly code = 'TRASH_SWEEP_PAUSED' as const;
  constructor(
    readonly reason: 'gate' | 'release_block',
    readonly step: string,
  ) {
    super(
      reason === 'gate'
        ? WATCHLIST_GATE_PAUSED_MESSAGE
        : 'Deletions are paused until removals can be done safely.',
    );
  }
}

/**
 * ADR-094 / DESIGN-046 D-14: the queue janitor could not write and read back its release block (the "must not contain"
 * profile on Lidarr) before a `manual_match` removal. Nothing is removed for that download this run; the next run tries
 * again. `step` as for the Release Block. Internal to the janitor run (never surfaced over tRPC); carries the instance
 * and the step, never a term or a title.
 */
export class JanitorReleaseBlockError extends Error {
  readonly code = 'JANITOR_RELEASE_BLOCK_FAILED' as const;
  constructor(
    readonly instance: 'sonarr' | 'radarr' | 'lidarr',
    readonly step: ReleaseBlockStep,
    options?: { cause?: unknown },
  ) {
    super(`release block ${step} failed on ${instance}`, options);
  }
}

/** DESIGN-052 D-13 / D-21 — where the Release Block writer failed: a term outside the grammar (`validate`), the
 *  profile write (`put`, including its GET), the read-back (`read_back`), or a copied profile (`duplicate_profile`).
 *  ADR-097 / D-27 adds `exclusion`: the Title Exclusion before Phase A could not be written and read back (the
 *  TitleExclusionError is the cause; nothing was recorded or deleted, and no profile was touched). ADR-117 / D-29
 *  adds `cap`: a delete path or the backfill would need an older term pruned to fit under the cap, which they never
 *  do (nothing was written to the profile). */
export type ReleaseBlockStep = 'validate' | 'put' | 'read_back' | 'duplicate_profile' | 'exclusion' | 'cap';

/** ADR-097 / DESIGN-052 D-27 — where the Title Exclusion writer failed: a target without the *arr's key or a title
 *  (`validate`), the exclusion list read (`read`), a `POST` (`write`), or the read-back (`read_back`). */
export type TitleExclusionStep = 'validate' | 'read' | 'write' | 'read_back';

/**
 * ADR-097 / DESIGN-052 D-27: the import-list exclusion of a title Trash is about to delete could not be written and read
 * back on Radarr or Sonarr. On the delete paths it becomes a ReleaseBlockError with step `exclusion` (the sweep pauses,
 * Expedite refuses; nothing is deleted); the backfill stops that *arr and reports it. Carries the *arr and the step,
 * never a title.
 */
export class TitleExclusionError extends Error {
  readonly code = 'TITLE_EXCLUSION_FAILED' as const;
  constructor(
    readonly arrKind: 'radarr' | 'sonarr',
    readonly step: TitleExclusionStep,
    options?: { cause?: unknown },
  ) {
    super(`title exclusion ${step} failed on ${arrKind}`, options);
  }
}

/**
 * ADR-093 C-07 / DESIGN-052 D-13 / D-14: the Release Block (the app's "must not contain" release profile on Radarr or
 * Sonarr) could not be written and read back before a delete. Nothing is deleted this time: the in-flight records turn
 * `abandoned`. The scheduled sweep returns a clean `paused_release_block` report; Expedite and the manual Expire now
 * answer PRECONDITION_FAILED with the banner's wording. Carries the *arr and the step, never a term or a title.
 */
export class ReleaseBlockError extends Error {
  readonly code = 'RELEASE_BLOCK_FAILED' as const;
  /**
   * D-25cd — the profile write may have reached the *arr: a `read_back` failure (the write answered), or a `put` whose
   * POST or PUT was sent and whose answer was lost or refused. False for `validate`, `duplicate_profile` and a `put`
   * that failed on the profile list GET before any write was sent.
   */
  readonly mayHaveWritten: boolean;
  constructor(
    readonly arrKind: 'radarr' | 'sonarr',
    readonly step: ReleaseBlockStep,
    options?: { cause?: unknown; sent?: boolean },
  ) {
    super('Deletions are paused until removals can be done safely.', options);
    this.mayHaveWritten = step === 'read_back' || (step === 'put' && options?.sent !== false);
  }
}

/**
 * ADR-093 C-10 / DESIGN-052 D-16: after a rule-group save, a read-back of the group found the safety-relevant flags
 * (`listExclusions`, `forceSeerr`, `arrAction`, the server ids, `deleteAfterDays`) not as intended. The save may have
 * landed partly; the admin sees the failure and the Maintainerr safety audit catches the state. Surfaced as
 * BAD_GATEWAY. `fields` names the drifted flags (never a value).
 */
export class MaintainerrRuleDriftError extends Error {
  readonly code = 'MAINTAINERR_RULE_DRIFT' as const;
  constructor(
    readonly ruleGroupId: number,
    readonly fields: string[],
  ) {
    super(`The rule was saved, but Maintainerr did not keep these settings: ${fields.join(', ')}.`);
  }
}

// ---------------------------------------------------------------------------
// ADR-025 / DESIGN-011 — Trash curation pipeline (batch state machine) errors.
// ---------------------------------------------------------------------------

/**
 * ADR-025 C-01: a batch transition or precondition was illegal — green-light on a batch not in
 * `admin_review`, cancel on an already-terminal batch, expire on a batch that is not
 * `leaving_soon`/not-yet-expired, or a save flip whose phase does not match the batch state. The
 * state machine refuses (fail closed) BEFORE any external write. Surfaced as CONFLICT.
 */
export class TrashBatchStateError extends Error {
  readonly code = 'TRASH_BATCH_STATE' as const;
}

/**
 * ADR-025 C-01 (Q-01): a batch could not be created because an OPEN (draft/admin_review/
 * leaving_soon) batch already exists for that media kind — one live batch per kind. Also raised
 * when the DB partial-unique index trips a race. Surfaced as CONFLICT.
 */
export class TrashBatchOpenError extends Error {
  readonly code = 'TRASH_BATCH_ALREADY_OPEN' as const;
}

/**
 * ADR-025: create-batch found no actionable pending items to snapshot (nothing for that kind, or
 * every candidate lacks a Maintainerr id). No empty batch is created. Surfaced as
 * UNPROCESSABLE_CONTENT.
 */
export class TrashBatchEmptyError extends Error {
  readonly code = 'TRASH_BATCH_EMPTY' as const;
}

/**
 * ADR-025 / DESIGN-011 D-05: an un-save was attempted during the OPEN `leaving_soon` window against
 * a save that is NOT the caller's own, by a caller who does not hold `manage_batches`/admin. During
 * the family save window a `save_leaving_soon` holder may release ONLY their own rescue; releasing
 * another family member's rescue needs a batch manager. Enforced server-side in the
 * `setBatchItemSaved` writer BEFORE any external Maintainerr write (the poster wall scopes this
 * client-side, but the domain is authoritative — AC-13). Surfaced as FORBIDDEN.
 */
export class TrashSaveNotOwnedError extends Error {
  readonly code = 'TRASH_SAVE_NOT_OWNED' as const;
}

// ---------------------------------------------------------------------------
// ADR-050 / DESIGN-012 D-10 (PLAN-034) — Bulletin Helpdesk ticket errors. (The ADR-026 Messages
// board errors — MESSAGE_NOT_OWNED / MESSAGE_MODERATED — retired with the board itself.)
// ---------------------------------------------------------------------------

/**
 * ADR-050: the requested ticket state transition is not a legal edge of TICKET_TRANSITIONS
 * (self-transition, anything out of the terminal `complete`, or `rejected` to anywhere but
 * `open`). Thrown by `transitionTicket` under the row lock BEFORE any write. Surfaced as CONFLICT
 * (the ticket's current state precludes the move — mirrors FIX_INVALID_TRANSITION).
 */
export class InvalidTicketTransitionError extends Error {
  readonly code = 'TICKET_INVALID_TRANSITION' as const;
}

/**
 * ADR-061 / DESIGN-032 D-03 (PLAN-038) — an inconsistent ticket media LOCATOR (kind vs the linked
 * item's *arr, a leaf without its child id, a season without its number, a target without a media
 * link). Thrown BEFORE any write; surfaced as BAD_REQUEST.
 */
export class InvalidTicketTargetError extends Error {
  readonly code = 'TICKET_INVALID_TARGET' as const;
}

// ---------------------------------------------------------------------------
// ADR-045 / DESIGN-023 (PLAN-026) — Authentik role-portal errors.
// ---------------------------------------------------------------------------

/**
 * THE GUARDRAIL (ADR-045 C-02): a membership write was attempted against a group NOT in the owned-groups
 * allowlist. The domain orchestrator throws this BEFORE any external Authentik call, so the app can never
 * touch an authentik-admin-managed group (authentik Admins, mfa-exempt, …). Surfaced as FORBIDDEN. This
 * is the negative-path invariant proven by unit test AND live spot-check.
 */
export class AuthentikGroupNotOwnedError extends Error {
  readonly code = 'AUTHENTIK_GROUP_NOT_OWNED' as const;
  constructor(readonly groupName: string) {
    super(
      `refusing to write membership for '${groupName}': not in the owned-groups allowlist ` +
        `(the app manages only the groups it owns; edit the allowlist to opt a group in)`,
    );
  }
}

/** The Authentik API was unreachable/failed during a portal read or write (wraps the typed cause). */
export class AuthentikUnavailableError extends Error {
  readonly code = 'AUTHENTIK_UNAVAILABLE' as const;
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
  }
}

/** The Open WebUI group API was unreachable/failed during a synced-tier provision (wraps the cause). */
export class OwuiUnavailableError extends Error {
  readonly code = 'OWUI_UNAVAILABLE' as const;
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
  }
}

/** A synced-tier operation was requested for a role that is not (or can't be) a synced tier. */
export class SyncedTierInvalidError extends Error {
  readonly code = 'SYNCED_TIER_INVALID' as const;
}

// ---------------------------------------------------------------------------
// ADR-055 / DESIGN-028 (PLAN-044) — Integration (Goodreads requests MVP) errors.
// ---------------------------------------------------------------------------

/**
 * linkIntegration could not extract a Goodreads user id from the profile reference the user entered.
 * A Goodreads profile URL looks like `https://www.goodreads.com/user/show/12345-name` (or a bare numeric
 * id); anything else is refused BEFORE any row is written. Surfaced as UNPROCESSABLE_CONTENT with an
 * actionable message (never the raw input echoed unbounded).
 */
export class InvalidGoodreadsProfileError extends Error {
  readonly code = 'GOODREADS_PROFILE_INVALID' as const;
}

/**
 * A LazyLibrarian read/write failed upstream while serving a request (a manual "Search again" push) —
 * surfaced to the client as BAD_GATEWAY, exactly like ArrUpstreamError. The original LazyLibrarianError
 * rides along as `cause`; the API key is never echoed (the taxonomy keeps it query-only + redacted).
 */
export class LazyLibrarianUpstreamError extends Error {
  readonly code = 'LAZYLIBRARIAN_UNAVAILABLE' as const;
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
  }
}

/**
 * ADR-056 (PLAN-046) — a Kapowarr read/write failed upstream while serving a request (a comic force-search
 * push, or a routing add) — surfaced to the client as BAD_GATEWAY, exactly like LazyLibrarianUpstreamError.
 * The original KapowarrError rides along as `cause`; the API key is never echoed (the taxonomy keeps it
 * query-only + redacted). NOTE: the goodreads-sync routing pass SWALLOWS this per-comic (logged; the request
 * stays for the next run) — only the USER-initiated force-search surfaces it.
 */
export class KapowarrUpstreamError extends Error {
  readonly code = 'KAPOWARR_UNAVAILABLE' as const;
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
  }
}

/**
 * DESIGN-035 D-17 — a NON-ADMIN tried to create/add a collection whose resolved membership exceeds
 * `collection_size_cap` (default 25). Acquisition is ON for collections, so an unbounded collection
 * would flood the *arrs; the guard throws this BEFORE any confined provider write, carrying the
 * offending size + the live cap so the client can render the over-cap Modal (which files the
 * admin-override ticket). Admins bypass the cap outright and never see this. Surfaced as
 * UNPROCESSABLE_CONTENT (the SearchCapExceededError sibling — a well-formed request the estate
 * refuses on policy grounds).
 */
export class CollectionSizeCapError extends Error {
  readonly code = 'COLLECTION_SIZE_CAP_EXCEEDED' as const;
  constructor(
    message: string,
    readonly detail: { size: number; cap: number },
  ) {
    super(message);
  }
}

function pgErrorCode(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string') return code;
  // Some wrappers (and future drizzle versions) surface the pg error as `cause`.
  const cause = (err as { cause?: unknown }).cause;
  return cause === undefined ? undefined : pgErrorCode(cause);
}

/** SQLSTATE 23514 — CHECK constraint violation. */
export function isPostgresCheckViolation(err: unknown): boolean {
  return pgErrorCode(err) === '23514';
}

/** SQLSTATE 23505 — UNIQUE constraint violation. */
export function isPostgresUniqueViolation(err: unknown): boolean {
  return pgErrorCode(err) === '23505';
}

/** SQLSTATE 23503 — FOREIGN KEY constraint violation. */
export function isPostgresForeignKeyViolation(err: unknown): boolean {
  return pgErrorCode(err) === '23503';
}

/** DESIGN-056: a normal list/request input refusal, suitable for a BAD_REQUEST response. */
export class BookListRefusedError extends Error {
  readonly code = 'BOOK_LIST_REFUSED' as const;
}
