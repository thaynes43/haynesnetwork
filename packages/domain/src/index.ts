// @hnet/domain — the ONLY allowed write path to role/permission tables (DESIGN-001
// D-12, CLAUDE.md hard rule 6) and to the Phase 2 media-ledger tables (DESIGN-005
// D-12). Every helper mutates and writes its audit row in one transaction; a CI guard
// test forbids direct writes from anywhere else.
export * from './errors';
export * from './url-assert';
export * from './roles';
export * from './catalog';
export * from './effective-apps';
// ADR-021 / DESIGN-009 — section-level role permissions (Ledger + reserved Trash) single-writer
export * from './section-permissions';
// ADR-037 / DESIGN-016 (PLAN-017) — the per-role metrics access level (full|limited) single-writer
export * from './metrics-level';
// ADR-023 / DESIGN-010 — Trash (Maintainerr) fine-grained action grants + the notification store
export * from './trash-permissions';
export * from './notifications';
// ADR-026 / DESIGN-012 — Bulletin: message action grants (post/moderate — since PLAN-034 they gate
// the Helpdesk: create tickets / drive ticket transitions)
export * from './message-permissions';
// ADR-049 / DESIGN-012 amend (PLAN-027) — Bulletin SUB-VIEW (feed/messages) visibility single-writer
export * from './bulletin-view-permissions';
// ADR-050 / DESIGN-012 D-10..D-13 (PLAN-034) — the Helpdesk ticket single-writers (replaced the
// ADR-026 Messages board writers; `messages` dropped in migration 0040)
export * from './tickets';
// ADR-023 / DESIGN-010 — Trash orchestrators over Maintainerr (confined write surface — guard test)
export * from './maintainerr-clients';
export * from './trash-flow';
export * from './trash-age-guard';
// ADR-035 / DESIGN-010 amendment — the Trash candidate read-model (snapshot refresher + the
// snapshot-backed pending page/candidates/count reads; single writer for trash_candidates*)
export * from './trash-candidates';
export * from './trash-save-intents';
export * from './trash-relink';
export * from './trash-save-enforcement';
export * from './trash-save-keeper';
// ADR-025 / DESIGN-011 — Trash curation pipeline: generic app settings + batch state machine
export * from './app-settings';
// DESIGN-014 amendment (build D) — the shared batch-selection ranking (walls' "Next up" = the batch pick)
export * from './trash-strategy';
export * from './trash-batches';
// DESIGN-010/014 amendment (build D) — debounced post-save Maintainerr rule re-execution + the honest
// pool re-evaluation cadence surfaced on the walls.
export * from './pool-refresh';
export * from './pool-cadence';
// ADR-034 / DESIGN-015 (PLAN-016) — Pushover batch-lifecycle notifications: delivery-window math +
// the transactional outbox (enqueue same-tx from the batch writers; drained by the notify-outbox mode)
export * from './notify-window';
export * from './notify-outbox';
// ADR-040 / DESIGN-020 (PLAN-019) — the SMART-alert transition detector + single-writer (the
// smart-alerts sync mode enqueues a smart_degraded/smart_recovered outbox row same-tx with the
// smart_drive_state update; baseline-on-first-sight never pages the known bad state).
export * from './smart-alerts';
// ADR-054 / DESIGN-027 (PLAN-039) — the MAM compliance governor: cap-aware torrent-fallback pacer +
// single-writer (the mam-governor sync mode counts unsatisfied torrents in qBittorrent and toggles the
// MyAnonaMouse Prowlarr indexer's enable flag near the rank cap; enqueues a gate-transition outbox row
// same-tx with the mam_gate_state upsert). The Prowlarr WRITE surface @hnet/downloads/write stays confined
// to this package (guard test). resolveGovernorConfig is the PLAN-040 limit/buffer seam.
export * from './mam-governor';
export * from './mam-clients';
// ADR-083 / DESIGN-046 (PLAN-065 — *arr queue janitor) — the classifier (pure), the census-first
// single-writer evaluator (append-only arr_queue_cleanup_actions; enforce only where a class×instance cell
// is flipped, behind the safety rails), the DB-backed audited config + promotion-ladder derivation, the
// /admin status read, and the confined *arr client bundle (@hnet/arr/write stays in this package — the
// arr-write import guard). The nightly digest section is composed here + rendered by notify-outbox.
export * from './queue-cleanup';
export * from './owned-sonarr-import';
export * from './queue-cleanup-sources';
export * from './janitor-release-block';
// DESIGN-010 amendment — the Trash Overview landing aggregate (composes the reads above)
export * from './trash-overview';
export * from './storage-metrics';
// DESIGN-013 D-08 — Capacity Forecast (pure; story 820 calls it from space-policy-pace.ts)
export * from './storage-forecast';
// ADR-031 / DESIGN-014 (PLAN-014) — space-driven policy (propose-only) + rules-tuning report
export * from './space-policy';
// ADR-120 / DESIGN-014 D-16 — Dynamic Pace (byte ask; the switch ships off)
export * from './space-policy-pace';
export * from './trash-tuning';
// ADR-027 / DESIGN-004 D-15 (PLAN-010) — Message-of-the-Day: reader + single-writers over app_settings
export * from './motd';
// DESIGN-005 Phase 2 — media ledger single-writers (D-12)
export * from './sync-runs';
export * from './media-sync';
// ADR-018 / DESIGN-008 Phase 4 — metadata harvest single-writer + *arr-tag semantics (D-12/D-07)
export * from './media-metadata';
// ADR-052 / DESIGN-026 D-06 (PLAN-029) — per-user Library preferences store + URL-precedence resolver.
export * from './library-preferences';
export * from './notification-preferences';
export * from './book-fix';
export * from './book-force-search';
// ADR-080 (PLAN-041 Gap B) — per-role media-action budgets: the setRoleMediaActionBudget single-writer
// + the effectiveMediaActionBudget resolver every Fix/Force-Search budget check draws (arr + books pools,
// admin bypass, fallback 25). Replaces the retired flat FIX_RATE_LIMIT_PER_HOUR / BOOK_FIX_RATE constants.
export * from './media-action-budgets';
// ADR-067 / DESIGN-039 (PLAN-055) — the shared Google Books quota circuit breaker (single-row
// gb_quota_state single-writers + the guardedGbResolve seam every GB call site consults).
export * from './gb-quota-breaker';
// ADR-067 / DESIGN-039 (PLAN-055 amend — D-21..D-24) — the daily GB CALL BUDGET: the gb_call_budget
// single-writer + the call meter + per-consumer daily budgets that keep our own GB consumers inside the
// shared key's low per-day cap unattended (the breaker reacts to 429s; the budget stops us reaching one).
export * from './gb-call-budget';
// DESIGN-039 amendment 2026-10-07 (OC-014) — the GB Call Pacer: holds a cron process's Google Books requests
// under the key's per-MINUTE quota (in memory, wired into the GB client's http wrapper like the call meter).
export * from './gb-call-pacer';
// ADR-053 / DESIGN-026 D-07 (PLAN-029) — per-user watch/read-state seam: the app-user↔account mapping,
// the per-user video watch read-model, and the per-user ABS book read-state (single-writers, no audit).
// plex-identity is the pure id_token → Plex identity resolver the mapping's auto-fill shares with the
// session (moved here from @hnet/auth, which re-exports it unchanged).
export * from './plex-identity';
export * from './user-account-map';
export * from './user-media-watch';
export * from './user-book-progress';
export * from './ledger-ingest';
export * from './fix-requests';
export { OBSERVED_EPISODE_FIX_REASONS, savedEpisodeFixSearchEnd } from './episode-fix-search';
export * from './restore-runs';
// DESIGN-005 Phase 2 — fix/restore orchestration over @hnet/arr (D-15/D-16; the
// mutating *arr surface stays confined to this package — D-12/D-18 guard test)
export * from './arr-clients';
export * from './action-scope';
export * from './fix-reasons';
export * from './media-children';
export * from './fix-flow';
// ADR-109 / DESIGN-055 D-08, D-09 (PLAN-077 P1) — the Repair Guide's Fix guards: the settings, the pure guards, the
// read-only plan the guide previews, the language check and Playback Evidence.
export * from './repair-guide-settings';
export * from './fix-guards';
export * from './fix-plan';
export * from './queued-copies';
export {
  readFileAudio,
  languageVerdict,
  type FileAudio,
  type FileAudioLanguages,
  type LanguageVerdict,
} from './language-check';
export * from './audio-preference';
export * from './language-replace';
export * from './playback-evidence';
// ADR-109 C-04, C-05 / DESIGN-055 D-02, D-07 (PLAN-077 P2) — the Repair Request writer, the Import Check (pure) and the
// queue-aware Force Search that reads the queue before it searches.
export * from './repair-requests';
export * from './import-check';
export * from './queue-aware-search';
// ADR-111 C-01 / DESIGN-055 D-10..D-12 (PLAN-077 P3) — the Seerr Issue mirror, its staff note and its reads.
export * from './seerr-issues';
// ADR-111 C-03 / DESIGN-055 D-10 (PLAN-077 P7) — the Seerr Issue bridge's comment and resolve.
export * from './seerr-issue-writes';
export * from './seerr-bridge-smoke';
export * from './seerr-issue-link';
// DESIGN-055 D-07 P2 decision 13 (PLAN-077 P3) — Activity's admin Import Check row.
export * from './activity-import-check';
// ADR-109 C-02, C-03 / DESIGN-055 D-04 (PLAN-077 P4) — the Episode Re-map: its plan (pure) and its run.
export * from './remap-plan';
export * from './remap-flow';
export * from './season-remap-plan';
export * from './season-remap-flow';
// ADR-109 C-02, C-06 / DESIGN-055 D-06 (PLAN-077 P5) — the Release Pick: the plain-words list, its Release List writer,
// the guarded grab and the settling of a pick whose download failed.
export * from './release-pick';
// ADR-110 / DESIGN-055 D-05 (PLAN-077 P2): Title Evidence, pure. Its parseReleaseName and ParsedReleaseName share their
// names with release-terms' (DESIGN-052 D-12), which keep the barrel names; Title Evidence's are re-exported under
// their own names here (inside this package, import them from './title-evidence').
export * from './title-evidence';
export { parseReleaseName, type ParsedReleaseName } from './release-terms';
export {
  parseReleaseName as parseTitleEvidenceName,
  type ParsedReleaseName as TitleEvidenceParsedName,
} from './title-evidence';
export * from './search-requests';
export * from './rollup-search';
export * from './search-flow';
// ADR-071 owner ruling 2026-07-19 — the bulk movies/TV collection Force Search (fans out the per-item
// runForceSearch over a collection's missing members, capped; gated exactly as the per-item path).
export * from './collection-arr-search';
// ADR-028 / DESIGN-005 D-20 (PLAN-015) — the Action Feedback projection: derive live *arr
// action phases on demand from the queue + ledger milestones (read-only; no writes, no migration)
export * from './action-progress';
export * from './restore-flow';
// ADR-087 / ADR-088 / ADR-089 / DESIGN-049 (PLAN-068 — the Watch Companion) — the single writers of the five
// watch tables (owner account, the append-only Watch Event log + the Q-06 show-guid fill, Title States,
// recommendation signals) and the Watch Mark flows (markWatched / dismissTitle / undoLastChange) plus the
// live revalidation. The ONLY code that writes Plex watched state (scrobble/unscrobble via the confined
// @hnet/plex/write surface); dismissals never call Plex.
export * from './watch';
// ADR-017 / DESIGN-007 Phase 3 — Plex library self-service single-writers + orchestrators
// (the mutating Plex surface @hnet/plex/write stays confined to this package — guard test).
export * from './plex-clients';
export * from './effective-allowed-libraries';
export * from './role-libraries';
export * from './plex-registry';
export * from './plex-shares';
// fix/plex-identity-mapping — the users.plex_email/plex_username override single-writer.
export * from './user-identity';
// ADR-043 / DESIGN-021 (PLAN-024) — the Peloton poster GUARD single-writer (drift-restore of durable
// override posters on k8plex; the confined @hnet/plex/write poster upload stays in this package).
export * from './poster-guard';
// ADR-044 / DESIGN-022 (PLAN-021) — the AI usage single-writer (syncAiUsage upserts the Open WebUI chat
// mirror) + the level-gated AI usage read model (getAiUsage) the Metrics → AI sub-tab renders.
export * from './ai-usage';
// ADR-045 / DESIGN-023 (PLAN-026) — the Authentik role portal: the confined Authentik/OWUI client bundle,
// the group-portal write orchestrators (provisionSyncedTier / assignRolePortal / the owned-groups
// guardrail), and the directory mirror single-writer + /admin/users read model.
export * from './authentik-clients';
export * from './authentik-portal';
export * from './authentik-users';
// ADR-046 / DESIGN-024 (PLAN-023) — the books ledger single-writer (syncBooks upserts the synced Kavita +
// Audiobookshelf mirror books_items and tombstones vanished rows). READ-ONLY against the book servers.
export * from './books';
// ADR-047 / DESIGN-025 (PLAN-028) — the Library access GATE (resolveLibraryAccessGate — reuses the ADR-024
// effective-library resolver; THE INVARIANT) + the Plex deep-link builder, and the *arr→Plex match cache
// single-writer (syncPlexMatches, the plex-match sync mode's writer).
export * from './library-access';
// ADR-081 — library-access bootstrap seeding (Default all-grant on a from-scratch deploy) + the Plex-server
// registration writer that auto-grants Default in the same transaction as the server insert (C-01/C-06).
export * from './library-access-bootstrap';
export * from './plex-match';
// ADR-064 / DESIGN-035 (PLAN-037) — the mirrored Plex collections single-writer (syncPlexCollections,
// the collections-sync mode's writer). External software is always the collections source of truth.
export * from './plex-collections';
// ADR-066 / DESIGN-038 (PLAN-051) — the books collections mirror single-writer (syncBooksCollections,
// the books-collections-sync mode's writer). Kavita/ABS are always the collections source of truth;
// member refs resolve opportunistically against the fresh books_items mirror (run after books-sync).
export * from './books-collections';
// DESIGN-035 D-10' — the versioned label-driven category derivation (pure; the sync writer
// recomputes the plex_collections.category annotation from the collection's labels at every upsert).
export * from './collection-category';
// Collection PROVENANCE — "what software created this collection" (owner directive 2026-07-16). The
// pure derivation both collection syncs call at every upsert (Kometa labels / Libretto marker →
// created_by), plus the badge display mapping the API layer resolves for the walls.
export * from './collection-provenance';
// ADR-055 / DESIGN-028 (PLAN-044 — Goodreads requests MVP) — the Integration single-writers (link/unlink
// audited, shelf-mirror upsert, request mint/reconcile + audited manual re-search), the goodreads-sync
// orchestrator, and the confined LazyLibrarian client bundle (@hnet/lazylibrarian/write stays in this
// package — the arr-write-import-guard, extended for it).
export * from './user-integrations';
export * from './integration-shelf-items';
export * from './book-requests';
// ADR-101 (issue #741) — the Request Event: the only book_requests write path, recording every mint, change and delete
// in the same transaction; `withRequestEventScope` names the actor and job of the writes inside it.
export * from './book-request-events';
// Issue #665 / DESIGN-028 amendment 2026-10-04 — a want whose LazyLibrarian book is gone (re-key or settle).
export * from './ll-gone';
// Issue #735 (DESIGN-028 amendment 2026-10-06) — the LazyLibrarian Release (a format the app queued for a want it gave
// up is unqueued once nothing else asks for it) and the Orphan LazyLibrarian Want census.
export * from './ll-release';
// Issue #693 / DESIGN-028 amendment 2026-10-05 — is a want's LazyLibrarian book the volume it asks for?
export * from './ll-book-check';
export * from './book-language';
// Issue #719 — the English-edition pass: a want whose LazyLibrarian book is not English switches to the English edition
// of the same work, or is parked `no_english_edition` (never pushed).
export * from './english-edition';
export * from './goodreads-sync';
// DESIGN-038 D-13 — the collection Wanted-tiles pass: Libretto-managed collections' missing members
// minted as origin='collection' book_requests (the books-collections-sync mode's Wanted-tile step).
export * from './collection-wants-sync';
// ADR-072 / DESIGN-043 D-14 (PLAN-052 PR4c) — the cron FORCE-SEARCH leg for the find-missing knob: the
// app-side acquisition that drives LazyLibrarian over a find-missing collection's origin='collection' wants.
export * from './collection-force-search';
// Issue #759 (DESIGN-028 amendment 2026-10-06) — a collection want LazyLibrarian downloaded that the library cannot
// show reads Downloaded (its own format `landed`) instead of Wanted.
export * from './collection-want-downloaded';
// ADR-065 / DESIGN-036 (PLAN-050 — book ⇄ audiobook pairing) — the conservative matcher, the
// books_format_pairs single-writer, and the PACED estate-wide system-want mint + run orchestrator
// (the format-pairing sync mode's body).
export * from './format-pairing';
// Issue #693 — the one-off repair of requests pinned to another volume's LazyLibrarian book.
export * from './wrong-volume-repair';
export * from './pairing-anchor-transition';
export * from './lazylibrarian-clients';
// ADR-056 (PLAN-046 — Kapowarr comics acquisition) — the confined Kapowarr client bundle for comic routing +
// the comic force-search (@hnet/kapowarr/write stays in this package — the arr-write-import-guard, extended).
export * from './kapowarr-clients';
// ADR-059 / DESIGN-030 (PLAN-048 — Activity / In-Flight) — the source-agnostic read-model contract +
// aggregator, the BOOKS adapter (LazyLibrarian + SABnzbd), the durable failure-ledger single-writer +
// audited retry-import / force-research actions (the confined LL write stays in this package), and the
// fine-grained Activity action grant seam (setRoleActivityActions, the ADR-023 machinery).
export * from './activity';
export * from './activity-permissions';
// ADR-072 / DESIGN-043 (PLAN-052 PR4a — direct-add) — the confined @hnet/libretto client bundle
// (@hnet/libretto/write stays in this package — the arr-write-import-guard, extended), the
// collections-manager orchestrator the tRPC layer fronts (overview / preview / upsert / apply / delete /
// materialize — direct-add, cap-gated, audited same-tx), the fine-grained collection action grants
// (setRoleCollectionActions — rebuilt to `find_missing`), and the over-cap ticket lifecycle
// (createCollectionOverrideTicket → approve materializes / decline; in tickets.ts, audited same-tx).
export * from './libretto-clients';
export * from './collections-manager';
export * from './collection-permissions';
export * from './collection-size-cap';
// ADR-072 / DESIGN-042 (PLAN-052 PR4b — Kometa auto-merge write path for Movies/TV) — the pure recipe →
// managed-include compiler, the confined @hnet/haynesops git-write bundle (@hnet/haynesops/write stays in
// this package — the arr-write-import-guard, extended), and the Kometa collections orchestrator (overview /
// direct-add + auto-merge / materialize / delete — mirror-only, audited same-tx).
export * from './kometa-compiler';
export * from './haynesops-clients';
export * from './kometa-collections';
// DESIGN-044 (collection builder page) — the search-first ref lookup + the live member preview split
// held/missing against the app's own mirrors (books_items / media_items). Read-only, confined-client only.
export * from './collection-builder';
// ADR-091 / DESIGN-050 (PLAN-069 — public OAuth connectors for the MCP surface) — the OAuth single-writers for
// all six OAuth tables (@hnet/oauth decides, these write; consent / deny / disconnect / reuse revocation co-write
// oauth_audit in-tx) and the shared-table fixed-window rate limiter the /oauth/* routes use (D-10).
export * from './oauth';
export * from './rate-limit';
// ADR-093 / DESIGN-052 (PLAN-072) — the Watchlist Registry (refresh, per-source state machine, Registry Gate, typed
// snapshot, matching, the Watchlists card summary), its read sources, and the structured-log seam.
export * from './domain-logger';
export * from './watchlist-registry';
export * from './watchlist-registry-sources';
// ADR-093 C-07..C-11 / DESIGN-052 D-11..D-17 / D-23 (PLAN-072 S2 part 2) — the Deleted-Release Record, the Release
// Block (terms, the confined profile writer, the re-add check), the backfill seed and the Seerr watchlist enrollment.
export * from './release-terms';
export * from './release-block';
export * from './release-block-legacy';
export * from './trash-release-name';
export * from './release-block-backfill';
export * from './legacy-release-load';
export * from './release-block-seed';
export * from './release-block-pool';
export * from './release-block-static';
// ADR-097 / DESIGN-052 D-27 / D-28 — the Title Exclusion (the app-written import-list exclusion before a Trash delete)
// and its one-off backfill.
export * from './title-exclusion';
export * from './seerr-enroll';
// ADR-110 C-03 / DESIGN-055 D-05 (PLAN-077 P4) — the Title Check census (T-305): the hourly run, the one-off backfill,
// a title's open flags and the per-file judged names (the single writer of title_checks).
export * from './title-check';
// ADR-110 C-04, C-05, C-08 / DESIGN-055 D-05 (PLAN-077 P4) — the Mislabel Block (T-310): the series + group term, the
// single writer of its Sonarr profile and of mislabel_block_terms (the re-map offer, the adoption, the upkeep, staff
// removal) and its reads.
export * from './mislabel-block';
export * from './second-copy-fix';
// ADR-130 (Proposed) / DESIGN-055 D-16 step 1 — the one-press Fix's read-only plan for one episode, and the library
// census behind its starting values. Nothing here writes, and no engine runs it yet.
export * from './episode-fix-client';
export * from './episode-fix-holds';
export * from './fix-staging-show';
export * from './fix-staging-clear';
export * from './episode-fix-run';
export * from './episode-fix-checks';
export * from './episode-fix-engine';
export * from './episode-fix-marks';
export * from './episode-fix-worker';
export * from './episode-fix-plan';
export * from './episode-fix-namesake';
export * from './episode-fix-plan-read';
export * from './episode-fix-ticket';
export * from './one-press-fix';
export { listTryLater } from './one-press-obstacle';
// ADR-114 / DESIGN-055 P4 decisions 26-34 (issue #928, owner ruling 2026-10-13) — the Watch Carry: every account's Plex
// watch state carried onto the content it watched across a staff move, and the Plex ordering switch inside one.
export * from './watch-carry';
export * from './watch-carry-plex';
export * from './show-ordering';
// DESIGN-055 P4 decision 38 (issue #928) — the staff Wrong-Content Replace: a correct release found first, then the wrong
// file deleted and that release grabbed, inside a Watch Carry.
export * from './wrong-content-replace';

// DESIGN-055 P4 decision 39 — private staff failed-grab continuation.
export * from './wrong-content-retry';

// DESIGN-055 P4 decision 40: private original-part continuation.
export { planWrongContentPartResume, runWrongContentPartResume } from './wrong-content-parts';
export * from './book-search';

export * from './book-lists';
export * from './book-list-requests';
