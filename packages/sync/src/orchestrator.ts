// DESIGN-005 D-14 — the sync orchestrator. One sync_runs row brackets each source
// (startSyncRun/finishSyncRun); failures are isolated per source (one *arr down never
// fails the whole run); the mass-tombstone guard surfaces as status 'aborted' with the
// tombstones unwritten. After the per-source flows, relinkArrHistoryEvents attaches *arr
// history that beat its title's media_items row (D-24), backfillEventAttribution re-links
// Seerr events whose item/user has since appeared, and completeFixRequests closes
// fixes whose replacement import was just ingested (ADR-007 C-06).
import {
  ARR_KINDS,
  SYNC_SOURCES,
  booksItems,
  db as defaultDb,
  type ArrKind,
  type DbClient,
  type SyncRunKind,
  type SyncSource,
} from '@hnet/db';
import { and, eq, isNull } from 'drizzle-orm';
import {
  MassTombstoneAbortedError,
  backfillEventAttribution,
  completeFixRequests,
  completeRepairRequests,
  relinkArrHistoryEvents,
  drainDuePoolRefreshes,
  keepTrashSaves,
  expireStaleFixRequests,
  expireStaleRepairRequests,
  pruneReleaseLists,
  settleReleasePicks,
  deliverOutbox,
  runFailureDigest,
  evaluateActivityFailures,
  evaluateMamGovernor,
  evaluateSmartAlerts,
  evaluateSpacePolicy,
  finishSyncRun,
  reconcilePlexUserIdMappings,
  refreshTrashCandidates,
  readHeldBooks,
  runFormatPairing,
  runPelotonPosterGuard,
  startSyncRun,
  sweepExpiredBatches,
  withRequestEventScope,
  syncAiUsage,
  syncAuthentikUsers,
  syncBooks,
  syncBooksCollections,
  runCollectionWantsSync,
  forceSearchFindMissingCollections,
  reconcileCollectionWantsDownloaded,
  type CollectionWantsDownloadedReport,
  syncPlexMatches,
  syncPlexCollections,
  type CollectionWantsLibretto,
  type CollectionWantsSyncReport,
  type ForceSearchCollectionsReport,
  type DrainPoolRefreshResult,
  type TrashRelinkReport,
  type TrashSaveKeeperReport,
  type RelinkArrHistoryEventsResult,
  type FormatPairingReport,
  type GbCallMeter,
  type KapowarrClientBundle,
  type LazyLibrarianClientBundle,
  type PairingGbResolver,
  type SyncBooksReport,
  type SyncBooksCollectionsReport,
  type SyncPlexMatchesReport,
  type SyncPlexCollectionsReport,
  type MaintainerrClientBundle,
  type MamGovernorBundle,
  type MamGovernorReport,
  type MamGovernorTuning,
  // ADR-083 / DESIGN-046 (PLAN-065) — the *arr queue janitor: the single-writer evaluator + the DB-first
  // config resolver + the opaque confined client bundle (built inside @hnet/domain, so @hnet/sync never
  // imports the confined arr write surface — the ADR-008 guard).
  evaluateQueueCleanup,
  resolveArrQueueCleanupConfig,
  type QueueCleanupClients,
  type QueueCleanupReport,
  type BooksActivityBundle,
  type ActivityFailuresReport,
  type ActivityFailureInput,
  type ActivitySourceAdapter,
  toFailureInputs,
  BOOKS_ACTIVITY_SOURCE,
  ARR_ACTIVITY_SOURCE,
  KAPOWARR_ACTIVITY_SOURCE,
  type OutboxDeliveryReport,
  type PlexClientBundle,
  type PlexUserIdReconcileReport,
  type PosterGuardReport,
  type SmartAlertsReport,
  type SpacePolicyReport,
  type SweepReport,
  type SyncAiUsageReport,
  type SyncAuthentikUsersResult,
  type TrashCandidatesRefreshReport,
  type UtilizationArrBundle,
  // ADR-093 / DESIGN-052 D-04 / D-20 (PLAN-072) — the Watchlist Registry refresh (the `watchlist-registry` mode) and
  // its read sources, which the `trash-batch-sweep` mode also takes for its inline refresh.
  refreshWatchlistRegistry,
  type WatchlistRegistryRefreshReport,
  type WatchlistRegistrySources,
  // ADR-093 C-07 / C-11 / DESIGN-052 D-14 / D-17 / D-23 (PLAN-072 S2 part 2) — the Release Block clients the sweep
  // records and blocks through, the hourly re-add check, and the Seerr watchlist enrollment step.
  checkReleaseBlockReadds,
  enrollSeerrWatchlistSync,
  reconcileReleaseBlockIfDue,
  type ReaddCheckReport,
  type ReleaseBlockUpkeepKind,
  type ReleaseBlockArrClients,
  type SeerrEnrollClients,
  type SeerrEnrollReport,
  // ADR-111 C-01 / DESIGN-055 D-10 (PLAN-077 P3) — the Seerr Issue mirror's sync.
  syncSeerrIssues,
  runSeerrIssueBridge,
  type SeerrBridgeClients,
  type SeerrBridgeReport,
  type SeerrIssueEpisodeReader,
  type SeerrIssueReader,
  type SyncSeerrIssuesResult,
  // ADR-130 / DESIGN-055 D-16 (OpenProject #1562) — the Checked Swap's worker (`episode-fix` mode).
  advanceEpisodeFixRuns,
  type EpisodeFixEngineDeps,
  type EpisodeFixWorkerResult,
  // ADR-110 C-03 / DESIGN-055 D-05 (PLAN-077 P4) — the Title Check census (`title-check` mode).
  runTitleCheck,
  mislabelBlockUpkeep,
  type MislabelBlockUpkeep,
  type MislabelBlockWriter,
  type TitleCheckRunResult,
  type TitleCheckSonarrReader,
} from '@hnet/domain';
// ADR-044 / DESIGN-022 (PLAN-021) — the read-only Open WebUI admin-API client the `ai-usage-sync` mode
// polls; the fetched snapshot is handed to the @hnet/domain syncAiUsage single-writer (never a live
// cross-DB read — the *arr-ledger precedent).
import { fetchOwuiUsage, type OpenWebUiClient } from './openwebui';
// ADR-046 / DESIGN-024 (PLAN-023) — the read-only Kavita + Audiobookshelf snapshot fetcher the
// `books-sync` mode hands to the @hnet/domain syncBooks single-writer (books_items mirror upsert).
import { fetchBooksSnapshot, type BooksSyncBundle, type ExistingKavitaEnrichment } from './books';
// ADR-055 / DESIGN-028 (PLAN-044) — the `goodreads-sync` mode's read side: pages each linked user's PUBLIC
// shelf RSS + GB enrichment and hands the enriched snapshot to the domain syncGoodreadsIntegration
// orchestrator (which does the DB writes + the confined LazyLibrarian pushes — the bundle arrives here as
// an opaque type, never constructed in sync — the poster-guard precedent).
import {
  runGoodreadsSync,
  type GoodreadsSourceBundle,
  type GoodreadsSyncReport,
} from './goodreads';
// ADR-053 / DESIGN-026 D-07 (PLAN-029) — the ABS per-user listening-progress read, folded into books-sync
// as an isolated post-step (per-user Audiobooks read-state; Kavita DEFERRED).
import { syncAbsUserProgress, type SyncAbsUserProgressReport } from './abs-progress';
// ADR-047 / DESIGN-025 (PLAN-028) — the read-only *arr→Plex GUID matcher the `plex-match` mode hands to the
// @hnet/domain syncPlexMatches single-writer (media_plex_matches derived-cache upsert + reconcile).
import { fetchPlexMatchSnapshot, type PlexMatchStats } from './plex-match';
// ADR-064 / DESIGN-035 (PLAN-037) — the read-only HOps collections fetcher the `collections-sync`
// mode hands to the @hnet/domain syncPlexCollections single-writer (mirror upsert + scoped reconcile).
import {
  fetchPlexCollectionsSnapshot,
  type PlexCollectionsStats,
  type RadarrCollectionsReader,
} from './plex-collections';
// ADR-066 / DESIGN-038 (PLAN-051) — the read-only Kavita/ABS collections fetcher the
// `books-collections-sync` mode hands to the @hnet/domain syncBooksCollections single-writer
// (mirror upsert + (source, kind)-family-scoped reconcile). Rides the SAME BooksSyncBundle.
import { fetchBooksCollectionsSnapshot, type BooksCollectionsStats } from './books-collections';
// ADR-045 / DESIGN-023 (PLAN-026) — the read-only Authentik directory client the `authentik-users` mode
// pages; the snapshot is handed to the @hnet/domain syncAuthentikUsers single-writer (mirror upsert).
import type { AuthentikReadClient } from '@hnet/authentik';
// ADR-043 / DESIGN-021 (PLAN-024) — the durable Peloton poster mapping + the image-backed asset source
// the `poster-guard` mode hands to the domain guard (the confined Plex write upload stays in
// packages/domain — the bundle arrives here as an opaque PlexClientBundle, never constructed in sync).
import { PELOTON_POSTER_MAPPING, createFilePosterAssetSource } from './peloton-poster-map';
// ADR-040 / DESIGN-020 (PLAN-019) — the `smart-alerts` mode reads the smartctl series through the
// read-only @hnet/metrics client (no write surface ⇒ no import-confinement) and hands the readings to
// the domain evaluator, which does the transition detection + the same-tx outbox enqueue.
import { getDriveSmartReadings, type PrometheusReader } from '@hnet/metrics';
import { runArrFullSync } from './arr-full';
import { runArrIncrementalSync } from './arr-incremental';
import type { MetadataSourceClients, SyncClients } from './clients';
import {
  buildMetadataContext,
  runMetadataRefreshForKind,
  type MetadataContext,
} from './metadata-refresh';
import { noopLogger, type SyncLogger } from './logger';
import { runSeerrSync } from './seerr';
// ADR-088 / ADR-089 / DESIGN-049 D-09 (PLAN-068 S6) — the `watch` mode: the owner's watch-history read-model
// (Tautulli ×3 → the append-only event log; Plex progress → Title States; the plex.tv watchlist + daily TMDB
// seeds → the recommendation inputs), READ-ONLY against every source, written through the domain writers.
import {
  runWatchSync,
  type WatchSyncReport,
  type WatchTautulliSource,
  type WatchTmdb,
} from './watch';

export type SyncMode = SyncRunKind; // 'full' | 'incremental' | 'metadata-refresh'

export interface RunSyncOptions {
  mode: SyncMode;
  /** Sources to sync this run; defaults to all four (D-11 SYNC_SOURCES). */
  sources?: readonly SyncSource[];
  /** --force-tombstones (Q-03): override the mass-tombstone guard. */
  forceTombstones?: boolean;
  /** *arr instance slug (D-05 decision 1); single-instance 'main' today. */
  arrInstanceId?: string;
  clients: SyncClients;
  /** ADR-018 / DESIGN-008 — the OPTIONAL metadata-harvest source clients (Tautulli/TMDB/
   *  TVDB/Maintainerr). Required only for mode 'metadata-refresh'; every tier is degradable. */
  metadataSources?: MetadataSourceClients;
  /** metadata-refresh: rows older than now-threshold (or missing) refresh. Default 6h less a 30-min
   *  slack (METADATA_STALE_SLACK_MS) so each 6-hourly tick re-harvests the previous tick's rows. */
  metadataStaleThresholdMs?: number;
  /** metadata-refresh: cap the rows harvested this run. */
  metadataLimit?: number;
  /** ADR-025 / DESIGN-011 — the Maintainerr client bundle the `trash-batch-sweep` mode drives
   *  (read + confined write). Required only for that mode; tests inject a fetch-stubbed bundle.
   *  ADR-031 — the `space-policy` mode ALSO drives it (createBatchFromPending). */
  maintainerr?: MaintainerrClientBundle;
  /** ADR-031 / DESIGN-014 — the diskspace-only *arr read bundle the `space-policy` mode reads
   *  utilization from (getUtilization). Required only for that mode; tests inject a stubbed bundle. */
  arr?: UtilizationArrBundle;
  /**
   * ADR-120 — free-space history for Dynamic Pace. The sync script passes the chart's Prometheus
   * query. Called only when the pace switch is on; omitted in tests, which keep today's caps.
   */
  readFreeSpace?: (arrayKey: string) => Promise<ReadonlyArray<{ t: number; freeBytes: number }> | null>;
  /** ADR-035 — the OPTIONAL Maintainerr READ handle: when present, the full/incremental modes end
   *  by rebuilding the Trash candidate snapshot (the walls' read-model) so it stays ≤ one sync tick
   *  stale. Absent (a Maintainerr-less env) ⇒ the step is skipped cleanly. */
  maintainerrRead?: Pick<MaintainerrClientBundle, 'read'>;
  /** ADR-040 / DESIGN-020 — the read-only @hnet/metrics Prometheus reader the `smart-alerts` mode reads
   *  the smartctl series through. Required only for that mode; tests inject a stubbed reader. */
  smartReader?: PrometheusReader;
  /** ADR-054 / DESIGN-027 — the MAM-governor client bundle (qB count read + the confined Prowlarr indexer
   *  toggle) the `mam-governor` mode drives. Required only for that mode; tests inject fetch-stubbed clients. */
  mamGovernor?: MamGovernorBundle;
  /** ADR-083 / DESIGN-046 — the confined *arr queue-janitor client bundle (read + the domain-built write) the
   *  `queue-cleanup` mode drives. Required only for that mode; tests inject stub per-instance clients. */
  queueCleanup?: QueueCleanupClients;
  /** ADR-054 / DESIGN-027 — the governor's tuning (limit/buffer/stuck-hours). Resolved once per run via
   *  the resolveGovernorConfig SEAM (env in v1; PLAN-040 adds a DB override). Required only for that mode. */
  mamTuning?: MamGovernorTuning;
  /** ADR-059 / DESIGN-030 — the books activity bundle (the LL+SAB adapter) the `activity-scan` mode scans
   *  for import failures. Required only for that mode; tests inject a stubbed adapter. */
  activityBundle?: BooksActivityBundle;
  /** ADR-059 / DESIGN-030 D-08 — the UNIVERSAL *arr activity adapter (Radarr/Sonarr/Lidarr queue + import
   *  state) the `activity-scan` mode ALSO scans for import failures (import_blocked / download_failed).
   *  Optional; when present it is reconciled independently of the books source. Tests inject a stub. */
  arrActivityAdapter?: ActivitySourceAdapter;
  /** ADR-059 / DESIGN-030 D-08 — the KAPOWARR (comics) activity adapter (queue + tasks + history) the
   *  `activity-scan` mode ALSO scans for comic download failures (download_failed). Optional; reconciled
   *  independently of the other sources. Tests inject a stub. */
  kapowarrActivityAdapter?: ActivitySourceAdapter;
  /** ADR-043 / DESIGN-021 — the Plex client bundle (read + confined write) the `poster-guard` mode uses to
   *  read the k8plex Peloton library and re-apply drifted override posters. Required only for that mode. */
  plex?: PlexClientBundle;
  /** ADR-088 / DESIGN-049 D-09 — the Tautulli instances the `watch` mode pages (each skip-if-unconfigured).
   *  The mode also needs `plex` (read side only — the sync never writes Plex). */
  watchTautulli?: readonly WatchTautulliSource[];
  /** ADR-089 / DESIGN-049 D-17 — the OPTIONAL TMDB client for the `watch` mode's daily seed
   *  recommendations. Absent ⇒ seeds are skipped (the watchlist and library still feed `recommend`). */
  watchTmdb?: WatchTmdb | null;
  /** DESIGN-035 D-16 — the OPTIONAL Radarr read the `collections-sync` mode uses for the movie
   *  Wanted-tile membership (its TMDb collections → held/wanted split). Absent ⇒ held-only. */
  collectionsRadarr?: RadarrCollectionsReader;
  /** ADR-044 / DESIGN-022 — the read-only Open WebUI admin-API client the `ai-usage-sync` mode polls for
   *  chats + users. Required only for that mode; tests inject a fetch-stubbed client. */
  openWebUi?: OpenWebUiClient;
  /** ADR-045 / DESIGN-023 — the read-only Authentik directory client the `authentik-users` mode pages.
   *  Required only for that mode; tests inject a stubbed client. */
  authentik?: Pick<AuthentikReadClient, 'listUsers'>;
  /** ADR-111 C-01 / DESIGN-055 D-10 — the `seerr-issues` mode's read-only Seerr issue reader and the OPTIONAL Sonarr
   *  episode reader (absent ⇒ episode ids stay unknown). Required only for that mode; tests inject stubs. */
  seerrIssues?: {
    seerr: Pick<SeerrIssueReader, 'listAllIssues'>;
    sonarr: SeerrIssueEpisodeReader | null;
    /** ADR-111 C-03 / DESIGN-055 D-10 (PLAN-077 P7) — the bridge's clients and link origin; absent ⇒ no bridge pass. */
    bridge?: { clients: SeerrBridgeClients; linkOrigin: string } | null;
  };
  /** ADR-110 C-03 / DESIGN-055 D-05 — the `title-check` mode's read-only Sonarr reader (import history and episodes).
   *  Required only for that mode; tests inject a stub. */
  titleCheck?: {
    sonarr: Pick<TitleCheckSonarrReader, 'getImportHistorySince' | 'listEpisodes'>;
    /** ADR-110 C-04 — the Mislabel Block's profile reader and writer for its hourly upkeep (absent ⇒ no upkeep). */
    mislabelBlock?: MislabelBlockWriter | null;
  };
  /** ADR-130 / DESIGN-055 D-16 — the `episode-fix` mode's clients, worker name and planned stop. Required only for that
   *  mode; tests inject a stub. */
  episodeFix?: Omit<EpisodeFixEngineDeps, 'db'>;
  /** ADR-046 / DESIGN-024 — the read-only Kavita + Audiobookshelf clients + public deep-link bases the
   *  `books-sync` mode pages. Required only for that mode; tests inject fetch-stubbed clients. */
  books?: BooksSyncBundle;
  /** DESIGN-038 D-13 — the OPTIONAL Libretto READ client the `books-collections-sync` mode uses for the
   *  books/audiobooks collection Wanted-tile membership (its recipes' missing members → origin='collection'
   *  book_requests). Absent ⇒ held-only (no wanted tiles); unreachable ⇒ the pass degrades + skips. */
  librettoRead?: CollectionWantsLibretto;
  /** ADR-055 / DESIGN-028 — the read-only Goodreads RSS + Google Books clients the `goodreads-sync` mode
   *  pages. Required only for that mode; tests inject fetch-stubbed clients. */
  goodreads?: GoodreadsSourceBundle;
  /** ADR-055 / DESIGN-028 — the confined LazyLibrarian bundle the `goodreads-sync` mode pushes requests
   *  through (built in packages/domain from env; opaque here). Optional — absent ⇒ mirror + mint only. */
  lazyLibrarian?: LazyLibrarianClientBundle;
  /** ADR-056 (PLAN-046) — the confined Kapowarr bundle the `goodreads-sync` mode routes COMICS through (built
   *  in packages/domain from env; opaque here). Optional — absent ⇒ comics stay parked. */
  kapowarr?: KapowarrClientBundle;
  /** ADR-065 / DESIGN-036 — the Google Books resolver the `format-pairing` mode falls back to for a
   *  pairing want's LL identity (reuse-first). Optional — absent ⇒ reuse-only resolution. The mode's LL
   *  pushes ride the same `lazyLibrarian` bundle as goodreads-sync (also optional — absent ⇒ mint only). */
  pairingGb?: PairingGbResolver;
  /** DESIGN-039 D-21 — the daily GB CALL BUDGET meter wired into the mode's GB client http wrapper
   *  (sync/scripts builds it and the client together). Threaded into `goodreads-sync` (enrichment +
   *  the queued-fix retry pass) and `format-pairing` so their GB legs are counted + budgeted. */
  gbMeter?: GbCallMeter;
  /** ADR-093 / DESIGN-052 D-20 — the Watchlist Registry read sources (owner-token plex.tv readers + Seerr). Required by
   *  the `watchlist-registry` mode and by `trash-batch-sweep` (its inline refresh, D-14); tests inject in-memory ones. */
  watchlistRegistry?: WatchlistRegistrySources;
  /** ADR-093 C-07 / DESIGN-052 D-14 — the Radarr / Sonarr identity reads and the confined release-profile writes the
   *  `trash-batch-sweep` mode records and blocks each deleted release through (and reads the D-23 re-add check with).
   *  Required by that mode; optional for `watchlist-registry`, which runs the Release Block upkeep with them when
   *  present (D-25cf). Built inside @hnet/domain (releaseBlockArrClientsFromEnv); tests inject stubs. */
  releaseBlockArr?: ReleaseBlockArrClients;
  /** ADR-093 C-11 / DESIGN-052 D-17 — the Seerr clients the `watchlist-registry` mode enrolls users through while the
   *  `seerr_watchlist_enroll` setting is on. Optional: absent (no SEERR_API_KEY) ⇒ the step is skipped. */
  seerrEnroll?: SeerrEnrollClients | null;
  /** Clock injection for deterministic `ai-usage-sync` tests (synced_at / created_at fallbacks). */
  now?: Date;
  /** Injected DB (tests); defaults to the lazy @hnet/db client. */
  db?: DbClient;
  logger?: SyncLogger;
  /** Incremental bootstrap page walk tuning (tests). */
  historyPageSize?: number;
  maxHistoryPages?: number;
  /** DESIGN-008 D-03 — the household Tautulli history page size and cap (tests). Defaults are the
   *  measured page size and the lifetime cap. */
  tautulliPageSize?: number;
  tautulliMaxPages?: number;
}

export interface SourceRunReport {
  source: SyncSource;
  /** sync_runs.id — null only if even startSyncRun failed (DB unreachable). */
  runId: string | null;
  status: 'succeeded' | 'failed' | 'aborted';
  stats: Record<string, unknown>;
  error?: string;
}

export interface SyncReport {
  mode: SyncMode;
  startedAt: Date;
  finishedAt: Date;
  sources: SourceRunReport[];
  /** Post-step results (null when the step itself errored — see backfillError). */
  backfill: { itemsLinked: number; usersLinked: number } | null;
  /** DESIGN-005 D-24 — *arr history events attached to their title this run (full/incremental only;
   *  null when the step errored — see historyRelinkError — and absent for every other mode). */
  historyRelink?: RelinkArrHistoryEventsResult | null;
  /** The history relink's error (isolated — never sets totalFailure). */
  historyRelinkError?: string;
  fixesCompleted: number | null;
  /** Count of OPEN fixes auto-closed to 'timed_out' this run (null for modes that skip the sweep). */
  fixesTimedOut?: number | null;
  backfillError?: string;
  fixCompletionError?: string;
  /** The timeout sweep's error, if it threw (the completion step is independent). */
  fixTimeoutError?: string;
  /** ADR-025 — the `trash-batch-sweep` result (null for every other mode / when the sweep errored). */
  sweep?: SweepReport | null;
  /** The sweep's error (e.g. an unsafe-Maintainerr refusal) — sets totalFailure for the CLI exit. */
  sweepError?: string;
  /** ADR-031 — the `space-policy` proposal result (null for every other mode / when it errored). */
  spacePolicy?: SpacePolicyReport | null;
  /** The space-policy run's error — sets totalFailure for the CLI exit. */
  spacePolicyError?: string;
  /** ADR-034 — the `notify-outbox` drainer result (null for every other mode / when it errored). */
  outbox?: OutboxDeliveryReport | null;
  /** ADR-060 follow-up — the failure-digest mode report (openCount + enqueued). */
  failureDigest?: { openCount: number; enqueued: number } | null;
  /** The notify-outbox run's error — sets totalFailure for the CLI exit. */
  outboxError?: string;
  /** ADR-040 — the `smart-alerts` detector result (null for every other mode / when it errored). */
  smartAlerts?: SmartAlertsReport | null;
  /** The smart-alerts run's error — sets totalFailure for the CLI exit. */
  smartAlertsError?: string;
  /** ADR-054 — the `mam-governor` result (null for every other mode / when it errored). */
  mamGovernor?: MamGovernorReport | null;
  /** The mam-governor run's error — sets totalFailure for the CLI exit. */
  mamGovernorError?: string;
  /** ADR-083 — the `queue-cleanup` result (null for every other mode / when it errored). */
  queueCleanup?: QueueCleanupReport | null;
  /** The queue-cleanup run's error — sets totalFailure for the CLI exit. */
  queueCleanupError?: string;
  /** ADR-059 — the `activity-scan` failure-ledger result (null for every other mode / when it errored). */
  activity?: ActivityFailuresReport | null;
  /** The activity-scan run's error — sets totalFailure for the CLI exit. */
  activityError?: string;
  /** ADR-043 — the `poster-guard` result (null for every other mode / when it errored). */
  posterGuard?: PosterGuardReport | null;
  /** The poster-guard run's error — sets totalFailure for the CLI exit. */
  posterGuardError?: string;
  /** ADR-044 — the `ai-usage-sync` result (null for every other mode / when it errored). */
  aiUsage?: SyncAiUsageReport | null;
  /** The ai-usage-sync run's error — sets totalFailure for the CLI exit. */
  aiUsageError?: string;
  /** DESIGN-022 D-06 — chats the ai-usage-sync left out, each an error for that chat (stored row kept).
   *  Sets totalFailure only when chats were seen and none could be read. */
  aiUsageChatErrors?: Array<{ owuiChatId: string; problem: string }>;
  /** DESIGN-022 D-06 — 0.7.2 only: chats whose current history branch and `messages` list disagree. */
  aiUsageBranchMismatches?: number;
  /** ADR-045 — the `authentik-users` directory-mirror result (null for every other mode / on error). */
  authentikUsers?: SyncAuthentikUsersResult | null;
  /** The authentik-users run's error — sets totalFailure for the CLI exit. */
  authentikUsersError?: string;
  /** DESIGN-055 D-10 — the `seerr-issues` mirror result (null for every other mode / on error). */
  seerrIssues?: SyncSeerrIssuesResult | null;
  /** The seerr-issues run's error — sets totalFailure for the CLI exit. */
  seerrIssuesError?: string;
  /** ADR-111 C-03 — the Seerr Issue bridge pass after the mirror (null when not run). */
  seerrBridge?: SeerrBridgeReport | null;
  /** The bridge pass's unexpected error (a Seerr call that fails is recorded on its write row instead). */
  seerrBridgeError?: string;
  /** DESIGN-055 D-05 — the `title-check` census result (null for every other mode / on error). */
  titleCheck?: TitleCheckRunResult | null;
  /** ADR-110 C-04 — the Mislabel Block upkeep of the `title-check` run (null when not run). */
  mislabelBlock?: MislabelBlockUpkeep | null;
  /** The title-check run's error (Sonarr's import history could not be read) — sets totalFailure for the CLI exit. */
  titleCheckError?: string;
  /** DESIGN-055 D-16 — the `episode-fix` passes. A run whose pass broke off sets totalFailure; one that waits does not. */
  episodeFix?: EpisodeFixWorkerResult;
  /** ADR-046 — the `books-sync` result (null for every other mode / when it errored). ADR-053 folds the
   *  per-user ABS listening-progress read (absProgress) in as an isolated sub-step. */
  booksSync?:
    | (SyncBooksReport & {
        syncedSources: string[];
        /** OP1539 — libraries whose rows were kept (the listing did not show them); empty normally. */
        protectedLibraries?: { source: string; libraryId: string }[];
        absProgress?: SyncAbsUserProgressReport | null;
      })
    | null;
  /** The books-sync run's error — sets totalFailure for the CLI exit. */
  booksSyncError?: string;
  /** ADR-055 — the `goodreads-sync` result (null for every other mode / when it errored). */
  goodreadsSync?: GoodreadsSyncReport | null;
  /** The goodreads-sync run's error — sets totalFailure for the CLI exit. */
  goodreadsSyncError?: string;
  /** ADR-047 — the `plex-match` result (null for every other mode / when it errored). */
  plexMatch?: (SyncPlexMatchesReport & { stats: PlexMatchStats }) | null;
  /** The plex-match run's error — sets totalFailure for the CLI exit. */
  plexMatchError?: string;
  /** ADR-088 — the `watch` result (null for every other mode / when it threw). */
  watch?: WatchSyncReport | null;
  /** The watch run's fatal error (no owner at all, or a thrown step) — sets totalFailure for the CLI exit. */
  watchError?: string;
  /** ADR-093 — the `watchlist-registry` refresh report (null for every other mode / when it threw). */
  watchlistRegistry?: WatchlistRegistryRefreshReport | null;
  /** The watchlist-registry run's unexpected error (a thrown refresh) — sets totalFailure for the CLI exit. A clean
   *  `failed` run (roster / owner) is NOT a job failure: it is recorded and logged `run_failed` (DESIGN-052 D-25). */
  watchlistRegistryError?: string;
  /** ADR-093 / DESIGN-052 D-17 — the enrollment step after the refresh (null when skipped / not this mode). A failure
   *  is logged and never changes the job's exit. */
  seerrEnroll?: SeerrEnrollReport | null;
  /** DESIGN-052 D-23 — the hourly re-add check after the sweep (null when it failed / not this mode). Never changes
   *  the job's exit. */
  releaseBlockReadds?: ReaddCheckReport | null;
  /** DESIGN-052 D-25br — the hourly Release Block upkeep after the sweep (the stranded in-flight settle and the term
   *  expiry, per *arr, only when due). Best effort: never changes the job's exit. */
  releaseBlockUpkeep?: ReleaseBlockUpkeepKind[] | null;
  /** ADR-064 — the `collections-sync` result (null for every other mode / when it errored). */
  collectionsSync?: (SyncPlexCollectionsReport & { stats: PlexCollectionsStats }) | null;
  /** The collections-sync run's error — sets totalFailure for the CLI exit. */
  collectionsSyncError?: string;
  /** ADR-066 — the `books-collections-sync` result (null for every other mode / when it errored). */
  booksCollectionsSync?: (SyncBooksCollectionsReport & { stats: BooksCollectionsStats }) | null;
  /** The books-collections-sync run's error — sets totalFailure for the CLI exit. */
  booksCollectionsSyncError?: string;
  /** DESIGN-038 D-13 — the `books-collections-sync` collection Wanted-tiles pass (null when no Libretto
   *  client was supplied, or another mode). A degraded/unreachable pass returns a report, not an error. */
  collectionWantsSync?: CollectionWantsSyncReport | null;
  /** ADR-072 / DESIGN-043 D-14 (PLAN-052 PR4c) — the `books-collections-sync` cron FORCE-SEARCH pass over
   *  find-missing (acquisition ON) collections' wants (null when no Libretto/LazyLibrarian client, or
   *  another mode). A degraded/unreachable pass returns a report, not an error. */
  collectionForceSearch?: ForceSearchCollectionsReport | null;
  /** Issue #759 — the `books-collections-sync` downloaded pass: collection wants LazyLibrarian holds that the library
   *  cannot show read Downloaded (null when no Libretto/LazyLibrarian client, or another mode). */
  collectionWantsDownloaded?: CollectionWantsDownloadedReport | null;
  /** ADR-065 — the `format-pairing` result (null for every other mode / when it errored). */
  formatPairing?: FormatPairingReport | null;
  /** The format-pairing run's error — sets totalFailure for the CLI exit. */
  formatPairingError?: string;
  /** ADR-035 — the candidate-snapshot refresh post-step (full/incremental with a Maintainerr
   *  handle; null when skipped or failed). */
  candidateRefresh?: TrashCandidatesRefreshReport | null;
  /** The candidate-refresh step's error. NEVER sets totalFailure — a Maintainerr outage must not
   *  fail the *arr sync run; the walls keep serving the previous snapshot ("as of N min ago"). */
  candidateRefreshError?: string;
  /** DESIGN-010/014 amendment (build D) — the debounced pool-refresh BACKSTOP: full/incremental with a
   *  write-capable Maintainerr bundle drain any overdue `pending_pool_refresh` marker (a save whose
   *  in-process timer was lost to a pod restart). Null when skipped or errored. Never sets totalFailure. */
  poolRefresh?: DrainPoolRefreshResult | null;
  /** The pool-refresh backstop's error (isolated — a Maintainerr outage never fails the sync run). */
  poolRefreshError?: string;
  /** ADR-086 / DESIGN-048 D-04 (PLAN-067) — the save-intent RELINK reconciler: re-applies a Save
   *  whose Maintainerr exclusion lapsed because a file replacement re-keyed the Plex item. Runs
   *  after the candidate refresh (it joins that snapshot) with the write-capable bundle. Also
   *  carries the three census counters (same-key / stale-tag / unlinked) that are deliberately
   *  observed rather than acted on. Null when skipped or errored. */
  relink?: TrashRelinkReport | null;
  /** The relink reconciler's error. NEVER sets totalFailure — protection is re-asserted next tick. */
  relinkError?: string;
  /** ADR-099 D-3 — the save keeper's report (pending Saves applied, lost exclusions repaired, Leaving Soon tidied). */
  saveKeeper?: TrashSaveKeeperReport | null;
  /** ADR-053 / DESIGN-026 D-07 — the metadata-refresh PRE-STEP: the Plex Account Map reconcile that maps
   *  every app user whose stored id_token carries a plex.tv id (absent for every other mode; null when
   *  the reconcile errored — see plexAccountMapError). */
  plexAccountMap?: PlexUserIdReconcileReport | null;
  /** The reconcile's error. NEVER sets totalFailure — the harvest proceeds with the map it has. */
  plexAccountMapError?: string;
  /** True when EVERY requested source failed/aborted — the CLI's nonzero-exit signal. */
  totalFailure: boolean;
}

function isArrKind(source: SyncSource): source is ArrKind {
  return (ARR_KINDS as readonly string[]).includes(source);
}

async function runSource(
  options: RunSyncOptions,
  db: DbClient,
  logger: SyncLogger,
  source: SyncSource,
  metadataContext: MetadataContext | undefined,
): Promise<Record<string, unknown>> {
  const arrInstanceId = options.arrInstanceId ?? 'main';
  // ADR-018 / DESIGN-008 D-03 — the metadata harvest is per *arr kind (Seerr has no metadata);
  // the cross-kind Tautulli/Maintainerr context is built once and shared across kinds.
  if (options.mode === 'metadata-refresh') {
    if (!isArrKind(source)) return { skipped: 'metadata-refresh harvests *arr kinds only' };
    if (!metadataContext) throw new Error('metadata-refresh requires metadataSources');
    return runMetadataRefreshForKind({
      db,
      clients: options.clients,
      sources: options.metadataSources!,
      context: metadataContext,
      arrKind: source,
      arrInstanceId,
      logger,
      staleThresholdMs: options.metadataStaleThresholdMs,
      limit: options.metadataLimit,
    });
  }
  if (!isArrKind(source)) {
    // Seerr has no item list; its request scan is cursor-driven in both modes (D-14).
    return runSeerrSync({ db, clients: options.clients, logger });
  }
  if (options.mode === 'full') {
    return runArrFullSync({
      db,
      clients: options.clients,
      arrKind: source,
      arrInstanceId,
      forceTombstones: options.forceTombstones ?? false,
      logger,
    });
  }
  return runArrIncrementalSync({
    db,
    clients: options.clients,
    arrKind: source,
    arrInstanceId,
    logger,
    pageSize: options.historyPageSize,
    maxPages: options.maxHistoryPages,
  });
}

/**
 * DESIGN-024 D-01 amendment (detail-page parity) — the books-sync change-gate input: the existing
 * enrichment of every LIVE Kavita mirror row, keyed by series id (books_items.external_id). Lets
 * fetchBooksSnapshot skip the per-series `/api/Series/metadata` call for series whose source
 * updated-stamp is unchanged (carrying the last enrichment forward). One bounded SELECT.
 */
async function loadExistingKavitaEnrichment(
  db: DbClient,
): Promise<Map<string, ExistingKavitaEnrichment>> {
  const rows = await db
    .select({
      externalId: booksItems.externalId,
      mediaKind: booksItems.mediaKind,
      title: booksItems.title,
      pageCount: booksItems.pageCount,
      author: booksItems.author,
      sourceUpdatedAt: booksItems.sourceUpdatedAt,
      metadataSyncedAt: booksItems.metadataSyncedAt,
      summary: booksItems.summary,
      genres: booksItems.genres,
      publisher: booksItems.publisher,
      year: booksItems.year,
      attrs: booksItems.attrs,
      coverRef: booksItems.coverRef,
      libraryId: booksItems.libraryId,
    })
    .from(booksItems)
    .where(and(eq(booksItems.source, 'kavita'), isNull(booksItems.deletedAt)));
  const map = new Map<string, ExistingKavitaEnrichment>();
  for (const r of rows) {
    // A BOOK row with no author is treated as never-enriched (metadataSyncedAt null) so the run
    // re-fetches its metadata and the writers fallback can heal it — the stored mirror columns carry
    // no writers to carry forward (fix/pairing-author-gap 2026-07-21). Self-limiting: once the author
    // fills, the row is gated like any other. Comics keep their honest null quietly. The row stays
    // IN the map (issue #661) so its held books still carry forward instead of being re-read every run.
    const authorless = r.mediaKind === 'book' && (r.author === null || r.author.trim() === '');
    const language =
      ((r.attrs as Record<string, unknown> | null)?.language as string | null) ?? null;
    map.set(r.externalId, {
      title: r.title,
      pageCount: r.pageCount,
      sourceUpdatedAt: r.sourceUpdatedAt,
      metadataSyncedAt: authorless ? null : r.metadataSyncedAt,
      data: {
        summary: r.summary,
        genres: r.genres ?? [],
        publisher: r.publisher,
        language,
        year: r.year,
        // Issue #761 — the stored author is the writers fallback a carried-forward run rebuilds the row with. A
        // flat-layout series (no author folder) gets its author only from the metadata writers, so `[]` here wrote it
        // back as null on every carried-forward run; the next run re-fetched it, and the pairs of those series flapped
        // hourly. The folder-derived author stays primary, and the rolling refresh still re-reads the writers.
        writers: r.author && r.author.trim() !== '' ? [r.author] : [],
      },
      // Issue #661 — carry the held books forward; undefined (never read) makes the run read them once.
      heldBooks: readHeldBooks(r.attrs as Record<string, unknown> | null),
      heldBooksSyncedAt:
        typeof (r.attrs as Record<string, unknown> | null)?.heldBooksSyncedAt === 'string'
          ? new Date((r.attrs as Record<string, unknown>).heldBooksSyncedAt as string)
          : r.metadataSyncedAt,
      // OP1539 — Kavita 0.9.2 lists no cover file name; the stored ref is kept (kavitaCoverRef).
      coverRef: r.coverRef,
      // OP1539 — a held library missing from the listing keeps its rows (fetchBooksSnapshot protectedLibraries).
      libraryId: r.libraryId,
    });
  }
  return map;
}

/**
 * Run one sync pass over the requested sources. Never throws for a per-source
 * failure — inspect the report; throws only if the report itself cannot be produced
 * (e.g. the database is unreachable for every bookkeeping write).
 *
 * ADR-101 (issue #741) — the pass runs in a Request Event scope: every book_requests write it makes records
 * `actor: 'sync'` and the mode as its site (`goodreads-sync`, `format-pairing`, …) unless the writer names its leg.
 */
export async function runSync(options: RunSyncOptions): Promise<SyncReport> {
  return withRequestEventScope({ actor: 'sync', site: options.mode }, () => runSyncPass(options));
}

async function runSyncPass(options: RunSyncOptions): Promise<SyncReport> {
  const logger = options.logger ?? noopLogger;
  const db = options.db ?? (defaultDb as DbClient);

  // ADR-088 / ADR-089 / DESIGN-049 D-09 (PLAN-068 S6) — the `watch` mode builds the Server Owner's watch-history
  // read-model: the owner row, the append-only Watch Event log from every configured Tautulli (+ the Q-06
  // show-guid retry), the Title States from Plex progress, the watchlist and the daily TMDB seeds — each step
  // isolated (per-source degradation). READ-ONLY against Tautulli/Plex/plex.tv/TMDB: only an owner-issued
  // Watch Mark ever writes Plex. Standalone mode like plex-match: no --source, writes NO sync_runs row — its
  // trail is the watch tables. A run with no owner at all (none from plex.tv, none stored) is a totalFailure.
  if (options.mode === 'watch') {
    const startedAt = new Date();
    if (!options.plex) throw new Error('watch requires a Plex client bundle (plex)');
    let watch: WatchSyncReport | null = null;
    let watchError: string | undefined;
    try {
      watch = await runWatchSync({
        db,
        plex: options.plex,
        tautulli: options.watchTautulli ?? [],
        tmdb: options.watchTmdb ?? null,
        logger,
        ...(options.now ? { now: options.now } : {}),
      });
      if (watch.totalFailure) {
        watchError = 'watch: no Server Owner (plex.tv unreachable and none stored)';
      }
    } catch (error) {
      watchError = error instanceof Error ? error.message : String(error);
      logger.error('watch failed', { error: watchError });
    }
    return {
      mode: options.mode,
      startedAt,
      finishedAt: new Date(),
      sources: [],
      backfill: null,
      fixesCompleted: null,
      watch,
      ...(watchError !== undefined ? { watchError } : {}),
      totalFailure: watchError !== undefined,
    };
  }

  // ADR-093 / DESIGN-052 D-04 / D-20 (PLAN-072) — the `watchlist-registry` mode: one refresh of the Watchlist Registry
  // (roster, the owner's list, community GraphQL, Seerr per user, the discover-id map), READ-ONLY against plex.tv and
  // Seerr, written through the domain single writer. A refresh another process holds is skipped (`busy`). A clean
  // `failed` run exits 0 (the run row and the `run_failed` line are the signal; the Loki alert fires after 8 in a
  // row); only a thrown error fails the job. Writes NO sync_runs row — its trail is watchlist_registry_runs.
  if (options.mode === 'watchlist-registry') {
    const startedAt = new Date();
    if (!options.watchlistRegistry) {
      throw new Error(
        'watchlist-registry requires the Watchlist Registry read sources (watchlistRegistry)',
      );
    }
    let watchlistRegistry: WatchlistRegistryRefreshReport | null = null;
    let watchlistRegistryError: string | undefined;
    try {
      watchlistRegistry = await refreshWatchlistRegistry({
        db,
        sources: options.watchlistRegistry,
        trigger: 'schedule',
        logger,
        onBusy: 'skip',
      });
    } catch (error) {
      watchlistRegistryError = error instanceof Error ? error.message : String(error);
      logger.error('watchlist-registry failed', { error: watchlistRegistryError });
    }
    // DESIGN-052 D-17 — the Seerr enrollment step, at the end of each run while `seerr_watchlist_enroll` is on (it
    // reads the setting itself; off ⇒ `disabled`, nothing called). A failure logs and never fails the job.
    let seerrEnroll: SeerrEnrollReport | null = null;
    if (options.seerrEnroll) {
      try {
        seerrEnroll = await enrollSeerrWatchlistSync({ db, seerr: options.seerrEnroll, logger });
      } catch (error) {
        logger.warn('[seerr-enroll] step_failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    // DESIGN-052 D-25cf — the Release Block upkeep (D-25br: the stranded settle and the expiry; D-25ce: the profile
    // drift check) at the end of every registry run as well as hourly in the sweep job, so it never stops while the
    // sweep CronJob is suspended (PLAN-072 S4..S6, rollback step 1). Best effort: it never changes the exit.
    let releaseBlockUpkeep: ReleaseBlockUpkeepKind[] | null = null;
    if (options.releaseBlockArr) {
      try {
        releaseBlockUpkeep = await reconcileReleaseBlockIfDue({ db, arr: options.releaseBlockArr, logger });
      } catch (error) {
        logger.warn('[release-block] upkeep_failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return {
      mode: options.mode,
      startedAt,
      finishedAt: new Date(),
      sources: [],
      backfill: null,
      fixesCompleted: null,
      watchlistRegistry,
      seerrEnroll,
      releaseBlockUpkeep,
      ...(watchlistRegistryError !== undefined ? { watchlistRegistryError } : {}),
      totalFailure: watchlistRegistryError !== undefined,
    };
  }

  // ADR-025 / DESIGN-011 — the batch-expiry sweep is NOT a per-source loop; it drives Maintainerr
  // to delete the survivors of every expired `leaving_soon` batch (each item re-checked fresh:
  // SAFE audit + live exclusions + guardian). Its audit trail is the ledger + batch rows (never a
  // sync_runs row, exactly like expedite), so it returns early with a `sweep` report.
  if (options.mode === 'trash-batch-sweep') {
    const startedAt = new Date();
    if (!options.maintainerr) {
      throw new Error('trash-batch-sweep requires a maintainerr client bundle');
    }
    if (!options.watchlistRegistry) {
      // ADR-093 / DESIGN-052 D-14 — the scheduled sweep refreshes the Watchlist Registry inline before the gate.
      throw new Error(
        'trash-batch-sweep requires the Watchlist Registry read sources (watchlistRegistry)',
      );
    }
    if (!options.releaseBlockArr) {
      // ADR-093 C-07 / DESIGN-052 D-14 — no delete without a recorded, blocked release.
      throw new Error(
        'trash-batch-sweep requires the Release Block *arr clients (releaseBlockArr)',
      );
    }
    const releaseBlockArr = options.releaseBlockArr;
    let sweep: SweepReport | null = null;
    let sweepError: string | undefined;
    try {
      sweep = await sweepExpiredBatches({
        db,
        maintainerr: options.maintainerr,
        actorId: null,
        registry: 'refresh',
        registrySources: options.watchlistRegistry,
        arr: releaseBlockArr,
        logger,
      });
      if (sweep.paused !== null) {
        // D-14 — a clean pause (the gate, or the Release Block): nothing was deleted, the batches stay leaving_soon and
        // the next hourly run tries again. The job exits 0; `[trash] sweep_paused` + the 6-hour Loki page report it.
        logger.warn('trash batch sweep paused', {
          reason: sweep.paused.reason,
          step: sweep.paused.step,
          due: sweep.due,
        });
      } else {
        logger.info('trash batch sweep complete', {
          batchesSwept: sweep.batchesSwept,
          deleted: sweep.batches.reduce((n, b) => n + b.deletedCount, 0),
          skipped: sweep.batches.reduce((n, b) => n + b.skippedCount, 0),
        });
      }
    } catch (error) {
      sweepError = error instanceof Error ? error.message : String(error);
      logger.error('trash batch sweep failed', { error: sweepError });
    }
    // DESIGN-052 D-25br — the D-13 step 1 settle and expiry on schedule, whether or not a batch was due (before the
    // re-add check, so a stranded record whose delete did happen is active when the check looks). Best effort.
    let releaseBlockUpkeep: ReleaseBlockUpkeepKind[] | null = null;
    try {
      releaseBlockUpkeep = await reconcileReleaseBlockIfDue({ db, arr: releaseBlockArr, logger });
    } catch (error) {
      logger.warn('[release-block] upkeep_failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    // DESIGN-052 D-23 — the hourly re-add check, whether or not a batch was due; a failure is a warning only.
    let releaseBlockReadds: ReaddCheckReport | null = null;
    try {
      releaseBlockReadds = await checkReleaseBlockReadds({ db, arr: releaseBlockArr.read, logger });
    } catch (error) {
      logger.warn('[release-block] readd_check_failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return {
      mode: options.mode,
      startedAt,
      finishedAt: new Date(),
      sources: [],
      backfill: null,
      fixesCompleted: null,
      sweep,
      releaseBlockUpkeep,
      releaseBlockReadds,
      ...(sweepError !== undefined ? { sweepError } : {}),
      totalFailure: sweepError !== undefined,
    };
  }

  // ADR-031 / DESIGN-014 — the space-driven policy is also NOT a per-source loop: it reads *arr
  // /diskspace utilization + drives Maintainerr through createBatchFromPending to PROPOSE (never
  // delete) draft batches for arrays over target. Like the sweep it writes no sync_runs row — its
  // audit trail is the trash_space_policy ledger event + the space_policy notification + the proposed
  // batch's transition events. Returns early with a `spacePolicy` report.
  if (options.mode === 'space-policy') {
    const startedAt = new Date();
    if (!options.maintainerr) {
      throw new Error('space-policy requires a maintainerr client bundle');
    }
    if (!options.arr) {
      throw new Error('space-policy requires an *arr diskspace read bundle');
    }
    let spacePolicy: SpacePolicyReport | null = null;
    let spacePolicyError: string | undefined;
    try {
      spacePolicy = await evaluateSpacePolicy({
        db,
        maintainerr: options.maintainerr,
        arr: options.arr,
        actorId: null,
        ...(options.readFreeSpace ? { readFreeSpace: options.readFreeSpace } : {}),
      });
      logger.info('space policy evaluated', {
        enabled: spacePolicy.enabled,
        proposedCount: spacePolicy.proposedCount,
        arrays: spacePolicy.arrays.map((a) => ({
          key: a.key,
          usedPct: a.usedPct,
          target: a.target,
          overTarget: a.overTarget,
          pace: a.pace
            ? {
                applicable: a.pace.applicable,
                pace: a.pace.pace,
                chosenBytes: a.pace.chosenBytes,
                shortfallBytes: a.pace.shortfallBytes,
              }
            : null,
          proposals: a.proposals.map((p) => ({ mediaKind: p.mediaKind, outcome: p.outcome })),
        })),
      });
    } catch (error) {
      spacePolicyError = error instanceof Error ? error.message : String(error);
      logger.error('space policy evaluation failed', { error: spacePolicyError });
    }
    return {
      mode: options.mode,
      startedAt,
      finishedAt: new Date(),
      sources: [],
      backfill: null,
      fixesCompleted: null,
      spacePolicy,
      ...(spacePolicyError !== undefined ? { spacePolicyError } : {}),
      totalFailure: spacePolicyError !== undefined,
    };
  }

  // ADR-034 / DESIGN-015 — the `notify-outbox` drainer is also NOT a per-source loop: it reads DUE
  // notification_outbox rows and delivers them to Pushover (disabled-safe — a clean no-op when the
  // PUSHOVER_* env is absent). No *arr source, no sync_runs row — its trail is the outbox rows.
  // Returns early with an `outbox` report. A delivery failure of an individual row is recorded on that
  // row (attempts/backoff) — only a wholesale failure (e.g. the DB read) sets outboxError/totalFailure.
  if (options.mode === 'notify-outbox') {
    const startedAt = new Date();
    let outbox: OutboxDeliveryReport | null = null;
    let outboxError: string | undefined;
    try {
      outbox = await deliverOutbox({ db, logger });
      logger.info('notify-outbox drained', {
        dueCount: outbox.dueCount,
        sent: outbox.sent,
        failed: outbox.failed,
        parked: outbox.parked,
        skipped: outbox.skipped,
        ...(outbox.reason !== undefined ? { reason: outbox.reason } : {}),
      });
    } catch (error) {
      outboxError = error instanceof Error ? error.message : String(error);
      logger.error('notify-outbox drain failed', { error: outboxError });
    }
    return {
      mode: options.mode,
      startedAt,
      finishedAt: new Date(),
      sources: [],
      backfill: null,
      fixesCompleted: null,
      outbox,
      ...(outboxError !== undefined ? { outboxError } : {}),
      totalFailure: outboxError !== undefined,
    };
  }

  // ADR-060 follow-up (PLAN-048 tail) — the nightly `failure-digest` mode: reads OPEN
  // activity_import_failures and enqueues ONE admin email-channel outbox row (none when clean).
  // No *arr source, no sync_runs row — its trail is the outbox row; the notify-outbox drainer
  // delivers it (disabled-safe without SMTP creds per R-197).
  if (options.mode === 'failure-digest') {
    const startedAt = new Date();
    let failureDigest: { openCount: number; enqueued: number } | null = null;
    let digestError: string | undefined;
    try {
      failureDigest = await runFailureDigest({ db });
      logger.info('failure-digest evaluated', { ...failureDigest });
    } catch (error) {
      digestError = error instanceof Error ? error.message : String(error);
      logger.error('failure-digest failed', { error: digestError });
    }
    return {
      mode: options.mode,
      startedAt,
      finishedAt: new Date(),
      sources: [],
      backfill: null,
      fixesCompleted: null,
      failureDigest,
      totalFailure: digestError !== undefined,
    };
  }

  // ADR-040 / DESIGN-020 — the `smart-alerts` detector is also NOT a per-source loop: it reads the
  // smartctl series through @hnet/metrics and, per drive, diffs the reading against the persisted
  // smart_drive_state, enqueuing ONE notification_outbox row on a CRITICAL transition (same-tx with the
  // state update). First sight of a drive records a BASELINE and pages nothing — so the known
  // staging-pool bad state never pages. No *arr source, no sync_runs row — its trail is the outbox rows
  // + smart_drive_state. Returns early with a `smartAlerts` report. Disabled-safe: the enqueue always
  // records the transition; the notify-outbox drainer no-ops without PUSHOVER_* creds.
  if (options.mode === 'smart-alerts') {
    const startedAt = new Date();
    if (!options.smartReader) {
      throw new Error('smart-alerts requires a Prometheus reader (smartReader)');
    }
    let smartAlerts: SmartAlertsReport | null = null;
    let smartAlertsError: string | undefined;
    try {
      const drives = await getDriveSmartReadings({ prometheus: options.smartReader });
      smartAlerts = await evaluateSmartAlerts({ db, drives });
      logger.info('smart-alerts evaluated', {
        evaluated: smartAlerts.evaluated,
        baselined: smartAlerts.baselined,
        degraded: smartAlerts.degraded,
        recovered: smartAlerts.recovered,
        enqueued: smartAlerts.enqueued,
      });
    } catch (error) {
      smartAlertsError = error instanceof Error ? error.message : String(error);
      logger.error('smart-alerts evaluation failed', { error: smartAlertsError });
    }
    return {
      mode: options.mode,
      startedAt,
      finishedAt: new Date(),
      sources: [],
      backfill: null,
      fixesCompleted: null,
      smartAlerts,
      ...(smartAlertsError !== undefined ? { smartAlertsError } : {}),
      totalFailure: smartAlertsError !== undefined,
    };
  }

  // ADR-054 / DESIGN-027 — the `mam-governor` mode is NOT a per-source loop: it counts UNSATISFIED torrents
  // locally in qBittorrent (`books-mam`, seeding_time < 72h + still-downloading — ZERO MAM API surface) and,
  // near the rank cap (unsatisfied ≥ limit − buffer), toggles the MyAnonaMouse Prowlarr indexer's `enable`
  // flag (which Prowlarr's fullSync propagates to LazyLibrarian). It upserts the single-row mam_gate_state
  // and enqueues a gate-transition (or >48h zero-headroom) notification_outbox row same-tx. Fail-closed: a
  // failed count ⇒ gate closed. No *arr source, no sync_runs row — its trail is the outbox rows +
  // mam_gate_state. Returns early with a `mamGovernor` report. Disabled-safe: the enqueue always records the
  // transition; the notify-outbox drainer no-ops without PUSHOVER_* creds.
  if (options.mode === 'mam-governor') {
    const startedAt = new Date();
    if (!options.mamGovernor) {
      throw new Error('mam-governor requires a client bundle (mamGovernor)');
    }
    if (!options.mamTuning) {
      throw new Error('mam-governor requires resolved tuning (mamTuning)');
    }
    let mamGovernor: MamGovernorReport | null = null;
    let mamGovernorError: string | undefined;
    try {
      mamGovernor = await evaluateMamGovernor({
        db,
        clients: options.mamGovernor.clients,
        targets: options.mamGovernor.targets,
        tuning: options.mamTuning,
      });
      logger.info('mam-governor evaluated', {
        countOk: mamGovernor.countOk,
        unsatisfied: mamGovernor.unsatisfied,
        downloading: mamGovernor.downloading,
        seedingUnder72: mamGovernor.seedingUnder72,
        limit: mamGovernor.limit,
        buffer: mamGovernor.buffer,
        threshold: mamGovernor.threshold,
        resumeFloor: mamGovernor.resumeFloor,
        trendPauseDelta: mamGovernor.trendPauseDelta,
        headroom: mamGovernor.headroom,
        reason: mamGovernor.reason,
        previousUnsatisfied: mamGovernor.previousUnsatisfied,
        delta: mamGovernor.delta,
        gateOpen: mamGovernor.gateOpen,
        desiredOpen: mamGovernor.desiredOpen,
        indexerEnabled: mamGovernor.indexerEnabled,
        actuated: mamGovernor.actuated,
        event: mamGovernor.event,
        stuckAlerted: mamGovernor.stuckAlerted,
        enqueued: mamGovernor.enqueued,
        ...(mamGovernor.countError !== undefined ? { countError: mamGovernor.countError } : {}),
        ...(mamGovernor.readError !== undefined ? { readError: mamGovernor.readError } : {}),
        ...(mamGovernor.actuationError !== undefined
          ? { actuationError: mamGovernor.actuationError }
          : {}),
      });
    } catch (error) {
      mamGovernorError = error instanceof Error ? error.message : String(error);
      logger.error('mam-governor evaluation failed', { error: mamGovernorError });
    }
    return {
      mode: options.mode,
      startedAt,
      finishedAt: new Date(),
      sources: [],
      backfill: null,
      fixesCompleted: null,
      mamGovernor,
      ...(mamGovernorError !== undefined ? { mamGovernorError } : {}),
      totalFailure: mamGovernorError !== undefined,
    };
  }

  // ADR-059 / DESIGN-030 (PLAN-048 — Activity / In-Flight) — the `activity-scan` mode polls each source
  // family's queue/import state (the books LL+SAB adapter, the *arr adapter over each WHOLE queue, the
  // Kapowarr adapter), extracts the current OPEN import failures, and via evaluateActivityFailures UPSERTS
  // the durable activity_import_failures ledger (open / refresh / close). It enqueues NO notification_outbox
  // row (ADR-090 / DESIGN-030 D-07a, issue #556 — the owner ruled no per-event push; the nightly
  // `failure-digest` reads the open ledger rows). No --source, no sync_runs row — its trail is the ledger.
  // A source read failure is logged and that source is left unreconciled (never resolves a strand on a
  // wire hiccup — evaluateActivityFailures only closes failures for the sources actually scanned).
  if (options.mode === 'activity-scan') {
    const startedAt = new Date();
    if (
      !options.activityBundle &&
      !options.arrActivityAdapter &&
      !options.kapowarrActivityAdapter
    ) {
      throw new Error(
        'activity-scan requires at least one source (activityBundle and/or arrActivityAdapter and/or kapowarrActivityAdapter)',
      );
    }
    let activity: ActivityFailuresReport | null = null;
    let activityError: string | undefined;
    try {
      const scannedSources: string[] = [];
      const failures: ActivityFailureInput[] = [];
      // Each source is scanned + reconciled INDEPENDENTLY: a source unreachable this run is NOT added to
      // scannedSources, so evaluateActivityFailures never closes its prior strands on a wire hiccup.
      if (options.activityBundle) {
        try {
          const items = await options.activityBundle.adapter.list();
          scannedSources.push(BOOKS_ACTIVITY_SOURCE);
          failures.push(...toFailureInputs(BOOKS_ACTIVITY_SOURCE, items));
        } catch (error) {
          logger.warn('activity-scan: books source degraded', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      if (options.arrActivityAdapter) {
        try {
          const items = await options.arrActivityAdapter.list();
          scannedSources.push(ARR_ACTIVITY_SOURCE);
          failures.push(...toFailureInputs(ARR_ACTIVITY_SOURCE, items));
        } catch (error) {
          logger.warn('activity-scan: *arr source degraded', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      if (options.kapowarrActivityAdapter) {
        try {
          const items = await options.kapowarrActivityAdapter.list();
          scannedSources.push(KAPOWARR_ACTIVITY_SOURCE);
          failures.push(...toFailureInputs(KAPOWARR_ACTIVITY_SOURCE, items));
        } catch (error) {
          logger.warn('activity-scan: Kapowarr source degraded', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      activity = await evaluateActivityFailures({ db, failures, scannedSources });
      logger.info('activity-scan evaluated', {
        seen: activity.seen,
        opened: activity.opened,
        resolved: activity.resolved,
        scannedSources,
      });
    } catch (error) {
      activityError = error instanceof Error ? error.message : String(error);
      logger.error('activity-scan failed', { error: activityError });
    }
    return {
      mode: options.mode,
      startedAt,
      finishedAt: new Date(),
      sources: [],
      backfill: null,
      fixesCompleted: null,
      activity,
      ...(activityError !== undefined ? { activityError } : {}),
      totalFailure: activityError !== undefined,
    };
  }

  // ADR-083 / DESIGN-046 (PLAN-065 — *arr queue janitor) — the `queue-cleanup` mode is NOT a per-source loop:
  // it reads the WHOLE download queue of Sonarr/Radarr/Lidarr READ-ONLY, classifies every errored grab, and
  // via evaluateQueueCleanup writes one append-only census row per item into arr_queue_cleanup_actions — and,
  // ONLY where the class×instance cell is `enforce` (the DB-backed audited config, resolved DB-first here),
  // executes the class's cleanup behind the safety rails. Ships all-census. No *arr SOURCE loop, writes NO
  // sync_runs row — its trail IS arr_queue_cleanup_actions (D-06). Returns early with a `queueCleanup` report.
  // Per-instance isolation: one *arr unreachable never fails the others; totalFailure (all failed / a DB error)
  // ⇒ nonzero exit so a persistently broken run is visible in the CronJob history.
  if (options.mode === 'queue-cleanup') {
    const startedAt = new Date();
    if (!options.queueCleanup) {
      throw new Error('queue-cleanup requires an *arr client bundle (queueCleanup)');
    }
    let queueCleanup: QueueCleanupReport | null = null;
    let queueCleanupError: string | undefined;
    try {
      const config = await resolveArrQueueCleanupConfig(db);
      queueCleanup = await evaluateQueueCleanup({
        db,
        clients: options.queueCleanup,
        config,
        logger,
      });
      logger.info('queue-cleanup complete', {
        rowsWritten: queueCleanup.rowsWritten,
        totalFailure: queueCleanup.totalFailure,
        instances: queueCleanup.instances.map((i) => ({
          instance: i.instance,
          read: i.read,
          observed: i.itemsObserved,
          actionsTaken: i.actionsTaken,
          errors: i.errors,
          ...(i.readError !== undefined ? { readError: i.readError } : {}),
        })),
      });
    } catch (error) {
      queueCleanupError = error instanceof Error ? error.message : String(error);
      logger.error('queue-cleanup failed', { error: queueCleanupError });
    }
    return {
      mode: options.mode,
      startedAt,
      finishedAt: new Date(),
      sources: [],
      backfill: null,
      fixesCompleted: null,
      queueCleanup,
      ...(queueCleanupError !== undefined ? { queueCleanupError } : {}),
      totalFailure: queueCleanupError !== undefined || (queueCleanup?.totalFailure ?? false),
    };
  }

  // ADR-043 / DESIGN-021 — the `poster-guard` detector is NOT a per-source loop: it reads the k8plex
  // Peloton library, resolves each show/season to its durable override poster (baked into the image), and
  // re-applies ONLY the targets that drifted since the last apply — appending one poster_guard_applications
  // ledger row per re-apply (the drift baseline + audit; no sync_runs row, like smart-alerts). Bounded to
  // ~14 reads/run + drift-gated writes. Returns early with a `posterGuard` report.
  if (options.mode === 'poster-guard') {
    const startedAt = new Date();
    if (!options.plex) {
      throw new Error('poster-guard requires a Plex client bundle (plex)');
    }
    let posterGuard: PosterGuardReport | null = null;
    let posterGuardError: string | undefined;
    try {
      posterGuard = await runPelotonPosterGuard({
        db,
        read: options.plex.read.hayneskube,
        write: options.plex.write.hayneskube,
        assets: createFilePosterAssetSource(),
        mapping: PELOTON_POSTER_MAPPING,
      });
      logger.info('poster-guard evaluated', {
        found: posterGuard.found,
        checked: posterGuard.checked,
        inSync: posterGuard.inSync,
        reapplied: posterGuard.reapplied.length,
        unmapped: posterGuard.unmapped.length,
        missingAssets: posterGuard.missingAssets,
      });
    } catch (error) {
      posterGuardError = error instanceof Error ? error.message : String(error);
      logger.error('poster-guard evaluation failed', { error: posterGuardError });
    }
    return {
      mode: options.mode,
      startedAt,
      finishedAt: new Date(),
      sources: [],
      backfill: null,
      fixesCompleted: null,
      posterGuard,
      ...(posterGuardError !== undefined ? { posterGuardError } : {}),
      totalFailure: posterGuardError !== undefined,
    };
  }

  // ADR-044 / DESIGN-022 — the `ai-usage-sync` ingestion is NOT a per-source loop: it polls the Open WebUI
  // admin API (read-only — never mutates OWUI), normalizes each chat to the mirror aggregates (image-gen
  // heuristic + duration/token sums), and UPSERTS them via the domain syncAiUsage single-writer. Like the
  // alert/outbox modes it touches NO *arr source and writes NO sync_runs row — its trail is ai_usage_chats.
  // Returns early with an `aiUsage` report. A poll/parse failure sets aiUsageError → totalFailure (nonzero
  // exit), so a persistently unreachable OWUI is visible in the CronJob history.
  if (options.mode === 'ai-usage-sync') {
    const startedAt = new Date();
    if (!options.openWebUi) {
      throw new Error('ai-usage-sync requires an Open WebUI client (openWebUi)');
    }
    let aiUsage: SyncAiUsageReport | null = null;
    let aiUsageError: string | undefined;
    let aiUsageChatErrors: Array<{ owuiChatId: string; problem: string }> = [];
    let aiUsageBranchMismatches = 0;
    try {
      const snapshot = await fetchOwuiUsage(options.openWebUi, options.now);
      aiUsageChatErrors = snapshot.chatErrors;
      aiUsageBranchMismatches = snapshot.branchMismatches.length;
      // DESIGN-022 D-06 — a chat with no messages field is left out, so its stored counts stay; it is an
      // error for that chat, never a zero. When chats came back but none could be read, the run fails.
      if (aiUsageChatErrors.length > 0) {
        logger.error('ai-usage-sync: chats without a messages field kept their stored counts', {
          count: aiUsageChatErrors.length,
          chats: aiUsageChatErrors.slice(0, 20),
        });
        if (snapshot.chats.length === 0) {
          aiUsageError = `no chat had a messages field (${aiUsageChatErrors.length} chats); stored counts kept`;
        }
      }
      if (aiUsageBranchMismatches > 0) {
        logger.warn('ai-usage-sync: history branch and messages list differ; counted from history', {
          count: aiUsageBranchMismatches,
          chats: snapshot.branchMismatches.slice(0, 20),
        });
      }
      aiUsage = await syncAiUsage({
        db,
        chats: snapshot.chats,
        users: snapshot.users,
        now: options.now,
      });
      logger.info('ai-usage-sync complete', {
        chats: aiUsage.chats,
        upserted: aiUsage.upserted,
        imageGenerations: aiUsage.imageGenerations,
        usersResolved: aiUsage.usersResolved,
        chatErrors: aiUsageChatErrors.length,
        branchMismatches: aiUsageBranchMismatches,
      });
    } catch (error) {
      aiUsageError = error instanceof Error ? error.message : String(error);
      logger.error('ai-usage-sync failed', { error: aiUsageError });
    }
    return {
      mode: options.mode,
      startedAt,
      finishedAt: new Date(),
      sources: [],
      backfill: null,
      fixesCompleted: null,
      aiUsage,
      ...(aiUsageError !== undefined ? { aiUsageError } : {}),
      ...(aiUsageChatErrors.length > 0 ? { aiUsageChatErrors } : {}),
      aiUsageBranchMismatches,
      totalFailure: aiUsageError !== undefined,
    };
  }

  // ADR-045 / DESIGN-023 — the `authentik-users` directory sync is NOT a per-source loop: it pages the
  // Authentik users API (read-only — never mutates Authentik), normalizes each identity, and UPSERTS them
  // via the domain syncAuthentikUsers single-writer into the authentik_users mirror. Like ai-usage-sync it
  // touches no *arr source and writes NO sync_runs row — its trail is the mirror. A page/parse failure sets
  // authentikUsersError → totalFailure (nonzero exit) so a persistently unreachable Authentik is visible in
  // the CronJob history.
  if (options.mode === 'authentik-users') {
    const startedAt = new Date();
    if (!options.authentik) {
      throw new Error('authentik-users requires an Authentik read client (authentik)');
    }
    let authentikUsersResult: SyncAuthentikUsersResult | null = null;
    let authentikUsersError: string | undefined;
    try {
      authentikUsersResult = await syncAuthentikUsers({ db, authentik: options.authentik });
      logger.info('authentik-users sync complete', {
        fetched: authentikUsersResult.fetched,
        upserted: authentikUsersResult.upserted,
      });
    } catch (error) {
      authentikUsersError = error instanceof Error ? error.message : String(error);
      logger.error('authentik-users sync failed', { error: authentikUsersError });
    }
    return {
      mode: options.mode,
      startedAt,
      finishedAt: new Date(),
      sources: [],
      backfill: null,
      fixesCompleted: null,
      authentikUsers: authentikUsersResult,
      ...(authentikUsersError !== undefined ? { authentikUsersError } : {}),
      totalFailure: authentikUsersError !== undefined,
    };
  }

  // ADR-111 C-01 / DESIGN-055 D-10 (PLAN-077 P3) — the `seerr-issues` mode reads every Seerr issue (all statuses,
  // read-only) and upserts the seerr_issues mirror through the domain syncSeerrIssues single-writer; Sonarr is read only
  // for an episode's id. Standalone like authentik-users: no *arr source loop and NO sync_runs row (its trail is the
  // mirror's read_at). A failed list read writes nothing and sets totalFailure (nonzero exit) so a persistently
  // unreachable Seerr shows in the CronJob history.
  if (options.mode === 'seerr-issues') {
    const startedAt = new Date();
    if (!options.seerrIssues) {
      throw new Error('seerr-issues requires a Seerr issue reader (seerrIssues)');
    }
    let seerrIssuesResult: SyncSeerrIssuesResult | null = null;
    let seerrIssuesError: string | undefined;
    try {
      seerrIssuesResult = await syncSeerrIssues({
        db,
        seerr: options.seerrIssues.seerr,
        sonarr: options.seerrIssues.sonarr,
      });
      logger.info('seerr-issues sync complete', { ...seerrIssuesResult });
    } catch (error) {
      seerrIssuesError = error instanceof Error ? error.message : String(error);
      logger.error('seerr-issues sync failed', { error: seerrIssuesError });
    }
    // ADR-111 C-03 / DESIGN-055 D-10 (PLAN-077 P7) — the bridge pass on a fresh mirror: the comment on each new issue and
    // the resolve on each issue whose linked repair completed, both through the domain single writer (off unless the
    // audited `seerr_issue_bridge` setting says so). Skipped when the mirror read failed.
    let seerrBridge: SeerrBridgeReport | null = null;
    let seerrBridgeError: string | undefined;
    if (seerrIssuesError === undefined && options.seerrIssues.bridge) {
      try {
        seerrBridge = await runSeerrIssueBridge({ db, ...options.seerrIssues.bridge, logger });
        logger.info('seerr-bridge pass complete', { ...seerrBridge });
      } catch (error) {
        seerrBridgeError = error instanceof Error ? error.message : String(error);
        logger.error('seerr-bridge pass failed', { error: seerrBridgeError });
      }
    }
    return {
      mode: options.mode,
      startedAt,
      finishedAt: new Date(),
      sources: [],
      backfill: null,
      fixesCompleted: null,
      seerrIssues: seerrIssuesResult,
      ...(seerrIssuesError !== undefined ? { seerrIssuesError } : {}),
      seerrBridge,
      ...(seerrBridgeError !== undefined ? { seerrBridgeError } : {}),
      totalFailure: seerrIssuesError !== undefined || seerrBridgeError !== undefined,
    };
  }

  // ADR-110 C-03 / DESIGN-055 D-05 (PLAN-077 P4) — the hourly `title-check` mode (at :35, after the janitor's :25): the
  // census Title Check reads Sonarr's `downloadFolderImported` history since its cursor and records one Title Evidence
  // verdict per imported file through the domain runTitleCheck single writer, then re-validates the open flags; the census
  // writes nothing to Sonarr. Then the Mislabel Block upkeep (ADR-110 C-04), the mode's only Sonarr write: expired terms
  // leave its one release profile and drift is repaired, each write read back. Standalone like seerr-issues: no *arr source loop and NO sync_runs row (its trail is
  // title_checks). Only a failed history read (Sonarr unreadable) is a totalFailure; a failed series read is counted.
  if (options.mode === 'title-check') {
    const startedAt = new Date();
    if (!options.titleCheck) {
      throw new Error('title-check requires a Sonarr reader (titleCheck)');
    }
    let titleCheckResult: TitleCheckRunResult | null = null;
    let titleCheckError: string | undefined;
    try {
      titleCheckResult = await runTitleCheck({ db, sonarr: options.titleCheck.sonarr });
      logger.info('title-check complete', { ...titleCheckResult });
    } catch (error) {
      titleCheckError = error instanceof Error ? error.message : String(error);
      logger.error('title-check failed', { error: titleCheckError });
    }
    // ADR-110 C-04 / DESIGN-055 D-05 — the Mislabel Block's upkeep: expire terms past 365 days and repair drift in its
    // one profile. Best effort (mislabelBlockUpkeep never throws): a failure is reported, never the run's failure.
    let mislabelBlockResult: MislabelBlockUpkeep | null = null;
    if (options.titleCheck.mislabelBlock) {
      mislabelBlockResult = await mislabelBlockUpkeep({ db, sonarr: options.titleCheck.mislabelBlock });
      logger.info('mislabel-block upkeep complete', { ...mislabelBlockResult, report: undefined });
    }
    return {
      mode: options.mode,
      startedAt,
      finishedAt: new Date(),
      sources: [],
      backfill: null,
      fixesCompleted: null,
      titleCheck: titleCheckResult,
      mislabelBlock: mislabelBlockResult,
      ...(titleCheckError !== undefined ? { titleCheckError } : {}),
      totalFailure: titleCheckError !== undefined,
    };
  }

  // ADR-130 / DESIGN-055 D-16 (OpenProject #1562) — the `episode-fix` mode: one pass over every open Fix Run, through the
  // domain engine. While the audited `episode_fix_engine` setting is off it
  // only finishes or takes back what was started, and warns about every run that waits. A run that needs a person gets its own
  // line on every start, whatever the setting says, until staff close it (decision 15). Standalone: no *arr source loop
  // and NO sync_runs row (its trail is the Fix Run). Sonarr being down is a run that waits, not a failure of the job.
  if (options.mode === 'episode-fix') {
    const startedAt = new Date();
    if (!options.episodeFix) throw new Error('episode-fix requires its clients (episodeFix)');
    const result = await advanceEpisodeFixRuns({
      ...options.episodeFix,
      db,
      // An alert matches this text (haynes-ops lokirule.yaml, OPS-020 section 9): change both together. `| json` skips a list.
      onNeedsPerson: (r) => logger.error('[episode-fix] needs_person', { ...r, why: r.why.join(',') }),
    });
    for (const f of result.failed) logger.error('episode-fix run broke off', f);
    if (result.tellError !== null) logger.error('episode-fix could not read which runs need a person', { error: result.tellError });
    for (const p of result.paused) logger.warn('episode-fix run is paused: the engine is off, and its download stays hidden', { ...p });
    for (const p of result.passes) if (p.overdue) logger.warn('episode-fix run is past its end and still open: fix-show has its report', { runId: p.runId, state: p.state, waiting: p.waiting });
    logger.info('episode-fix complete', { off: result.off, passes: result.passes });
    return {
      mode: options.mode,
      startedAt,
      finishedAt: new Date(),
      sources: [],
      backfill: null,
      fixesCompleted: null,
      episodeFix: result,
      totalFailure: result.failed.length > 0 || result.tellError !== null,
    };
  }

  // ADR-046 / DESIGN-024 — the `books-sync` mode pages Kavita (Books + Comics) + Audiobookshelf (Audio
  // Books) READ-ONLY, normalizes each series/item, and UPSERTS the snapshot via the domain syncBooks
  // single-writer into books_items (tombstoning vanished rows). Standalone mode: no *arr source, writes
  // NO sync_runs row — its trail is books_items. A run where NEITHER source could be fully read is a
  // totalFailure (nonzero exit) so a persistently unreachable server is visible in the CronJob history.
  if (options.mode === 'books-sync') {
    const startedAt = new Date();
    if (!options.books) {
      throw new Error('books-sync requires Kavita + Audiobookshelf clients (books)');
    }
    let booksSync:
      | (SyncBooksReport & {
          syncedSources: string[];
          protectedLibraries?: { source: string; libraryId: string }[];
          absProgress?: SyncAbsUserProgressReport | null;
        })
      | null = null;
    let booksSyncError: string | undefined;
    try {
      // DESIGN-024 D-01 amendment (detail-page parity) — read the existing Kavita enrichment once so
      // the snapshot fetch change-gates the per-series metadata call (only new/changed series are
      // re-fetched; the rest carry their last enrichment forward). ABS enrichment is inline (no read).
      const existingKavita = await loadExistingKavitaEnrichment(db);
      const snapshot = await fetchBooksSnapshot(options.books, logger, {
        forceHeldBooksRefresh: process.env.KAVITA_FORCE_HELD_BOOKS_REFRESH === '1',
        existingKavita,
        now: options.now,
      });
      const report = await syncBooks({
        db,
        rows: snapshot.rows,
        syncedSources: snapshot.syncedSources,
        protectedLibraries: snapshot.protectedLibraries,
        now: options.now,
      });
      booksSync = {
        ...report,
        syncedSources: snapshot.syncedSources,
        protectedLibraries: snapshot.protectedLibraries,
      };
      // ADR-053 / DESIGN-026 D-07 — per-user ABS listening-progress read (ISOLATED: a failure here never
      // fails books-sync; a no-op when no user has an ABS handle). Runs after the books mirror upsert so
      // the external_id → books_items join sees the fresh rows.
      try {
        const absProgress = await syncAbsUserProgress({
          db,
          abs: options.books.audiobookshelf,
          logger,
        });
        booksSync = { ...booksSync, absProgress };
      } catch (error) {
        logger.error('books-sync: abs per-user progress step failed', {
          error: error instanceof Error ? error.message : String(error),
        });
        booksSync = { ...booksSync, absProgress: null };
      }
      logger.info('books-sync complete', {
        kavitaSeries: snapshot.counts.kavitaSeries,
        absItems: snapshot.counts.absItems,
        upserted: report.upserted,
        tombstoned: report.tombstoned,
        byKind: report.byKind,
        syncedSources: snapshot.syncedSources,
        protectedLibraries: snapshot.protectedLibraries,
      });
      if (snapshot.syncedSources.length === 0) {
        booksSyncError = 'books-sync: neither Kavita nor Audiobookshelf could be fully read';
      }
    } catch (error) {
      booksSyncError = error instanceof Error ? error.message : String(error);
      logger.error('books-sync failed', { error: booksSyncError });
    }
    return {
      mode: options.mode,
      startedAt,
      finishedAt: new Date(),
      sources: [],
      backfill: null,
      fixesCompleted: null,
      booksSync,
      ...(booksSyncError !== undefined ? { booksSyncError } : {}),
      totalFailure: booksSyncError !== undefined,
    };
  }

  // ADR-055 / DESIGN-028 — the `goodreads-sync` mode pages each LINKED Goodreads integration's PUBLIC shelf
  // RSS + GB enrichment (read-only) and hands the enriched snapshot to the domain syncGoodreadsIntegration
  // orchestrator (mirror shelf → match library → mint requests → push BOTH formats to LazyLibrarian, paced →
  // reconcile → coverage). Standalone mode: no --source, writes NO sync_runs row — its trail is the
  // integration tables. Per-integration isolation; a run with zero linked integrations is a clean no-op.
  // Returns early with a `goodreadsSync` report. Only a wholesale failure (e.g. the DB read) sets
  // goodreadsSyncError → totalFailure (nonzero exit).
  if (options.mode === 'goodreads-sync') {
    const startedAt = new Date();
    if (!options.goodreads) {
      throw new Error('goodreads-sync requires Goodreads RSS + Google Books clients (goodreads)');
    }
    let goodreadsSync: GoodreadsSyncReport | null = null;
    let goodreadsSyncError: string | undefined;
    try {
      goodreadsSync = await runGoodreadsSync({
        db,
        goodreads: options.goodreads,
        ...(options.lazyLibrarian ? { ll: options.lazyLibrarian } : {}),
        ...(options.kapowarr ? { kapowarr: options.kapowarr } : {}),
        ...(options.gbMeter ? { meter: options.gbMeter } : {}),
        ...(options.now ? { now: options.now } : {}),
        logger,
      });
      logger.info('goodreads-sync complete', {
        integrations: goodreadsSync.integrations,
        synced: goodreadsSync.synced,
        failed: goodreadsSync.failed,
        // ADR-057 amend — transient upstream blips that KEPT the link (retry next run), never flipped 'error'.
        transientBlips: goodreadsSync.transientBlips,
        // ADR-067 (PLAN-055) — quota-skipped enrichment + the daily-budget skip + the queued-fix retry pass.
        skippedEnrichment: goodreadsSync.skippedEnrichment,
        skippedBudget: goodreadsSync.skippedBudget,
        // ADR-055 amendment (2026-09-22) — LL pushes the held-format guard suppressed this run.
        pushesSkippedHeld: goodreadsSync.pushesSkippedHeld,
        ...(goodreadsSync.fixRetries ? { fixRetries: goodreadsSync.fixRetries } : {}),
      });
    } catch (error) {
      goodreadsSyncError = error instanceof Error ? error.message : String(error);
      logger.error('goodreads-sync failed', { error: goodreadsSyncError });
    }
    return {
      mode: options.mode,
      startedAt,
      finishedAt: new Date(),
      sources: [],
      backfill: null,
      fixesCompleted: null,
      goodreadsSync,
      ...(goodreadsSyncError !== undefined ? { goodreadsSyncError } : {}),
      totalFailure: goodreadsSyncError !== undefined,
    };
  }

  // ADR-065 / DESIGN-036 (PLAN-050) — the `format-pairing` mode is NOT a per-source loop and fetches NO
  // external snapshot: it derives from the books_items mirror (so its CronJob runs AFTER books-sync),
  // rebuilding the books_format_pairs derived cache (the conservative matcher), minting the PACED
  // estate-wide pairing wants (capped at PAIRING_MINT_CAP_PER_RUN attempts; missing-format-only confined
  // LL pushes behind the 250ms pacer), and reconciling open pairing wants against ONE LL getAllBookStatuses
  // read. LL + GB are OPTIONAL (absent LL ⇒ pair + mint only; absent GB ⇒ reuse-only identity resolution) —
  // the honest degraded runs. Standalone like plex-match: no --source, writes NO sync_runs row — its trail
  // is books_format_pairs + the pairing book_requests rows. Returns early with a `formatPairing` report.
  if (options.mode === 'format-pairing') {
    const startedAt = new Date();
    let formatPairing: FormatPairingReport | null = null;
    let formatPairingError: string | undefined;
    try {
      formatPairing = await runFormatPairing({
        db,
        ...(options.lazyLibrarian ? { ll: options.lazyLibrarian } : {}),
        ...(options.pairingGb ? { gb: options.pairingGb } : {}),
        ...(options.gbMeter ? { meter: options.gbMeter } : {}),
        ...(options.now ? { now: options.now } : {}),
        logger,
      });
      logger.info('format-pairing complete', { ...formatPairing });
    } catch (error) {
      formatPairingError = error instanceof Error ? error.message : String(error);
      logger.error('format-pairing failed', { error: formatPairingError });
    }
    return {
      mode: options.mode,
      startedAt,
      finishedAt: new Date(),
      sources: [],
      backfill: null,
      fixesCompleted: null,
      formatPairing,
      ...(formatPairingError !== undefined ? { formatPairingError } : {}),
      totalFailure: formatPairingError !== undefined,
    };
  }

  // ADR-047 / DESIGN-025 — the `plex-match` mode reads the ledger's live media_items + the Plex libraries
  // READ-ONLY, resolves each item to its exact Plex {library, ratingKey} by shared-GUID match, and UPSERTS
  // the media_plex_matches cache via the domain syncPlexMatches single-writer (reconciling titles a fully-
  // read library no longer serves). Standalone mode: no *arr source, writes NO sync_runs row — its trail is
  // media_plex_matches. A run that could read NO Plex server at all is a totalFailure (nonzero exit).
  if (options.mode === 'plex-match') {
    const startedAt = new Date();
    if (!options.plex) throw new Error('plex-match requires a Plex client bundle (plex)');
    let plexMatch: (SyncPlexMatchesReport & { stats: PlexMatchStats }) | null = null;
    let plexMatchError: string | undefined;
    try {
      const snapshot = await fetchPlexMatchSnapshot({ db, plex: options.plex, logger });
      const report = await syncPlexMatches({
        db,
        matches: snapshot.matches,
        scopedLibraryIds: snapshot.scopedLibraryIds,
        excludeCrossTypeLibraryIds: snapshot.typeDisagreementLibraryIds,
        now: options.now,
      });
      plexMatch = { ...report, stats: snapshot.stats };
      if (report.crossTypeRemoved !== 0) {
        logger.info('plex-match cross-type removed', {
          crossTypeRemoved: report.crossTypeRemoved,
          groups: report.crossTypeGroups,
        });
      }
      logger.info('plex-match complete', {
        upserted: report.upserted,
        removed: report.removed,
        crossTypeRemoved: report.crossTypeRemoved,
        byKind: snapshot.stats.byKind,
        scopedLibraries: snapshot.scopedLibraryIds.length,
        unmappedSections: snapshot.stats.unmappedSections,
        typeDisagreements: snapshot.stats.typeDisagreements,
        plexTitlesIndexed: snapshot.stats.plexTitlesIndexed,
      });
      if (snapshot.scopedLibraryIds.length === 0) {
        plexMatchError =
          'plex-match: no Plex library could be read (registry empty or all servers down)';
      }
    } catch (error) {
      plexMatchError = error instanceof Error ? error.message : String(error);
      logger.error('plex-match failed', { error: plexMatchError });
    }
    return {
      mode: options.mode,
      startedAt,
      finishedAt: new Date(),
      sources: [],
      backfill: null,
      fixesCompleted: null,
      plexMatch,
      ...(plexMatchError !== undefined ? { plexMatchError } : {}),
      totalFailure: plexMatchError !== undefined,
    };
  }

  // ADR-064 / DESIGN-035 — the `collections-sync` mode reads the HOps server's registered movie/show
  // sections' collections + members READ-ONLY (external software is ALWAYS the collections source of
  // truth — owner doctrine R1; slug haynesops only — R4) and UPSERTS the plex_collections /
  // plex_collection_members mirror via the domain syncPlexCollections single-writer, reconciling
  // collections/members a fully-read section/collection no longer serves. Standalone mode: no *arr
  // source, writes NO sync_runs row — its trail is the mirror tables. A run that could read NO
  // section at all is a totalFailure (nonzero exit).
  if (options.mode === 'collections-sync') {
    const startedAt = new Date();
    if (!options.plex) throw new Error('collections-sync requires a Plex client bundle (plex)');
    let collectionsSync: (SyncPlexCollectionsReport & { stats: PlexCollectionsStats }) | null =
      null;
    let collectionsSyncError: string | undefined;
    try {
      const snapshot = await fetchPlexCollectionsSnapshot({
        db,
        plex: options.plex,
        ...(options.collectionsRadarr ? { radarr: options.collectionsRadarr } : {}),
        logger,
      });
      const report = await syncPlexCollections({
        db,
        collections: snapshot.collections,
        scopedLibraryIds: snapshot.scopedLibraryIds,
        ...(options.now ? { now: options.now } : {}),
      });
      collectionsSync = { ...report, stats: snapshot.stats };
      logger.info('collections-sync complete', {
        collectionsUpserted: report.collectionsUpserted,
        membersUpserted: report.membersUpserted,
        collectionsRemoved: report.collectionsRemoved,
        membersRemoved: report.membersRemoved,
        scopedLibraries: snapshot.scopedLibraryIds.length,
        truncatedCollections: snapshot.stats.truncatedCollections,
        truncatedSections: snapshot.stats.truncatedSections,
        unmappedSections: snapshot.stats.unmappedSections,
      });
      // A run that READ nothing is a failure; a truncated-but-read run is a degraded success
      // (upserts landed, reconcile skipped — the stats carry the truncation).
      if (snapshot.stats.sectionsRead === 0) {
        collectionsSyncError =
          'collections-sync: no HOps section could be read (registry empty or server down)';
      }
    } catch (error) {
      collectionsSyncError = error instanceof Error ? error.message : String(error);
      logger.error('collections-sync failed', { error: collectionsSyncError });
    }
    return {
      mode: options.mode,
      startedAt,
      finishedAt: new Date(),
      sources: [],
      backfill: null,
      fixesCompleted: null,
      collectionsSync,
      ...(collectionsSyncError !== undefined ? { collectionsSyncError } : {}),
      totalFailure: collectionsSyncError !== undefined,
    };
  }

  // ADR-066 / DESIGN-038 — the `books-collections-sync` mode reads both book servers' collection
  // families READ-ONLY (Kavita collections + Kavita reading lists as ORDERED collections + ABS
  // collections; external software is ALWAYS the collections source of truth — owner doctrine R1)
  // and UPSERTS the books_collections / books_collection_members mirror via the domain
  // syncBooksCollections single-writer, reconciling collections/members a fully-read family/
  // collection no longer serves. Member refs resolve against the fresh books_items mirror, so this
  // mode's CronJob runs AFTER books-sync. Standalone mode: no *arr source, writes NO sync_runs row
  // — its trail is the mirror tables. A run that could scope NO family at all (neither server
  // readable) is a totalFailure (nonzero exit).
  if (options.mode === 'books-collections-sync') {
    const startedAt = new Date();
    if (!options.books) {
      throw new Error('books-collections-sync requires Kavita + Audiobookshelf clients (books)');
    }
    let booksCollectionsSync:
      (SyncBooksCollectionsReport & { stats: BooksCollectionsStats }) | null = null;
    let booksCollectionsSyncError: string | undefined;
    let collectionWantsSync: CollectionWantsSyncReport | null = null;
    let collectionForceSearch: ForceSearchCollectionsReport | null = null;
    let collectionWantsDownloaded: CollectionWantsDownloadedReport | null = null;
    try {
      const snapshot = await fetchBooksCollectionsSnapshot({ books: options.books, logger });
      const report = await syncBooksCollections({
        db,
        collections: snapshot.collections,
        scopedFamilies: snapshot.scopedFamilies,
        ...(options.now ? { now: options.now } : {}),
      });
      booksCollectionsSync = { ...report, stats: snapshot.stats };
      logger.info('books-collections-sync complete', {
        collectionsUpserted: report.collectionsUpserted,
        membersUpserted: report.membersUpserted,
        membersResolved: report.membersResolved,
        collectionsRemoved: report.collectionsRemoved,
        membersRemoved: report.membersRemoved,
        scopedFamilies: snapshot.scopedFamilies.map((f) => `${f.source}/${f.kind}`),
        truncatedCollections: snapshot.stats.truncatedCollections,
        unscopedFamilies: snapshot.stats.unscopedFamilies,
      });
      // DESIGN-038 D-13 — the collection Wanted-tiles pass runs AFTER the mirror upsert (recipe ids fresh),
      // ONLY when a Libretto read client was supplied. Best-effort: a Libretto outage degrades to held-only
      // (report.unreachable) — it never fails the mirror run.
      if (options.librettoRead) {
        try {
          collectionWantsSync = await runCollectionWantsSync({
            db,
            libretto: options.librettoRead,
            logger,
            ...(options.now ? { now: options.now } : {}),
          });
        } catch (error) {
          // A DB failure in the wanted pass is logged but does not fail the (already-committed) mirror run.
          logger.error('collection-wants pass failed', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
        // ADR-072 / DESIGN-043 D-14 (PLAN-052 PR4c) — the cron FORCE-SEARCH leg: for every find-missing
        // (acquisition ON) collection, drive LazyLibrarian over its freshly-minted origin='collection'
        // wants (the app-side acquisition). Runs AFTER the wants pass (llBookIds fresh) and ONLY when a
        // confined LazyLibrarian bundle was supplied — absent it, the flag is set but the app pulls nothing
        // (Libretto's own apply/cron still acquires). Best-effort: a failure never fails the mirror run.
        if (options.lazyLibrarian) {
          // Issue #759 — before the force-search, so a want LazyLibrarian already downloaded reads `landed` and is
          // not searched again. Best-effort like the passes around it.
          try {
            collectionWantsDownloaded = await reconcileCollectionWantsDownloaded({
              db,
              ll: options.lazyLibrarian,
              logger,
              ...(options.now ? { now: options.now } : {}),
            });
            logger.info('collection-wants-downloaded complete', { ...collectionWantsDownloaded });
          } catch (error) {
            logger.error('collection-wants-downloaded pass failed', {
              error: error instanceof Error ? error.message : String(error),
            });
          }
          try {
            collectionForceSearch = await forceSearchFindMissingCollections({
              db,
              libretto: options.librettoRead,
              ll: options.lazyLibrarian,
              logger,
              ...(options.now ? { now: options.now } : {}),
            });
          } catch (error) {
            logger.error('collection-force-search pass failed', {
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }
      // A run that could scope NOTHING read nothing usable; a partially-scoped run is a degraded
      // success (upserts landed, the unread families' reconcile skipped — the stats carry it).
      if (snapshot.scopedFamilies.length === 0) {
        booksCollectionsSyncError =
          'books-collections-sync: neither book server could be read (both families unscoped)';
      }
    } catch (error) {
      booksCollectionsSyncError = error instanceof Error ? error.message : String(error);
      logger.error('books-collections-sync failed', { error: booksCollectionsSyncError });
    }
    return {
      mode: options.mode,
      startedAt,
      finishedAt: new Date(),
      sources: [],
      backfill: null,
      fixesCompleted: null,
      booksCollectionsSync,
      collectionWantsSync,
      collectionForceSearch,
      collectionWantsDownloaded,
      ...(booksCollectionsSyncError !== undefined ? { booksCollectionsSyncError } : {}),
      totalFailure: booksCollectionsSyncError !== undefined,
    };
  }

  // metadata-refresh harvests *arr kinds only (Seerr has no metadata) — default to ARR_KINDS.
  const sources =
    options.sources ?? (options.mode === 'metadata-refresh' ? ARR_KINDS : SYNC_SOURCES);
  const startedAt = new Date();
  const reports: SourceRunReport[] = [];

  // ADR-053 / DESIGN-026 D-07 — the Plex Account Map RECONCILE, before the harvest reads the map (once
  // per kind): map every app user whose stored id_token carries a plex.tv id but who has no
  // plex_user_id yet, through the @hnet/domain fill-if-empty single-writer (never overwrites an existing
  // or admin-set id). This is the backfill for users who signed in before the sign-in hook existed, and
  // the self-heal for a failed hook attempt; this same run then attributes their Tautulli plays.
  // Idempotent + cheap (walks unmapped users only). Isolated: a failure logs, never fails the run.
  let plexAccountMap: PlexUserIdReconcileReport | null = null;
  let plexAccountMapError: string | undefined;
  if (options.mode === 'metadata-refresh') {
    try {
      plexAccountMap = await reconcilePlexUserIdMappings({ db });
      if (plexAccountMap.candidates > 0) {
        logger.info('plex account map reconciled', { ...plexAccountMap });
      }
    } catch (error) {
      plexAccountMapError = error instanceof Error ? error.message : String(error);
      logger.error('plex account map reconcile failed', { error: plexAccountMapError });
    }
  }

  // Build the shared Tautulli/Maintainerr context ONCE (D-03) so a 3-kind harvest doesn't
  // re-scan Tautulli three times. Degrades internally — never throws for a tier failure.
  const metadataContext =
    options.mode === 'metadata-refresh' && options.metadataSources
      ? await buildMetadataContext({
          sources: options.metadataSources,
          logger,
          db,
          tautulliPageSize: options.tautulliPageSize,
          tautulliMaxPages: options.tautulliMaxPages,
        })
      : undefined;

  for (const source of sources) {
    let runId: string | null = null;
    try {
      ({ runId } = await startSyncRun({ db, source, runKind: options.mode }));
      logger.info('sync run started', { source, mode: options.mode, runId });
      const stats = await runSource(options, db, logger, source, metadataContext);
      await finishSyncRun({ db, runId, status: 'succeeded', stats });
      logger.info('sync run succeeded', { source, runId, ...stats });
      reports.push({ source, runId, status: 'succeeded', stats });
    } catch (error) {
      // Per-source isolation (D-14): record, log, continue with the next source.
      const aborted = error instanceof MassTombstoneAbortedError;
      const message = error instanceof Error ? error.message : String(error);
      const status = aborted ? ('aborted' as const) : ('failed' as const);
      if (runId !== null) {
        try {
          await finishSyncRun({ db, runId, status, error: message });
        } catch (finishError) {
          logger.error('failed to record sync run failure', {
            source,
            runId,
            error: finishError instanceof Error ? finishError.message : String(finishError),
          });
        }
      }
      logger.error(aborted ? 'sync run aborted (mass-tombstone guard)' : 'sync run failed', {
        source,
        runId,
        error: message,
      });
      reports.push({ source, runId, status, stats: {}, error: message });
    }
  }

  // Post-steps — idempotent, cheap, and independent of which sources ran (D-12). Skipped for
  // metadata-refresh: attribution backfill + fix completion are ledger concerns, not metadata.
  let backfill: SyncReport['backfill'] = null;
  let backfillError: string | undefined;
  let historyRelink: RelinkArrHistoryEventsResult | null = null;
  let historyRelinkError: string | undefined;
  let fixesCompleted: number | null = null;
  let fixCompletionError: string | undefined;
  let fixesTimedOut: number | null = null;
  let fixTimeoutError: string | undefined;
  if (options.mode === 'metadata-refresh') {
    const totalFailure = reports.length > 0 && reports.every((r) => r.status !== 'succeeded');
    return {
      mode: options.mode,
      startedAt,
      finishedAt: new Date(),
      sources: reports,
      backfill,
      fixesCompleted,
      plexAccountMap,
      ...(plexAccountMapError !== undefined ? { plexAccountMapError } : {}),
      totalFailure,
    };
  }
  // DESIGN-005 D-24 — attach *arr history (grabs, imports, …) that was ingested before its title's
  // media_items row existed. Runs before completeFixRequests so a relinked import can close a fix in
  // the same run. Isolated like every post-step: a failure logs and never fails the sync run.
  try {
    historyRelink = await relinkArrHistoryEvents({ db });
    if (historyRelink.total > 0) {
      logger.info('arr history relinked to its titles', { ...historyRelink });
    }
  } catch (error) {
    historyRelinkError = error instanceof Error ? error.message : String(error);
    logger.error('arr history relink failed', { error: historyRelinkError });
  }

  try {
    backfill = await backfillEventAttribution({ db });
    if (backfill.itemsLinked > 0 || backfill.usersLinked > 0) {
      logger.info('seerr attribution backfilled', { ...backfill });
    }
  } catch (error) {
    backfillError = error instanceof Error ? error.message : String(error);
    logger.error('attribution backfill failed', { error: backfillError });
  }

  try {
    const { completed } = await completeFixRequests({ db, sonarr: options.clients.sonarr, arrInstanceId: options.arrInstanceId });
    fixesCompleted = completed.length;
    if (completed.length > 0) {
      logger.info('fix requests completed by ingested imports', { count: completed.length });
    }
  } catch (error) {
    fixCompletionError = error instanceof Error ? error.message : String(error);
    logger.error('fix completion matching failed', { error: fixCompletionError });
  }

  // Never-stuck safety net: close OPEN fixes older than the horizon (48h) to 'timed_out' so a
  // fire-and-forget subtitle fix (never closed by completeFixRequests) or a search that never
  // landed stops blocking the one-open-fix-per-target rule. Isolated from the completion step.
  try {
    const { timedOut } = await expireStaleFixRequests({ db });
    fixesTimedOut = timedOut.length;
    if (timedOut.length > 0) {
      logger.info('stale fix requests timed out', { count: timedOut.length });
    }
  } catch (error) {
    fixTimeoutError = error instanceof Error ? error.message : String(error);
    logger.error('fix timeout sweep failed', { error: fixTimeoutError });
  }

  // ADR-109 C-04 / DESIGN-055 D-02 (PLAN-077 P2) — the Repair Request twins of the two steps above: an import the guide
  // could not wait out completes from the ingested `imported` event; an open repair past the 48h horizon times out.
  // Isolated (logged, never fails the run), like every post-step.
  try {
    const { completed } = await completeRepairRequests({ db });
    if (completed.length > 0) logger.info('repair requests completed by ingested imports', { count: completed.length });
  } catch (error) {
    logger.error('repair completion matching failed', { error: error instanceof Error ? error.message : String(error) });
  }
  try {
    const { timedOut } = await expireStaleRepairRequests({ db });
    if (timedOut.length > 0) logger.info('stale repair requests timed out', { count: timedOut.length });
  } catch (error) {
    logger.error('repair timeout sweep failed', { error: error instanceof Error ? error.message : String(error) });
  }
  // ADR-109 C-06 / DESIGN-055 D-06 (PLAN-077 P5) — a Release Pick whose download failed closes as failed (the episode or
  // movie is free for another pick), and Release Lists older than a week are pruned. Isolated like the steps above.
  try {
    const { failed } = await settleReleasePicks({ db });
    if (failed.length > 0) logger.info('release picks closed after a failed download', { count: failed.length });
    const { pruned } = await pruneReleaseLists({ db });
    if (pruned > 0) logger.info('old release lists pruned', { count: pruned });
  } catch (error) {
    logger.error('release pick settling failed', { error: error instanceof Error ? error.message : String(error) });
  }

  // ADR-035 — refresh the Trash candidate read-model (skip-if-absent, isolated like every other
  // post-step: a Maintainerr outage never fails the sync run).
  let candidateRefresh: TrashCandidatesRefreshReport | null = null;
  let candidateRefreshError: string | undefined;
  if (options.maintainerrRead !== undefined) {
    try {
      candidateRefresh = await refreshTrashCandidates({ db, maintainerr: options.maintainerrRead });
      logger.info('trash candidate snapshot refreshed', {
        durationMs: candidateRefresh.durationMs,
        kinds: candidateRefresh.kinds,
      });
    } catch (error) {
      candidateRefreshError = error instanceof Error ? error.message : String(error);
      logger.error('trash candidate snapshot refresh failed', { error: candidateRefreshError });
    }
  }

  // DESIGN-010/014 amendment (build D) — the debounced pool-refresh BACKSTOP. Isolated + skip-if-absent
  // exactly like the candidate refresh: with a write-capable Maintainerr bundle, drain any overdue
  // pending_pool_refresh marker (a save whose in-process web timer was lost to a restart) so the rule
  // re-execution still fires. Cheap no-op when nothing is due; a Maintainerr outage keeps the marker for
  // the next tick and never fails the sync.
  let poolRefresh: DrainPoolRefreshResult | null = null;
  let poolRefreshError: string | undefined;
  if (options.maintainerr !== undefined) {
    try {
      poolRefresh = await drainDuePoolRefreshes({ db, maintainerr: options.maintainerr });
      if (poolRefresh.dueKinds.length > 0) {
        logger.info('pool-refresh backstop drained', {
          dueKinds: poolRefresh.dueKinds,
          executed: poolRefresh.executed,
          disabled: poolRefresh.disabled,
        });
      }
    } catch (error) {
      poolRefreshError = error instanceof Error ? error.message : String(error);
      logger.error('pool-refresh backstop failed', { error: poolRefreshError });
    }
  }

  // ADR-099 D-3 — the SAVE KEEPER (it subsumes ADR-086's relink reconciler as its second stage). Runs LAST on purpose:
  // it joins against the trash_candidates snapshot the step above just rebuilt, so reading a pre-refresh snapshot
  // would double its staleness bound (ADR-086 C-07). Applies every Save whose Maintainerr exclusion is still pending
  // (a Save tapped while Maintainerr ran its rules), re-applies an exclusion Maintainerr lost, and pulls saved
  // posters out of Leaving Soon. Needs the WRITE bundle, so it is modelled on the pool-refresh backstop. Isolated the
  // same way: each stage catches its own failure, and nothing here fails the sync run (the Saves are recorded and
  // protected already; enforcement is re-asserted next tick).
  let saveKeeper: TrashSaveKeeperReport | null = null;
  let relink: TrashRelinkReport | null = null;
  let relinkError: string | undefined;
  if (options.maintainerr !== undefined) {
    try {
      saveKeeper = await keepTrashSaves({ db, maintainerr: options.maintainerr });
      relink = saveKeeper.relink;
      relinkError = saveKeeper.relinkError;
      if (
        saveKeeper.pending > 0 ||
        (saveKeeper.leavingSoonRemoved ?? 0) > 0 ||
        saveKeeper.applyError !== undefined ||
        saveKeeper.tidyError !== undefined
      ) {
        logger.info('trash save keeper', {
          pending: saveKeeper.pending,
          applied: saveKeeper.applied,
          revoked: saveKeeper.revoked,
          stillPending: saveKeeper.stillPending,
          busy: saveKeeper.busy,
          samples: saveKeeper.pendingSamples,
          leavingSoonRemoved: saveKeeper.leavingSoonRemoved,
          ...(saveKeeper.applyError !== undefined ? { applyError: saveKeeper.applyError } : {}),
          ...(saveKeeper.tidyError !== undefined ? { tidyError: saveKeeper.tidyError } : {}),
        });
      }
      if (
        relink !== null &&
        (relink.scanned > 0 || relink.staleTagCensus > 0 || relink.unlinkedSaves > 0)
      ) {
        logger.info('trash save-intent relink', {
          enforced: relink.enforced,
          scanned: relink.scanned,
          relinked: relink.relinked,
          reapplied: relink.reapplied,
          alreadyExcluded: relink.alreadyExcluded,
          failed: relink.failed,
          sameKeyCensus: relink.sameKeyCensus,
          // Census channels (ADR-086 D-8/D-13) — observed, deliberately not acted on.
          staleTagCensus: relink.staleTagCensus,
          unlinkedSaves: relink.unlinkedSaves,
          samples: relink.samples,
        });
      }
      if (relinkError !== undefined) {
        logger.error('trash save-intent relink failed', { error: relinkError });
      }
    } catch (error) {
      relinkError = error instanceof Error ? error.message : String(error);
      logger.error('trash save keeper failed', { error: relinkError });
    }
  }

  const totalFailure = reports.length > 0 && reports.every((r) => r.status !== 'succeeded');
  return {
    mode: options.mode,
    startedAt,
    finishedAt: new Date(),
    sources: reports,
    backfill,
    historyRelink,
    fixesCompleted,
    fixesTimedOut,
    candidateRefresh,
    poolRefresh,
    relink,
    saveKeeper,
    ...(backfillError !== undefined ? { backfillError } : {}),
    ...(historyRelinkError !== undefined ? { historyRelinkError } : {}),
    ...(fixCompletionError !== undefined ? { fixCompletionError } : {}),
    ...(fixTimeoutError !== undefined ? { fixTimeoutError } : {}),
    ...(candidateRefreshError !== undefined ? { candidateRefreshError } : {}),
    ...(poolRefreshError !== undefined ? { poolRefreshError } : {}),
    ...(relinkError !== undefined ? { relinkError } : {}),
    totalFailure,
  };
}
