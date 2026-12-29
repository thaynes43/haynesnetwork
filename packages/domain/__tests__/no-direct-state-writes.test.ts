import { readFile, readdir, stat } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * ADR-003 / ADR-010 — the single-writer CI guard (donor: todos-for-dues
 * packages/domain/__tests__/no-direct-state-writes.test.ts): role/permission tables may
 * only be written by the @hnet/domain helpers, which co-write their audit rows in the
 * same transaction (CLAUDE.md hard rule 6). This scan fails the build if any code
 * outside packages/domain/ (packages/api, apps/web, scripts, … as they appear) touches
 * the guarded tables directly — raw SQL or Drizzle call forms.
 */

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const ALLOWED_DIR_PREFIX = `packages${sep}domain${sep}`;

/**
 * Schema/constraint tests that exercise DB-level invariants directly (CHECK
 * constraints, seed semantics). They validate the schema, not the domain helpers.
 * New code should not add to this list — route through @hnet/domain instead.
 */
const ALLOWED_FILES = new Set<string>([
  'packages/db/__tests__/migrations.test.ts',
  'packages/db/__tests__/media-ledger.test.ts',
]);

// DESIGN-001 D-12 / ADR-012 guarded tables: users.role_id, roles, role_app_grants,
// app_catalog + the audit tables (user_role_transitions, permission_audit). DESIGN-005
// D-12 extends the watched list with the Phase 2 media-ledger tables: media_items,
// ledger_events, fix_requests, restore_runs, sync_runs, sync_state. ADR-017 / DESIGN-007
// D-01 adds the Phase 3 Plex tables: plex_servers, plex_libraries, role_library_grants,
// plex_share_audit (registry refresh + role grants + share ledger all go through
// packages/domain single-writers). ADR-018 / DESIGN-008 D-01 adds media_metadata (the
// metadata harvest writes only through upsertMediaMetadataBatch — same single-writer class
// as media_items itself; synced descriptive data, no per-row audit event required). ADR-021 /
// DESIGN-009 adds role_section_permissions (setSectionPermission co-writes permission_audit in-tx).
// ADR-024 adds role_plex_server_all_grants (setRoleLibraries co-writes update_role_libraries in-tx).
// ADR-023 / DESIGN-010 adds role_trash_action_grants (setRoleTrashActions co-writes permission_audit
// in-tx) and notifications (recordNotification is the sole writer — the webhook receiver's sink).
// ADR-025 / DESIGN-011 adds app_settings (setAppSetting co-writes permission_audit in-tx) and the
// three batch tables (trash_batches, trash_batch_items, trash_batch_saves — the trash-batches
// single-writers own every state write + same-tx transition/save event). ADR-026 / DESIGN-012
// adds role_message_action_grants (setRoleMessageActions co-writes permission_audit in-tx) and
// tickets / ticket_events / ticket_replies (ADR-050 — createTicket/transitionTicket/addTicketReply are
// the sole writers; ticket_events is append-only and the ticket_created outbox row rides the same tx).
// ADR-034 / DESIGN-015 adds notification_outbox (enqueueOutbox is the sole enqueuer — same-tx with the
// batch transition; deliverOutbox the sole updater — both @hnet/domain, the notify-outbox sync mode).
// ADR-035 adds trash_candidates + trash_candidates_state (the candidate READ-MODEL —
// refreshTrashCandidates/removeTrashCandidateRows in trash-candidates.ts are the sole writers;
// derived, rebuildable state, so those writers are the documented no-audit-row exemption).
// ADR-040 / DESIGN-020 (PLAN-019) adds smart_drive_state (the per-drive last-known SMART state the
// smart-alerts sync mode diffs against — evaluateSmartAlerts in smart-alerts.ts is the sole writer;
// it enqueues the notification_outbox transition row in the same tx, so the outbox row IS its audit
// trail — a documented no-ledger-row exemption like trash_candidates_state).
// ADR-086 / DESIGN-048 (PLAN-067) adds trash_save_intents — the DURABLE, REVOCABLE save intent
// keyed on the *arr identity (a Maintainerr exclusion is keyed on the ephemeral Plex ratingKey and is
// nightly-pruned when a file replacement re-keys the item, silently lapsing the Save). The @hnet/domain
// save-intent single-writer owns every write and co-writes the `trash_excluded` ledger row in the SAME
// tx (hard rule 6). Rows are REVOKED, never deleted, but the DELETE forms are guarded too so nothing
// outside the domain can quietly drop an intent. The same change closes a PRE-EXISTING omission
// (ADR-086 D-14): pending_pool_refresh claimed a @hnet/domain single writer in its schema comment but
// was never actually in this list — now guarded on all three families so the claim and the enforcement
// agree.
// ADR-043 / DESIGN-021 (PLAN-024) adds poster_guard_applications (the APPEND-ONLY Peloton poster apply
// ledger the poster-guard sync mode writes — runPelotonPosterGuard in poster-guard.ts is the sole writer;
// it inserts the drift-baseline+audit row in the same tx it records each re-apply). Append-only, so only
// the INSERT / .insert forms are guarded (rows are never updated or deleted).
// ADR-044 / DESIGN-022 (PLAN-021) adds ai_usage_chats (the synced Open WebUI chat-usage MIRROR the
// ai-usage-sync mode upserts — syncAiUsage in ai-usage.ts is the sole writer; it upserts one row per OWUI
// chat in a single transaction). A rebuildable read-model like trash_candidates/smart_drive_state — the
// data of record lives in Open WebUI, so the writer appends no ledger/audit row (documented exemption).
// Upserted (insert + on-conflict update), so the INSERT / UPDATE / .insert / .update forms are all guarded.
// ADR-045 / DESIGN-023 (PLAN-026) adds three tables: authentik_users (the Authentik-directory MIRROR the
// authentik-users sync + on-demand refresh + post-write re-read upsert — upsertAuthentikUsers in
// authentik-users.ts is the sole writer; a rebuildable read-model, documented no-audit exemption; guarded
// INSERT/UPDATE); pending_role_assignments (the parked role intent for an Authentik-only identity — the
// assignRolePortal orchestrator inserts+supersedes it with a same-tx permission_audit 'assign_pending_role'
// row, consumePendingRoleOnSignin marks it consumed via assignRole in one tx; guarded INSERT/UPDATE/DELETE);
// authentik_group_audit (the APPEND-ONLY external group-write ledger the portal writes AFTER each Authentik/
// OWUI apply, the plex_share_audit class; guarded INSERT only). NOTE consumePendingRoleOnSignin lives in
// packages/auth, not packages/domain — it is allow-listed below so the login-time consumer can stamp the
// pending row.
// ADR-046 / DESIGN-024 (PLAN-023) adds books_items (the synced Kavita + Audiobookshelf MIRROR the
// books-sync mode upserts — syncBooks in books.ts is the sole writer; it upserts the fresh snapshot AND
// tombstones vanished rows in one transaction). A rebuildable read-model like ai_usage_chats — the data
// of record lives in Kavita/ABS, so the writer appends no ledger/audit row (documented exemption).
// Upserted + tombstoned, so the INSERT / UPDATE / .insert / .update forms are guarded (never hard-deleted).
// ADR-047 / DESIGN-025 (PLAN-028) adds media_plex_matches (the *arr→Plex match cache the plex-match sync
// mode writes — syncPlexMatches in plex-match.ts is the sole writer, and repairCrossTypePlexMatches in the
// same file is the cross-type delete it also runs; it upserts the resolved matches and
// HARD-DELETES the ones a fully-read library no longer serves, plus any row whose library type does not
// fit the ledger kind, in one transaction). A rebuildable derived
// cache like trash_candidates — the *arrs + Plex are the sources of truth, so no ledger/audit row
// (documented exemption). Upserted + reconciled, so the INSERT / UPDATE / DELETE (+ Drizzle) forms are all
// guarded.
// ADR-064 / DESIGN-035 (PLAN-037) adds plex_collections + plex_collection_members (the mirrored Plex
// collections the collections-sync mode writes — syncPlexCollections in plex-collections.ts is the sole
// writer; it upserts the fresh collection/member snapshot and HARD-DELETES stale rows scoped to
// fully-read sections/collections, in one transaction). A rebuildable derived cache like
// media_plex_matches — external software (Plex/Kometa) is ALWAYS the collections source of truth
// (owner doctrine R1), so no ledger/audit row (documented exemption). Upserted + reconciled, so the
// INSERT / UPDATE / DELETE (+ Drizzle) forms are all guarded.
// ADR-054 / DESIGN-027 (PLAN-039) adds mam_gate_state (the MAM governor's single-row gate state the
// mam-governor sync mode upserts — evaluateMamGovernor in mam-governor.ts is the sole writer; on a gate
// transition / >48h zero-headroom it enqueues the notification_outbox row in the same tx, so the outbox row
// IS its audit trail — a documented no-ledger-row exemption like smart_drive_state). Upserted (insert +
// on-conflict update), so the INSERT / UPDATE / .insert / .update forms are guarded.
// ADR-049 / DESIGN-012 amend (PLAN-027) adds role_bulletin_view_grants (a role's Bulletin sub-view
// visibility grants — setRoleBulletinViews in bulletin-view-permissions.ts is the sole writer; it
// replace-sets the rows + co-writes a permission_audit 'update_bulletin_views' row in the SAME tx, exactly
// like setRoleMessageActions). Replace-set (delete-all + insert, never UPDATE), so the INSERT / DELETE
// (+ Drizzle .insert/.delete) forms are guarded; the raw-SQL seed lives in migrations (exempt dir).
// ADR-052/053 / DESIGN-026 (PLAN-029 — Library views + per-user state) adds four per-user tables, all
// UPSERTED (insert + on-conflict update), so the INSERT / UPDATE / .insert / .update forms are guarded
// (never DELETE — cascade FKs clean up on user/item delete). None writes an audit row — descriptive UI
// state / rebuildable synced read-models (the ADR-052 C-04 / media_metadata class, documented exemption):
//   • library_preferences   — the per-user, per-wall view/sort store (setLibraryPreference is the sole writer).
//   • notification_preferences — the per-user notification opt-ins (setNotificationPreference is the sole writer; ADR-060).
//   • book_fix_requests / role_books_action_grants — the books Fix aggregate + its grants (createBookFixRequest / setRoleBookActions — ADR-062).
//   • user_account_map       — the app-user↔account mapping (upsertUserAccountHandles / ensurePlexUserIdMapping).
//   • user_media_watch       — the per-user video watch read-model (upsertUserMediaWatchBatch).
//   • user_book_progress     — the per-user ABS book read-state (upsertUserBookProgressBatch).
// ADR-055 / DESIGN-028 (PLAN-044 — Goodreads requests MVP) adds three tables, all guarded to
// packages/domain single-writers: user_integrations (link/unlink audited — linkIntegration/
// unlinkIntegration co-write a permission_audit link_integration/unlink_integration row in the SAME tx;
// markIntegrationSynced is the unaudited sync-marker writer — guarded INSERT/UPDATE); integration_shelf_items
// (the synced shelf-RSS MIRROR — upsertShelfItems is the sole writer; a rebuildable read-model like
// books_items, documented no-audit exemption; upsert+tombstone ⇒ guarded INSERT/UPDATE); book_requests (the
// request/Missing LEDGER — syncShelfRequests/markRequestPushed/applyRequestReconcile mint+reconcile
// unaudited, recordManualSearch co-writes a permission_audit request_book_search row same-tx; upsert+update
// ⇒ guarded INSERT/UPDATE, never hard-deleted — the shelf-item cascade FK cleans up).
// ADR-066 / DESIGN-038 (PLAN-051) adds books_collections + books_collection_members (the mirrored book
// collections the books-collections-sync mode writes — syncBooksCollections in books-collections.ts is
// the sole writer; it upserts the fresh collection/member snapshot (resolving member refs against live
// books_items rows) and HARD-DELETES stale rows scoped to fully-read (source, kind) families /
// fully-read collections, in one transaction). A rebuildable derived cache like plex_collections —
// external software (Kavita/ABS) is ALWAYS the collections source of truth (owner doctrine R1 applied
// to books), so no ledger/audit row (documented exemption). Upserted + reconciled, so the INSERT /
// UPDATE / DELETE (+ Drizzle) forms are all guarded.
// ADR-065 / DESIGN-036 (PLAN-050 — book ⇄ audiobook pairing) adds books_format_pairs (the FORMAT PAIR
// derived cache the format-pairing sync mode rebuilds — syncFormatPairs in format-pairing.ts is the sole
// writer; it inserts fresh pairs, advances survivors, and DELETES pairs whose either side tombstoned, in
// one transaction). A rebuildable derived cache like media_plex_matches — the book servers are the sources
// of truth, so no ledger/audit row (documented exemption). Upserted + reconciled, so the INSERT / UPDATE /
// DELETE (+ Drizzle .insert/.update/.delete) forms are all guarded. The same change widens book_requests
// (origin='pairing' system wants) — already guarded above; mintPairingWants joins its writer set.
// ADR-067 / DESIGN-039 (PLAN-055 — GB quota resilience) adds gb_quota_state (the Google Books quota
// circuit breaker's single-row state — tripGbQuotaBreaker / clearGbQuotaBreaker / consultGbQuotaGate's
// probe claim in gb-quota-breaker.ts are the sole writers; consulted by every GB call site through the
// guardedGbResolve seam). Derived, rebuildable operational state like mam_gate_state — but with NO
// outbox row either (quota exhaustion is routine daily weather, ADR-067 C-09; the trail is the row +
// the one-line logs + the queued-fix actions_taken steps — a documented no-ledger-row exemption).
// Upserted + cleared; guarded in ALL SIX families (SQL INSERT/UPDATE/DELETE + Drizzle forms).
// ADR-067 / DESIGN-039 (PLAN-055 amend — D-21..D-24) adds gb_call_budget (the daily GB CALL BUDGET
// ledger — the gb_quota_state sibling that remembers per-consumer first-party GB call counts against the
// current quota-day so the estate's own consumers stay inside the shared key's low per-day cap
// unattended). recordGbCalls in gb-call-budget.ts is the sole writer (a day-rolling upsert). Derived,
// rebuildable operational state like gb_quota_state — NO audit/outbox row (routine daily weather,
// self-healing on the day roll). Upserted (insert + on-conflict update); guarded in ALL SIX families.
// ADR-072 / DESIGN-043 (PLAN-052 PR4a — direct-add) guards role_collection_action_grants (a role's
// fine-grained collection action grants — setRoleCollectionActions in collection-permissions.ts is the
// sole writer; it replace-sets the rows + co-writes a permission_audit 'update_collection_actions' row in
// the SAME tx, exactly like setRoleBookActions — delete-all + insert, never UPDATE, so INSERT/DELETE
// (+ Drizzle .insert/.delete) are guarded). The retired collection_suggestions table was DROPPED (migration
// 0069) and is no longer guarded. The over-cap definition rides tickets.collection_override_payload — the
// already-guarded `tickets` single-writer (createCollectionOverrideTicket) owns that write.
// DESIGN-038 D-13 (2026-07-18 — books/audiobooks collection Wanted tiles) mints origin='collection'
// book_requests from Libretto's missing set (syncCollectionWants in book-requests.ts is the sole writer,
// the syncPlexCollections wanted-row analog) and — new for book_requests — RECONCILE-DELETES the wants no
// longer missing (scoped to origin='collection' so goodreads/pairing wants are never touched). A
// rebuildable derived cache of Libretto's current missing set: no audit row (documented exemption). The
// INSERT/UPDATE guard already confines the mint to packages/domain; book_requests is intentionally NOT in
// the DELETE guard families (test cleanups delete it directly, and the reconcile lives in packages/domain,
// exempt from every pattern) — the established "book_requests is deleted only by the shelf-item cascade"
// stance, now widened to include the domain reconcile.
// ADR-080 (PLAN-041 Gap B — per-role media-action budgets) adds role_media_action_budgets (a role's
// hourly Fix/Force-Search budget — setRoleMediaActionBudget in media-action-budgets.ts is the sole
// writer; it upserts the row + co-writes a permission_audit 'update_media_action_budget' row in the
// SAME tx, exactly like setSectionPermission — hard rule 6). Upserted (insert + on-conflict update;
// setting 0 is still an upsert, never a delete; role deletion cascades at the DB level), so the INSERT
// / UPDATE (+ Drizzle .insert/.update) forms are guarded.
// ADR-088 / ADR-089 / DESIGN-049 D-07 (PLAN-068 — Watch Companion, migration 0077) adds five tables, all
// written ONLY by the @hnet/domain watch single-writers: watch_accounts (the tracked Plex accounts — the
// `watch` sync upserts the single `owner` row every MCP tool answers for), watch_events (the APPEND-ONLY
// Watch Event log — insert-or-ignore on (instance, tautulli_row_id), never updated), watch_titles (the
// Title State snapshot — upserted by the sync, by live revalidation and by the Watch Mark write-through;
// re-keyed in place, never deleted: a title gone from Plex keeps its event facts), watch_marks (the owner's
// explicit, reversible statements — the only path that writes Plex; the rows ARE their own audit trail,
// finalized and reverted in place) and watch_reco_signals (the recommendation input cache — each run
// REPLACES one source's rows for the account in one transaction). No permission_audit/ledger rows: the
// read-model is rebuildable from Tautulli + Plex (the media_plex_matches class) and the marks audit
// themselves. All five are guarded in the INSERT / UPDATE families (+ Drizzle .insert/.update — UPDATE on the
// append-only log too, so nothing outside the domain can rewrite history; the domain's one event UPDATE is
// the DESIGN-049 Q-06 `fillShowGuids`, which only fills a NULL show_guid); watch_reco_signals (the replace),
// watch_titles (history must never be dropped from outside the domain), and — driver ruling, PLAN-068 S5 —
// watch_events (the append-only log) and watch_marks (the owner's corrections and the undo record, not
// rebuildable — OPS-015 §7) also in DELETE (+ .delete): nothing outside the domain may ever delete them, and
// the domain itself never does. Only the account DELETE form stays unguarded like book_requests; the schema
// carries that invariant instead — writers never delete an account, the rebuildable event/title/signal rows
// cascade from it, and watch_marks RESTRICT the account delete.
// ADR-091 / DESIGN-050 D-01 / D-03 (PLAN-069 — public OAuth connectors for the MCP surface, migration 0078) adds
// the six OAuth tables: oauth_clients, oauth_authorizations, oauth_authorization_codes, oauth_refresh_tokens,
// oauth_access_tokens and the append-only oauth_audit. @hnet/oauth is PURE (it validates and decides, it never
// touches a database); EVERY write is a @hnet/domain oauth single-writer (src/oauth/*: registerClient,
// startAuthorization, grantConsent, denyConsent, exchangeCode, rotateRefreshToken, revokeToken,
// revokeFamilyOnReuse, disconnectClient, touchLastUsed, pruneExpired), and consent grant / deny, disconnect and
// reuse revocation co-write their oauth_audit row in the SAME tx (hard rule 6). All six are guarded in ALL SIX
// families (SQL INSERT/UPDATE/DELETE + Drizzle .insert/.update/.delete): nothing outside the domain may mint a
// token, revoke one, or rewrite or drop the audit history. Inside the domain, the DELETE forms are confined
// further by `oauth-delete-paths.test.ts` — to pruneExpired (the inline pruner, D-03) and the two consent writers
// (which delete the pending request they decide, D-05 step 7).
// ADR-093 / DESIGN-052 D-05 (PLAN-072 — watchlist protection, migration 0081) adds eight tables, all written ONLY by
// @hnet/domain single-writers: the Watchlist Registry (watchlist_registry_runs / _accounts / _sources / _items and
// plex_discover_ids — refreshWatchlistRegistry in watchlist-registry.ts is the sole writer; derived, rebuildable
// state, so it appends no ledger/audit row — the trash_candidates exemption — and each refresh's trail is its runs
// row), trash_deleted_releases (the Deleted-Release Record — the release-block writers), seerr_watchlist_enrollments
// (the enrollment writer: a pending row inserted before the Seerr POST, after its GET answered, confirmed once both
// flags are seen on; D-25bs, D-25cj) and trash_sweep_status (the scheduled sweep's one-row outcome). All eight are guarded in ALL SIX families: nothing outside the domain may add, rewrite or drop what the
// Registry Gate and the Watchlist Keep read, or the record a Release Block term was derived from.
// ADR-094 / DESIGN-046 D-14 adds arr_queue_cleanup_block_terms (the janitor release block's append-only term records;
// reconcileJanitorReleaseBlock is the sole writer, inserting each row in the transaction of the profile write and its
// read-back), guarded like its sibling arr_queue_cleanup_actions in the insert families.
// Issue #735 (DESIGN-028 amendment 2026-10-06, migration 0093) adds ll_format_releases (the LazyLibrarian Release: a book
// format the app queued for a want it then gave up, pending until unqueued or found owned, held or gone). Written only by
// the ll-release.ts single writers (recordLlReleases inside the abandoning writer's transaction, and the drain); derived
// operational state, no audit row. Guarded in all six forms.
// ADR-097 / DESIGN-052 D-27 adds trash_title_exclusions (the Title Exclusion audit: one append-only row per import-list
// exclusion the app wrote; ensureTitleExclusions is the sole writer, inserting each row in the transaction of the *arr
// write and its read-back), guarded in ALL SIX families: nothing outside the domain may add, rewrite or drop it.
// ADR-101 (issue #741) adds book_request_events (the Request Event: one append-only row per book_requests mint, change
// or delete, inserted in the writer's transaction by book-request-events.ts), guarded in ALL SIX families. Inside the
// domain, `book-request-write-paths.test.ts` confines every book_requests write to that one module.
// ADR-109 C-04 / DESIGN-055 D-02 (PLAN-077 P2) adds repair_requests (the Repair Request: one row per remedy a person
// confirmed, opened with its ledger event and moved only by repair-requests.ts), guarded in ALL SIX families.
// ADR-111 C-01 / DESIGN-055 D-10 (PLAN-077 P3) adds seerr_issues (the Seerr Issue mirror and its staff note, written only
// by seerr-issues.ts: the sync's and the webhook's reads, and the audited staff note), guarded in ALL SIX families.
// ADR-111 C-03 / DESIGN-055 D-10 (PLAN-077 P7) adds seerr_issue_writes (the Seerr Issue bridge's comment and resolve, one
// row per issue and kind, written only by seerr-issue-writes.ts before and after each Seerr call), guarded in ALL SIX.
// ADR-110 C-03, C-04 / DESIGN-055 D-05 (PLAN-077 P4) adds title_checks (the Title Check census, written only by
// title-check.ts) and mislabel_block_terms (the Mislabel Block's terms, inserted only by mislabel-block.ts in the
// transaction of the profile write and its read-back), guarded in ALL SIX families.
// ADR-109 C-04, C-06 / DESIGN-055 D-06 (PLAN-077 P5) adds release_pick_lists (the Release Pick's lists, written only by
// release-pick.ts with their release_list_requested event, and pruned by it after a week), guarded in ALL SIX families.
// ADR-114 / DESIGN-055 P4 decisions 26-34 adds watch_carries, watch_carry_states and watch_carry_marks (the Watch Carry,
// its Carry Snapshot and its append-only mark audit, written only by watch-carry.ts), guarded in ALL SIX families.
// ADR-117 / DESIGN-052 D-29 (migration 0110) adds legacy_release_names and legacy_download_jobs (the release names from
// before the 2026-07-03 move, inserted only by legacy-release-load.ts; never updated or deleted), guarded in ALL SIX
// families. Inside the domain, the test below confines every write to them to that one module.
// ADR-130 / DESIGN-055 D-16 (migration 0119) adds episode_fix_runs and episode_fix_attempts (the one-press Fix's Fix Runs
// and the releases each tried, written only by episode-fix-run.ts), guarded in ALL SIX families.
const FORBIDDEN_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  {
    name: 'UPDATE users SET role_id (SQL)',
    regex: /UPDATE\s+users\s+SET\s+role_id\b/i,
  },
  {
    name: 'INSERT INTO guarded/audit table (SQL)',
    regex:
      /INSERT\s+INTO\s+(watchlist_registry_runs|watchlist_registry_accounts|watchlist_registry_sources|watchlist_registry_items|plex_discover_ids|trash_deleted_releases|legacy_release_names|legacy_download_jobs|trash_title_exclusions|book_request_events|seerr_watchlist_enrollments|trash_sweep_status|oauth_clients|oauth_authorizations|oauth_authorization_codes|oauth_refresh_tokens|oauth_access_tokens|oauth_audit|watch_accounts|watch_events|watch_titles|watch_marks|watch_reco_signals|trash_save_intents|pending_pool_refresh|user_role_transitions|permission_audit|roles|role_app_grants|role_section_permissions|role_trash_action_grants|role_message_action_grants|role_bulletin_view_grants|role_media_action_budgets|notifications|notification_outbox|smart_drive_state|mam_gate_state|arr_queue_cleanup_actions|arr_queue_cleanup_block_terms|library_preferences|notification_preferences|book_fix_requests|role_books_action_grants|user_account_map|user_media_watch|user_book_progress|poster_guard_applications|ai_usage_chats|authentik_users|pending_role_assignments|authentik_group_audit|books_items|media_plex_matches|plex_collections|plex_collection_members|books_collections|books_collection_members|ll_format_releases|gb_quota_state|gb_call_budget|books_format_pairs|books_pairing_reservations|tickets|ticket_events|ticket_replies|app_settings|trash_batches|trash_batch_items|trash_batch_saves|trash_candidates|trash_candidates_state|app_catalog|media_items|media_metadata|ledger_events|fix_requests|repair_requests|seerr_issues|seerr_issue_writes|title_checks|mislabel_block_terms|release_pick_lists|watch_carries|episode_fix_runs|episode_fix_attempts|watch_carry_states|watch_carry_marks|restore_runs|sync_runs|sync_state|plex_servers|plex_libraries|role_library_grants|role_plex_server_all_grants|plex_share_audit|user_integrations|integration_shelf_items|book_requests|role_collection_action_grants)\b/i,
  },
  {
    name: 'UPDATE guarded table (SQL)',
    regex:
      /UPDATE\s+(watchlist_registry_runs|watchlist_registry_accounts|watchlist_registry_sources|watchlist_registry_items|plex_discover_ids|trash_deleted_releases|legacy_release_names|legacy_download_jobs|trash_title_exclusions|book_request_events|seerr_watchlist_enrollments|trash_sweep_status|oauth_clients|oauth_authorizations|oauth_authorization_codes|oauth_refresh_tokens|oauth_access_tokens|oauth_audit|watch_accounts|watch_events|watch_titles|watch_marks|watch_reco_signals|roles|role_section_permissions|role_trash_action_grants|role_message_action_grants|role_media_action_budgets|notifications|notification_outbox|smart_drive_state|mam_gate_state|library_preferences|user_account_map|user_media_watch|user_book_progress|ai_usage_chats|authentik_users|pending_role_assignments|books_items|media_plex_matches|plex_collections|plex_collection_members|books_collections|books_collection_members|ll_format_releases|gb_quota_state|gb_call_budget|books_format_pairs|books_pairing_reservations|tickets|ticket_events|ticket_replies|app_settings|trash_batches|trash_batch_items|trash_batch_saves|trash_candidates|trash_candidates_state|trash_save_intents|pending_pool_refresh|app_catalog|media_items|media_metadata|ledger_events|fix_requests|repair_requests|seerr_issues|seerr_issue_writes|title_checks|mislabel_block_terms|release_pick_lists|watch_carries|episode_fix_runs|episode_fix_attempts|watch_carry_states|watch_carry_marks|restore_runs|sync_runs|sync_state|plex_servers|plex_libraries|role_library_grants|role_plex_server_all_grants|user_integrations|integration_shelf_items|book_requests)\s+SET\b/i,
  },
  {
    name: 'DELETE FROM guarded table (SQL)',
    regex:
      /DELETE\s+FROM\s+(watchlist_registry_runs|watchlist_registry_accounts|watchlist_registry_sources|watchlist_registry_items|plex_discover_ids|trash_deleted_releases|legacy_release_names|legacy_download_jobs|trash_title_exclusions|book_request_events|seerr_watchlist_enrollments|trash_sweep_status|oauth_clients|oauth_authorizations|oauth_authorization_codes|oauth_refresh_tokens|oauth_access_tokens|oauth_audit|watch_events|watch_marks|watch_titles|watch_reco_signals|trash_save_intents|pending_pool_refresh|role_app_grants|role_section_permissions|role_trash_action_grants|role_message_action_grants|role_bulletin_view_grants|notifications|notification_outbox|smart_drive_state|ai_usage_chats|pending_role_assignments|tickets|ticket_events|ticket_replies|app_settings|trash_batches|trash_batch_items|trash_batch_saves|trash_candidates|trash_candidates_state|roles|app_catalog|media_items|media_metadata|media_plex_matches|plex_collections|plex_collection_members|books_collections|books_collection_members|ll_format_releases|gb_quota_state|gb_call_budget|books_format_pairs|books_pairing_reservations|ledger_events|fix_requests|repair_requests|seerr_issues|seerr_issue_writes|title_checks|mislabel_block_terms|release_pick_lists|watch_carries|episode_fix_runs|episode_fix_attempts|watch_carry_states|watch_carry_marks|restore_runs|sync_runs|sync_state|plex_servers|plex_libraries|role_library_grants|role_plex_server_all_grants|role_collection_action_grants|plex_share_audit)\b/i,
  },
  {
    name: '.insert() into guarded/audit table (Drizzle)',
    regex:
      /\.insert\(\s*(?:[A-Za-z_$][\w$]*\.)?(watchlistRegistryRuns|watchlistRegistryAccounts|watchlistRegistrySources|watchlistRegistryItems|plexDiscoverIds|trashDeletedReleases|legacyReleaseNames|legacyDownloadJobs|trashTitleExclusions|bookRequestEvents|seerrWatchlistEnrollments|trashSweepStatus|oauthClients|oauthAuthorizations|oauthAuthorizationCodes|oauthRefreshTokens|oauthAccessTokens|oauthAudit|watchAccounts|watchEvents|watchTitles|watchMarks|watchRecoSignals|userRoleTransitions|permissionAudit|roleAppGrants|roleSectionPermissions|roleTrashActionGrants|roleMessageActionGrants|roleBulletinViewGrants|roleMediaActionBudgets|notifications|notificationOutbox|smartDriveState|mamGateState|arrQueueCleanupActions|arrQueueCleanupBlockTerms|libraryPreferences|userAccountMap|userMediaWatch|userBookProgress|posterGuardApplications|aiUsageChats|authentikUsers|pendingRoleAssignments|authentikGroupAudit|booksItems|mediaPlexMatches|plexCollections|plexCollectionMembers|booksCollections|booksCollectionMembers|llFormatReleases|gbQuotaState|gbCallBudget|booksFormatPairs|booksPairingReservations|tickets|ticketEvents|ticketReplies|appSettings|trashBatches|trashBatchItems|trashBatchSaves|trashCandidates|trashCandidatesState|trashSaveIntents|pendingPoolRefresh|roles|appCatalog|mediaItems|mediaMetadata|ledgerEvents|fixRequests|repairRequests|seerrIssues|seerrIssueWrites|titleChecks|mislabelBlockTerms|releasePickLists|watchCarries|episodeFixRuns|episodeFixAttempts|watchCarryStates|watchCarryMarks|restoreRuns|syncRuns|syncState|plexServers|plexLibraries|roleLibraryGrants|rolePlexServerAllGrants|plexShareAudit|userIntegrations|integrationShelfItems|bookRequests|roleCollectionActionGrants)\s*\)/,
  },
  {
    name: '.update() on guarded table (Drizzle)',
    regex:
      /\.update\(\s*(?:[A-Za-z_$][\w$]*\.)?(watchlistRegistryRuns|watchlistRegistryAccounts|watchlistRegistrySources|watchlistRegistryItems|plexDiscoverIds|trashDeletedReleases|legacyReleaseNames|legacyDownloadJobs|trashTitleExclusions|bookRequestEvents|seerrWatchlistEnrollments|trashSweepStatus|oauthClients|oauthAuthorizations|oauthAuthorizationCodes|oauthRefreshTokens|oauthAccessTokens|oauthAudit|watchAccounts|watchEvents|watchTitles|watchMarks|watchRecoSignals|users|roles|roleSectionPermissions|roleTrashActionGrants|roleMessageActionGrants|roleMediaActionBudgets|notifications|notificationOutbox|smartDriveState|mamGateState|libraryPreferences|userAccountMap|userMediaWatch|userBookProgress|aiUsageChats|authentikUsers|pendingRoleAssignments|booksItems|mediaPlexMatches|plexCollections|plexCollectionMembers|booksCollections|booksCollectionMembers|llFormatReleases|gbQuotaState|gbCallBudget|booksFormatPairs|booksPairingReservations|tickets|ticketEvents|ticketReplies|appSettings|trashBatches|trashBatchItems|trashBatchSaves|trashCandidates|trashCandidatesState|trashSaveIntents|pendingPoolRefresh|appCatalog|mediaItems|mediaMetadata|ledgerEvents|fixRequests|repairRequests|seerrIssues|seerrIssueWrites|titleChecks|mislabelBlockTerms|releasePickLists|watchCarries|episodeFixRuns|episodeFixAttempts|watchCarryStates|watchCarryMarks|restoreRuns|syncRuns|syncState|plexServers|plexLibraries|roleLibraryGrants|rolePlexServerAllGrants|userIntegrations|integrationShelfItems|bookRequests)\s*\)/,
  },
  {
    name: '.delete() on guarded table (Drizzle)',
    regex:
      /\.delete\(\s*(?:[A-Za-z_$][\w$]*\.)?(watchlistRegistryRuns|watchlistRegistryAccounts|watchlistRegistrySources|watchlistRegistryItems|plexDiscoverIds|trashDeletedReleases|legacyReleaseNames|legacyDownloadJobs|trashTitleExclusions|bookRequestEvents|seerrWatchlistEnrollments|trashSweepStatus|oauthClients|oauthAuthorizations|oauthAuthorizationCodes|oauthRefreshTokens|oauthAccessTokens|oauthAudit|watchEvents|watchMarks|watchTitles|watchRecoSignals|roleAppGrants|roleSectionPermissions|roleTrashActionGrants|roleMessageActionGrants|roleBulletinViewGrants|notifications|notificationOutbox|smartDriveState|aiUsageChats|pendingRoleAssignments|tickets|ticketEvents|ticketReplies|appSettings|trashBatches|trashBatchItems|trashBatchSaves|trashCandidates|trashCandidatesState|trashSaveIntents|pendingPoolRefresh|roles|appCatalog|mediaItems|mediaMetadata|mediaPlexMatches|plexCollections|plexCollectionMembers|booksCollections|booksCollectionMembers|llFormatReleases|gbQuotaState|gbCallBudget|booksFormatPairs|booksPairingReservations|ledgerEvents|fixRequests|repairRequests|seerrIssues|seerrIssueWrites|titleChecks|mislabelBlockTerms|releasePickLists|watchCarries|episodeFixRuns|episodeFixAttempts|watchCarryStates|watchCarryMarks|restoreRuns|syncRuns|syncState|roleLibraryGrants|rolePlexServerAllGrants|roleCollectionActionGrants|plexLibraries|plexServers)\s*\)/,
  },
];

const IGNORE_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  '.next',
  '.git',
  '.turbo',
  'coverage',
  'migrations', // raw SQL migrations in packages/db/migrations are the schema source of truth
  'docs',
  '.agents',
  '.claude', // agent worktrees/settings — may hold a full repo copy during parallel work
  'playwright-report',
  'test-results',
  'blob-report',
  '.pg-embedded',
]);

const SCANNED_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);

async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walk(full)));
    } else if (entry.isFile()) {
      const ext = entry.name.slice(entry.name.lastIndexOf('.'));
      if (SCANNED_EXTENSIONS.has(ext)) {
        files.push(full);
      }
    }
  }
  return files;
}

describe('static analysis — single-writer invariant for role/permission tables', () => {
  it('no direct guarded-table writes outside packages/domain/', async () => {
    // Sanity: REPO_ROOT must look like the repo root.
    const stats = await stat(join(REPO_ROOT, 'pnpm-workspace.yaml'));
    expect(stats.isFile()).toBe(true);

    const files = await walk(REPO_ROOT);
    const violations: Array<{ file: string; pattern: string; line: number }> = [];

    for (const absPath of files) {
      const relPath = relative(REPO_ROOT, absPath);
      if (relPath.startsWith(ALLOWED_DIR_PREFIX)) continue;
      const relWithSlashes = relPath.split(sep).join('/');
      if (ALLOWED_FILES.has(relWithSlashes)) continue;

      const content = await readFile(absPath, 'utf8');
      const lines = content.split('\n');
      for (const { name, regex } of FORBIDDEN_PATTERNS) {
        for (let i = 0; i < lines.length; i++) {
          if (regex.test(lines[i]!)) {
            violations.push({ file: relWithSlashes, pattern: name, line: i + 1 });
          }
        }
      }
    }

    if (violations.length > 0) {
      const detail = violations.map((v) => `  ${v.file}:${v.line}  →  ${v.pattern}`).join('\n');
      throw new Error(
        `Found ${violations.length} direct role/permission table write(s) outside packages/domain/.\n` +
          `These mutations must go through @hnet/domain (createRole/updateRole/deleteRole, ` +
          `assignRole, createApp/updateApp/deleteApp/reorderCatalog) so the audit row commits ` +
          `in the same transaction.\n` +
          detail,
      );
    }
  });
});

// ADR-117 / DESIGN-052 D-29 — inside the domain, only the loader writes the legacy release-name tables.
const LEGACY_WRITE =
  /INSERT\s+INTO\s+legacy_(?:release_names|download_jobs)\b|UPDATE\s+legacy_(?:release_names|download_jobs)\s+SET\b|DELETE\s+FROM\s+legacy_(?:release_names|download_jobs)\b|\.(?:insert|update|delete)\(\s*(?:[A-Za-z_$][\w$]*\.)?legacy(?:ReleaseNames|DownloadJobs)\s*\)/i;
const LEGACY_WRITER = `packages${sep}domain${sep}src${sep}legacy-release-load.ts`;

describe('static analysis — the legacy release-name tables have one writer', () => {
  it('no write to legacy_release_names or legacy_download_jobs in packages/domain/src outside legacy-release-load.ts', async () => {
    const files = await walk(join(REPO_ROOT, 'packages', 'domain', 'src'));
    const violations: string[] = [];
    let writerWrites = 0;
    for (const absPath of files) {
      const relPath = relative(REPO_ROOT, absPath);
      const lines = (await readFile(absPath, 'utf8')).split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (!LEGACY_WRITE.test(lines[i]!)) continue;
        if (relPath === LEGACY_WRITER) writerWrites += 1;
        else violations.push(`${relPath.split(sep).join('/')}:${i + 1}`);
      }
    }
    expect(violations).toEqual([]);
    // The writer itself is seen by the pattern (so the scan is not vacuous).
    expect(writerWrites).toBeGreaterThan(0);
  });
});
