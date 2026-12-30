# @hnet/domain

The **single-writer core**. Every mutation of a guarded table (roles, permissions,
catalog, and the Phase 2 media ledger) goes through a helper exported here, and the
only mutating path to the *arr stack (`@hnet/arr/write`) is confined to this package.
Nothing else in the workspace may write those tables or call a mutating *arr endpoint —
two CI guard tests fail the build if it tries.

Raw TS, no build step. Import from `@hnet/domain` (barrel is `src/index.ts`).

Normative sources: CLAUDE.md hard rules 4 + 6; ADR-003 (C-05); ADR-008 / ADR-011
(*arr write-back surface); DESIGN-001 D-12 (audit-in-transaction) and DESIGN-005 D-12
(the ledger extension of the rule).

---

## The invariant

> Every guarded-table mutation runs inside a transaction that **also** writes its
> audit / ledger row. The two commit together or not at all.

Mechanics, identical in every writer:

1. The helper takes an **optional `db` (`DbClient`)** in its input. Callers usually omit
   it (the lazy default client from `@hnet/db` is used); tests and composed transactions
   pass one in.
2. It runs its body via `inTransaction(input.db, async (tx) => …)` (see `src/db-client.ts`).
   `inTransaction` resolves the executor (injected or default) and opens a transaction;
   calling it inside an already-open transaction opens a **savepoint**, so writers nest
   safely.
3. Inside that one `tx` it performs the state change **and** inserts the audit row
   (`permission_audit`) or ledger row (`ledger_events`) — never in a second call, never
   after the transaction closes.
4. **Idempotent no-ops write no audit row.** A re-grant, re-set of an already-set flag,
   etc. returns `{ changed: false }` and inserts nothing. Only real state changes are
   audited. (`permission-writers.test.ts` pins this; `grantApp`/`revokeApp`/
   `setFamilyDesignation` all return `{ changed }`.)
5. Read-only orchestrators (`runFixRequest`, `runForceSearch`, `computeRestoreDiff`,
   `executeRestore`) use `resolveDb(input.db)` instead of `inTransaction` — they compose
   the writers above and the *arr calls, and each writer opens its own transaction.

Atomicity is **structural, not conventional**: because the audit insert shares the
transaction, a failed audit rolls the mutation back. `permission-writers.test.ts`
("a failed audit write rolls back the mutation") proves this by installing a trigger
that raises on `permission_audit` INSERT and asserting the grant does not survive.

Roles are **`Member` / `Admin`** (capitalized — `packages/db` `enums.ts` `ROLES`). Never
lowercase them.

---

## Writer → guarded-table ownership index

Each guarded table has exactly one owning module. To mutate a table, call its writer;
do not reach around it.

| Writer (exported)                                            | Module                     | Writes (state)                          | Co-writes (audit/ledger)     |
| ------------------------------------------------------------ | -------------------------- | --------------------------------------- | ---------------------------- |
| `transitionRole`                                             | `user-role-transitions.ts` | `users.role`                            | `user_role_transitions`      |
| `grantApp`, `revokeApp`                                      | `app-grants.ts`            | `user_app_grants`                       | `permission_audit`           |
| `setFamilyDesignation`                                       | `family.ts`                | `users.is_family`                       | `permission_audit`           |
| `createTag`, `updateTag`, `deleteTag`, `applyTag`, `removeTag` | `tags.ts`                | `tags`, `tag_app_grants`, `user_tags`   | `permission_audit`           |
| `createApp`, `updateApp`, `deleteApp`, `reorderCatalog`      | `catalog.ts`               | `app_catalog`                           | `permission_audit`           |
| `createFixRequest`, `recordFixAction`, `completeFixRequests` | `fix-requests.ts`          | `fix_requests`                          | `ledger_events`              |
| `startEpisodeFixRun`, `moveEpisodeFixRun`, `beginEpisodeFixCall`, `settleEpisodeFixCall`, `finishEpisodeFixRun`, `closeEpisodeFixRun` and the lease (Proposed ADR-130, DESIGN-055 D-16) | `episode-fix-run.ts` | `episode_fix_runs`, `episode_fix_attempts`, `fix_requests` | the Fix Request's `actions_taken` (`fix_run_*`), `ledger_events` |
| `recordSearchRequest`                                        | `search-requests.ts`       | —                                       | `ledger_events`              |
| `createRepairRequest`, `recordRepairTransition`, `completeRepairRequests`, `expireStaleRepairRequests` (ADR-109, DESIGN-055 D-02) | `repair-requests.ts` | `repair_requests` | `ledger_events` |
| `openReleaseList`, `grabFromReleaseList`, `settleReleasePicks`, `pruneReleaseLists` (ADR-109 C-06, DESIGN-055 D-06) | `release-pick.ts` | `release_pick_lists` | `ledger_events` (`release_list_requested`), `repair_requests` through `createRepairRequest` / `recordRepairTransition` |
| `startRestoreRun`, `recordRestoreResult`, `finishRestoreRun` | `restore-runs.ts`          | `restore_runs`, `media_items`           | `ledger_events`              |
| `upsertMediaItemsBatch`, `tombstoneMissingItems`             | `media-sync.ts`            | `media_items`, `sync_state`             | `ledger_events` (tombstones) |
| `ingestLedgerEvents`, `backfillEventAttribution`             | `ledger-ingest.ts`         | `ledger_events`, `sync_state`           | (is the ledger)              |
| `startSyncRun`, `finishSyncRun`                              | `sync-runs.ts`             | `sync_runs`                             | —                            |
| `upsertWatchOwner`, `appendWatchEvents`, `fillShowGuids`, `upsertWatchTitles`, `replaceRecoSignals` | `watch/*` (ADR-088, DESIGN-049) | `watch_accounts`, `watch_events` (append-only; the one update fills a NULL `show_guid`), `watch_titles`, `watch_reco_signals` | — (rebuildable read-model) |
| `markWatched`, `dismissTitle`, `undoLastChange`              | `watch/marks.ts`           | `watch_marks` (+ the `watch_titles` write-through) | the mark rows are the audit trail; the ONLY Plex watched-state writes (`@hnet/plex/write`), never from a dismissal; undo never walks past a pending mark (a `watched` mark under ten minutes old is still working; older, it is closed and its planned keys unscrobbled, and its own finalize then leaves it alone), and never stamps a revert before the change it reverts (DESIGN-051 D-15t, D-15u) |
| `changeWatchlist` (+ the Watchlist Change half of `undoLastChange`) | `watch/watchlist.ts` (ADR-092, DESIGN-051) | `watch_marks` (`watchlist_add` / `watchlist_remove`) | the mark rows are the audit trail; the ONLY plex.tv watchlist writes (`addToWatchlist` / `removeFromWatchlist`, owner only); a change that would change nothing writes no row; one that could not be sent is still recorded (`failed`, `not sent:`) so undo closes it; with plex.tv unreadable, a title whose changes end in an unsettled call (a pending or unknown change, or a failed undo that may have moved it away from the asked state, the undo of a change of the same action, D-15z; the whole run is walked, `unsettledWatchlistRun`) gets the write, not the cache's answer (a remove so sent over a run holding an unsettled add is `after unsettled:` and never re-added by undo); undo picks a pending Watchlist Change (still working, or closed as abandoned after 60 s); an add's TMDB fallback keeps only the hits of a year the title names, takes none of another year (the pool's answer stands, or it asks), counts the pool's own exact title when TMDB's page leaves it out, and hits that all read the same are `indistinct`, never a question (D-15v, D-15w, D-15ac); an add takes the pool's title without TMDB only when it is named exactly, not another year than the one named, and known beyond a TMDB recommendation, else TMDB's exact hits decide and a pool title they cannot settle is asked about (D-15x, D-15y); undos of one account are serialized by a transaction-scoped advisory lock with a 9 s `lock_timeout`; the catalog lookup and the re-read after a failed PUT go out on the `discover` readers (one 1.5 s attempt), the live userState before the write on the short `reads` (D-15ab); the resolver's TMDB check made while the pool already has an answer goes through `tmdbOnce`, one attempt (D-15aa) (DESIGN-051 D-15, D-15k, D-15o, D-15p, D-15r, D-15s, D-15v, D-15w, D-15x, D-15y, D-15z, D-15aa, D-15ab, D-15ac) |
| `refreshWatchlistRegistry`                                   | `watchlist-registry.ts` (ADR-093, DESIGN-052 D-04) | `watchlist_registry_runs`, `watchlist_registry_accounts`, `watchlist_registry_sources`, `watchlist_registry_items`, `plex_discover_ids` | — (a derived copy of the watchlists; the run row is its record, D-21 logs never name a person) |
| `blockReleases`, `stampReleaseRecords`, `settleReleaseRecords`, `abandonReleaseRecords`, `reconcileReleaseBlock`, `reconcileReleaseBlockIfDue` (the scheduled settle, expiry and profile drift check, run by the sweep and registry jobs, D-25br, D-25ce, D-25cf), `checkReleaseBlockReadds` (composed by `recordAndBlockReleases`, the sweep's and Expedite's one seam), `seedReleaseBlock` | `release-block.ts`, `release-block-seed.ts` (ADR-093, DESIGN-052 D-11..D-15, D-23) | `trash_deleted_releases`; the Radarr / Sonarr release profile through `@hnet/arr/write` | the `trash_expedited` event carries `releaseRecordIds` and the claim stamps `batch_item_id` (D-25an) |
| `reconcileJanitorReleaseBlock`, `reconcileJanitorReleaseBlockIfDue` (the janitor's hourly drift and expiry upkeep), composed by `evaluateQueueCleanup` before each enforced `manual_match` removal | `janitor-release-block.ts`, `queue-cleanup.ts` (ADR-094, DESIGN-046 D-13, D-14) | `arr_queue_cleanup_block_terms`; the janitor's Lidarr release profile through `@hnet/arr/write` | none: the append-only term rows and `arr_queue_cleanup_actions` are the trail |
| `enrollSeerrWatchlistSync`, `setSeerrWatchlistEnroll`, `setSeerrSonarrAnimeTags` | `seerr-enroll.ts` (ADR-093, DESIGN-052 D-17) | `seerr_watchlist_enrollments` (a pending row before the Seerr write, confirmed once both flags are seen on, D-25bs); the `seerr_watchlist_enroll` setting through `setAppSetting` | `permission_audit` for the setting write |
| `sweepExpiredBatches` (its private `recordSweepOutcome`, `clearSweepPause`) | `trash-batches.ts` (ADR-093, DESIGN-052 D-14, D-25bf) | `trash_sweep_status` (one row: the scheduled sweep's outcome and `paused_since`) | — (the Loki `sweep_paused` / `sweep_outcome` lines) |
| `registerClient`, `startAuthorization`, `exchangeCode`, `rotateRefreshToken`, `revokeToken`, `touchLastUsed`, `pruneExpired` | `oauth/*` (ADR-091, DESIGN-050) | `oauth_clients`, `oauth_authorizations`, `oauth_authorization_codes`, `oauth_access_tokens`, `oauth_refresh_tokens` (`@hnet/oauth` decides, these write; `pruneExpired` is the inline pruner, bounded 200 rows per table) | — (client-driven protocol steps and bookkeeping; each logs an `[auth]` line) |
| `updateBookRequests`, `insertBookRequest`, `deleteBookRequests`, `recordCascadedRequestDeletes`, `stampBookRequests` (called by every book_requests writer: `book-requests.ts`, `ll-gone.ts`, `format-pairing.ts`, `wrong-volume-repair.ts`, `collection-force-search.ts`, `collection-want-downloaded.ts`, `books-collections.ts`) | `book-request-events.ts` (ADR-101, DESIGN-028 amendment 2026-10-06) | `book_requests` (the ONLY domain module that writes it; `__tests__/book-request-write-paths.test.ts`) | `book_request_events`, one append-only Request Event per row minted, changed (a recorded field moved) or deleted, same transaction; `reason`/`writer` from the call, `actor`/`site` from the call or the `withRequestEventScope` the job opened (sync orchestrator per mode, the repair as `repair`, the on-demand collection Force Search as `user`); `stampBookRequests` writes bookkeeping stamps only and records none |
| `grantConsent`, `denyConsent`, `disconnectClient`, `revokeFamilyOnReuse` | `oauth/consent.ts`, `oauth/connections.ts`, `oauth/tokens.ts` | the same OAuth tables | `oauth_audit` (`consent_granted` / `consent_denied` / `client_disconnected` / `family_revoked_on_reuse`), same transaction |

Orchestrators (compose the writers above + the *arr bundle, open no transaction of their
own): `runFixRequest` (`fix-flow.ts`), `runForceSearch` (`search-flow.ts`),
`computeRestoreDiff` + `executeRestore` (`restore-flow.ts`).

`owned-sonarr-import.ts` continues an explicitly confirmed import under its original open Fix or `release_pick`
Repair Request. Targets come from stored parent intent and exact grab history. It claims once under that parent's
row lock, appends intent/result/read-back through `appendFixActions` / `appendRepairActions`, asks Sonarr to re-evaluate
its real import decisions, then uses the existing ManualImport writer only when whole-file coverage and protected
file fingerprints pass. A claimed or uncertain command is observed without replay; normal import ingestion completes
the parent. Staff call `repair-guide.ts owned-import-plan | owned-import-run`; public callers derive ownership from
authenticated server context and supply no parent ID. See DESIGN-055 P4 decision 38.
Its claim transactions contain DB reads/writers only; all Sonarr reads and remote calls run outside them. Verified
post-import neutral queue forget has its own claim/audit and may append the strictly owned follow-through trail after
the normal matcher completed a parent, without changing its lifecycle or replaying library import.

`wrong-content-parts.ts` continues a staff multipart replacement on its original Fix and verified Carry
(DESIGN-055 P4 decision 40). The original writer stores the immutable disjoint selection before deleting the
wrong file once, claims before each part's release call and saves each actual call window independently. Private
`replace-part-plan/run` resumes only a positively never-claimed original part or audits a genuine native import;
`replace-retry-plan/run --failed-download` derives one proved failed part from the stored selection and actual
GUID. Queue cleanup removes only that owned failed download with no client deletion, blocklist or search, preserving
P0's unpack-failure rule. D39's physically proved wrong-source discard retains its existing blocklist. All claims and
receipts go through the original Fix audit under its row lock; uncertain calls are observed without replay.
Other parts and the completed prefix stay protected, and completion still requires the original whole slot.
The JSONB records use existing columns and writers; no migration or terminal-parent reopening is needed.

OAuth DELETEs are confined further than the repo-wide guard: `__tests__/oauth-delete-paths.test.ts` allows them
only inside `pruneExpired` and the two consent writers (which delete the request they decide); `oauth_audit` is
never deleted. `consumeRateLimit` (`rate-limit.ts`) is the shared fixed-window limiter the `/oauth/*` routes use
(D-10) over Better Auth's `rate_limit` table (library-managed, unaudited).

Pure / read-only helpers (no guarded writes): `effective-apps.ts` (`effectiveAppsForUser`),
`family.ts` (`isEffectivelyFamily`), `media-children.ts` (`listMediaChildren`,
`episodeLabel`, `guardArrCall`), `action-scope.ts` (`resolveSearchTarget`,
`resolveFixTarget` — the shared Fix/Force-Search scope validators), `url-assert.ts`
(`normalizeCatalogUrl`, `assertCatalogUrl` — normalize an arbitrary catalog URL to a canonical
`http(s)` form; ADR-013 retired the old `*.haynesnetwork.com` host allowlist),
`arr-clients.ts` (builds the read+write *arr client bundle).

---

## Guard maintenance — do this when you touch the perimeter

The two guards are static-analysis tests that scan the whole repo. They are dumb regex
scanners; they only protect what you list. **When you widen the perimeter you must widen
the guards in the same change, or the guard silently lets the new hole through.**

### Adding a newly guarded table

1. Write its single-writer in `packages/domain/src` (transaction + audit/ledger row) and
   `export * from './your-writer'` in `src/index.ts`.
2. Edit **both regex families** in `__tests__/no-direct-state-writes.test.ts`
   `FORBIDDEN_PATTERNS` — the raw-SQL forms **and** the Drizzle forms:
   - SQL: `INSERT INTO …`, `UPDATE … SET`, `DELETE FROM …` (snake_case table name).
   - Drizzle: `.insert(<table>)`, `.update(<table>)`, `.delete(<table>)` (camelCase
     schema identifier, e.g. `mediaItems`).
   Add the table to whichever of the six patterns can mutate it. Missing one family
   leaves that call shape unguarded.
3. Do **not** add the table to `ALLOWED_FILES` — that set is a frozen exception for two
   `packages/db` schema tests; new code routes through `@hnet/domain` instead.

The scan skips `packages/domain/` itself and ignored dirs (node_modules, migrations,
docs, .agents, .claude, build outputs, …). A hit anywhere else — `packages/api`,
`apps/web`, `packages/sync`, scripts — fails `pnpm test`.

### Adding a mutating *arr call

`@hnet/arr/write` (`LidarrWriteClient` / `RadarrWriteClient` / `SonarrWriteClient`:
history/failed, file deletes, commands, add-item, tag) is importable **only** by
`packages/domain` and `packages/arr` itself. `arr-clients.ts` is the sole domain importer;
everything else receives clients through the bundle it builds.

- Route the new mutating call through the domain fix/restore/search orchestrators. Do
  **not** `import … from '@hnet/arr/write'` in `packages/api`, `apps/web`, or
  `packages/sync` — `__tests__/arr-write-import-guard.test.ts` scans for the literal
  string `@hnet/arr/write` and fails the build on any reference outside the two allowed
  prefixes.
- Read-only *arr access uses `@hnet/arr/read` and is not restricted.

---

## Error contract (`src/errors.ts`)

Domain errors carry a **stable `readonly code`** — the wire `appCode`. `@hnet/api`'s
`mapDomainErrors` maps each to a `TRPCError` code and forwards the `appCode` on the wire.
**Clients switch on `appCode`, never on `message` text** (messages are for humans/logs and
may change).

| Error class                   | `code` (appCode)               | Meaning                                                   |
| ----------------------------- | ------------------------------ | --------------------------------------------------------- |
| `InvalidCatalogUrlError`      | `CATALOG_URL_INVALID`          | catalog URL is not a well-formed `http(s)` URL (ADR-013). |
| `RoleNameConflictError`       | `ROLE_NAME_CONFLICT`           | role create/rename hit an existing name (ADR-012).        |
| `ReorderMismatchError`        | `REORDER_SET_MISMATCH`         | `reorderCatalog` got a stale/partial id set.              |
| `ConcurrentTransitionError`   | `CONCURRENT_TRANSITION`        | optimistic-concurrency guard tripped in `transitionRole`. |
| `NotFoundError`               | `NOT_FOUND`                    | target user/app/tag row does not exist.                   |
| `FixRateLimitError`           | `FIX_RATE_LIMIT_EXCEEDED`      | R-47: requester over the per-hour fix budget (admins exempt). |
| `FixAlreadyOpenError`         | `FIX_ALREADY_OPEN`             | an open fix already targets this item+child.              |
| `FixTargetRequiredError`      | `FIX_TARGET_REQUIRED`          | scope/target mismatch (see `action-scope.ts`).            |
| `LedgerItemTombstonedError`   | `LEDGER_ITEM_TOMBSTONED`       | fix requested on a tombstoned item — nothing in the *arr. |
| `InvalidFixTransitionError`   | `FIX_INVALID_TRANSITION`       | illegal fix-status transition (T-43 lifecycle).           |
| `ArrUpstreamError`            | `ARR_UPSTREAM_UNAVAILABLE`     | an *arr/Seerr call failed serving a request (→ BAD_GATEWAY); original rides as `cause`. |
| `RestoreProfileUnmappedError` | `RESTORE_PROFILE_UNMAPPED`     | ledger profile snapshot has no match on the live *arr — never silently defaulted. |
| `MassTombstoneAbortedError`   | `SYNC_MASS_TOMBSTONE_ABORTED`  | D-14 guard: tombstone pass would exceed the guard %/min; carries `detail.{wouldTombstone,liveCount}`. |

Also exported: SQLSTATE helpers `isPostgresCheckViolation` (23514),
`isPostgresUniqueViolation` (23505), `isPostgresForeignKeyViolation` (23503) — they unwrap
a nested `cause`, so use them instead of matching Postgres error codes by hand.

When you add an error, give it a new stable `code`, export it from the barrel, and map it
in `@hnet/api` `mapDomainErrors`. Never reuse or rename an existing `code` — it is a wire
contract clients depend on.
