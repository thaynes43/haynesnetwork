// DESIGN-001 D-02 — enum value sets. Enums are `text` + CHECK constraint in SQL
// (not Postgres enum types); these const arrays are the single source of truth,
// typed into columns via `$type<...>()`.

// ADR-012 — roles are DB-backed rows (the `roles` table), no longer a fixed enum.
// "who assigned a role" is still one of these kinds (a user never sets their own role).
export const ROLE_INITIATOR_KINDS = ['system', 'admin'] as const; // R-02 system, R-04 admin
export type RoleInitiatorKind = (typeof ROLE_INITIATOR_KINDS)[number];

export const PERMISSION_AUDIT_ACTIONS = [
  'create_role',
  'update_role',
  'delete_role', // ADR-012 role management (supersedes the tag/grant/family actions)
  'create_app',
  'update_app',
  'delete_app', // R-11 catalog edits
  'update_role_libraries', // ADR-017 D-07 — a role's Plex library grants were replaced
  'update_section_permission', // ADR-021 C-02 — a role's section access level was changed
  'update_trash_actions', // ADR-023 C-03 — a role's fine-grained Trash action grants were replaced
  'update_app_setting', // ADR-025 C-06 — a generic app_settings key was changed (skip-gate, window default)
  'update_message_actions', // ADR-026 C-04 — a role's fine-grained Bulletin message action grants were replaced
  'update_role_metrics_level', // ADR-037 C-01 — a role's metrics access level (full|limited) was changed
  'assign_pending_role', // ADR-045 C-05 (PLAN-026) — a role was assigned to an Authentik-only identity that has no app user row yet; the intent is parked in pending_role_assignments and consumed on that identity's first app login
  'update_bulletin_views', // ADR-049 C-01 (PLAN-027) — a role's Bulletin SUB-VIEW visibility grants (feed/messages) were replaced
  // ADR-055 / DESIGN-028 (PLAN-044 — Goodreads requests MVP) — the three USER-initiated Integration
  // actions that co-write a permission_audit row (actorId = the acting user; roleId null — these are NOT
  // role/permission mutations; subjectUserId = the same user). Sync-driven mutations of the integration
  // read-model (shelf-item upsert, request minting, LL-status reconcile) write NO audit row (the
  // synced-content exemption, exactly like books_items / media_items). `link_integration` /
  // `unlink_integration` record a user linking / unlinking an external account; `request_book_search`
  // records a manual "Search again" on a Missing book request (the confined LazyLibrarian `searchBook` write).
  'link_integration',
  'unlink_integration',
  'request_book_search',
  // ADR-062 / DESIGN-033 (PLAN-041) — the books Fix (audited request) + its grant management.
  'request_book_fix',
  'update_book_actions',
  // ADR-059 / DESIGN-030 (PLAN-048 — Activity / In-Flight) — the two USER-initiated Activity actions on
  // an import failure that co-write a permission_audit row (actorId = the acting Admin/granted user;
  // roleId null — these are NOT role/permission mutations; subjectUserId null — they target a media
  // pipeline item, not a user). `activity_retry_import` records a retry of a stuck import (the confined
  // LazyLibrarian `forceProcess`); `activity_force_search` records a force re-search (the confined
  // `searchBook`, the recordManualSearch precedent). The `activity-scan` sync mode's failure upsert is
  // UNaudited (synced/derived — the mam_gate_state class).
  'activity_retry_import',
  'activity_force_search',
  // ADR-059 / DESIGN-030 (PLAN-048) — a role's fine-grained Activity action grants were replaced (the
  // update_trash_actions analog; written by setRoleActivityActions with before/after action lists).
  'update_activity_actions',
  // ADR-070 / DESIGN-043 (PLAN-052 — collection manager). `update_collection_actions` records a role's
  // fine-grained collection action grants being replaced (the update_book_actions analog; written by
  // setRoleCollectionActions). `create_collection_suggestion` / `review_collection_suggestion` are the
  // RETIRED suggest→approve audit actions (ADR-072 killed the flow, migration 0069) — kept in the enum so
  // the CHECK never rejects the append-only history rows those events already wrote; no new code emits them.
  'update_collection_actions',
  'create_collection_suggestion',
  'review_collection_suggestion',
  // ADR-072 / DESIGN-043 D-03/D-11 (PLAN-052 PR4a — direct-add) — the direct collection writes.
  // `upsert_collection` records a user adding/editing a collection directly (actorId = the acting user;
  // roleId null — not a role mutation; subjectUserId = the same user). `delete_collection` records an admin
  // deleting a collection recipe. Both co-write in the SAME tx as the confined provider write's stamp
  // (the crash-safe idempotent-PUT idiom — the external write lands first, then the same-tx audit).
  'upsert_collection',
  'delete_collection',
  // ADR-080 (PLAN-041 Gap B — per-role media-action budgets) — a role's hourly media-action budget
  // (`role_media_action_budgets.fix_per_hour`) was set. Written by the setRoleMediaActionBudget
  // single-writer with { role_name, before, after } in the SAME tx (hard rule 6); the Admin role has
  // no editable budget (it bypasses). Migration 0073 rebuilds the permission_audit action CHECK to admit it.
  'update_media_action_budget',
  // ADR-112 C-02 / DESIGN-055 D-12 (PLAN-077 P3) — staff marked a Seerr issue fixed by hand, or changed or cleared its
  // staff note. Written by the setSeerrIssueStaffNote single-writer with { seerrIssueId, before, after } in the SAME tx
  // as the seerr_issues update (hard rule 6). Migration 0100 rebuilds the permission_audit action CHECK to admit it.
  'update_seerr_issue_note',
  // ADR-110 C-08 / DESIGN-055 D-05 (PLAN-077 P4) — staff removed an active Mislabel Block term (the series is no longer
  // blocked from that release group). Written by the removeMislabelTerm single-writer with { seriesId, releaseGroup,
  // term } in the SAME tx as the mislabel_block_terms update and after the profile read-back (hard rule 6). Migration
  // 0101 rebuilds the permission_audit action CHECK to admit it.
  'remove_mislabel_term',
  // DESIGN-055 D-16 step 3 (OpenProject #1615): a press of Fix met an obstacle that staff may have to hear about. Written by the
  // one-press-fix single-writer with { cause, mediaItemId, first, why, ticketId }, in the SAME tx as the ticket when it files one, which is also
  // how that ticket is found again. Migration 0122 rebuilds the permission_audit action CHECK to admit it.
  'one_press_fix_obstacle',
] as const;
export type PermissionAuditAction = (typeof PERMISSION_AUDIT_ACTIONS)[number];

// ---------------------------------------------------------------------------
// ADR-059 / DESIGN-030 (PLAN-048 — Activity / In-Flight) — the fine-grained Activity ACTION grants,
// layered on the (universal, ungated) Library section exactly as TRASH_ACTIONS layer on `trash`. A ROW in
// role_activity_action_grants = the action is GRANTED (presence is the grant; no boolean — ADR-023 C-03);
// an is_admin role implies EVERY action with NO rows. R2: import-failure actions ship Admin-only; a role
// row opens one to others later. text+CHECK, single source of truth for the TS type + the SQL CHECK.
// ---------------------------------------------------------------------------
export const ACTIVITY_ACTIONS = [
  'retry_import', // re-run the importer for a stuck download (LazyLibrarian forceProcess)
  'force_research', // force a fresh search for a dead-end grab (searchBook)
] as const;
export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];

// ADR-059 / DESIGN-030 — the failure CLASS of an activity_import_failures row (the UI + actions switch on
// it). `stranded_import` = downloaded/completed at the client but never imported (the OPS-013 §11 42-book
// incident — LL row still Snatched while SAB shows Completed); `postprocess_failed` = the importer ran and
// failed (LL `Failed`/`DLResult`); `download_failed` = the download itself failed (SAB dead nzb / par2);
// `import_blocked` = a content/type mismatch the importer refuses (an ebook grab against an audiobook want).
// text+CHECK, single source of truth for the TS type + the activity_import_failures CHECK.
export const ACTIVITY_FAILURE_KINDS = [
  'stranded_import',
  'postprocess_failed',
  'download_failed',
  'import_blocked',
] as const;
export type ActivityFailureKind = (typeof ACTIVITY_FAILURE_KINDS)[number];

// ADR-045 / DESIGN-023 (PLAN-026) — the Authentik group-portal write ledger. haynesnetwork writes
// Authentik group MEMBERSHIP for the groups it OWNS (the owned-groups allowlist), and pre-creates the
// synced-tier group in Authentik AND Open WebUI. Because these are EXTERNAL side-effects (Authentik /
// OWUI REST), they cannot co-commit with a local DB row — so, exactly like plex_share_audit (BC-04),
// each successful external write appends one authentik_group_audit row AFTER the apply (never a
// permission_audit row). `add_member`/`remove_member` flip owned-group membership; `create_group`
// pre-creates the Authentik tier group; `ensure_owui_group` pre-creates the same-named Open WebUI group.
export const AUTHENTIK_GROUP_AUDIT_ACTIONS = [
  'add_member',
  'remove_member',
  'create_group',
  'ensure_owui_group',
] as const;
export type AuthentikGroupAuditAction = (typeof AUTHENTIK_GROUP_AUDIT_ACTIONS)[number];

// ADR-045 / DESIGN-023 (PLAN-026) — the Authentik user `type` values observed live 2026-07-10 against
// `GET /api/v3/core/users/`: `external` (Plex-source social-login identities, path goauthentik.io/sources/*),
// `internal` (native Authentik accounts), `internal_service_account` (outposts + the hnet-portal SA). The
// authentik_users mirror stores this so /admin/users can render a source badge without re-deriving it.
export const AUTHENTIK_USER_TYPES = ['external', 'internal', 'internal_service_account'] as const;
export type AuthentikUserType = (typeof AUTHENTIK_USER_TYPES)[number];

// ---------------------------------------------------------------------------
// DESIGN-005 Phase 2 — media ledger enums (D-05, D-07, D-09, D-10, D-11).
// The permission_audit action CHECK above is untouched by Phase 2 (D-12: BC-03
// aggregates are their own audit records).
// ---------------------------------------------------------------------------

export const ARR_KINDS = ['sonarr', 'radarr', 'lidarr'] as const; // DDD-001 T-22
export type ArrKind = (typeof ARR_KINDS)[number];

/**
 * ADR-095 / DESIGN-046 D-16 — the SOURCES the queue janitor reads beyond the three *arrs, through the source adapter
 * seam (D-15): LazyLibrarian (books and audiobooks, via its grab log and SABnzbd) and Kapowarr (comics). Bazarr,
 * Prowlarr, Seerr, slskd/soularr, goodreads-sync and ytdrivarr have no stuck download queue and are out of scope.
 */
export const QUEUE_CLEANUP_SOURCE_INSTANCES = ['lazylibrarian', 'kapowarr'] as const;
export type QueueCleanupSourceInstance = (typeof QUEUE_CLEANUP_SOURCE_INSTANCES)[number];

/**
 * ADR-095 / DESIGN-046 D-16 — every instance the queue janitor reads, in report order: the three *arrs (their own
 * path, D-02..D-14) then the suite sources. The arr_queue_cleanup_actions.instance CHECK is built from this list
 * (migration 0085). `ArrKind` stays the key of the *arr-only surfaces (the janitor release block, the *arr env).
 */
export const QUEUE_CLEANUP_INSTANCES = [...ARR_KINDS, ...QUEUE_CLEANUP_SOURCE_INSTANCES] as const;
export type QueueCleanupInstance = (typeof QUEUE_CLEANUP_INSTANCES)[number];

// ---------------------------------------------------------------------------
// ADR-046 / DESIGN-024 (PLAN-023 — Books & Audiobooks) — the books ledger enums. Books are a
// SEPARATE ledger from the *arr media_items (they have no monitored/quality/root-folder/Fix
// semantics — ADR-046 rejects overloading media_items); they get their own books_items mirror.
// text+CHECK, these const arrays are the single source of truth for the TS types + the SQL CHECKs.
// ---------------------------------------------------------------------------

/** The two book servers of record (books_items.source). Kavita serves Books+Comics; ABS serves Audio Books. */
export const BOOKS_SOURCES = ['kavita', 'audiobookshelf'] as const;
export type BooksSource = (typeof BOOKS_SOURCES)[number];

/** The app media kind of a books_items row (books_items.media_kind) — the three Library sub-tabs. */
export const BOOKS_MEDIA_KINDS = ['book', 'comic', 'audiobook'] as const;
export type BooksMediaKind = (typeof BOOKS_MEDIA_KINDS)[number];

/**
 * ADR-066 / DESIGN-038 D-01 (PLAN-051 — books collections mirror) — the KIND of a mirrored books
 * collection (`books_collections.kind`). A Kavita READING LIST is a distinct id space from Kavita
 * collections (both mirror; reading lists render as ORDERED collections — PLAN-051 Q-01), so kind
 * is part of the row identity `(source, external_id, kind)`. ABS exposes only `collection`.
 * text+CHECK; this const array is the single source of truth for the TS type + the SQL CHECK.
 */
export const BOOKS_COLLECTION_KINDS = ['collection', 'reading_list'] as const;
export type BooksCollectionKind = (typeof BOOKS_COLLECTION_KINDS)[number];

export const LEDGER_EVENT_TYPES = [
  'grabbed',
  'imported',
  'deleted',
  'download_failed', // from *arr history (normalized per the D-07 map)
  'requested', // from Seerr
  'fix_requested',
  'fix_actioned',
  'fix_completed',
  'fix_failed', // Fix lifecycle (D-09)
  'restored', // Restore write-back (D-16)
  'search_requested', // Force Search — search-only action for missing content (D-17; migration 0004)
  // ADR-023 / DESIGN-010 — Trash (Maintainerr) attribution markers (migration 0016). Each is an
  // app-initiated Trash action, source 'maintainerr': trash_excluded (Save/whitelist an item to
  // Maintainerr's exclusion list), trash_expedited (an item's deletion was hastened via the
  // collection handler), trash_restored (a recently-deleted item was re-added via executeRestore).
  'trash_excluded',
  'trash_expedited',
  'trash_restored',
  // ADR-025 / DESIGN-011 — Trash CURATION PIPELINE (migration 0017). A batch's state-machine
  // transition (create / green-light / cancel / expiry-complete) appends one of these with the
  // before/after state + per-item counts in the payload (mediaItemId null — it is batch-scoped,
  // not tied to one media item). Per-item deletions during the expiry sweep reuse 'trash_expedited'
  // (same intent-first discipline); item saves/unsaves reuse 'trash_excluded' + the dedicated
  // trash_batch_saves tuning table — so only this one new type is added.
  'trash_batch_transition',
  // ADR-031 / DESIGN-014 (PLAN-014 space-driven policy). The space-policy sync mode PROPOSES a batch
  // (never deletes) when a media array is over its space target; it appends this batch-scoped event
  // (mediaItemId null) explaining WHY — payload carries { batchId, mediaKind, array, usedPct, target,
  // candidateCount, candidateBytes, gateSkipped } — so Bulletin/Activity can show "policy proposed a
  // batch". Migration 0022 rebuilds the ledger_events.event_type CHECK to admit it.
  'trash_space_policy',
  // ADR-109 C-04 / DESIGN-055 D-02 (PLAN-077 P2) — the Repair Request lifecycle (migration 0099): `repair_requested`
  // commits with the pending repair_requests row, before any *arr call; `repair_completed` when the read-back shows the
  // remedy landed (an import: the target has the imported file); `repair_failed` when the *arr refused or the command
  // failed. Payload { repairRequestId, kind, ... }.
  'repair_requested',
  'repair_completed',
  'repair_failed',
  // ADR-109 C-04 / DESIGN-055 D-02, D-06 (PLAN-077 P5, migration 0103) — a person opened the Release Pick's list (one
  // live interactive search for one missing episode or movie): one unit of the arr pool's hourly budget. Payload
  // { releaseListId, scope, targetArrChildId, seasonNumber, targetLabel, counts }. Written with its release_pick_lists
  // row, in one transaction (packages/domain/src/release-pick.ts).
  'release_list_requested',
] as const;
export type LedgerEventType = (typeof LEDGER_EVENT_TYPES)[number];

// ADR-023 / DESIGN-010 — 'maintainerr' joins the source set: Trash's exclusion/expedite/restore
// markers are attributed to Maintainerr (the deletion system of record). migration 0016.
export const LEDGER_EVENT_SOURCES = [
  'sonarr',
  'radarr',
  'lidarr',
  'seerr',
  'app',
  'maintainerr',
] as const;
export type LedgerEventSource = (typeof LEDGER_EVENT_SOURCES)[number];

export const FIX_REASONS = [
  'wont_play_corrupt',
  'wrong_language',
  'wrong_version_quality',
  'missing_subtitles',
  'wrong_content',
  'other',
] as const; // R-45; DDD-001 T-30
export type FixReason = (typeof FIX_REASONS)[number];
/**
 * DESIGN-055 D-16 (ADR-130, migration 0119) — what `fix_requests.reason` may hold: a reason a person picks (FIX_REASONS,
 * the list every dialog and input check reads) or `auto`, the one-press Fix, whose diagnosis is on its Fix Run.
 */
export const FIX_REQUEST_REASONS = [...FIX_REASONS, 'auto'] as const;
export type FixRequestReason = (typeof FIX_REQUEST_REASONS)[number];

export const FIX_STATUSES = [
  'pending',
  'actioned',
  'search_triggered',
  'failed',
  'completed',
  // Two terminal outcomes for fixes that never reach a confirmed import (migration 0025 relaxes
  // the status CHECK): 'timed_out' is the never-stuck safety net — a fix (incl. fire-and-forget
  // bazarr_subtitle fixes, which completeFixRequests deliberately never closes) auto-closes after
  // FIX_TIMEOUT_HORIZON_MS (48h) so it stops blocking the one-open-fix-per-target rule. Neither is
  // an OPEN_FIX_STATUS, so both release the block. 'closed_manually' is the admin/requester escape
  // hatch (fix.close). Both are honest: we stopped tracking, we did NOT claim completed/failed.
  'timed_out',
  'closed_manually',
] as const; // Fix Lifecycle, DDD-001 T-43
export type FixStatus = (typeof FIX_STATUSES)[number];

// AC-07 (blocklist_search) vs AC-08 (delete_search); ADR-016/D-19 added 'bazarr_subtitle'
// — the missing_subtitles Fix routes to Bazarr's subtitle search (no blocklist, no delete,
// no *arr re-grab; the media file is untouched). Migration 0009 relaxes the CHECK.
// 'checked_swap' (ADR-130 / DESIGN-055 D-16, migration 0119): a Fix Run replaces the file, old one kept until the end.
export const FIX_PATHS = ['blocklist_search', 'delete_search', 'bazarr_subtitle', 'checked_swap'] as const;
export type FixPath = (typeof FIX_PATHS)[number];

// DESIGN-005 D-09 (hierarchy-actions amendment) — the SCOPE a Fix Request targets.
// 'item' = the radarr movie / whole unit (child null); 'episode' / 'album' = a single
// sonarr episode / lidarr album (child id set); 'season' = a whole sonarr season
// (target_season set, child null). Whole-show / whole-artist are Force-Search-only
// (no fix_requests row — DESIGN-005 D-15), so they are NOT scopes here.
export const FIX_TARGET_SCOPES = ['item', 'season', 'episode', 'album'] as const;
export type FixTargetScope = (typeof FIX_TARGET_SCOPES)[number];

/**
 * ADR-130 / DESIGN-055 D-16 (migration 0119) — a Fix Run's states. The open ones are resumed by the `episode-fix` worker;
 * the rest are final.
 */
export const EPISODE_FIX_OPEN_STATES = [
  'diagnosing',
  'remedy',
  'choosing',
  'grabbing',
  'downloading',
  'staging',
  'checking',
  'rejecting',
  'exchanging',
  'cleaning',
] as const;
export const EPISODE_FIX_FINAL_STATES = ['completed', 'not_fixed', 'stopped', 'superseded', 'needs_staff'] as const;
export const EPISODE_FIX_STATES = [...EPISODE_FIX_OPEN_STATES, ...EPISODE_FIX_FINAL_STATES] as const;
export type EpisodeFixOpenState = (typeof EPISODE_FIX_OPEN_STATES)[number];
export type EpisodeFixFinalState = (typeof EPISODE_FIX_FINAL_STATES)[number];
export type EpisodeFixState = (typeof EPISODE_FIX_STATES)[number];

/** How one tried release ended: the new file, failed a check, never arrived or could not be staged, or given up. */
export const EPISODE_FIX_ATTEMPT_OUTCOMES = ['used', 'rejected', 'failed', 'abandoned'] as const;
export type EpisodeFixAttemptOutcome = (typeof EPISODE_FIX_ATTEMPT_OUTCOMES)[number];

export const RESTORE_RUN_STATUSES = [
  'running',
  'completed',
  'completed_with_errors',
  'failed',
] as const;
export type RestoreRunStatus = (typeof RESTORE_RUN_STATUSES)[number];

export const SYNC_SOURCES = ['sonarr', 'radarr', 'lidarr', 'seerr'] as const;
export type SyncSource = (typeof SYNC_SOURCES)[number];

// ADR-018 / DESIGN-008 D-03 — 'metadata-refresh' is the metadata-enrichment harvest mode
// (ratings/genres/runtime/posters from the *arrs, watch-stats from Tautulli, computed props
// from Maintainerr, holes from direct TMDB/TVDB). It is a DISTINCT run from full/incremental
// sync (which never touch media_metadata); sync_runs.run_kind is CHECK-constrained to this set,
// so migration 0012 relaxes that CHECK when this value lands.
// ADR-025 / DESIGN-011 — 'trash-batch-sweep' is the batch-expiry sync mode: it acts ONLY on
// `leaving_soon` trash_batches whose save window has expired, deleting survivors via the existing
// per-item guarded loop (live exclusions + guardian + SAFE audit re-run at sweep time). It touches
// NO *arr source (it drives Maintainerr), so it never writes a sync_runs row — its audit trail is
// the ledger (trash_batch_transition + trash_expedited) + the batch columns, exactly like expedite.
// It joins SYNC_RUN_KINDS so the CLI `--mode` parser + `SyncMode` accept it (migration 0017 rebuilds
// the sync_runs.run_kind CHECK to keep the const array and CHECK in parity).
// ADR-031 / DESIGN-014 — 'space-policy' is the space-driven PROPOSAL sync mode: it reads
// getUtilization() and, for each array over its space target with no open batch for the backing
// kind(s), PROPOSES a draft batch (createBatchFromPending — the normal admin_review path; it NEVER
// greenlights, NEVER sweeps). Like trash-batch-sweep it touches NO *arr source (it reads *arr
// /diskspace + drives Maintainerr through the batch orchestrator), so it writes NO sync_runs row —
// its audit trail is the trash_space_policy ledger event + the space_policy notification + the
// proposed batch's own transition events. It joins SYNC_RUN_KINDS so the CLI `--mode` parser +
// `SyncMode` accept it (migration 0022 rebuilds the sync_runs.run_kind CHECK to keep parity).
// ADR-034 / DESIGN-015 — 'notify-outbox' is the Pushover DRAINER sync mode: it reads DUE rows from
// the notification_outbox (sent_at IS NULL AND attempts < 5 AND earliest_send_at <= now) and delivers
// them to Pushover, marking sent_at / backing off on failure. Like trash-batch-sweep + space-policy it
// touches NO *arr source (no --source) and writes NO sync_runs row — its audit trail IS the outbox
// rows. It joins SYNC_RUN_KINDS so the CLI `--mode` parser + `SyncMode` accept it (migration 0024
// rebuilds the sync_runs.run_kind CHECK to keep the const array and CHECK in parity).
// ADR-040 / DESIGN-020 — 'smart-alerts' is the SMART-health transition detector sync mode (PLAN-019):
// it reads the smartctl series through @hnet/metrics and, per drive, compares to the persisted
// smart_drive_state, enqueuing ONE notification_outbox row on a CRITICAL transition (pass→FAIL,
// media_errors 0→n, available_spare crossing threshold margin, a NEW critical_warning bit, or the
// critical appdata pool wear crossing 80/90 %) in the SAME transaction as the state update. First
// sight of a drive records a baseline and pages nothing (so the known staging-pool bad state never
// pages). Like trash-batch-sweep/space-policy/notify-outbox it touches NO *arr source (no --source)
// and writes NO sync_runs row — its trail is the outbox rows + the smart_drive_state table. It joins
// SYNC_RUN_KINDS so the CLI --mode parser + SyncMode accept it (migration 0033 rebuilds the
// sync_runs.run_kind CHECK to keep the const array and CHECK in parity).
// ADR-043 / DESIGN-021 (PLAN-024) — 'poster-guard' is the Peloton poster drift-restore sync mode: it
// reads the HOps Peloton library from k8plex, resolves each show/season to its durable override poster
// (baked into the image, ADR-043 C-01), and RE-APPLIES only the targets that drifted since the last
// apply (owner ruling R-137). Each re-apply appends one poster_guard_applications ledger row (the drift
// baseline + audit) in the SAME transaction (CLAUDE.md hard rule 6). It joins SYNC_RUN_KINDS so the CLI
// --mode parser + SyncMode accept it AND so the run is bracketed by a sync_runs row (migration 0034
// rebuilds the sync_runs.run_kind CHECK to keep the const array and CHECK in parity).
// ADR-044 / DESIGN-022 (PLAN-021) — 'ai-usage-sync' is the Open WebUI usage ingestion sync mode: it
// polls OWUI's admin API (GET /api/v1/chats/all/db + /api/v1/users/, api-key auth) and UPSERTS one row
// per chat into the ai_usage_chats mirror (the Metrics → AI sub-tab's substrate). Read-only against
// OWUI (never mutates it). Like smart-alerts/notify-outbox it touches NO *arr source (no --source) and
// writes NO sync_runs row — its trail is the ai_usage_chats table. It joins SYNC_RUN_KINDS so the CLI
// --mode parser + SyncMode accept it (migration 0035 rebuilds the sync_runs.run_kind CHECK to keep the
// const array and CHECK in parity).
export const SYNC_RUN_KINDS = [
  'full',
  'incremental',
  'metadata-refresh',
  'trash-batch-sweep',
  'space-policy',
  'notify-outbox',
  'smart-alerts',
  'poster-guard',
  'ai-usage-sync',
  // ADR-045 / DESIGN-023 (PLAN-026) — 'authentik-users' is the one-way Authentik directory read sync: it
  // pages `GET /api/v3/core/users/` (incl. external / never-logged-in identities) + `GET .../groups/` and
  // UPSERTS the snapshot into the authentik_users mirror via the domain syncAuthentikUsers single-writer.
  // Read-only against Authentik. Like ai-usage-sync it is a standalone mode (no --source, writes NO
  // sync_runs row — its trail is the authentik_users table). It joins SYNC_RUN_KINDS so the CLI `--mode`
  // parser + `SyncMode` accept it (migration 0036 rebuilds the sync_runs.run_kind CHECK).
  'authentik-users',
  // ADR-046 / DESIGN-024 (PLAN-023) — 'books-sync' is the Kavita + Audiobookshelf ledger ingestion
  // mode: it pages the two book servers READ-ONLY (Kavita `/api/Series/all-v2` per library, ABS
  // `/api/libraries/{id}/items`) and UPSERTS the snapshot into the books_items mirror via the domain
  // syncBooks single-writer, tombstoning rows no longer served. Like ai-usage-sync it is a standalone
  // mode (no --source, writes NO sync_runs row — its trail is books_items). It joins SYNC_RUN_KINDS so
  // the CLI `--mode` parser + `SyncMode` accept it (migration 0037 rebuilds the sync_runs.run_kind CHECK).
  'books-sync',
  // ADR-047 / DESIGN-025 (PLAN-028 — Library deep links) — 'plex-match' resolves each *arr ledger
  // media_item to the exact Plex {library, ratingKey} by shared-GUID match and UPSERTS the
  // media_plex_matches derived cache via the domain syncPlexMatches single-writer. Reads DB media_items
  // (their tmdb/tvdb/imdb/musicbrainz ids, already synced) + Plex libraries READ-ONLY — no *arr call, no
  // write to Plex. Standalone mode (no --source, writes NO sync_runs row — its trail is
  // media_plex_matches). It joins SYNC_RUN_KINDS so the CLI --mode parser + SyncMode accept it (migration
  // 0038 rebuilds the sync_runs.run_kind CHECK to keep the const array + CHECK in parity).
  'plex-match',
  // ADR-054 / DESIGN-027 (PLAN-039 — MAM compliance governor) — 'mam-governor' counts UNSATISFIED
  // torrents locally in qBittorrent (`books-mam`, seeding_time < 72h + still-downloading — ZERO MAM API
  // surface) and, near the rank cap (unsatisfied ≥ limit − buffer), PAUSES the LazyLibrarian MAM Torznab
  // provider via LL's own changeProvider API (resumes when headroom returns). It upserts the single-row
  // mam_gate_state via the domain evaluateMamGovernor single-writer and enqueues a notification_outbox row
  // on a gate transition / >48h zero-headroom (same-tx). Fail-closed: a failed count ⇒ gate closed. Like
  // smart-alerts/notify-outbox it touches NO *arr source (no --source) and writes NO sync_runs row — its
  // trail is the outbox rows + mam_gate_state. It joins SYNC_RUN_KINDS so the CLI --mode parser + SyncMode
  // accept it (migration 0041 rebuilds the sync_runs.run_kind CHECK to keep the const array + CHECK in parity).
  'mam-governor',
  // ADR-055 / DESIGN-028 (PLAN-044 — Goodreads requests MVP) — 'goodreads-sync' polls each linked user's
  // PUBLIC Goodreads shelf RSS (read-only; no OAuth, no secret), mirrors the shelf into
  // integration_shelf_items, matches each want against the books_items library mirror (ISBN → title/author),
  // mints book_requests for the unmatched, and pushes BOTH formats to LazyLibrarian via the proven paced
  // pattern (GB-volume/ISBN → addBook → queueBook → searchBook) through the domain single-writer +
  // confined LL write bundle, then reconciles LL statuses back to per-format request states. Standalone
  // like books-sync: no --source, writes NO sync_runs row (its trail is the integration tables). It joins
  // SYNC_RUN_KINDS so the CLI --mode parser + SyncMode accept it (migration 0045 rebuilds the
  // sync_runs.run_kind CHECK to keep the const array + CHECK in parity).
  'goodreads-sync',
  // ADR-059 / DESIGN-030 (PLAN-048 — Activity / In-Flight) — 'activity-scan' polls each source family's
  // queue/import state (LazyLibrarian wanted-table + SABnzbd queue/history, each WHOLE *arr queue, the
  // Kapowarr queue), computes the current OPEN import-failure set (incl. the stranded_import class), and via
  // the domain evaluateActivityFailures single-writer UPSERTS the activity_import_failures ledger (a cleared
  // failure is closed). It enqueues NO outbox row: ADR-090 / DESIGN-030 D-07a (2026-09-23, issue #556)
  // retired the per-failure 'activity_import_failed' row — owner ruling, no per-event push; the nightly
  // 'failure-digest' reads the open ledger rows. The Activity tab + wall badges read LIVE (ADR-059 Q-01), so
  // this mode owns ONLY the durable failure ledger. Like mam-governor/notify-outbox it takes no --source and
  // writes NO sync_runs row — its trail is the failure ledger. It joins SYNC_RUN_KINDS so the CLI --mode
  // parser + SyncMode accept it (migration 0048 rebuilds the sync_runs.run_kind CHECK to keep the const
  // array + CHECK in parity).
  'activity-scan',
  // ADR-060 follow-up (PLAN-048 tail, 2026-07-15) — 'failure-digest' reads OPEN
  // activity_import_failures (resolved_at IS NULL) and enqueues ONE email-channel
  // notification_outbox row (`activity_failure_digest`) to the admin mailbox — none when the
  // ledger is clean. Nightly CronJob; the notify-outbox drainer delivers. Like notify-outbox it
  // touches NO *arr source and writes NO sync_runs row — its trail is the outbox row. It joins
  // SYNC_RUN_KINDS so the CLI --mode parser + SyncMode accept it (migration 0050 rebuilds the CHECK).
  'failure-digest',
  // ADR-064 / DESIGN-035 (PLAN-037 — mirrored Plex collections) — 'collections-sync' mirrors the HOps
  // Plex server's collections (charts included — owner R3) into the plex_collections /
  // plex_collection_members derived cache via the domain syncPlexCollections single-writer: the
  // fetcher pages each registered movie/show section's /collections + each collection's children
  // READ-ONLY (slug haynesops only — owner R4), the writer upserts + reconcile-deletes scoped to
  // fully-read sections/collections. External software is ALWAYS the collections source of truth
  // (owner doctrine R1); no write to Plex ever. Like plex-match it is a standalone mode (no --source,
  // writes NO sync_runs row — its trail is the mirror tables). It joins SYNC_RUN_KINDS so the CLI
  // --mode parser + SyncMode accept it (migration 0053 rebuilds the sync_runs.run_kind CHECK).
  'collections-sync',
  // ADR-065 / DESIGN-036 (PLAN-050 — book ⇄ audiobook pairing) — 'format-pairing' rebuilds the
  // books_format_pairs derived cache from the books_items mirror (the conservative normTitle+author
  // matcher, comics excluded), then mints the PACED estate-wide system wants for unpaired items'
  // missing formats (book_requests origin='pairing', capped at PAIRING_MINT_CAP_PER_RUN attempts/run,
  // missing-format-only confined LL push) and reconciles the open pairing wants against ONE LL
  // getAllBookStatuses read. Fetches NO external snapshot — it derives from books_items, so its
  // CronJob runs AFTER books-sync. Standalone like plex-match: no --source, writes NO sync_runs row —
  // its trail is books_format_pairs + the pairing book_requests rows. It joins SYNC_RUN_KINDS so the
  // CLI --mode parser + SyncMode accept it (migration 0054 rebuilds the sync_runs.run_kind CHECK).
  'format-pairing',
  // ADR-066 / DESIGN-038 (PLAN-051 — books collections mirror) — 'books-collections-sync' mirrors the
  // BOOK sources' collections (Kavita collections + Kavita reading lists as ORDERED collections + ABS
  // collections) into the books_collections / books_collection_members derived cache via the domain
  // syncBooksCollections single-writer: the fetcher reads both servers READ-ONLY through the SAME
  // BooksSyncBundle as books-sync, the writer upserts + reconcile-deletes scoped to fully-read
  // (source, kind) families and fully-read collections (a partial read never tombstones), resolving
  // member refs opportunistically against the fresh books_items mirror — so its CronJob runs AFTER
  // books-sync. External software is ALWAYS the collections source of truth (owner doctrine R1); no
  // write to Kavita/ABS ever (@hnet/books has no write surface). Like collections-sync it is a
  // standalone mode (no --source, writes NO sync_runs row — its trail is the mirror tables). It joins
  // SYNC_RUN_KINDS so the CLI --mode parser + SyncMode accept it (migration 0056 rebuilds the
  // sync_runs.run_kind CHECK).
  'books-collections-sync',
  // ADR-083 / DESIGN-046 (PLAN-065 — *arr queue janitor) — 'queue-cleanup' reads the WHOLE download queue of
  // Sonarr/Radarr/Lidarr READ-ONLY, classifies every errored grab into an Action Class (T-239), persists one
  // append-only observation row per item into arr_queue_cleanup_actions, and — only where that class×instance
  // is switched to `enforce` (the Promotion Ladder T-240, DB-backed audited config) — executes the class's
  // cleanup (remove-from-client + blocklist / ProcessMonitoredDownloads / blocklist + re-search). Ships
  // ALL-CENSUS (T-238: observe-only). Standalone mode: no --source, writes NO sync_runs row — its trail is the
  // arr_queue_cleanup_actions table (D-06) plus one JSON log line per instance. It joins SYNC_RUN_KINDS so the
  // CLI --mode parser + SyncMode accept it (migration 0075 rebuilds the sync_runs.run_kind CHECK for parity).
  'queue-cleanup',
  // ADR-088 / DESIGN-049 D-09 (PLAN-068 — Watch Companion) — 'watch' builds the owner's watch-history read-model:
  // it resolves the Server Owner (ADR-029), pages the three Tautulli histories into the append-only watch_events
  // log (insert-or-ignore on (instance, row_id)), reads the owner's Plex progress (section listings + allLeaves
  // only for shows whose counts moved), assembles the watch_titles snapshot, and refreshes the recommendation
  // inputs (plex.tv watchlist, daily TMDB seeds) in watch_reco_signals — all through @hnet/domain single-writers,
  // READ-ONLY against Tautulli/Plex/plex.tv/TMDB (the only Plex writes are owner-issued Watch Marks, never the
  // sync). Standalone mode like plex-match: no --source, writes NO sync_runs row — its trail is the watch tables.
  // It joins SYNC_RUN_KINDS so the CLI --mode parser + SyncMode accept it (migration 0077 rebuilds the
  // sync_runs.run_kind CHECK for parity).
  'watch',
  // ADR-093 / DESIGN-052 D-20 (PLAN-072 — watchlist protection) — 'watchlist-registry' reads every watchlist the app
  // can reach (the owner's discover list, community.plex.tv for friends and full Home members, Seerr per user) into
  // the Watchlist Registry the Registry Gate and the Watchlist Keep read. READ-ONLY against plex.tv and Seerr.
  // Standalone mode: no --source, writes NO sync_runs row (its trail is watchlist_registry_runs). It joins
  // SYNC_RUN_KINDS so the CLI --mode parser + SyncMode accept it (migration 0081 rebuilds the sync_runs.run_kind
  // CHECK for parity).
  'watchlist-registry',
  // ADR-111 C-01 / DESIGN-055 D-10 (PLAN-077 P3) — 'seerr-issues' mirrors every Seerr issue into seerr_issues (the
  // Seerr Issue, T-311) through the domain syncSeerrIssues single-writer, every 10 minutes. READ-ONLY against Seerr
  // (and Sonarr, for an episode's id). Standalone mode: no --source, writes NO sync_runs row (its trail is the mirror's
  // read_at). It joins SYNC_RUN_KINDS so the CLI --mode parser + SyncMode accept it (migration 0100 rebuilds the
  // sync_runs.run_kind CHECK for parity).
  'seerr-issues',
  // ADR-110 C-03 / DESIGN-055 D-05 (PLAN-077 P4) — 'title-check' is the census Title Check (T-305): it reads Sonarr's
  // new `downloadFolderImported` history, records one Title Evidence verdict per imported episode file into
  // title_checks, clears flags whose file left its episode, and runs the Mislabel Block's upkeep (expiry, drift).
  // Hourly at :35. READ-ONLY against Sonarr except the Mislabel Block profile (its single writer). Standalone mode: no
  // --source, writes NO sync_runs row (its trail is title_checks). It joins SYNC_RUN_KINDS so the CLI --mode parser +
  // SyncMode accept it (migration 0101 rebuilds the sync_runs.run_kind CHECK for parity).
  'title-check',
  // ADR-130 / DESIGN-055 D-16 (OpenProject #1562) — 'episode-fix' advances every open Fix Run by one pass through the
  // domain engine (advanceEpisodeFixRuns), one worker at a time by a lease on the run. Behind the audited
  // `episode_fix_engine` setting. Standalone mode: no --source, writes NO sync_runs row (its trail is the Fix Run and
  // its Fix Request). Migration 0119 rebuilds the sync_runs.run_kind CHECK for parity.
  'episode-fix',
] as const;
export type SyncRunKind = (typeof SYNC_RUN_KINDS)[number];

// ---------------------------------------------------------------------------
// ADR-083 / DESIGN-046 (PLAN-065 — *arr queue janitor). The classifier's Action Classes (T-239) and the
// per-class×instance enforcement MODES (T-240). Both are text+CHECK on arr_queue_cleanup_actions / the
// audited arr_queue_cleanup_config app-setting; these const arrays are the single source of truth for the
// TS types AND the SQL CHECKs (the SPACE_POLICY_MODES / ACTIVITY_ACTIONS idiom).
// ---------------------------------------------------------------------------

/**
 * The Action Class every queue item classifies into (DESIGN-046 D-03, first-match order). `have_better` — the
 * *arr already holds equal/better quality (remove + blocklist, no re-search); `retry_import` — a stuck/
 * transient import (bounded ProcessMonitoredDownloads); `bad_release` — an unparseable/failed/defective grab
 * (blocklist + re-search where still monitored); `manual_match` — Lidarr could not match the downloaded files
 * to an album with confidence (DESIGN-046 D-12, Q-01). D-12 made it report only; since D-13 (owner ruling
 * 2026-09-29) it has ONE enforce cell, on Lidarr: remove + blocklist, then an album search only when the album is
 * monitored and not complete, behind the loop guard (`skipped_loop`). Census by default. `unknown` — everything
 * else, NEVER acted on (ADR-083, normative — reported only). Classification patterns live in versioned code;
 * enforcement scope lives in config. `manual_match` joined in migration 0083 (the class CHECK is rebuilt from
 * this list).
 */
export const QUEUE_CLEANUP_ACTION_CLASSES = [
  'have_better',
  'retry_import',
  'bad_release',
  'manual_match',
  // ADR-095 / DESIGN-046 D-18 (migration 0085): `leftover` — the completed SABnzbd folder of a download LazyLibrarian
  // Processed (it copies, never moves), deleted only after every library copy it recorded is confirmed on disk;
  // `fail_loop` — a LazyLibrarian book format with FAIL_LOOP_MIN_FAILURES or more failed grabs that is still Wanted,
  // REPORT ONLY (no enforce cell anywhere; listed in the digest).
  'leftover',
  'fail_loop',
  // ADR-109 C-05 / DESIGN-046 D-27 (PLAN-077 P2, migration 0099): `importable` — a Sonarr or Radarr download whose import
  // is blocked only by an identity rejection and whose Import Check (DESIGN-055 D-07, T-306) passes; one enforce cell per
  // *arr, census by default, acting through the *arr's own ManualImport. `title_mismatch` — the same blocked download,
  // but the names disagree with its target (Title Evidence disagrees or is ambiguous, or the release names another
  // year's show), REPORT ONLY (no enforce cell anywhere).
  'importable',
  'title_mismatch',
  'unknown',
] as const;
export type QueueCleanupActionClass = (typeof QUEUE_CLEANUP_ACTION_CLASSES)[number];

/** Per class×instance enforcement mode (DESIGN-046 D-05, T-240 cells). Ships all-census; `unknown` has no
 *  enforce state by construction (never a config cell), and `manual_match` has one cell only, on Lidarr
 *  (D-13). The SPACE_POLICY_MODES idiom. */
export const QUEUE_CLEANUP_MODES = ['census', 'enforce'] as const;
export type QueueCleanupMode = (typeof QUEUE_CLEANUP_MODES)[number];

/**
 * What the janitor DID to a queue item this run (arr_queue_cleanup_actions.action, DESIGN-046 D-06). `none` —
 * observed only (census, `unknown` or `manual_match`); `removed_blocklisted` — removed from the client + blocklisted, no
 * re-search (have_better, or an unmonitored bad_release); `retried_import` — covered by this run's single
 * ProcessMonitoredDownloads; `blocklisted_searched` — blocklisted + re-searched (a monitored bad_release);
 * `skipped_young` — younger than minItemAgeHours (classified, never acted); `skipped_cap` — the per-instance
 * per-run mutation cap was already spent. D-11 (migration 0082): `skipped_mixed` — the record would qualify on
 * its own, but the other records of its download do not all qualify for the same action, so the download is
 * left alone; `skipped_gone` — the removal answered 404 (the *arr no longer tracked the download; nothing was
 * removed or blocklisted by the janitor, and it is not an error). D-13 (migration 0084): `skipped_loop` — the
 * loop guard: an enforced Lidarr `manual_match` record whose album the janitor has already removed as
 * `manual_match` on MANUAL_MATCH_LOOP_LIMIT earlier downloads, each followed by another match failure, so the
 * download is left for a person (reported, not acted on). D-14 (migration 0084): `skipped_unblockable` — an enforced
 * `manual_match` download whose release name the janitor cannot block safely (no release title, or a title that does
 * not name the artist, so a term would block other artists' releases), so it is left alone: the janitor never
 * removes a manual_match download without blocking its name first (ADR-094).
 */
export const QUEUE_CLEANUP_ACTIONS = [
  'none',
  'removed_blocklisted',
  'retried_import',
  'blocklisted_searched',
  'skipped_young',
  'skipped_cap',
  'skipped_mixed',
  'skipped_gone',
  'skipped_loop',
  'skipped_unblockable',
  // ADR-095 / DESIGN-046 D-15 + D-18 (migration 0085): `removed_leftover` — a `leftover` folder was deleted (nothing
  // blocklisted, nothing searched); `skipped_seeding` — the item's class would remove its download, but the download
  // is a qBittorrent torrent (MAM) that must keep seeding, so the janitor never removes it (report only).
  'removed_leftover',
  'skipped_seeding',
  // DESIGN-046 D-27 (PLAN-077 P2, migration 0099): `imported` — an enforced `importable` download was imported through
  // the *arr's ManualImport command (nothing removed, nothing blocklisted, nothing searched).
  'imported',
] as const;
export type QueueCleanupAction = (typeof QUEUE_CLEANUP_ACTIONS)[number];

/** The outcome of a row (arr_queue_cleanup_actions.outcome, DESIGN-046 D-06). `observed` — census / no action;
 *  `done` — the enforce action succeeded; `error` — the *arr write failed (logged, counts against the cap). */
export const QUEUE_CLEANUP_OUTCOMES = ['observed', 'done', 'error'] as const;
export type QueueCleanupOutcome = (typeof QUEUE_CLEANUP_OUTCOMES)[number];

// DESIGN-035 D-10' / R-214 — the mirrored Plex collection CATEGORY is now an OPEN, free-form string
// derived from the collection's own labels (see @hnet/domain `deriveCollectionCategory`), NOT a
// closed enum. It has NO CHECK and NO fixed vocabulary: the owner labels every collection in Kometa
// and a new label simply becomes a new stored category + a new chip on the next sync. Stored on
// plex_collections.category (migration 0062, nullable, no CHECK). Because the set is open there is no
// `COLLECTION_TYPES` constant to pin — downstream code treats the value as `string | null`.

// ADR-043 / DESIGN-021 (PLAN-024) — the two Plex metadata targets the poster guard applies art to: a
// SHOW poster (the class-type series art) or a SEASON poster (the duration art, keyed by season index).
export const POSTER_GUARD_TARGET_KINDS = ['show', 'season'] as const;
export type PosterGuardTargetKind = (typeof POSTER_GUARD_TARGET_KINDS)[number];

// ADR-043 / DESIGN-021 — why a re-apply happened, recorded on each poster_guard_applications ledger row:
//   'initial'       — no prior applied row for this target (first apply / re-seed).
//   'drift'         — the live Plex thumb no longer matches the baseline we recorded at last apply.
//   'asset-updated' — the mapped durable asset's bytes changed (owner swapped the PNG); re-push it.
export const POSTER_GUARD_REASONS = ['initial', 'drift', 'asset-updated'] as const;
export type PosterGuardReason = (typeof POSTER_GUARD_REASONS)[number];

export const SYNC_RUN_STATUSES = ['running', 'succeeded', 'failed', 'aborted'] as const;
export type SyncRunStatus = (typeof SYNC_RUN_STATUSES)[number];

// ---------------------------------------------------------------------------
// ADR-017 / DESIGN-007 Phase 3 — Plex library self-service enums (D-01, D-02).
// The plex_share_audit action CHECK is these events; BC-04 aggregates own their
// own audit rows (like the BC-03 media aggregates — D-12), so share events are a
// separate table, not permission_audit.
// ---------------------------------------------------------------------------

// The three Plex servers of record (OPS-002; canonical owner slugs). `plex_servers.slug`
// is CHECK-constrained to this set. Note the subdomain↔slug mismatch (plexops↔haynesops,
// k8plex↔hayneskube) — code uses the SLUGS everywhere; the subdomains are ingress detail.
export const PLEX_SERVER_SLUGS = ['haynestower', 'haynesops', 'hayneskube'] as const;
export type PlexServerSlug = (typeof PLEX_SERVER_SLUGS)[number];

// The Plex library `type` values observed live 2026-07-06 against `GET /library/sections`
// on all three servers (ADR-017 D-06). Only these four appear — HAYNESTOWER's family
// libraries report as `movie` (HNet Home Videos) and `photo` (HNet Photos); Plex has no
// distinct `homevideo` section type. New values arrive only if a future library reports a
// new `type`; relax this CHECK if that happens.
export const PLEX_MEDIA_TYPES = ['movie', 'show', 'artist', 'photo'] as const;
export type PlexMediaType = (typeof PLEX_MEDIA_TYPES)[number];

// ADR-047 / DESIGN-025 (PLAN-028 — Library "Watch/Listen/Read here" deep links) — the shared external
// GUID a media_items row and a Plex title BOTH carry, used to resolve the *arr → Plex match (which Plex
// library the item lives in + its ratingKey). Radarr matches on tmdb/imdb, Sonarr on tvdb/imdb, Lidarr
// on musicbrainz, and only inside the fitting library type (ADR-123: movie, show, artist).
// `media_plex_matches.matched_via` is CHECK-constrained to this set.
export const PLEX_MATCH_GUID_SOURCES = ['tmdb', 'imdb', 'tvdb', 'musicbrainz'] as const;
export type PlexMatchGuidSource = (typeof PLEX_MATCH_GUID_SOURCES)[number];

// Plex-share ledger events (ADR-017 D-07 / ADR-024). A per-section library share was applied
// (share_added) or revoked (share_removed); OR the server-wide all-libraries flag was turned on
// (share_all_enabled) or off (share_all_disabled) for a user's account (ADR-024 role-scoped
// all-libraries self-service — the all events carry no plex_library_id, they are server-scoped).
export const PLEX_SHARE_EVENTS = [
  'share_added',
  'share_removed',
  'share_all_enabled',
  'share_all_disabled',
] as const;
export type PlexShareEvent = (typeof PLEX_SHARE_EVENTS)[number];

// ---------------------------------------------------------------------------
// ADR-021 / DESIGN-009 — Section-level Role Permissions (Ledger + reserved Trash).
// A role carries one access LEVEL per top-level SECTION (role_section_permissions).
// These const arrays are the single source of truth for TS + the SQL CHECKs (migration
// 0013). PLAN-005 owns the base model; PLAN-006 (Trash) reuses 'trash' + layers its finer
// per-action grants on top — it does NOT create a second base table.
// ---------------------------------------------------------------------------

// ADR-026 / DESIGN-012 — 'bulletin' joins the section set (PLAN-009 Bulletin: Feed + Messages).
// ADR-037 / DESIGN-016 — 'metrics' joins the section set (PLAN-017 Metrics section foundation).
// ADR-038 / DESIGN-017 — 'ytdlsub' joins the section set (PLAN-022 ytdl-sub Library sub-tabs). It gates
// the Peloton/YouTube sub-tabs INSIDE the (universal, ungated) Library section — Library itself has no
// section id; this is the visibility knob for its ytdl-sub content only.
// ADR-046 / DESIGN-024 — 'books' joins the section set (PLAN-023 Books & Audiobooks). Like 'ytdlsub' it
// gates NEW Library sub-tabs (Books / Audiobooks / Comics) INSIDE the (universal, ungated) Library
// section — Library itself has no section id; this is the visibility knob for the books walls only,
// defaulting to `disabled` so they ship Admin-only until the owner opts a role in after screenshot review.
// ADR-055 / DESIGN-028 — 'integrations' joins the section set (PLAN-044 Goodreads requests MVP). It gates
// the NEW top-level Integrations tab (link external accounts → shelf sync → requests/Missing wall),
// defaulting to `disabled` so it ships Admin-only until the owner opts a role in after screenshot review —
// the same rollout as metrics/ytdlsub/books.
export const SECTION_IDS = [
  'ledger',
  'trash',
  'bulletin',
  'metrics',
  'ytdlsub',
  'books',
  'integrations',
] as const; // 'trash' PLAN-006; 'bulletin' PLAN-009; 'metrics' PLAN-017; 'ytdlsub' PLAN-022; 'books' PLAN-023; 'integrations' PLAN-044
export type SectionId = (typeof SECTION_IDS)[number];

export const SECTION_PERMISSION_LEVELS = ['edit', 'read_only', 'disabled'] as const;
export type SectionPermissionLevel = (typeof SECTION_PERMISSION_LEVELS)[number];

// ADR-037 C-01 / DESIGN-016 (PLAN-017) — a role's METRICS access level (T-107). A single scalar per
// role (like `roles.grants_all`), stored on `roles.metrics_level`; text + CHECK, this const array is
// the single source of truth for the TS type AND the SQL CHECK. `full` sees user-aware + fine-grained
// metrics; `limited` sees the aggregate/usage-only subset. Admin implies `full` via the session
// short-circuit. Default (column + no-row) is `limited`.
export const METRICS_LEVELS = ['full', 'limited'] as const;
export type MetricsLevel = (typeof METRICS_LEVELS)[number];

/** limited < full — the rank a `metricsProcedure` gates on (mirrors SECTION_LEVEL_RANK). */
export const METRICS_LEVEL_RANK: Record<MetricsLevel, number> = { limited: 0, full: 1 };

/**
 * The no-row fallback per section (ADR-021 C-01, Q-03 resolved). Ledger defaults to
 * `disabled` — **ADR-032 (2026-07-07) flipped it from ADR-021's original `read_only`**:
 * the Ledger is operator tooling reached from the user menu, hidden for members unless a
 * role opts them in (a role row `read_only`/`edit` restores access; admins imply `edit`).
 * `trash` defaults to `disabled` (reserved by PLAN-006's rollout — a role row opts users
 * in). An `is_admin` role implies `edit` on every section with NO rows (ADR-021 C-03).
 * NOTE: these are CODE defaults (the no-row fallback) — no SQL default exists, so the flip
 * needs no migration; a LIVE role with a stored `ledger` row keeps its stored level.
 */
export const SECTION_DEFAULT_LEVELS: Record<SectionId, SectionPermissionLevel> = {
  ledger: 'disabled',
  trash: 'disabled',
  // ADR-026 C-02 — the Bulletin Feed is for everyone: an authenticated member reads the Feed +
  // Messages out of the box (no admin touch), while POSTING/MODERATING stay opt-in per-action
  // grants (message action grants, T-87). `disabled` hides the whole section from that role.
  bulletin: 'read_only',
  // ADR-037 C-02 (PLAN-017 Metrics) — `metrics` defaults to `disabled`, the trash/ledger rollout
  // pattern: the section ships Admin-only (an is_admin role implies `edit`; every other role needs a
  // stored row to opt in). The owner opens it to the Default role (`read_only`) after his morning review.
  metrics: 'disabled',
  // ADR-038 C-04 (PLAN-022 ytdl-sub Library) — `ytdlsub` defaults to `disabled`, the same ship-Admin-only
  // rollout: the Peloton/YouTube Library sub-tabs are hidden for non-admins until a role row opts them in
  // (an is_admin role implies `edit`). The owner flips visibility per role after his screenshot review.
  ytdlsub: 'disabled',
  // ADR-046 C-04 (PLAN-023 Books & Audiobooks) — `books` defaults to `disabled`, the same ship-Admin-only
  // rollout as ytdlsub: the Books/Audiobooks/Comics Library sub-tabs are hidden for non-admins until a role
  // row opts them in (an is_admin role implies `edit`). The owner flips visibility per role after review.
  books: 'disabled',
  // ADR-055 C-04 (PLAN-044 Goodreads requests MVP) — `integrations` defaults to `disabled`, the same
  // ship-Admin-only rollout: the Integrations tab (link accounts, shelf sync, requests/Missing) is hidden
  // for non-admins until a role row opts them in (an is_admin role implies `edit`). Owner opens it per role.
  integrations: 'disabled',
};

/** disabled < read_only < edit — the total order `sectionProcedure` gates on (ADR-021). */
export const SECTION_LEVEL_RANK: Record<SectionPermissionLevel, number> = {
  disabled: 0,
  read_only: 1,
  edit: 2,
};

// ---------------------------------------------------------------------------
// ADR-023 / DESIGN-010 — Trash (Maintainerr) fine-grained per-action grants. A role's
// coarse `trash` section level (SECTION_IDS above) still gates VIEW (read_only ⇒ can browse
// the pending tables / rules / recently-deleted); each ACTION below is an EXPLICIT extra grant
// (a row in role_trash_action_grants ⇒ granted). Viewing is NOT an action — it is section
// read_only (ADR-023 C-03). Section edit-level implies NOTHING extra: every action is opt-in.
// An is_admin role implies ALL actions (like it implies section edit) with NO rows.
// ---------------------------------------------------------------------------

export const TRASH_ACTIONS = [
  'save_exclude', // Save/whitelist an item → add it to Maintainerr's exclusion list (R-83)
  'remove_exclude', // Un-save → remove the Maintainerr exclusion
  'expedite_item', // Hasten one item's deletion (destructive; R-84)
  'expedite_all', // Hasten the whole pending set's deletion (destructive; R-84)
  'edit_rules', // Create/update/delete Maintainerr rule groups (R-81; needs section edit too)
  'restore_deleted', // Re-add a recently-deleted item via executeRestore (R-85)
  // ADR-025 / DESIGN-011 — the curation-pipeline grants (migration 0017 rebuilds the CHECK):
  'save_leaving_soon', // A user rescues an item during the Leaving-Soon window (Q-04 — NOT seeded)
  'manage_batches', // Admin batch lifecycle: create / green-light / cancel / expire-now (Q-04; admin ⇒ all)
] as const;
export type TrashAction = (typeof TRASH_ACTIONS)[number];

// ---------------------------------------------------------------------------
// ADR-025 / DESIGN-011 — Trash CURATION PIPELINE (migration 0017). Batches are the
// deletion unit: a snapshot of the current pending set an admin curates (poster review),
// green-lights into a Plex "Leaving Soon" collection, and a windowed sweep deletes. These
// const arrays are the single source of truth for TS + the SQL CHECKs (text+CHECK, never
// Postgres enum types — DESIGN-001 D-02).
// ---------------------------------------------------------------------------

/** The two media kinds a batch covers (never mixed, mirroring the never-combined tabs; music
 *  is never batchable — R-87). CHECK on trash_batches.media_kind. */
export const TRASH_MEDIA_KINDS = ['movie', 'tv'] as const;
export type TrashMediaKind = (typeof TRASH_MEDIA_KINDS)[number];

/**
 * The batch state machine (ADR-025 C-01). `draft` (staged; the skip-gate path starts here) →
 * `admin_review` (poster curation) → `leaving_soon` (green-lit; the Plex collection is up and the
 * user save window is running) → `deleted` (the windowed sweep ran). Any non-terminal state may go
 * to `cancelled`. INVARIANT: only `leaving_soon` expires, and only `greenlightBatch` OR the audited
 * `gate_skipped` path reaches `leaving_soon` — a batch NEVER deletes without the admin gate.
 */
export const TRASH_BATCH_STATES = [
  'draft',
  'admin_review',
  'leaving_soon',
  'deleted',
  'cancelled',
] as const;
export type TrashBatchState = (typeof TRASH_BATCH_STATES)[number];

/** The non-terminal ("open") batch states — at most ONE open batch per media kind (enforced by a
 *  partial unique index). Terminal = `deleted` | `cancelled`. */
export const TRASH_BATCH_OPEN_STATES = ['draft', 'admin_review', 'leaving_soon'] as const;

/**
 * A batch item's lifecycle. `pending` (proposed for deletion) ⇄ `saved` (rescued: permanently
 * excluded in Maintainerr, leaves the batch). At sweep time a survivor becomes `deleted`; an item
 * the guardian keeps (dnd/watched/requester/unevaluable) or a failed delete lands `skipped`;
 * `protected` records an item that was tag-protected at snapshot time (never a delete candidate).
 */
export const TRASH_BATCH_ITEM_STATES = [
  'pending',
  'saved',
  'deleted',
  'skipped',
  'protected',
] as const;
export type TrashBatchItemState = (typeof TRASH_BATCH_ITEM_STATES)[number];

/** A save-event row's direction (Q-07 — the trash_batch_saves tuning dataset). */
export const TRASH_SAVE_ACTIONS = ['save', 'unsave'] as const;
export type TrashSaveAction = (typeof TRASH_SAVE_ACTIONS)[number];

// ADR-086 / DESIGN-048 D-01 — how a durable Trash save intent came to exist. 'backfill' is the
// one-off migration-0076 seed from `trash_excluded` ledger history (user-originated saves only —
// a `watch_guardian` auto-protection is deliberately time-scoped and must never become an eternal
// intent, ADR-086 D-10).
export const TRASH_SAVE_INTENT_ORIGINS = ['user', 'batch_save', 'backfill'] as const;
export type TrashSaveIntentOrigin = (typeof TRASH_SAVE_INTENT_ORIGINS)[number];

// ADR-086 D-3 — the `reason` recorded on a `trash_excluded` save event. 'relink' is written ONLY by
// the reconciler re-applying a lapsed intent onto the title's current key; attribution stays honest
// (a relink is never recorded as a fresh user save). ADR-099 D-5 adds 'reapply': the keeper re-applying
// an exclusion Maintainerr lost under the SAME key (ADR-086 D-4's same-key carve-out is superseded).
export const TRASH_EXCLUDED_REASONS = ['user', 'batch_save', 'watch_guardian', 'relink', 'reapply'] as const;
export type TrashExcludedReason = (typeof TRASH_EXCLUDED_REASONS)[number];

// ---------------------------------------------------------------------------
// ADR-025 C-06 — generic app_settings key/value store (Q-06). A small audited key→jsonb
// table; the single-writer `setAppSetting` co-writes an `update_app_setting` permission_audit
// row in the same tx. Reusable — PLAN-010 (MOTD) and PLAN-013/014 (space target / tuning knobs)
// add keys here. CHECK on app_settings.key.
// ---------------------------------------------------------------------------

export const APP_SETTING_KEYS = [
  'trash_skip_admin_gate', // bool — when true, createBatch auto-green-lights (audited gate_skipped)
  'trash_default_window_days', // int — the default save-window length copied onto a batch at green-light
  // ADR-086 D-3 / DESIGN-048 — kill switch for the save-intent relink reconciler. Absent key ⇒
  // the documented default TRUE (it ships enforcing: every action is protective and idempotent).
  'trash_relink_enabled', // bool
  // ADR-027 / DESIGN-004 D-15 (PLAN-010 MOTD) — the Message-of-the-Day record (jsonb object:
  // { message, severity, enabled, startsAt, endsAt, updatedBy }). The dashboard banner reuses the
  // generic audited store rather than a bespoke `motd` table (Open decision #1 resolved to reuse).
  // The app_settings.key CHECK is relaxed to admit this value in migration 0019.
  'motd',
  // ADR-030 / DESIGN-013 (PLAN-013 disk + reclaim metrics) — the per-Plex-server space TARGETS
  // (jsonb object keyed by plex_servers slug → percent-used ceiling, e.g. { haynestower: 80 }). The
  // Storage utilization surface draws the target as a reference line; PLAN-014 later acts on it (C-05,
  // Q-03 split: 013 stores + displays, 014 enforces). Reuses the generic audited store; the
  // app_settings.key CHECK is relaxed to admit this value in migration 0021.
  'space_targets',
  // ADR-031 / DESIGN-014 (PLAN-014 space-driven policy); ADR-073 (2026-07-18) — the space-policy CONFIG
  // (jsonb object: { enabled, mode, minCandidates, perArray: { <arrayKey>: { enabled, minCandidates? } },
  // perKind: { movie|tv: { maxItems:{enabled,value}, targetBytes:{enabled,value} } } }).
  // DEFAULT OFF (enabled:false), mode 'over-target', no per-kind caps. When on, the space-policy sync mode
  // proposes AND PROMOTES a batch straight to leaving_soon (ADR-073 — autonomous, no cooldown, no admin
  // gate; still never deletes, only the sweep reclaims): over-target mode fires only over the
  // space_targets ceiling; continuous mode fires on candidates alone (DESIGN-014 amendment 2026-07-09).
  // A retired `cooldownDays` key on old stored rows is ignored (ADR-073). getSpacePolicy migrates the
  // retired flat `targetBytesPerBatch` key into per-kind targetBytes caps.
  // Admin-gated + audited through the same setAppSetting single-writer; migration 0022 relaxed the CHECK.
  'space_policy',
  // ADR-034 / DESIGN-015 (PLAN-016 Pushover batch notifications) — the DELIVERY WINDOW (jsonb object:
  // { startHour, endHour, tz }; DEFAULT ALL-DAY { 0, 24, 'America/New_York' } — no gating, every push
  // leaves ASAP (build-A owner change 2026-07-09; was { 18, 22 }). `endHour` is EXCLUSIVE ([start,end)),
  // so 24 = through 23:59:59.999. The owner's quiet-hours control: enqueue computes each
  // notification_outbox row's earliest_send_at against it (in-window ⇒ ASAP; outside ⇒ next window-open).
  // Admin-gated + audited through the same setAppSetting single-writer; migration 0024 relaxes the CHECK.
  'notify_window',
  // DESIGN-010/014 amendment (2026-07-09, build D) — POOL REFRESH AFTER SAVE (jsonb object:
  // { enabled, delayMinutes }; DEFAULT { enabled:true, delayMinutes:5 }). When on, a save/un-save on a
  // pending wall enqueues a debounced Maintainerr RULE re-execution `delayMinutes` later (coalesced per
  // kind via the pending_pool_refresh marker + an in-process timer; the incremental sync is the crash-safe
  // backstop) so shielded items leave the pending list quickly. Rule runs are heavy — the helper text
  // steers the delay ≥ a few minutes. Admin-gated + audited through setAppSetting; migration 0029 relaxes
  // the CHECK (and adds the pending_pool_refresh marker table).
  'pool_refresh_after_save',
  // DESIGN-015 amendment (2026-07-09) — the FINAL-WARNING push config (jsonb object:
  // { enabled, hoursBefore }; DEFAULT { enabled:true, hoursBefore:2 }). When on, green-light enqueues a
  // `batch_final_warning` outbox row `hoursBefore` hours before the window closes (a configurable
  // "last call" ahead of the sweep). Read fail-safe by `getFinalWarning` (typeof-guarded — a garbage
  // jsonb row can't disable the gate into a truthy string / yield a NaN lead time). Admin-gated +
  // audited through setAppSetting; migration 0030 relaxes the CHECK.
  'final_warning',
  // ADR-037 C-06 / DESIGN-016 (PLAN-017 Metrics) — the WAN link capacities the Metrics Overview charts
  // usage against (Mbps ints). `upload_capacity_mbps` seeds 300 (the owner's practical Plex outbound cap);
  // `download_capacity_mbps` seeds 2256 (the live provider figure — PROVISIONAL, owner to confirm Q-02).
  // Admin-editable + audited through the same setAppSetting single-writer; migration 0031 relaxes the CHECK.
  'upload_capacity_mbps',
  'download_capacity_mbps',
  // ADR-045 / DESIGN-023 (PLAN-026 Authentik role portal) — the two guardrail settings that scope which
  // Authentik groups the app may write. `authentik_owned_groups` (jsonb string[] of group NAMES; DEFAULT
  // ['family']) is the allowlist: membership writes are REFUSED for any group not in it, so the portal can
  // never touch authentik-admin-managed groups (authentik Admins, mfa-exempt, …). `authentik_group_map`
  // (jsonb object roleId → group name; DEFAULT {}) records each synced tier's role→Authentik-group binding
  // so a later role RENAME doesn't orphan the group (absent entry falls back to name.toLowerCase()).
  // Both are admin-mutated + audited through the same setAppSetting single-writer; migration 0036 relaxes
  // the CHECK. Auto-creating a synced tier appends its group to the allowlist + records the map entry.
  'authentik_owned_groups',
  'authentik_group_map',
  // DESIGN-035 D-17 (PLAN — collection size cap) — the MAX resolved membership a NON-ADMIN role may
  // create/add in one collection (int; DEFAULT 25). Acquisition is now ON, so an unbounded collection
  // could dump hundreds of monitored+searched items; this is the fence. LISTS are the admin-only
  // exception (an admin bypasses the cap outright). Admin-mutated + audited through the same
  // setAppSetting single-writer (never a non-admin write). migration 0067 relaxes the CHECK.
  'collection_size_cap',
  // ADR-082 / DESIGN-027 D-10 (PLAN-040 — MAM governor DB-backed config) — the audited governor knobs
  // (jsonb object: { limit, buffer, resumeFloor, trendPauseDelta }). Resolution is DB row → env
  // (MAM_UNSATISFIED_LIMIT/_BUFFER/_RESUME_FLOOR/_TREND_PAUSE_DELTA) → code defaults, so NO row ⇒ the
  // governor resolves exactly today's env/default config (C-03, zero-change deploy). Write-time
  // validation (C-04) enforces the invariants ADR-077 only checked at runtime: 0 ≤ resumeFloor < edge,
  // edge = limit − buffer > 0, limit ≤ 200 (the hard MAM cap), trendPauseDelta ≥ 1 — so an unsatisfiable
  // floor can never be stored. Admin-mutated + audited through the same setAppSetting single-writer
  // (setMamGovernorConfig validates first); migration 0074 relaxes the CHECK.
  'mam_governor_config',
  // ADR-083 / DESIGN-046 D-05 (PLAN-065 — *arr queue janitor) — the audited janitor config (jsonb object:
  // { modes: { sonarr|radarr|lidarr: { have_better|retry_import|bad_release: 'census'|'enforce' } },
  // maxActionsPerRun, minItemAgeHours, retryEscalateRuns }). The Promotion Ladder (T-240) is these cells:
  // DEFAULT ALL-CENSUS (no row ⇒ observe-only), owner-flippable per cell at runtime through the same
  // setAppSetting single-writer (audit row same-tx, hard rule 6; setArrQueueCleanupConfig validates the
  // invariants first). No env tier (unlike the governor there is no pre-existing env contract). migration
  // 0075 relaxes the CHECK.
  'arr_queue_cleanup_config',
  // ADR-093 C-11 / DESIGN-052 D-17 (PLAN-072) — the audited Seerr watchlist enrollment switch (jsonb object:
  // { enabled, onlyUserIds }). Absent ⇒ off. Read by the watchlist-registry mode's enrollment step; written only
  // through setAppSetting. migration 0081 relaxes the CHECK.
  'seerr_watchlist_enroll',
  // ADR-109 / DESIGN-055 D-01 (PLAN-077) — the Repair Guide's per-remedy kill switch (jsonb object: { <remedy>: bool },
  // the remedies in REPAIR_GUIDE_REMEDIES). Absent ⇒ every remedy off, so Fix keeps today's dialog and behaviour.
  // Admin-mutated + audited through setAppSetting (setRepairGuideRemedies validates first). migration 0098.
  'repair_guide_remedies',
  // DESIGN-055 D-09 (PLAN-077 P1) — the Known-Issue Servers (T-314): the Plex server slugs whose playback has a known
  // fault (jsonb string[]; the motivating case, HaynesOps' broken hardware transcoding, haynes-ops#3833, was fixed on
  // 2026-10-12, so it ships empty). Won't play triage suggests another
  // server first when a person's plays reached only these. Absent ⇒ []. Audited through setAppSetting. migration 0098.
  'playback_known_issue_servers',
  // ADR-111 C-03 / DESIGN-055 D-10 (PLAN-077 P7) — the Seerr Issue bridge's settings and kill switch (jsonb object:
  // { comment, resolve, bridgeUserId, commentFrom }): the Seerr user the comment and resolve post as (never user 1,
  // the owner), whether each write is on, and since when new issues get the comment. Absent ⇒ both off, no user, so
  // nothing is ever written to Seerr. Admin-mutated + audited through setAppSetting (setSeerrIssueBridge validates
  // first). migration 0105.
  'seerr_issue_bridge',
  // DESIGN-055 P7 decision 11: staff's one bounded, audited bridge smoke fixture (migration 0107).
  'seerr_issue_bridge_smoke',
  // ADR-119 / DESIGN-052 D-31 — the Age Guard library-fill switch. Absent ⇒ off, which is the 2026-10-03
  // newest-date rule. On, and only when that *arr's ledger covers 180 days: a library-fill Plex date does not
  // protect a title that is older on another server in a library of the fitting type. A title with no Plex
  // match is unknown either way (judgeAge), which only ever keeps more. migration 0109.
  'age_guard_ignore_library_fill',
  // ADR-130 / DESIGN-055 D-16 (OpenProject #1562) — the Checked Swap's engine (boolean). Absent ⇒ off: no run starts, and
  // the `episode-fix` mode writes nothing to Sonarr, open runs included. migration 0119.
  'episode_fix_engine',
  // ADR-130 / DESIGN-055 D-16 step 3 (OpenProject #1615) — one press of Fix on a TV episode that has a file starts a Fix Run,
  // with no question (boolean). Absent ⇒ off: Fix opens today's dialog. It needs the engine on too. migration 0121.
  'one_press_fix',
  // ADR-130 C-10 / DESIGN-055 D-16 decision 16 (OpenProject #1646) — the Staging Show ({ enabled, seriesId, tvdbId }): the one show of Sonarr's
  // where a Fix keeps the old file and checks the new one when its own show has no episode without a file. Absent ⇒ off and none named.
  // The app leaves the named show out everywhere, also while it is off. migration 0124.
  'fix_staging_show',
] as const;
export type AppSettingKey = (typeof APP_SETTING_KEYS)[number];

/**
 * ADR-109 / DESIGN-055 D-01 (PLAN-077) — the Repair Guide remedies, each switched on or off in `repair_guide_remedies`.
 * P1 ships the four Fix guards (DESIGN-055 D-08 rules 1-2, D-09); later phases append theirs. Every remedy ships off.
 * - `replacement_preview`: every Fix delete path shows the release that would replace the file and refuses the Same
 *   Release or nothing at all (T-308);
 * - `season_guard`: a season Fix marks failed only downloads every on-disk episode of which the person chose, and an
 *   episode Fix shows the pack it would cost;
 * - `language_check`: a Wrong language Fix reads the file's audio first and changes nothing when the language is there;
 * - `playback_triage`: a Won't play Fix first reads Playback Evidence (T-309).
 */
export const REPAIR_GUIDE_REMEDIES = [
  'replacement_preview',
  'season_guard',
  'language_check',
  'playback_triage',
  // DESIGN-055 D-07 (PLAN-077 P2): Force Search on a missing episode or movie reads the queue first and runs the Import
  // Check on a stuck download. Not a Fix remedy: it never opens the Fix guide on its own.
  'import_check',
  // DESIGN-055 D-04, D-05 (PLAN-077 P4): the Episode Re-map ("this file is really episode N", "shift this season by one")
  // and its Mislabel Block offer, plus the Title Check flag on the title page that opens it.
  'episode_remap',
  // DESIGN-055 D-06 (PLAN-077 P5): the Release Pick, every release for one missing episode or movie with the *arr's
  // reasons in plain words, a grab of an approved one and the guarded override of a rejected one (Q-01 ruling). Reached
  // from Force Search and from a re-map's emptied episodes; not a Fix remedy, so it never opens the Fix guide on its own.
  'release_pick',
  // DESIGN-055 D-08 (PLAN-077 P6): with the wanted audio in the file and that language the show's original one, Wrong
  // language sets the show's preferred audio language in Plex on every server that carries it (Q-03 ruling). Off: the
  // guide shows how to pick the track and changes nothing (P1). Needs `language_check`.
  'audio_preference',
  // DESIGN-055 D-08 rule 4 (PLAN-077 P6): with the wanted audio missing, an episode or movie Wrong language Fix replaces
  // the file with a release in that language (the Language Replace) instead of a blind search. Off: the Fix as before.
  // Needs `language_check`.
  'language_search',
] as const;
export type RepairGuideRemedy = (typeof REPAIR_GUIDE_REMEDIES)[number];

/**
 * ADR-109 C-04 / DESIGN-055 D-02 (PLAN-077, migration 0099) — what a Repair Request (T-302) does. P2 writes
 * `import_download` (the Import Check's ManualImport); `remap` (P4), `release_pick` (P5), `audio_preference` and
 * `language_search` (P6) arrive with their phases. text + CHECK, the single source of truth for both.
 */
export const REPAIR_REQUEST_KINDS = [
  'remap',
  'import_download',
  'release_pick',
  'audio_preference',
  'language_search',
] as const;
export type RepairRequestKind = (typeof REPAIR_REQUEST_KINDS)[number];

/** DESIGN-055 D-02 — the grain a Repair Request targets: a movie (`item`), a season, or one episode. */
export const REPAIR_REQUEST_SCOPES = ['item', 'season', 'episode'] as const;
export type RepairRequestScope = (typeof REPAIR_REQUEST_SCOPES)[number];

/**
 * DESIGN-055 D-02 — a Repair Request's lifecycle. `pending` (row committed, no *arr call yet) → `actioned` (the write was
 * sent) → `completed` (the read-back shows it landed) | `failed` (the *arr refused or the command failed) | `timed_out`
 * (still open at the 48-hour horizon). `refused` is a request the guide declined after the row existed. The OPEN statuses
 * are `pending` and `actioned`.
 */
export const REPAIR_REQUEST_STATUSES = ['pending', 'actioned', 'completed', 'refused', 'failed', 'timed_out'] as const;
export type RepairRequestStatus = (typeof REPAIR_REQUEST_STATUSES)[number];

/**
 * ADR-110 C-01, C-03 / DESIGN-055 D-05 (PLAN-077 P4, migration 0101) — a Title Check row's verdict: the Title Evidence
 * (T-304) of the imported file's name against the episodes it was filed on. Mirrors @hnet/domain's TitleVerdict.
 */
export const TITLE_CHECK_VERDICTS = ['agrees', 'disagrees', 'silent', 'ambiguous'] as const;
export type TitleCheckVerdict = (typeof TITLE_CHECK_VERDICTS)[number];
/** Where a Title Check row came from: the hourly census (`history`) or the one-off library-wide read (`backfill`). */
export const TITLE_CHECK_ORIGINS = ['history', 'backfill'] as const;
export type TitleCheckOrigin = (typeof TITLE_CHECK_ORIGINS)[number];

/**
 * ADR-110 C-04, C-05 / DESIGN-055 D-05 (PLAN-077 P4, migration 0101) — a Mislabel Block term's life: `active` (in the
 * profile), `expired` (365 days passed; left the profile), `removed` (staff removed it, or a write that could not be
 * read back). Its origin: a person's confirmed Episode Re-map, or the adoption of Case A's hand-made profile; ADR-113
 * (migration 0102) adds `staff`, a mislabelled-name term staff add with the in-cluster tool.
 */
export const MISLABEL_TERM_STATES = ['active', 'expired', 'removed'] as const;
export type MislabelTermState = (typeof MISLABEL_TERM_STATES)[number];
export const MISLABEL_TERM_ORIGINS = ['remap', 'adoption', 'staff'] as const;
export type MislabelTermOrigin = (typeof MISLABEL_TERM_ORIGINS)[number];
/**
 * ADR-113 / DESIGN-055 Q-10 ruling (migration 0102) — what a Mislabel Block term names: `group` (a series and a release
 * group, ADR-110 C-04; origin `remap` or `adoption`) or one of the three mislabelled names (origin `staff` or
 * `adoption`): `pair` (an episode number with another episode's title), `double` (a double-episode token) and `alias`
 * (an alternate title of the series).
 */
export const MISLABEL_TERM_KINDS = ['group', 'pair', 'double', 'alias'] as const;
export type MislabelTermKind = (typeof MISLABEL_TERM_KINDS)[number];

// ADR-111 C-01 / DESIGN-055 D-10 (PLAN-077 P3) — the Seerr Issue mirror's status (Seerr's 1 open, 2 resolved) and
// type (Seerr's issueType 1..4, stored as Seerr numbers them).
export const SEERR_ISSUE_STATUSES = ['open', 'resolved'] as const;
export type SeerrIssueStatus = (typeof SEERR_ISSUE_STATUSES)[number];
export const SEERR_ISSUE_TYPES = [1, 2, 3, 4] as const;
export type SeerrIssueType = (typeof SEERR_ISSUE_TYPES)[number];
export const SEERR_ISSUE_MEDIA_TYPES = ['movie', 'tv'] as const;
export type SeerrIssueMediaType = (typeof SEERR_ISSUE_MEDIA_TYPES)[number];

// ADR-111 C-03 / DESIGN-055 D-10 (PLAN-077 P7, migration 0105) — the Seerr Issue bridge's writes: what was written
// (`comment`, the fix-it-yourself invitation; `resolve`, the outcome note then the resolve) and where each stands
// (`intended` commits before the call, `done` after it, `failed` is retried a bounded number of times, `skipped` means
// Seerr had already resolved or deleted the issue when the bridge came to write).
export const SEERR_ISSUE_WRITE_KINDS = ['comment', 'resolve'] as const;
export type SeerrIssueWriteKind = (typeof SEERR_ISSUE_WRITE_KINDS)[number];
export const SEERR_ISSUE_WRITE_STATES = ['intended', 'done', 'failed', 'skipped'] as const;
export type SeerrIssueWriteState = (typeof SEERR_ISSUE_WRITE_STATES)[number];

// ADR-027 / DESIGN-004 D-15 (PLAN-010) — a MOTD's severity, driving the banner's token palette
// (`--color-info` / `--color-warning`) and its ARIA role (status vs alert). Stored inside the
// `motd` app_settings jsonb value (no DB CHECK of its own); this const array is the single source
// of truth for the TS type + the API zod enum. `critical` is intentionally out of scope (Open #4).
export const MOTD_SEVERITIES = ['info', 'warning'] as const;
export type MotdSeverity = (typeof MOTD_SEVERITIES)[number];

// ADR-023 / DESIGN-010 (addendum c) — the notification store's source set. PLAN-006 shipped the
// generic receiver with Maintainerr as source #1; ADR-026 / DESIGN-012 (PLAN-009 Bulletin) WIDENS
// it with Seerr + Tautulli adapters (migration 0018 rebuilds the notifications source CHECK).
// 'seerr' is the single canonical name for BOTH Overseerr and Seerr (one deployment, one source
// name — the Overseerr webhook agent posts here). text+CHECK, single source of truth for TS + the
// notifications SQL CHECK.
//
// 'trash' (migration 0020) is the APP itself as an event source: an app-initiated Trash deletion
// (Expedite / batch sweep) writes its own Activity notification here so it surfaces in the Activity
// tab independent of Maintainerr's webhook — Maintainerr does NOT webhook our API-triggered per-item
// `/collections/media/handle` calls, so app-expedited deletions would otherwise never reach Activity.
export const NOTIFICATION_SOURCES = ['maintainerr', 'seerr', 'tautulli', 'trash'] as const;
export type NotificationSource = (typeof NOTIFICATION_SOURCES)[number];

// ---------------------------------------------------------------------------
// ADR-050 / DESIGN-012 D-10 (PLAN-034 Helpdesk) — Bulletin: HELPDESK TICKET enums (migration
// 0040). A Ticket is a household media-issue report with a state machine, an append-only event
// history and a flat reply thread; it REPLACES the ADR-026 Messages board (the `messages` table
// and its visible/hidden/deleted moderation lifecycle were dropped in 0040 — owner ruling Q-03).
// text+CHECK, single source of truth for TS + the SQL CHECKs (DESIGN-001 D-02).
// ---------------------------------------------------------------------------

// A Ticket's state (requirement 5): 'open' (filed, nobody on it yet) → 'in_progress' (staff picked
// it up — absorbs the old "Triage" concept) → 'complete' (fixed/answered — TERMINAL; a recurrence
// is a new ticket) | 'rejected' (won't-do / duplicate / GitHub-bound — RE-OPENABLE, the analog of
// the old hide). The allowed edges live in @hnet/domain `TICKET_TRANSITIONS` (the single matrix
// `transitionTicket` enforces); every transition appends a ticket_events row with an optional
// household-visible note.
export const TICKET_STATUSES = ['open', 'in_progress', 'complete', 'rejected'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

// The Helpdesk intake taxonomy (ADR-050 option D — deliberately NOT FIX_REASONS: intake is broader
// and member-facing; a category never routes an automated action). Drives the icon tile a
// non-media ticket gets on the wall and the category glyph on media tiles:
//   playback  — won't play, buffering, errors mid-stream
//   audio     — no sound, out of sync, wrong language
//   subtitles — missing, wrong, or out-of-sync subtitles
//   quality   — bad quality or the wrong version/cut
//   missing   — an episode/season/title that should be in the library but isn't
//   other     — anything else about media or playback
// ADR-061 / DESIGN-032 D-01 (PLAN-038 — ticket media precision) — the LOCATOR kind qualifying a
// ticket's media link: which level of the title's hierarchy the ticket targets. NULL on the
// column = the whole title (the pre-locator meaning, unchanged). text+CHECK (migration 0051).
export const TICKET_TARGET_KINDS = ['season', 'episode', 'album', 'track'] as const;
export type TicketTargetKind = (typeof TICKET_TARGET_KINDS)[number];

// ---------------------------------------------------------------------------
// ADR-062 / DESIGN-033 (PLAN-041 — books/audiobooks/comics Fix). text+CHECK (DESIGN-001 D-02).
// ---------------------------------------------------------------------------

// The books Fix reason taxonomy (C-06). reason_text is required IFF 'other' (CHECKed).
export const BOOK_FIX_REASONS = ['wrong_language', 'corrupt_file', 'wrong_edition', 'bad_quality', 'other'] as const;
export type BookFixReason = (typeof BOOK_FIX_REASONS)[number];

// The acquisition route a books Fix takes — derived from media_kind (book/audiobook → LL; comic → Kapowarr).
export const BOOK_FIX_ROUTES = ['lazylibrarian', 'kapowarr'] as const;
export type BookFixRoute = (typeof BOOK_FIX_ROUTES)[number];

// Lifecycle (D-02): pending (audited row committed BEFORE any external call) → search_triggered →
// completed (async — the landed replacement observed) | failed. No blocklist/actioned step: LL and
// Kapowarr have no *arr mark-failed analog (ADR-062 C-02).
// ADR-067 / DESIGN-039 (PLAN-055) — 'queued' joins the set (migration 0057 rebuilds the CHECK): a
// fix whose GB identity resolve met the OPEN quota breaker (or tripped it) parks here instead of
// failing — an OPEN status (the one-open-per-(item, kind) dedupe holds) completed automatically by
// the goodreads-sync-hosted retryQueuedBookFixes pass. Quota weather ONLY: permanent failures
// (GB no-match, non-429 errors, LL step errors) still land 'failed' honestly.
export const BOOK_FIX_STATUSES = ['pending', 'queued', 'search_triggered', 'failed', 'completed'] as const;
export type BookFixStatus = (typeof BOOK_FIX_STATUSES)[number];

// The honest stale-file seam (ADR-062 C-03): v1 never moves library files; 'owner_quarantine'
// flags a fix whose bad copy needs the owner-side OPS-013 quarantine (the deferred Mode-2 signal).
export const BOOK_STALE_FILE_ACTIONS = ['none', 'owner_quarantine'] as const;
export type BookStaleFileAction = (typeof BOOK_STALE_FILE_ACTIONS)[number];

// The fine-grained books actions a role may be granted (the ADR-023/059 idiom; a ROW is the grant;
// Admin implies all). Ships UNGRANTED (Admin-only) for the owner's test window — then the Q-01
// ruling FLIPS it to the roles the owner chooses (via /admin → roles). ADR-071 (media-action UX):
// `force_search_book` joins `fix_book` as the SECOND books media-action grant — the books leg of
// the unified Fix + Force Search vocabulary (on-disk ⇒ both). Fix is the reasoned, durable repair
// (book_fix_requests); Force Search is the one-click quick re-search that leaves NO durable row.
export const BOOK_ACTIONS = ['fix_book', 'force_search_book'] as const;
export type BookAction = (typeof BOOK_ACTIONS)[number];

// ---------------------------------------------------------------------------
// ADR-070 / DESIGN-043 (PLAN-052 — collection manager + member contributions). text+CHECK
// (DESIGN-001 D-02): these const arrays are the single source of truth for the TS types AND the
// SQL CHECKs. The collection manager binds to Libretto's provider-parity API (DESIGN-037 D-10) —
// nothing here is a local recipe/collection store; the ONLY durable local state is the role grants
// (role_collection_action_grants) + the pending member suggestions (collection_suggestions).
// ---------------------------------------------------------------------------

// ADR-072 / DESIGN-043 D-14 (PLAN-052 PR4a) — the collection-manager action set, REBUILT from the retired
// `suggest`/`manage`/`acquire` triad to a SINGLE `find_missing` action (migration 0069 rebuilds this CHECK
// and clears the old grant rows). Direct add/edit within the size cap needs NO grant (everyone may add —
// ADR-072); admin implies unbounded + delete + ticket approve. `find_missing` is the per-collection
// acquisition knob's gate — the content-pulling lever a granted role may flip per collection (default users
// never can). Ships UNGRANTED (Admin-only) until the owner opens it per role at /admin (the books-Fix FLIP
// precedent — DESIGN-033). The grant grid + cron force-search wiring land in PR4c; the action exists now so
// migration 0069 is the only schema move.
export const COLLECTION_ACTIONS = ['find_missing'] as const;
export type CollectionAction = (typeof COLLECTION_ACTIONS)[number];

// The collection-manager PROVIDER discriminator (R2 — integration parity). 'libretto' is the books /
// audiobooks provider bound now (direct API — PR4a); 'kometa' is the movies/TV leg (the auto-merged
// haynes-ops write path — PR4b) behind the SAME provider-agnostic router. Both are valid over-cap ticket
// payload providers (DESIGN-043 D-11).
export const COLLECTION_PROVIDERS = ['libretto', 'kometa'] as const;
export type CollectionProvider = (typeof COLLECTION_PROVIDERS)[number];

// ADR-072 / DESIGN-043 D-09 (PLAN-052 PR4a) — the first-class /collections page's per-media-type
// sub-sections. Movies/TV bind the Kometa provider (PR4b); Books/Audiobooks bind Libretto (PR4a). Carried
// on the over-cap ticket payload so a materialized collection re-binds to the right provider + sub-section.
export const COLLECTION_MEDIA_TYPES = ['movies', 'tv', 'books', 'audiobooks'] as const;
export type CollectionMediaType = (typeof COLLECTION_MEDIA_TYPES)[number];

// The Libretto v1 builder set (DESIGN-037 D-05) — what SOURCE a books/audiobooks recipe is built from.
export const LIBRETTO_BUILDER_TYPES = [
  'static_ids',
  'hardcover_series',
  'nyt_list',
  'wikidata_award',
] as const;
export type LibrettoBuilderType = (typeof LIBRETTO_BUILDER_TYPES)[number];

// ADR-072 / DESIGN-042 D-04 (PLAN-052 PR4b) — the Kometa (Movies/TV) member-suggestible builder
// allowlist, EXACTLY the six single-validated-ref types the live haynes-ops config uses today
// (imdb_list / tmdb_collection_details / tvdb_list_details reduce to a URL or id; tmdb_movie /
// tmdb_show / tvdb_show to an id-list). The four owner-only query/search/regex engines
// (tmdb_discover / imdb_chart / imdb_search / plex_all) are DELIBERATELY absent — they are not
// single refs and stay hand-authored in haynes-ops. A builder Kometa supports but the owner does
// not use is never offered (R1 KISS). Never a raw-YAML passthrough (ADR-069).
export const KOMETA_BUILDER_TYPES = [
  'imdb_list',
  'tmdb_collection_details',
  'tvdb_list_details',
  'tmdb_movie',
  'tmdb_show',
  'tvdb_show',
] as const;
export type KometaBuilderType = (typeof KOMETA_BUILDER_TYPES)[number];

// The full collection builder vocabulary across BOTH providers — the shape the shared composer input
// + the over-cap ticket payload accept (validated per-provider in @hnet/domain: a Kometa builder on a
// books draft, or a Libretto builder on a movies draft, is rejected by the provider orchestrator).
// jsonb payload only — no DB CHECK constrains it, so widening the set needs no migration.
export const COLLECTION_BUILDER_TYPES = [
  ...LIBRETTO_BUILDER_TYPES,
  ...KOMETA_BUILDER_TYPES,
] as const;
export type CollectionBuilderType = (typeof COLLECTION_BUILDER_TYPES)[number];

// A recipe's reconcile mode (DESIGN-037 D-08): `sync` reconciles full membership + order to the
// builder output (adds/removes/repositions); `append` adds only, never removes.
export const COLLECTION_SYNC_MODES = ['append', 'sync'] as const;
export type CollectionSyncMode = (typeof COLLECTION_SYNC_MODES)[number];

// (ADR-072 killed the suggest→approve flow; COLLECTION_SUGGESTION_STATUSES + the collection_suggestions
// table are gone — migration 0069. The over-cap `collection_override` ticket, below, is the only escalation.)

export const TICKET_CATEGORIES = [
  'playback',
  'audio',
  'subtitles',
  'quality',
  'missing',
  'other',
  // DESIGN-035 D-17 — an admin-override request for an over-cap collection: a non-admin who tries to
  // create/add a collection whose resolved membership exceeds `collection_size_cap` opens a Modal that
  // mints this ticket (reusing the ADR-050 helpdesk board) so an admin can approve the larger bound.
  'collection_override',
] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];

// The fine-grained Bulletin message actions layered on top of the coarse `bulletin` section level
// (which gates READ). Since PLAN-034 (ADR-050 option H) these gate the HELPDESK: 'post' = create
// tickets; 'moderate' = drive ticket state transitions (staff triage — Q-02). Replies need NEITHER
// (any member with the `messages` sub-view grant may reply). The STORED values are unchanged from
// ADR-026 so no grant row migrates; only display labels changed. A ROW in
// role_message_action_grants = the action is granted (presence is the grant; no boolean — mirrors
// TRASH_ACTIONS / role_trash_action_grants). Admin implies both with no rows.
export const MESSAGE_ACTIONS = ['post', 'moderate'] as const;
export type MessageAction = (typeof MESSAGE_ACTIONS)[number];

// ADR-049 / DESIGN-012 amend (PLAN-027) — the two Bulletin SUB-VIEWS a role's visibility can be
// scoped to, layered on top of the coarse `bulletin` section level (which gates the section as a
// whole). A ROW in role_bulletin_view_grants means that view is granted (presence is the grant;
// mirrors MESSAGE_ACTIONS / role_message_action_grants in SHAPE). Unlike the message-action grants,
// the RESOLUTION is default-ON: because "Bulletin is for everyone" (ADR-026 C-02) a role with NO
// rows resolves to BULLETIN_VIEW_DEFAULTS (both views) — the section-default pattern, since these
// gate VISIBILITY (not additive powers). Present rows are the exact narrowing allowlist; the owner's
// Default role is narrowed to `messages` only (feed carries Family/Friends-oriented ops chatter). The
// server gates the feed/messages tRPC surfaces on the resolved set, so a role without a view gets
// FORBIDDEN — never a client-only hide. Admin implies BOTH with no rows. text+CHECK, single source.
export const BULLETIN_VIEWS = ['feed', 'messages'] as const;
export type BulletinView = (typeof BULLETIN_VIEWS)[number];

/**
 * ADR-049 C-02 — the no-row fallback for a role's Bulletin views (ADR-026 C-02 "Bulletin is for
 * everyone"). A role with ZERO role_bulletin_view_grants rows resolves to BOTH views; any present
 * rows are the exact allowlist (a narrowing). This differs from MESSAGE_ACTIONS (which default OFF)
 * BECAUSE views gate VISIBILITY of a section that ships visible, not an opt-in power — so absence is
 * "unconfigured ⇒ show all", like SECTION_DEFAULT_LEVELS, not "deny". Admin implies both via the
 * session short-circuit (no rows). Immutable snapshot so callers can't mutate the shared array.
 */
export const BULLETIN_VIEW_DEFAULTS: readonly BulletinView[] = ['feed', 'messages'] as const;

// ADR-022 C-01 — how an *arr-add run was initiated (restore_runs.reason, migration 0014).
// `restore` = the admin-only diff-driven failsafe (searches OFF, skip-if-present); `ledger_add`
// = the Ledger section's bulk Add-&-search (monitors present-but-unmonitored items, searches ON).
export const ARR_ADD_REASONS = ['restore', 'ledger_add'] as const;
export type ArrAddReason = (typeof ARR_ADD_REASONS)[number];

// ---------------------------------------------------------------------------
// ADR-018 / DESIGN-008 Phase 4 — Library metadata enrichment enums (D-01).
// media_metadata is a separate 1:1 sibling of media_items (ADR-018) carrying the
// volatile, multi-source, refreshed descriptive/quality data. These const arrays are
// the single source of truth for both the TS types and the SQL CHECK constraints
// (DESIGN-001 D-02 / HARD RULE — enums are text+CHECK, never Postgres enum types).
// ---------------------------------------------------------------------------

// Which harvest tier contributed a metadata row's PRIMARY descriptive fields. The
// per-tier `sources` jsonb records EVERY tier that landed (arr + tautulli + …); this
// scalar records the winning descriptive source in priority order (*arr first, then the
// *arr lookup for tombstoned/hole rows, then direct TMDB/TVDB). Tautulli/Maintainerr are
// additive (watch-stats / computed props) and ride `sources`, not this scalar — but are
// listed so a metadata row harvested ONLY from them still validates.
export const METADATA_SOURCES = [
  'arr', // the live *arr item list (ratings/images/genres/runtime/added)
  'arr_lookup', // the *arr /lookup endpoint (tombstoned / never-listed rows) — no re-add
  'tautulli', // watch-stats only
  'maintainerr', // computed rule-props only
  'tmdb', // direct TMDB fallback for holes the *arrs can't fill
  'tvdb', // direct TVDB fallback for holes
] as const;
export type MetadataSource = (typeof METADATA_SOURCES)[number];

// The quality/resolution tier of a Media Item, derived from the *arr's target quality
// profile (DESIGN-008 D-02 — approximate: it reflects the profile the *arr targets, not the
// exact on-disk file, which would cost a per-item file fetch across ~17.7k items). 'unknown'
// covers range/any profiles (e.g. "Any", "HD - 720p/1080p") that don't pin one resolution.
export const RESOLUTIONS = ['2160p', '1080p', '720p', '576p', '480p', 'sd', 'unknown'] as const;
export type Resolution = (typeof RESOLUTIONS)[number];

// Where the poster PROXY route streams a Media Item's poster from (ADR-019 — posters are
// proxied, never stored: no PVC, no image processing). 'arr' → the owning *arr's pre-resized
// MediaCover variant (server-side, API-key header); 'tmdb' → the TMDB CDN (w342) for
// tombstoned / lookup-sourced rows. Nullable on the row: null ⇒ the UI shows the KindIcon.
export const POSTER_SOURCES = ['arr', 'tmdb'] as const;
export type PosterSource = (typeof POSTER_SOURCES)[number];

// ---------------------------------------------------------------------------
// ADR-034 / DESIGN-015 — Pushover batch-lifecycle notifications: the transactional
// OUTBOX enums (migration 0024). text+CHECK, single source of truth for TS + the SQL
// CHECKs (DESIGN-001 D-02 / HARD RULE — enums are text+CHECK, never Postgres enum types).
// ---------------------------------------------------------------------------

// The delivery channel of an outbox row. 'email' opened by ADR-060 (PLAN-035, migration 0049):
// email rows carry their resolved recipient in payload.to (enqueue-time, same-tx — ADR-060 C-02)
// and deliver over the F-04 SMTP relay; the drainer routes rows to per-channel senders and skips
// (never fails) a channel whose credentials are absent.
export const NOTIFY_OUTBOX_CHANNELS = ['pushover', 'email'] as const;
export type NotifyOutboxChannel = (typeof NOTIFY_OUTBOX_CHANNELS)[number];

// The batch-lifecycle moment a row notifies (the sender renders title/message/url per type):
//   batch_created               — a batch was posted (manual OR space-policy-proposed): "review it".
//   batch_leaving_soon          — a batch was green-lit into Leaving Soon (deadline date carried).
//   batch_leaving_soon_reminder — the DAY BEFORE expiry: last chance to save.
//   batch_final_warning         — DESIGN-015 amendment (2026-07-09) — the CONFIGURABLE last-call ping,
//                                 enqueued at green-light with `earliest_send_at = expires_at − N hours`
//                                 (N = the `final_warning.hoursBefore` setting, READ at green-light). It
//                                 is skipped when that instant is already past / the window is shorter
//                                 than N. "Last call: … closes at <time> — N items still slated."
//   batch_swept                 — the windowed sweep closed the batch (summary).
//   smart_degraded              — ADR-040 / DESIGN-020 (PLAN-019) — a drive crossed a CRITICAL SMART
//                                 threshold since the last check (pass→FAIL, media_errors 0→n, spare
//                                 crossing threshold margin, a NEW critical_warning bit, or the
//                                 critical appdata pool wear crossing 80/90 %). Enqueued by
//                                 evaluateSmartAlerts in the SAME tx as the smart_drive_state update;
//                                 the renderer deep-links `…/metrics?tab=hardware`. Baseline-on-first-
//                                 sight never enqueues, so the known staging-pool bad state never pages.
//   smart_recovered             — a drive returned to health (FAIL→pass) — a low-noise recovery ping.
//   ticket_created              — ADR-050 / DESIGN-012 D-13 (PLAN-034 Helpdesk) — a household member
//                                 filed a Helpdesk ticket. Enqueued by createTicket in the SAME tx as
//                                 the ticket + creation-event inserts (ADR-034 C-01), so the admins'
//                                 Pushover ping commits with the ticket or not at all. The renderer
//                                 deep-links the ticket detail page. Migration 0040 rebuilds the CHECK.
//   mam_gate_paused             — ADR-054 / DESIGN-027 (PLAN-039 MAM governor) — the governor PAUSED the
//                                 LazyLibrarian MAM Torznab provider because unsatisfied torrents reached
//                                 the rank-cap threshold (limit − buffer) OR the qBittorrent count failed
//                                 (fail-closed). Enqueued by evaluateMamGovernor in the SAME tx as the
//                                 mam_gate_state upsert (ADR-034 C-01). Transitions-only (open→paused).
//   mam_gate_resumed            — the governor RE-ENABLED the MAM provider because headroom returned
//                                 (unsatisfied dropped below the threshold). Transitions-only (paused→open).
//   mam_gate_stuck              — headroom has been PINNED at 0 (unsatisfied ≥ the hard limit) for > 48h:
//                                 demand far exceeds the ~rank-limit-per-72h throughput (the owner may want
//                                 to prioritise the wanted list / push a rank bump). Fires ONCE per stuck
//                                 episode (deduped by mam_gate_state.pinned_alerted_at). Migration 0041
//                                 rebuilds the CHECK.
export const NOTIFY_OUTBOX_EVENT_TYPES = [
  'batch_created',
  'batch_leaving_soon',
  'batch_leaving_soon_reminder',
  'batch_final_warning',
  'batch_swept',
  'smart_degraded',
  'smart_recovered',
  'ticket_created',
  'mam_gate_paused',
  'mam_gate_resumed',
  'mam_gate_stuck',
  //   activity_import_failed      — RETIRED 2026-09-23 (ADR-090 / DESIGN-030 D-07a, issue #556). It was the
  //                                 ADR-059 per-failure row evaluateActivityFailures enqueued for each newly
  //                                 seen import failure — with no channel, so on the default 'pushover' one,
  //                                 contradicting the owner ruling (NO per-event push, in-app only), and with
  //                                 no renderer case, so it would have pushed the Trash fallback copy. Nothing
  //                                 enqueues it now: the nightly digest (activity_failure_digest) reads the
  //                                 open activity_import_failures rows directly. renderOutboxMessage returns
  //                                 null for it, so a stray row is failed, never sent. The value stays here
  //                                 only for CHECK parity (migration 0048) — no destructive migration.
  'activity_import_failed',
  //   ticket_replied / ticket_status_changed — ADR-060 / DESIGN-031 D-02 (PLAN-035) — the ticket
  //                                 AUTHOR's opt-in email moments (email channel only; never enqueued
  //                                 for the author's own action). Migration 0049 rebuilds the CHECK.
  'ticket_replied',
  'ticket_status_changed',
  //   activity_failure_digest     — ADR-060 follow-up (PLAN-048 tail, 2026-07-15) — the NIGHTLY admin
  //                                 email summarizing OPEN activity_import_failures (email channel only;
  //                                 the failure-digest sync mode enqueues ONE row per run, none when the
  //                                 ledger is clean). Migration 0050 rebuilds the CHECK.
  'activity_failure_digest',
] as const;
export type NotifyOutboxEventType = (typeof NOTIFY_OUTBOX_EVENT_TYPES)[number];

// ---------------------------------------------------------------------------
// ADR-051/052/053 / DESIGN-026 (PLAN-029 — Library views, grouping & the S&F overhaul).
// text+CHECK, single source of truth for the TS types + the SQL CHECKs (DESIGN-001 D-02).
// ---------------------------------------------------------------------------

// ADR-052 / DESIGN-026 D-06 — the Library "wall" a per-user preference row is keyed by (one row
// per (user_id, wall)). One entry per Library kind sub-tab: the *arr walls (movies / tv / music),
// the live-Plex walls (peloton / youtube) and the book walls (books / comics). This
// is the presentation scope — NOT a section id (SECTION_IDS gates VISIBILITY; a wall is a tab a
// role can already see). library_preferences.wall is CHECK-constrained to this set.
// ADR-075 C-06 (PLAN-060) — the `audiobooks` wall key RETIRED with the Audiobooks wall (ebooks +
// audiobooks unified into one Books wall); migration 0071 dropped the orphaned rows + rebuilt the CHECK.
export const LIBRARY_WALLS = [
  'movies',
  'tv',
  'music',
  'peloton',
  'youtube',
  'books',
  'comics',
] as const;
export type LibraryWall = (typeof LIBRARY_WALLS)[number];

// ADR-051 / DESIGN-026 D-01 — the three view SHAPES a wall renders in: 'flat' (the current poster
// grid, one card per item), 'grouped' (aggregate cards keyed by a grouping dimension — Author /
// Series / Channel / Exercise), 'hierarchy' (the existing TV Shows → Seasons → Episodes drill-in,
// unchanged). library_preferences.view is CHECK-constrained to this set.
export const LIBRARY_VIEW_SHAPES = ['flat', 'grouped', 'hierarchy'] as const;
export type LibraryViewShape = (typeof LIBRARY_VIEW_SHAPES)[number];

// ADR-052 / DESIGN-026 D-06 — a stored sort direction. Mirrors the D-09 librarySortShape wire enum
// so a stored preference round-trips 1:1 with the URL `?sort=field:dir` segment (D-10).
export const SORT_DIRECTIONS = ['asc', 'desc'] as const;
export type SortDirection = (typeof SORT_DIRECTIONS)[number];

// ---------------------------------------------------------------------------
// ADR-055 / DESIGN-028 (PLAN-044 — Goodreads requests MVP). The Integration enums.
// text+CHECK, these const arrays are the single source of truth for the TS types + the SQL
// CHECKs (DESIGN-001 D-02 / HARD RULE — enums are text+CHECK, never Postgres enum types).
// ---------------------------------------------------------------------------

// The external providers a user can link (user_integrations.provider). v1 ships 'goodreads' only —
// PUBLIC shelf RSS, no OAuth, no secret (the Goodreads API was retired 2020; shelf RSS is the durable
// path per .agents/context/2026-07-11-books-list-sources-research.md). The framework phase (PLAN-043)
// generalizes to a provider registry; the column leaves room for Hardcover/Trakt without a type change.
export const INTEGRATION_PROVIDERS = ['goodreads'] as const;
export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];

// A linked integration's lifecycle status (user_integrations.status). 'linked' = actively synced;
// 'unlinked' = the user removed it (row retained for audit; re-link flips it back to 'linked'); 'error'
// = the last sync could not reach / parse the public shelf (last_sync_error carries the human message).
export const INTEGRATION_STATUSES = ['linked', 'unlinked', 'error'] as const;
export type IntegrationStatus = (typeof INTEGRATION_STATUSES)[number];

// ADR-057 (PLAN-045 — all shelves acquire, owner ruling A1-overruled). The Goodreads shelves a linked
// integration syncs, in CANONICAL order (the chip/filter order + the request-attribution priority when one
// book sits on several shelves). The first three are Goodreads BUILT-IN exclusive shelves (they exist on
// every account, even empty); 'did-not-finish' is the conventional CUSTOM shelf slug — absent on most
// accounts, so the sync tolerates a 404 for it (A3) and the UI populated-value-gates its chip. This is the
// user_integrations.shelves DEFAULT (jsonb string[], no CHECK — a future provider phase may carry other
// slugs); migration 0047 backfills existing want-shelf-only rows.
export const GOODREADS_SHELVES = ['to-read', 'currently-reading', 'read', 'did-not-finish'] as const;
export type GoodreadsShelf = (typeof GOODREADS_SHELVES)[number];

// A book_requests per-FORMAT status (book_requests.ebook_status / audio_status / comic_status). Books queue
// BOTH ebook+audio formats (owner ruling — "we grab both so it's one for all"); a COMIC request (ADR-056 /
// PLAN-046) tracks the SINGLE comic_status instead (comics are Kapowarr's domain, never LazyLibrarian's).
// Each format tracks its own lifecycle:
//   requested — minted locally from an unmatched shelf want; not yet pushed to LazyLibrarian / Kapowarr.
//   wanted    — books: pushed to LL + monitored Wanted (addBook → queueBook → searchBook). comics: the volume
//               is added + MONITORED in Kapowarr. The *arr "Missing" analog: monitored, searching, not on disk.
//   grabbed   — books: LL reports a release Snatched. comics: some of the volume's issues are downloading.
//   landed    — the format Open/Have in LL OR it appears in our books_items mirror; comics: all issues on disk.
//   missing   — could not obtain the format (LL Skipped/Ignored; comics: no ComicVine match / search exhausted).
//               The per-format Missing entry that supports the manual "Search again" (R3 — the *arr idiom).
export const BOOK_REQUEST_STATUSES = [
  'requested',
  'wanted',
  'grabbed',
  'landed',
  'missing',
] as const;
export type BookRequestStatus = (typeof BOOK_REQUEST_STATUSES)[number];

// The FORMATS a request tracks. Books queue ebook+audiobook (always both); a COMIC (ADR-056 / PLAN-046) is a
// third routed format tracked by book_requests.comic_status + routed to KAPOWARR (never LL — the ebook/audio
// LL push is skipped for a comic). The comic leg has no DB CHECK referencing this const (comic_status reuses
// BOOK_REQUEST_STATUSES); this array documents the three request formats + gates the manual-search dispatch.
export const BOOK_REQUEST_FORMATS = ['ebook', 'audiobook', 'comic'] as const;
export type BookRequestFormat = (typeof BOOK_REQUEST_FORMATS)[number];

// ADR-065 / DESIGN-036 (PLAN-050) — WHO minted a book_requests row:
//   goodreads  — a user's shelf want (the ADR-055 path; shelf_item_id/integration_id NOT NULL).
//   pairing    — the ESTATE's system want for an unpaired library title's missing format (no user, no
//                shelf; pairing_books_item_id names the anchor library item).
//   collection — DESIGN-038 D-13 (migration 0068): the estate's want for a books/audiobooks COLLECTION's
//                MISSING member (a Libretto recipe reports it missing from the target library — the
//                collection Wanted tiles). No user, no shelf; collection_id + collection_member_ref name
//                it. Rebuilt from Libretto's current missing set each sync (a member that became held
//                drops out and its want reconciles away).
//   The origin↔keys coherence is CHECK-enforced (migration 0054; extended for 'collection' in 0068).
export const BOOK_REQUEST_ORIGINS = ['goodreads', 'pairing', 'collection', 'list'] as const;
export type BookRequestOrigin = (typeof BOOK_REQUEST_ORIGINS)[number];

// Issue #735 (DESIGN-028 amendment 2026-10-06, migration 0093) — the two LazyLibrarian formats a LazyLibrarian Release
// names (LazyLibrarian's Status vs AudioStatus); `ll_format_releases.format` CHECK.
export const LL_RELEASE_FORMATS = ['ebook', 'audiobook'] as const;
export type LlReleaseFormat = (typeof LL_RELEASE_FORMATS)[number];

// ADR-101 / DESIGN-028 amendment 2026-10-06 (issue #741, migration 0096) — the Request Event: one append-only
// `book_request_events` row per book_requests row a single writer minted, changed or deleted, written in the same
// transaction (`@hnet/domain` book-request-events.ts, the only domain module that writes book_requests).
//   kind  — what the write did to the row (CHECK-enforced).
//   actor — who made it: `sync` (a scheduled job, the default), `repair` (a one-off repair script), `user` (a person's
//           action, with `actor_user_id`). CHECK-enforced.
//   reason — the decision that made the write. Typed here, NOT CHECK-enforced: a new writer adds its reason without a
//           migration (the `ll_format_releases.reason` precedent); the type keeps a writer from inventing one.
export const BOOK_REQUEST_EVENT_KINDS = ['mint', 'update', 'delete'] as const;
export type BookRequestEventKind = (typeof BOOK_REQUEST_EVENT_KINDS)[number];

export const BOOK_REQUEST_EVENT_ACTORS = ['sync', 'repair', 'user'] as const;
export type BookRequestEventActor = (typeof BOOK_REQUEST_EVENT_ACTORS)[number];

export const BOOK_REQUEST_EVENT_REASONS = [
  // goodreads shelf wants (syncShelfRequests)
  'list_want_minted',
  // ADR-128 C-02: the other format added to a one-format Book List request by the hourly pass
  'list_twin_minted',
  'list_want_resolved',
  'list_lookup_missed',
  'shelf_want_minted',
  'shelf_want_refreshed',
  // the LazyLibrarian push and reconcile (goodreads, pairing)
  'll_pushed',
  'll_reconciled',
  'll_requeued',
  // Kapowarr comics
  'comic_routed',
  'comic_reconciled',
  // the Landed Truth (T-281): a format taken out of `landed` / `grabbed`
  'landed_reverted',
  // the Gone LazyLibrarian Book (T-279) and the one re-request (#668)
  'll_book_gone_repointed',
  'll_book_gone_settled',
  'll_rerequest',
  // pairing wants (format-pairing)
  'pairing_want_minted',
  'pairing_want_refreshed',
  'pairing_want_revived',
  'pairing_held_format_landed',
  'pairing_want_reidentified',
  'pairing_want_retitled',
  // collection wants (books-collections-sync, the collection force-search)
  'collection_want_minted',
  'collection_want_refreshed',
  'collection_want_dropped',
  'collection_removed',
  'collection_want_downloaded',
  'collection_want_download_reverted',
  'force_search_reopened',
  'wrong_author_released',
  // parks (any `unroutable_reason`; the row's after-value names which) and their lifts
  'parked',
  'unparked',
  // the English Edition (T-282)
  'english_edition_switched',
  // the issue #693 repair
  'wrong_volume_repaired',
  'removed_anchor_settled',
  'parked_want_conformed',
] as const;
export type BookRequestEventReason = (typeof BOOK_REQUEST_EVENT_REASONS)[number];

// ADR-065 C-02 — HOW a books_format_pairs row was matched. v1 has exactly the conservative
// normalized-title + author-agreement matcher; an identifier-backed matcher (ISBN/ASIN — DESIGN-036
// Q-02) would join this const + relax the CHECK.
export const FORMAT_PAIR_MATCH_KINDS = ['title_author'] as const;
export type FormatPairMatchKind = (typeof FORMAT_PAIR_MATCH_KINDS)[number];

// ---------------------------------------------------------------------------
// ADR-088 / ADR-089 / DESIGN-049 D-07 (PLAN-068 — Watch Companion). text + CHECK: these const arrays are
// the single source of truth for the TS column types AND the migration-0077 CHECKs (DESIGN-001 D-02 — never
// Postgres enum types). The instance a watch_events row came from and watch_titles.next_server reuse
// PLEX_SERVER_SLUGS (each Tautulli instance tracks the Plex server of the same slug — ADR-068).
// ---------------------------------------------------------------------------

// watch_accounts.role — v1 tracks exactly ONE `owner` row, the ADR-029 Server Owner (a partial unique index
// enforces "one owner" in the schema; the MCP principal IS that row — DESIGN-049 D-03). `household` is
// reserved for household persons (PRD Q-12): the model is keyed by Plex account id, so adding one is data.
export const WATCH_ACCOUNT_ROLES = ['owner', 'household'] as const;
export type WatchAccountRole = (typeof WATCH_ACCOUNT_ROLES)[number];

// watch_events.kind — the Tautulli history media_types that become Watch Events (T-243). Every other
// media_type (tracks, clips) is skipped at ingest (DESIGN-049 D-09 step 2), so it never reaches the table.
export const WATCH_EVENT_KINDS = ['movie', 'episode'] as const;
export type WatchEventKind = (typeof WATCH_EVENT_KINDS)[number];

// The kind of a TITLE (T-244) — watch_titles.kind, watch_marks.kind (the resolved identity) and
// watch_reco_signals.kind. A title is a show or a movie; seasons and episodes live inside a show's row.
export const WATCH_TITLE_KINDS = ['show', 'movie'] as const;
export type WatchTitleKind = (typeof WATCH_TITLE_KINDS)[number];

// watch_titles.show_status — from the ledger (Sonarr's `ended` flag) when the *arrs manage the show, else
// NULL. Separates `caught_up` (still running) from `finished` (DESIGN-049 D-10).
export const WATCH_SHOW_STATUSES = ['continuing', 'ended'] as const;
export type WatchShowStatus = (typeof WATCH_SHOW_STATUSES)[number];

// watch_marks.action — Watch Marks (T-248). `watched` is the ONLY statement that writes Plex watched state
// (owner ruling 2026-09-23, "Mark it in Plex too"); `not_interested` and `not_mine` NEVER call Plex — the
// children watch on the owner account and an un-mark would erase their progress (ADR-088).
// ADR-092 / DESIGN-051 D-07 (PLAN-071, migration 0080) — `watchlist_add` / `watchlist_remove`: a Watchlist
// Change (T-260), the owner's plex.tv watchlist changed through `set_watchlist` (never view state, never a
// library). They are NOT watch statements: only their own queries read them (the watchlist overlay, undo and
// its replay guard, the `set_watchlist` remove pool, the unsettled check; DESIGN-051 D-07), and every reader of
// the statements (Ever Watched, exclusions, the Taste Profile, dismissals, Unfinished, seeds) ignores them.
export const WATCH_STATEMENT_ACTIONS = ['watched', 'not_interested', 'not_mine'] as const;
export type WatchStatementAction = (typeof WATCH_STATEMENT_ACTIONS)[number];
export const WATCH_WATCHLIST_ACTIONS = ['watchlist_add', 'watchlist_remove'] as const;
export type WatchWatchlistAction = (typeof WATCH_WATCHLIST_ACTIONS)[number];
export const WATCH_MARK_ACTIONS = [...WATCH_STATEMENT_ACTIONS, ...WATCH_WATCHLIST_ACTIONS] as const;
export type WatchMarkAction = (typeof WATCH_MARK_ACTIONS)[number];

// watch_marks.scope — what a mark covers (DESIGN-049 D-14 step 1): a movie; a whole show; one season; one
// episode; or `through` = everything up to and including (season, episode).
export const WATCH_MARK_SCOPES = ['movie', 'show', 'season', 'episode', 'through'] as const;
export type WatchMarkScope = (typeof WATCH_MARK_SCOPES)[number];

// watch_marks.plex_result — the Plex write-back outcome (D-14 steps 4/6): inserted `pending` before any
// write, finalized `written` / `partial` / `failed`, or `not_on_plex` (no holding server — history only).
// `none` = a mark that never writes Plex (`not_interested` / `not_mine`). A Watchlist Change (ADR-092) is
// `pending` → `written` | `failed`: a `failed` one whose `plex_error` starts `not sent:` never went out, one that
// starts `unknown:` may have landed. The overlay skips a failed change; undo still picks it (DESIGN-051 D-04: a
// failed add is removed anyway, a failed remove is left as it is).
export const WATCH_MARK_PLEX_RESULTS = [
  'pending',
  'written',
  'partial',
  'not_on_plex',
  'failed',
  'none',
] as const;
export type WatchMarkPlexResult = (typeof WATCH_MARK_PLEX_RESULTS)[number];

// watch_marks.revert_result — the undo outcome (D-15); NULL until `undo_last_change` reverts the mark.
// `none` = nothing to unscrobble (a dismiss, or a `watched` mark that flipped nothing).
export const WATCH_MARK_REVERT_RESULTS = ['written', 'partial', 'failed', 'none'] as const;
export type WatchMarkRevertResult = (typeof WATCH_MARK_REVERT_RESULTS)[number];

// watch_reco_signals.source — the recommendation input caches (ADR-089 / DESIGN-049 D-17): the owner's
// plex.tv watchlist, and the daily TMDB `/recommendations` seeds of recently finished titles.
export const WATCH_RECO_SOURCES = ['watchlist', 'tmdb_seed'] as const;
export type WatchRecoSource = (typeof WATCH_RECO_SOURCES)[number];

// ---------------------------------------------------------------------------
// ADR-091 / DESIGN-050 D-03 (PLAN-069 — public OAuth connectors for the MCP surface, migration 0078). The
// in-app OAuth 2.1 authorization server's closed vocabularies. Each is the single source of truth for its
// TS type AND its SQL CHECK (DESIGN-001 D-02). @hnet/oauth (pure: zod only at runtime, D-01) declares the same
// lists for its validators and metadata; `packages/oauth/__tests__/parity.test.ts` fails on any drift.
// ---------------------------------------------------------------------------

// The scopes the authorization server issues (D-02, ADR-091 C-05) — exactly these three, advertised in both
// metadata documents (@hnet/oauth keeps its own copy — it imports nothing at runtime but zod — and a parity
// test pins the two). `offline_access` gates refresh-token issuance; a request without `scope` gets all three.
export const OAUTH_SCOPES = ['watch:read', 'watch:write', 'offline_access'] as const;
export type OAuthScope = (typeof OAUTH_SCOPES)[number];

// oauth_clients.token_endpoint_auth_method (D-02/D-04): public PKCE clients (ChatGPT, Claude Code, Codex)
// register `none`; a confidential client posts its secret in the body or in HTTP Basic.
export const OAUTH_TOKEN_ENDPOINT_AUTH_METHODS = [
  'none',
  'client_secret_post',
  'client_secret_basic',
] as const;
export type OAuthTokenEndpointAuthMethod = (typeof OAUTH_TOKEN_ENDPOINT_AUTH_METHODS)[number];

// oauth_clients.grant_types members (D-04): a registration may narrow to a subset, never widen.
export const OAUTH_GRANT_TYPES = ['authorization_code', 'refresh_token'] as const;
export type OAuthGrantType = (typeof OAUTH_GRANT_TYPES)[number];

// oauth_clients.response_types (D-04): the authorization-code flow only.
export const OAUTH_RESPONSE_TYPES = ['code'] as const;
export type OAuthResponseType = (typeof OAUTH_RESPONSE_TYPES)[number];

// code_challenge_method on transactions and codes (D-05): PKCE S256 only — `plain` is refused (OAuth 2.1).
export const OAUTH_CODE_CHALLENGE_METHODS = ['S256'] as const;
export type OAuthCodeChallengeMethod = (typeof OAUTH_CODE_CHALLENGE_METHODS)[number];

// oauth_audit.event (D-03 / D-05 / D-08, hard rule 6): the four audited connector transitions, each written by
// its @hnet/domain oauth single-writer in the SAME transaction as the state change — `consent_granted` (Approve
// issued a code), `consent_denied` (Deny discarded the request), `client_disconnected` (the Connected apps page
// revoked every token of a client for a user) and `family_revoked_on_reuse` (a spent or revoked refresh token
// was presented, so its whole family was revoked).
export const OAUTH_AUDIT_EVENTS = [
  'consent_granted',
  'consent_denied',
  'client_disconnected',
  'family_revoked_on_reuse',
] as const;
export type OAuthAuditEvent = (typeof OAUTH_AUDIT_EVENTS)[number];

// ---------------------------------------------------------------------------
// ADR-093 / DESIGN-052 D-05 (PLAN-072 — watchlist protection for Trash and the Release Block, migration 0081).
// Each const array is the single source of truth for its TS type AND its SQL CHECK (DESIGN-001 D-02).
// ---------------------------------------------------------------------------

/** watchlist_registry_runs.trigger — who started a refresh (D-04, D-07): the CronJob, the sweep's inline refresh,
 *  or a person running the mode by hand. */
export const WATCHLIST_REGISTRY_TRIGGERS = ['schedule', 'sweep', 'manual'] as const;
export type WatchlistRegistryTrigger = (typeof WATCHLIST_REGISTRY_TRIGGERS)[number];

/** watchlist_registry_runs.status (D-04). Only an `ok` run can verify the Registry Gate (D-07). */
export const WATCHLIST_REGISTRY_RUN_STATUSES = ['running', 'ok', 'failed'] as const;
export type WatchlistRegistryRunStatus = (typeof WATCHLIST_REGISTRY_RUN_STATUSES)[number];

/** watchlist_registry_runs.failure (D-04): the roster read failed, the owner's list failed or was truncated, or an
 *  unexpected error ended the run (`error`, DESIGN-052 D-25). */
export const WATCHLIST_REGISTRY_RUN_FAILURES = ['roster', 'owner', 'owner_truncated', 'error'] as const;
export type WatchlistRegistryRunFailure = (typeof WATCHLIST_REGISTRY_RUN_FAILURES)[number];

/** watchlist_registry_accounts.class (D-01). */
export const WATCHLIST_ACCOUNT_CLASSES = [
  'owner',
  'home_full',
  'home_managed',
  'friend',
  'seerr_only',
] as const;
export type WatchlistAccountClass = (typeof WATCHLIST_ACCOUNT_CLASSES)[number];

/** watchlist_registry_accounts.status — derived from the account's sources (D-04). */
export const WATCHLIST_ACCOUNT_STATUSES = [
  'never_read',
  'read',
  'carried',
  'unresolvable',
  'unreadable',
] as const;
export type WatchlistAccountStatus = (typeof WATCHLIST_ACCOUNT_STATUSES)[number];

/** The read paths of D-02 (`switch` is the managed-user Home switch, disabled until Q-01). */
export const WATCHLIST_SOURCES = ['discover', 'community', 'seerr', 'switch'] as const;
export type WatchlistSource = (typeof WATCHLIST_SOURCES)[number];

/** watchlist_registry_sources.status — the per-(account, source) state machine (D-04). */
export const WATCHLIST_SOURCE_STATUSES = [
  'never_read',
  'read',
  'carried',
  'unreadable',
  'not_applicable',
] as const;
export type WatchlistSourceStatus = (typeof WATCHLIST_SOURCE_STATUSES)[number];

/** watchlist_registry_sources.last_outcome — what one read of one source came to (D-04 outcome rules). */
export const WATCHLIST_SOURCE_OUTCOMES = ['ok', 'failed', 'not_applicable'] as const;
export type WatchlistSourceOutcome = (typeof WATCHLIST_SOURCE_OUTCOMES)[number];

/** The two title kinds a watchlist holds (the discover provider's `movie` / `show`). */
export const WATCHLIST_ITEM_KINDS = ['movie', 'show'] as const;
export type WatchlistItemKind = (typeof WATCHLIST_ITEM_KINDS)[number];

/** trash_batch_items.keep_reason — why the sweep kept a batch item (D-05, D-09, D-14). The guardian's
 *  reasons, the two pre-guardian skips, the release that could not be recorded (D-11), the Age Guard's
 *  `recently_added` (DESIGN-052 D-26, migration 0086), the Request Keep's `media_request`
 *  (ADR-118, migration 0111: the ledger tags include `mediarequests`), and the Release Name Check's
 *  `release_unverified` and `release_block_full` (ADR-117, migration 0110). */
export const TRASH_KEEP_REASONS = [
  'tag',
  'recently_watched',
  'watchlisted',
  'unevaluable',
  'not_in_pool',
  'live_excluded',
  'release_unrecorded',
  'recently_added',
  // ADR-099 D-4 — an open save intent (a Save the app recorded). Authoritative whether or not Maintainerr holds the
  // exclusion yet.
  'saved',
  // ADR-117 / DESIGN-052 D-29 (migration 0110) — the file on disk has no verified posted release name, so no term
  // can be shown to block it: the title is kept until a name is on record.
  'release_unverified',
  // D-29 — the delete's terms would not all fit under the Release Block's cap; nothing older is pruned to make room.
  'release_block_full',
  // ADR-118 / DESIGN-052 D-30 (migration 0111) — the title's ledger tags include `mediarequests`.
  'media_request',
] as const;
export type TrashKeepReason = (typeof TRASH_KEEP_REASONS)[number];

/** trash_deleted_releases.arr_kind — the Release Block covers Radarr and Sonarr only (D-13). */
export const DELETED_RELEASE_ARR_KINDS = ['radarr', 'sonarr'] as const;
export type DeletedReleaseArrKind = (typeof DELETED_RELEASE_ARR_KINDS)[number];

/** legacy_release_names.record_kind (ADR-117 / DESIGN-052 D-29, migration 0110) — what the old Radarr or Sonarr
 *  database recorded: a grab, an import, a failed download, or the file record's original release name. */
export const LEGACY_RELEASE_RECORD_KINDS = ['grabbed', 'imported', 'failed', 'file'] as const;
export type LegacyReleaseRecordKind = (typeof LEGACY_RELEASE_RECORD_KINDS)[number];

/** trash_deleted_releases.identity_source — where a Deleted-Release Record's identity came from (D-11, D-15). */
export const DELETED_RELEASE_IDENTITY_SOURCES = [
  'arr_grab_history',
  'arr_file',
  'ledger_grab',
  'legacy_sab',
  'none',
  // ADR-117 / DESIGN-052 D-29 (migration 0110) — a name the Radarr or Sonarr database from before the 2026-07-03 move
  // recorded for the title's own id (`legacy_release_names`).
  'legacy_arr',
] as const;
export type DeletedReleaseIdentitySource = (typeof DELETED_RELEASE_IDENTITY_SOURCES)[number];

/** trash_deleted_releases.term_confidence (D-12): `low_confidence` when the only name was the *arr's own renamed
 *  file, so the self-check cannot validate the term. */
export const DELETED_RELEASE_TERM_CONFIDENCES = ['verified', 'low_confidence'] as const;
export type DeletedReleaseTermConfidence = (typeof DELETED_RELEASE_TERM_CONFIDENCES)[number];

/** trash_deleted_releases.state (D-13, D-14): recorded before the delete (`in_flight`), `active` once the *arr no
 *  longer has the item, `abandoned` when the delete did not happen, `expired` / `pruned` when it ages out. */
export const DELETED_RELEASE_STATES = ['in_flight', 'active', 'abandoned', 'expired', 'pruned'] as const;
export type DeletedReleaseState = (typeof DELETED_RELEASE_STATES)[number];

/** trash_deleted_releases.origin (D-11, D-15). */
export const DELETED_RELEASE_ORIGINS = ['sweep', 'expedite', 'backfill', 'remediation'] as const;
export type DeletedReleaseOrigin = (typeof DELETED_RELEASE_ORIGINS)[number];

/** trash_sweep_status.last_outcome — how the scheduled sweep of a due batch ended (D-14). */
export const TRASH_SWEEP_OUTCOMES = [
  'ok',
  'paused_gate',
  'paused_release_block',
  'paused_audit_unsafe',
  'aborted_arr',
] as const;
export type TrashSweepOutcome = (typeof TRASH_SWEEP_OUTCOMES)[number];

/** trash_title_exclusions.arr_kind — a Title Exclusion is written on Radarr or Sonarr (ADR-097 / DESIGN-052 D-27). */
export const TITLE_EXCLUSION_ARR_KINDS = ['radarr', 'sonarr'] as const;
export type TitleExclusionArrKind = (typeof TITLE_EXCLUSION_ARR_KINDS)[number];

/** trash_title_exclusions.origin — which path wrote it: the sweep or Expedite before a delete, or the one-off backfill
 *  for titles Trash deleted before the app wrote exclusions (ADR-097 / DESIGN-052 D-27, D-28). */
export const TITLE_EXCLUSION_ORIGINS = ['sweep', 'expedite', 'backfill'] as const;
export type TitleExclusionOrigin = (typeof TITLE_EXCLUSION_ORIGINS)[number];
