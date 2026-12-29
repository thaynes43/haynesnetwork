export * from './enums';
export * from './roles';
export * from './role-app-grants';
// ADR-021 / DESIGN-009 — section-level role permissions (Ledger + reserved Trash)
export * from './role-section-permissions';
// ADR-023 / DESIGN-010 — Trash (Maintainerr) fine-grained per-action role grants
export * from './role-trash-action-grants';
// ADR-026 / DESIGN-012 — Bulletin (Messages) fine-grained per-action role grants
export * from './role-message-action-grants';
// ADR-049 / DESIGN-012 amend (PLAN-027) — Bulletin SUB-VIEW visibility grants (Feed vs Messages)
export * from './role-bulletin-view-grants';
export * from './users';
export * from './session';
export * from './account';
export * from './verification';
// DESIGN-002 D-14 amend (saga haynesnetwork-ha plan 05) — Better Auth's DB-backed rate-limit
// bucket store (rateLimit.storage: 'database'); shared across replicas, no audit (library-managed
// operational state, written only by better-auth's own adapter — not a domain single-writer table).
export * from './rate-limit';
export * from './user-role-transitions';
export * from './app-catalog';
export * from './permission-audit';
export * from './media-items';
// ADR-018 / DESIGN-008 Phase 4 — harvested descriptive/quality metadata (1:1 sibling of media_items)
export * from './media-metadata';
export * from './ledger-events';
export * from './wanted-items';
export * from './fix-requests';
export * from './repair-requests';
// ADR-111 C-01 / DESIGN-055 D-10 (PLAN-077 P3) — the Seerr Issue mirror.
export * from './seerr-issues';
// ADR-111 C-03 / DESIGN-055 D-10 (PLAN-077 P7) — the Seerr Issue bridge's comment and resolve writes.
export * from './seerr-issue-writes';
export * from './restore-runs';
export * from './sync-runs';
export * from './sync-state';
// ADR-017 / DESIGN-007 Phase 3 — Plex library self-service (BC-04 registry + role grants + share ledger)
export * from './plex-servers';
export * from './plex-libraries';
export * from './role-library-grants';
// ADR-024 — role-scoped all-libraries-on-server grants (sits alongside role-library-grants)
export * from './role-plex-server-all-grants';
export * from './plex-share-audit';
// ADR-023 / DESIGN-010 (addendum c) — generic in-app notification store (Maintainerr source #1);
// ADR-026 / DESIGN-012 (PLAN-009) widens it (Seerr + Tautulli) into the durable Bulletin Feed store
export * from './notifications';
// ADR-050 / DESIGN-012 D-10 (PLAN-034) — Bulletin Helpdesk tickets (state machine + event history
// + reply thread; replaced the ADR-026 Messages board — `messages` dropped in migration 0040)
export * from './tickets';
// ADR-025 / DESIGN-011 — Trash curation pipeline: generic app settings + batches/items/save events
export * from './app-settings';
export * from './trash-batches';
export * from './trash-batch-items';
export * from './trash-batch-saves';
export * from './trash-candidates';
export * from './trash-save-intents';
// DESIGN-010/014 amendment (2026-07-09) — the debounced pool-refresh-after-save marker (pending_pool_refresh)
export * from './pending-pool-refresh';
// ADR-034 / DESIGN-015 (PLAN-016) — the Pushover notification outbox (transactional; drained by the
// notify-outbox sync mode). Enqueued same-tx by the batch writers; guarded single-writer table.
export * from './notification-outbox';
// ADR-040 / DESIGN-020 (PLAN-019) — the per-drive last-known SMART state the smart-alerts sync mode
// diffs against for transition detection. Guarded single-writer table (evaluateSmartAlerts).
export * from './smart-drive-state';
// ADR-043 / DESIGN-021 (PLAN-024) — the append-only Peloton poster apply ledger the poster-guard sync
// mode writes (drift baseline + audit). Guarded single-writer table (runPelotonPosterGuard).
export * from './poster-guard-applications';
// ADR-044 / DESIGN-022 (PLAN-021) — the synced Open WebUI chat-usage mirror the ai-usage-sync mode
// upserts (the Metrics → AI sub-tab's substrate). Guarded single-writer table (syncAiUsage).
export * from './ai-usage-chats';
// ADR-045 / DESIGN-023 (PLAN-026) — the Authentik role portal: the synced Authentik-directory mirror
// (authentik-users sync), the parked role intents for Authentik-only identities (consumed on first
// login), and the append-only external group-write ledger. All guarded single-writer tables.
export * from './authentik-users';
export * from './pending-role-assignments';
export * from './authentik-group-audit';
// ADR-046 / DESIGN-024 (PLAN-023) — the books LEDGER: the synced Kavita + Audiobookshelf mirror the
// Library Books/Audiobooks/Comics walls read (books-sync mode). Guarded single-writer table (syncBooks).
export * from './books-items';
// ADR-047 / DESIGN-025 (PLAN-028) — the *arr → Plex match cache: per media_item {plex_library, ratingKey}
// resolved by shared-GUID match (plex-match mode). The Library access gate + "Watch on Plex" deep-link
// substrate. Guarded single-writer table (syncPlexMatches).
export * from './plex-match';
// ADR-064 / DESIGN-035 (PLAN-037) — the mirrored Plex collections: one row per HOps collection +
// its RAW membership (collections-sync mode). External software is always the collections source of
// truth (owner doctrine R1); guarded single-writer tables (syncPlexCollections), no audit — the
// media_plex_matches derived-cache class.
export * from './plex-collections';
// ADR-066 / DESIGN-038 (PLAN-051) — the books collections mirror: Kavita collections + Kavita reading
// lists (ORDERED) + ABS collections with their RAW membership (books-collections-sync mode). External
// software is always the collections source of truth (owner doctrine R1 applied to books); guarded
// single-writer tables (syncBooksCollections), no audit — the plex_collections derived-cache class.
export * from './books-collections';
// ADR-054 / DESIGN-027 (PLAN-039) — the MAM compliance governor's single-row gate state the mam-governor
// sync mode upserts (the LL MAM-provider gate + the counts/limit that drove it). Guarded single-writer
// table (evaluateMamGovernor); its transition trail is the notification_outbox rows (smart-alerts class).
export * from './mam-gate-state';
// ADR-083 / DESIGN-046 (PLAN-065) — the append-only census + action ledger the queue-cleanup sync mode
// writes (evaluateQueueCleanup is the sole writer; the table IS the janitor's audit trail — the
// poster_guard_applications append-only class). Ships all-census (observe-only) per the promotion ladder.
export * from './arr-queue-cleanup-actions';
export * from './arr-queue-cleanup-block-terms';
// ADR-067 / DESIGN-039 (PLAN-055) — the Google Books quota circuit breaker's single-row state (the
// mam_gate_state class): daily/minute 429 trips consulted by every GB call site through the domain
// guardedGbResolve seam. Guarded single-writer table (gb-quota-breaker.ts); no audit/outbox trail.
export * from './gb-quota-state';
// ADR-067 / DESIGN-039 (PLAN-055 amend — D-21..D-24) — the daily GB CALL BUDGET ledger (migration
// 0070): the gb_quota_state sibling that remembers per-consumer first-party GB call counts against the
// current quota-day so the estate's own consumers stay inside the shared key's low per-day cap
// unattended. Guarded single-writer table (gb-call-budget.ts); no audit/outbox trail (day-rolling
// operational state, the mam_gate_state class).
export * from './gb-call-budget';
// ADR-052 / DESIGN-026 D-06 (PLAN-029) — the per-user, per-wall Library preferences (last view +
// group-by + sort). First per-user store; guarded single-writer table (setLibraryPreference), no audit.
export * from './library-preferences';
// ADR-060 C-05 / DESIGN-031 D-01 (PLAN-035) — the per-user notification opt-ins (first field:
// email_ticket_updates). Guarded single-writer table (setNotificationPreference), no audit —
// the library_preferences class.
export * from './notification-preferences';
// ADR-053 / DESIGN-026 D-07 (PLAN-029) — the per-user watch/read-state seam: the app-user↔account
// mapping (user_account_map), the per-user video watch read-model (user_media_watch), and the per-user
// ABS book read-state (user_book_progress). All guarded single-writer tables (no audit — synced/
// descriptive, the media_metadata class). ADDITIVE — the household aggregates on media_metadata stay.
export * from './user-account-map';
export * from './user-media-watch';
export * from './user-book-progress';
// ADR-055 / DESIGN-028 (PLAN-044 — Goodreads requests MVP) — the Integration tables: one row per
// (user, provider) link (user_integrations), the synced shelf-RSS mirror (integration_shelf_items), and
// the request / Missing ledger tracking both formats (book_requests). All guarded single-writer tables;
// user link/unlink + manual re-search are audited (permission_audit); every book_requests write records a Request
// Event (ADR-101, below).
export * from './user-integrations';
export * from './integration-shelf-items';
export * from './book-requests';
// ADR-101 (issue #741, migration 0096) — the Request Event: the append-only history of every book_requests mint,
// change and delete, written in the same transaction by the one domain module that writes book_requests.
export * from './book-request-events';
// Issue #735 (DESIGN-028 amendment 2026-10-06, migration 0093) — the LazyLibrarian Release: a book format the app
// queued for a want it then gave up, pending until it is unqueued or found owned, held or gone. Guarded single-writer
// table (ll-release.ts); derived operational state, no audit.
export * from './ll-format-releases';
// ADR-065 / DESIGN-036 (PLAN-050 — book ⇄ audiobook pairing) — the FORMAT PAIR derived cache: one row
// per conservatively-matched Kavita-book ⇄ ABS-audiobook pair (format-pairing mode). The dual consume
// buttons, the coverage badge, and the pairing-want mint all read it. Guarded single-writer table
// (syncFormatPairs); rebuildable, no audit — the media_plex_matches class.
export * from './books-format-pairs';
export * from './books-pairing-reservations';
// ADR-059 / DESIGN-030 (PLAN-048 — Activity / In-Flight) — the fine-grained Activity ACTION grants (the
// role_trash_action_grants idiom, ADR-023; single-writer setRoleActivityActions, audited) and the DURABLE
// import-failure ledger the `activity-scan` sync mode upserts (the ONLY persisted activity state — the tab
// + wall badges read LIVE per ADR-059 Q-01). Guarded single-writer table (evaluateActivityFailures); its
// transition trail is the notification_outbox rows (the mam_gate_state / smart-alerts class).
export * from './role-activity-action-grants';
export * from './activity-import-failures';
// ADR-062 / DESIGN-033 (PLAN-041 — books Fix) — the audited landed-bad-copy fix aggregate + the
// fine-grained books action grants (fix_book — Admin-only until the Q-01 all-roles flip). Both
// guarded single-writer tables (createBookFixRequest / setRoleBookActions).
export * from './book-fix-requests';
export * from './role-books-action-grants';
// ADR-080 (PLAN-041 Gap B — per-role media-action budgets) — the per-role hourly Fix/Force-Search
// budget (ONE number, applied independently to the arr pool and the books pool). Guarded single-writer
// table (setRoleMediaActionBudget co-writes an update_media_action_budget audit in-tx); NO seed rows —
// absence resolves to the code fallback 25, so deploy is zero-change (ADR-080 C-02/C-03).
export * from './role-media-action-budgets';
// ADR-072 / DESIGN-043 D-14 (PLAN-052 PR4a — direct-add) — the fine-grained collection action grants,
// rebuilt to a single `find_missing` action (the per-collection acquisition-knob gate; Admin-only until
// the owner opens it per role). The retired collection_suggestions aggregate is dropped (migration 0069);
// direct add/edit needs no grant, the over-cap `collection_override` ticket carries the definition payload
// (see tickets). Libretto's recipes + produced collections are NOT mirrored (its API is the read model).
export * from './role-collection-action-grants';
// ADR-088 / ADR-089 / DESIGN-049 D-07 (PLAN-068 — Watch Companion, migration 0077) — the owner's watch-history
// read-model: the tracked Plex accounts (one `owner` row — the MCP principal), the append-only Watch Event log
// (every Tautulli history row, never capped), the Title State snapshot (Plex progress united across servers),
// the Watch Marks (explicit, reversible, the only path that writes Plex), and the recommendation input cache.
// All guarded single-writer tables (@hnet/domain watch writers).
export * from './watch-accounts';
export * from './watch-events';
export * from './watch-titles';
export * from './watch-marks';
export * from './watch-reco-signals';
// ADR-091 / DESIGN-050 D-03 (PLAN-069 — public OAuth connectors for the MCP surface, migration 0078) — the
// in-app OAuth 2.1 authorization server's state: DCR clients, pending consent transactions, single-use codes,
// rotating refresh families and short-lived access tokens (every token, code and secret stored only as a
// SHA-256 hash), plus the append-only oauth_audit trail. Guarded: written ONLY by the @hnet/domain oauth
// single-writers (@hnet/oauth is pure — it decides, the domain writes); consent, deny, disconnect and reuse
// revocation co-write their oauth_audit row in the same transaction (hard rule 6).
export * from './oauth-clients';
export * from './oauth-authorizations';
export * from './oauth-authorization-codes';
export * from './oauth-refresh-tokens';
export * from './oauth-access-tokens';
export * from './oauth-audit';
// ADR-093 / DESIGN-052 D-05 (PLAN-072 — watchlist protection for Trash and the Release Block, migration 0081) — the
// Watchlist Registry (runs, accounts, per-source state, items) and the discover-id map; the Deleted-Release Record;
// the Seerr watchlist enrollments; and the one-row trash_sweep_status. All guarded single-writer tables.
export * from './watchlist-registry';
export * from './trash-deleted-releases';
export * from './legacy-release-names';
export * from './seerr-watchlist-enrollments';
export * from './trash-sweep-status';
// ADR-097 / DESIGN-052 D-27 (migration 0087) — the Title Exclusion audit: one append-only row per import-list exclusion
// the app wrote on Radarr or Sonarr before a Trash delete (or in the one-off backfill). Guarded single-writer table.
export * from './trash-title-exclusions';
// ADR-110 C-03, C-04 / DESIGN-055 D-05 (PLAN-077 P4, migration 0101) — the Title Check census (one verdict per imported
// Sonarr episode file) and the Mislabel Block's terms. Both guarded single-writer tables.
export * from './title-checks';
export * from './mislabel-block-terms';
// ADR-109 C-04, C-06 / DESIGN-055 D-06 (PLAN-077 P5, migration 0103) — the Release Pick's lists (T-319): what one person
// was shown for one missing episode or movie, with the grab data kept server-side. Guarded single-writer table.
export * from './release-pick-lists';
// ADR-114 / DESIGN-055 P4 decisions 26-34 (migration 0104) — the Watch Carry (T-326), its Carry Snapshot states (T-327)
// and its append-only mark audit. Guarded single-writer tables.
export * from './watch-carries';
export * from './book-search-cache';

export * from './book-lists';
// ADR-130 / DESIGN-055 D-16 (migration 0119) — the one-press Fix's Fix Runs and the releases each one tried. Guarded
// single-writer tables (packages/domain/src/episode-fix-run.ts).
export * from './episode-fix-runs';
