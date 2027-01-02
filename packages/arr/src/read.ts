// @hnet/arr/read — the READ surface (DESIGN-005 D-03 read table, D-18 entrypoint split).
// Consumers: sync, ledger.children, restore.diff. Nothing here can mutate an *arr;
// the write surface lives in `@hnet/arr/write` and is import-guarded to packages/domain.
import { z } from 'zod';
import { ARR_CLUSTER_URL_DEFAULTS, assertArrEnv, type ArrEnvConfig } from './config';
import { ArrHttpError } from './errors';
import { ArrHttp, type QueryParams } from './http';
import {
  readSeerrUserWatchlist,
  type ReadSeerrWatchlistOptions,
  type SeerrWatchlistAnswer,
} from './seerr-watchlist';
import {
  diskSpaceSchema,
  downloadClientConfigSchema,
  arrDownloadClientSchema,
  arrHealthSchema,
  arrIndexerClientSchema,
  arrFolderSchema,
  pagedSchema,
  qualityProfileSchema,
  rootFolderSchema,
  systemStatusSchema,
  tagSchema,
  type ArrDiskSpace,
  type ArrDownloadClientConfig,
  type ArrDownloadClient,
  type ArrHealth,
  type ArrFolder,
  type ArrPage,
  type ArrQualityProfile,
  type ArrRootFolder,
  type ArrSystemStatus,
  type ArrTag,
} from './schemas/common';
import {
  SONARR_DOWNLOAD_FOLDER_IMPORTED_EVENT_TYPE,
  SONARR_GRABBED_EVENT_TYPE,
  sonarrEpisodeFileSchema,
  sonarrImportHistoryRecordSchema,
  sonarrConnectionSchema,
  sonarrMediaManagementSchema,
  type SonarrConnection,
  type SonarrMediaManagement,
  type SonarrImportHistoryRecord,
  sonarrEpisodeSchema,
  sonarrHistoryRecordSchema,
  sonarrLookupSchema,
  sonarrQueueRecordSchema,
  sonarrSeriesSchema,
  sonarrSeriesSeasonsSchema,
  type SonarrEpisode,
  type SonarrEpisodeFile,
  type SonarrHistoryRecord,
  type SonarrLookup,
  type SonarrQueueRecord,
  type SonarrSeasonMonitoring,
  type SonarrSeries,
  sonarrEpisodeFileRecordSchema,
  sonarrQualityLadderSchema,
  type SonarrEpisodeFileRecord,
  type SonarrQualityLadder,
} from './schemas/sonarr';
import {
  radarrCollectionSchema,
  radarrHistoryRecordSchema,
  radarrLookupSchema,
  radarrMovieSchema,
  radarrQueueRecordSchema,
  type RadarrCollection,
  type RadarrHistoryRecord,
  type RadarrLookup,
  type RadarrMovie,
  type RadarrQueueRecord,
} from './schemas/radarr';
import {
  LIDARR_GRABBED_EVENT_TYPE,
  lidarrAlbumSchema,
  lidarrTrackSchema,
  lidarrArtistSchema,
  lidarrHistoryRecordSchema,
  lidarrLookupSchema,
  lidarrMetadataProfileSchema,
  lidarrQueueRecordSchema,
  lidarrTrackFileSchema,
  type LidarrAlbum,
  type LidarrArtist,
  type LidarrTrack,
  type LidarrHistoryRecord,
  type LidarrLookup,
  type LidarrMetadataProfile,
  type LidarrQueueRecord,
  type LidarrTrackFile,
} from './schemas/lidarr';
import {
  seerrMainSettingsSchema,
  seerrRequestPageSchema,
  seerrStatusSchema,
  seerrUserPageSchema,
  seerrWatchlistPageSchema,
  seerrIssuePageSchema,
  seerrIssueSchema,
  seerrUserDetailSchema,
  type SeerrIssue,
  type SeerrIssuePage,
  type SeerrUserDetail,
  type SeerrUserSummary,
  type SeerrWatchlistPage,
  type SeerrMainSettings,
  type SeerrRequestPage,
  type SeerrStatus,
} from './schemas/seerr';
import {
  arrPagedCountSchema,
  arrPagedExclusionsSchema,
  arrReleaseHistoryRecordSchema,
  radarrImportListExclusionSchema,
  sonarrImportListExclusionSchema,
  type ArrImportListExclusion,
  radarrMovieFileSchema,
  seerrSonarrServerSummarySchema,
  seerrUserWatchlistSyncSchema,
  sonarrEpisodeFileReleaseSchema,
  type ArrReleaseHistoryRecord,
  type RadarrMovieFile,
  type SeerrSonarrServerSummary,
  type SeerrUserWatchlistSync,
  type SonarrEpisodeFileRelease,
} from './schemas/release-block';
import { arrReleaseSchema, type ArrRelease } from './schemas/release';
import {
  arrCommandStatusSchema,
  radarrManualImportCandidateSchema,
  sonarrManualImportCandidateSchema,
  sonarrParsedPathSchema,
  sonarrTaskSchema,
  sonarrRenamePreviewSchema,
  type ArrCommandStatus,
  type RadarrManualImportCandidate,
  type SonarrManualImportCandidate,
  type SonarrParsedPath,
  type SonarrTask,
  type SonarrRenamePreview,
} from './schemas/manual-import';
import {
  bazarrEnvelopeSchema,
  bazarrEpisodeSubtitleSchema,
  bazarrMovieSubtitleSchema,
  type BazarrEpisodeSubtitle,
  type BazarrMovieSubtitle,
} from './schemas/bazarr';

export interface ArrClientOptions {
  /** Service origin WITHOUT the API path, e.g. `http://sonarr.media.svc.cluster.local:8989`. */
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
  retryDelayMs?: number;
  /** GET retries after the first attempt (`ArrHttpOptions.getRetries`; default 2). */
  getRetries?: number;
  /** Which statuses a GET retries (`ArrHttpOptions.retryStatus`; default 502/503/504). */
  retryStatus?: (status: number) => boolean;
  /** The wait before retry `attempt` (`ArrHttpOptions.retryBackoffMs`; default `retryDelayMs`). */
  retryBackoffMs?: (attempt: number) => number;
  /** Injectable fetch for fixture-driven tests (ADR-010: no live-API tests in CI). */
  fetchImpl?: typeof fetch;
}

/**
 * DESIGN-055 D-16 decision 16 — the one show of Sonarr's that is no part of the library (the Staging Show). `seriesId` is null until it is
 * added; the list of shows then goes by `tvdbId` alone.
 */
export interface LeftOutSeries {
  seriesId: number | null;
  tvdbId: number | null;
}
export interface SonarrClientOptions extends ArrClientOptions {
  /** Asked before each read of the whole of Sonarr: its shows, queue and history. What belongs to that show is not in the answer. */
  leaveOut?: () => Promise<LeftOutSeries | null>;
}

export interface HistoryPageParams {
  page?: number;
  pageSize?: number;
  sortKey?: string;
  sortDirection?: 'ascending' | 'descending';
}

export interface WantedMissingParams {
  page?: number;
  pageSize?: number;
}

/**
 * PLAN-015 / DESIGN-005 D-20 — one page big enough to hold every in-flight download for a
 * SINGLE parent (series/movie/artist), which is what the Action Feedback projection filters
 * to. A whole household rarely queues 200 releases for one show/artist at once; the filter is
 * server-side (verified live 2026-07-07: `?seriesIds=`/`?movieIds=`/`?artistIds=` narrow the
 * queue), so this page never needs to span the whole instance queue. That is why `getQueue`
 * REQUIRES the parent id: an unfiltered single page silently drops everything past record 200
 * (the Activity scan did exactly that to Sonarr's 212-item queue — issue #556). The whole
 * instance queue is `getQueueAll`. Sonarr's `getQueue` follows the pages all the same (one record per episode).
 */
const QUEUE_PAGE_SIZE = 200;

/**
 * ADR-083 / DESIGN-046 D-02 (PLAN-065 — *arr queue janitor) — the page size for the UNFILTERED whole-queue
 * read `getQueueAll`. Bigger than QUEUE_PAGE_SIZE (that read filters to one parent) because the janitor reads
 * the entire instance queue; `getQueueAll` follows pages until `totalRecords` is exhausted.
 */
const QUEUE_ALL_PAGE_SIZE = 250;

const toIso = (value: string | Date) => (value instanceof Date ? value.toISOString() : value);

/** A record the import-history reads keep: the filter asked for imports; anything else the *arr sends is dropped. */
const isDownloadFolderImport = (r: SonarrImportHistoryRecord) =>
  r.eventType === null || r.eventType === 'downloadFolderImported';

/**
 * ADR-109 / DESIGN-055 D-09 (PLAN-077 P1) — the bound on one interactive release search (`GET /release`). The *arr
 * queries every indexer before it answers (16 s for GoodFellas across six indexers, 6 s for a Sonarr season, read
 * 2026-10-12), so it gets far more than the 30 s default, and it is never retried: a retry would search every indexer
 * again.
 */
export const RELEASE_SEARCH_TIMEOUT_MS = 120_000;

/** ADR-093 / DESIGN-052 D-14 — a GET whose 404 means "the *arr no longer has it" (null), every other failure thrown. */
async function orNullOn404<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof ArrHttpError && error.status === 404) return null;
    throw error;
  }
}

/** ADR-097 / DESIGN-052 D-27 — the exclusion list's page size and the most pages one read takes (50,000 exclusions). */
export const IMPORT_LIST_EXCLUSION_PAGE_SIZE = 1_000;
export const IMPORT_LIST_EXCLUSION_PAGE_LIMIT = 50;

/**
 * ADR-097 / DESIGN-052 D-27 — every import-list exclusion through the `/paged` list, oldest id first (an exclusion
 * added while the read runs lands on a later page, never shifting one already read). A list longer than the page limit
 * throws: the caller must not decide what is missing from a partial read.
 */
async function readAllImportListExclusions(
  http: ArrHttp,
  path: string,
  record: typeof radarrImportListExclusionSchema | typeof sonarrImportListExclusionSchema,
): Promise<ArrImportListExclusion[]> {
  const out: ArrImportListExclusion[] = [];
  for (let page = 1; page <= IMPORT_LIST_EXCLUSION_PAGE_LIMIT; page += 1) {
    const envelope = await http.requestJson('GET', path, arrPagedExclusionsSchema(record), {
      query: { page, pageSize: IMPORT_LIST_EXCLUSION_PAGE_SIZE, sortKey: 'id', sortDirection: 'ascending' },
    });
    out.push(...(envelope.records as ArrImportListExclusion[]));
    if (envelope.records.length < IMPORT_LIST_EXCLUSION_PAGE_SIZE || out.length >= envelope.totalRecords) {
      return out;
    }
  }
  throw new Error(
    `${path}: more than ${IMPORT_LIST_EXCLUSION_PAGE_LIMIT * IMPORT_LIST_EXCLUSION_PAGE_SIZE} exclusions`,
  );
}

/** Read endpoints shared verbatim by Sonarr/Radarr/Lidarr (D-03). */
abstract class ArrReadClientBase {
  protected readonly http: ArrHttp;
  /** DESIGN-055 D-09 — the interactive release search: a long bound and no retry (RELEASE_SEARCH_TIMEOUT_MS). */
  protected readonly releaseHttp: ArrHttp;

  constructor(options: ArrClientOptions, apiBasePath: string) {
    this.http = new ArrHttp({ ...options, apiBasePath });
    this.releaseHttp = new ArrHttp({
      ...options,
      apiBasePath,
      timeoutMs: Math.max(options.timeoutMs ?? 0, RELEASE_SEARCH_TIMEOUT_MS),
      getRetries: 0,
    });
  }

  getSystemStatus(): Promise<ArrSystemStatus> {
    return this.http.requestJson('GET', 'system/status', systemStatusSchema);
  }

  listQualityProfiles(): Promise<ArrQualityProfile[]> {
    return this.http.requestJson('GET', 'qualityprofile', z.array(qualityProfileSchema));
  }

  listRootFolders(): Promise<ArrRootFolder[]> {
    return this.http.requestJson('GET', 'rootfolder', z.array(rootFolderSchema));
  }

  /**
   * ADR-030 / DESIGN-013 (PLAN-013) — `GET /diskspace`: per-mounted-disk free + total bytes. The
   * utilization source of record (the only *arr read with a `totalSpace`). Shared verbatim by all
   * three kinds (Lidarr's `/api/v1` base is handled by apiBasePath). The domain filters the result to
   * the media-library array paths (`/data/haynestower`, `/data/cephfs-hdd`).
   */
  getDiskSpace(): Promise<ArrDiskSpace[]> {
    return this.http.requestJson('GET', 'diskspace', z.array(diskSpaceSchema));
  }

  listTags(): Promise<ArrTag[]> {
    return this.http.requestJson('GET', 'tag', z.array(tagSchema));
  }

  /**
   * ADR-098 / DESIGN-046 D-24 (PLAN-065) — `GET /config/downloadclient`: whether the *arr searches again by itself
   * after a failed download ("Redownload Failed", `autoRedownloadFailed`). The janitor retries a failed Sonarr or Radarr
   * download only while this is off, so a failure is searched exactly once. Read-only; shared verbatim by all three.
   */
  getDownloadClientConfig(): Promise<ArrDownloadClientConfig> {
    return this.http.requestJson('GET', 'config/downloadclient', downloadClientConfigSchema);
  }

  /** ADR-130 / DESIGN-055 D-16 — `GET /downloadclient`: the clients the *arr can send a download to, without their keys. */
  listDownloadClients(): Promise<ArrDownloadClient[]> {
    return this.http.requestJson('GET', 'downloadclient', z.array(arrDownloadClientSchema));
  }

  /** DESIGN-055 D-16 — the download client one indexer is set to; 0: none, the *arr chooses. */
  async getIndexerDownloadClient(id: number): Promise<number> {
    return (await this.http.requestJson('GET', `indexer/${id}`, arrIndexerClientSchema)).downloadClientId;
  }

  /** DESIGN-055 D-16 — `GET /health`. */
  listHealth(): Promise<ArrHealth[]> {
    return this.http.requestJson('GET', 'health', z.array(arrHealthSchema));
  }

  /** DESIGN-055 D-16 — `GET /filesystem`: what the *arr sees in one folder. Both lists empty: not there, empty or not readable. */
  listFolder(path: string): Promise<ArrFolder> {
    return this.http.requestJson('GET', 'filesystem', arrFolderSchema, { query: { path: `${path.replace(/\/+$/, '')}/`, includeFiles: true } });
  }

  /**
   * ADR-109 C-05 / DESIGN-055 D-07 (PLAN-077 P2) — `GET /command/{id}`: a command's state (queued, started, completed,
   * failed, ...). The Import Check reads its ManualImport command back before it reads the target's file. Shared
   * verbatim by all three.
   */
  getCommand(id: number, signal?: AbortSignal): Promise<ArrCommandStatus> {
    return this.http.requestJson('GET', `command/${id}`, arrCommandStatusSchema, { signal });
  }

  /**
   * DESIGN-055 D-04 rule 11 (PLAN-077 P4) — `GET /command`: the *arr's recent and running commands. The Episode Re-map
   * refuses while a ManualImport or RenameFiles is still queued or running (a late one could land on a slot a new plan
   * counts as free). Shared verbatim by all three.
   */
  listCommands(signal?: AbortSignal): Promise<ArrCommandStatus[]> {
    return this.http.requestJson('GET', 'command', z.array(arrCommandStatusSchema), { signal });
  }

  protected historyQuery(params: HistoryPageParams): QueryParams {
    return {
      page: params.page ?? 1,
      pageSize: params.pageSize ?? 100,
      sortKey: params.sortKey ?? 'date',
      sortDirection: params.sortDirection ?? 'descending',
    };
  }

  /**
   * ADR-083 / DESIGN-046 D-02 (PLAN-065 — *arr queue janitor) — the UNFILTERED whole-queue read, paged
   * (page size 250) following pages until `totalRecords` is exhausted. Read-only; shared verbatim by all
   * three *arrs (the endpoint path `queue` is identical). Guards against a non-advancing / over-count page
   * by also stopping on an empty page or a page count that would loop.
   */
  protected async getQueueAllRecords<T extends z.ZodType>(record: T, signal?: AbortSignal): Promise<z.infer<T>[]> {
    const all: z.infer<T>[] = [];
    let page = 1;
    for (;;) {
      const res = await this.http.requestJson('GET', 'queue', pagedSchema(record), {
        query: { page, pageSize: QUEUE_ALL_PAGE_SIZE },
        signal,
      });
      all.push(...(res.records as z.infer<T>[]));
      if (res.records.length === 0 || all.length >= res.totalRecords) break;
      page += 1;
    }
    return all;
  }

  /**
   * The queue of the given series or movies, every page. None asks nothing: without the filter it would be the whole queue.
   *
   * Sorted by title, because the default is the time left, which changes between two pages. `title` is one of the sort
   * keys `QueueController.GetQueue` allows in both (Sonarr 4.0.20.3012, Radarr 6.4.4.10685); `id` is not. The queue can
   * still move between two pages, so a record is kept once. A page past the end is the last page again there, which adds
   * nothing and ends it.
   */
  protected async getQueueOfParents<R extends { id: number }>(
    record: z.ZodType<R>,
    param: 'seriesIds' | 'movieIds',
    ids: readonly number[],
  ): Promise<R[]> {
    const byId = new Map<number, R>();
    if (ids.length === 0) return [];
    for (let page = 1; ; page += 1) {
      const res = await this.http.requestJson('GET', 'queue', pagedSchema(record), {
        query: { page, pageSize: QUEUE_PAGE_SIZE, [param]: ids, sortKey: 'title', sortDirection: 'ascending' },
      });
      const before = byId.size;
      for (const r of res.records) if (!byId.has(r.id)) byId.set(r.id, r);
      if (byId.size === before || byId.size >= res.totalRecords) return [...byId.values()];
    }
  }
}

/** Sonarr v3 read client (D-01: live 4.0.x, `/api/v3`). */
export class SonarrClient extends ArrReadClientBase {
  private readonly leaveOut: SonarrClientOptions['leaveOut'];
  constructor(options: SonarrClientOptions) {
    super(options, '/api/v3');
    this.leaveOut = options.leaveOut;
  }

  /**
   * THE ONE PLACE that keeps the Staging Show out of this app's lists. Every read of the whole of Sonarr goes through it; a read that names a
   * show does not, so the engine and the staff tool can still look at it.
   */
  private async ofLibrary<T>(read: Promise<T[]>, seriesOf: (r: T) => number | null | undefined, tvdbOf?: (r: T) => number): Promise<T[]> {
    const [rows, out] = await Promise.all([read, this.leaveOut?.() ?? null]);
    if (!out) return rows;
    return rows.filter((r) => !(out.seriesId !== null && seriesOf(r) === out.seriesId) && !(out.tvdbId !== null && tvdbOf?.(r) === out.tvdbId));
  }

  listSeries(): Promise<SonarrSeries[]> {
    return this.ofLibrary(this.http.requestJson('GET', 'series', z.array(sonarrSeriesSchema)), (s) => s.id, (s) => s.tvdbId);
  }

  getSeriesById(id: number): Promise<SonarrSeries> {
    return this.http.requestJson('GET', `series/${id}`, sonarrSeriesSchema);
  }

  /** DESIGN-005 D-15 (OP1563): the show's seasons and whether each is monitored. */
  async getSeasonMonitoring(seriesId: number): Promise<SonarrSeasonMonitoring[]> {
    return (await this.http.requestJson('GET', `series/${seriesId}`, sonarrSeriesSeasonsSchema)).seasons;
  }

  /**
   * `GET /series/lookup?term=tvdb:{id}` — metadata for a tombstoned / never-listed series
   * WITHOUT adding it (DESIGN-008 D-05). Returns the *arr's lookup matches (metadata + poster).
   */
  lookupSeries(term: string): Promise<SonarrLookup[]> {
    return this.http.requestJson('GET', 'series/lookup', z.array(sonarrLookupSchema), {
      query: { term },
    });
  }

  async getHistory(params: HistoryPageParams = {}): Promise<ArrPage<SonarrHistoryRecord>> {
    const page = await this.http.requestJson('GET', 'history', pagedSchema(sonarrHistoryRecordSchema), {
      query: this.historyQuery(params),
    });
    return { ...page, records: await this.ofLibrary(Promise.resolve(page.records), (r) => r.seriesId) };
  }

  getHistorySince(date: string | Date, eventType?: string): Promise<SonarrHistoryRecord[]> {
    return this.ofLibrary(
      this.http.requestJson('GET', 'history/since', z.array(sonarrHistoryRecordSchema), {
        query: { date: toIso(date), eventType },
      }),
      (r) => r.seriesId,
    );
  }

  /**
   * ADR-110 C-03 / DESIGN-055 D-05 (PLAN-077 P4) — one page of `downloadFolderImported` history (`GET /history?eventType=3`),
   * oldest first, so an import that lands while the Title Check backfill pages adds to the end and never shifts a page
   * already read. Only the import's named `data` keys are kept (sonarrImportHistoryRecordSchema).
   */
  async getImportHistoryPage(params: { page: number; pageSize?: number }): Promise<ArrPage<SonarrImportHistoryRecord>> {
    const page = await this.http.requestJson('GET', 'history', pagedSchema(sonarrImportHistoryRecordSchema), {
      query: {
        page: params.page,
        pageSize: params.pageSize ?? 1000,
        sortKey: 'date',
        sortDirection: 'ascending',
        eventType: SONARR_DOWNLOAD_FOLDER_IMPORTED_EVENT_TYPE,
      },
    });
    return { ...page, records: await this.ofLibrary(Promise.resolve(page.records.filter(isDownloadFolderImport)), (r) => r.seriesId) };
  }

  /**
   * ADR-110 C-03 / DESIGN-055 D-05 (PLAN-077 P4) — every `downloadFolderImported` record since `date`
   * (`GET /history/since`, which binds `eventType` by name), for the hourly Title Check.
   */
  async getImportHistorySince(date: string | Date): Promise<SonarrImportHistoryRecord[]> {
    const records = await this.http.requestJson('GET', 'history/since', z.array(sonarrImportHistoryRecordSchema), {
      query: { date: toIso(date), eventType: 'downloadFolderImported' },
    });
    return this.ofLibrary(Promise.resolve(records.filter(isDownloadFolderImport)), (r) => r.seriesId);
  }

  /** `GET /episode?seriesId=` — fix-target picker, resolved LIVE, never synced (D-06). */
  listEpisodes(seriesId: number): Promise<SonarrEpisode[]> {
    return this.http.requestJson('GET', 'episode', z.array(sonarrEpisodeSchema), {
      query: { seriesId },
    });
  }

  /**
   * `GET /episodefile?seriesId=` — the per-file resolution source for the metadata harvest
   * (DESIGN-008 D-02 resolution fix). The series list carries no per-file data, so the harvest
   * fetches this per target series and derives the DOMINANT `quality.quality.resolution` tier.
   * Cheap: ~16ms/req in-cluster (live-measured 2026-07-06), ~17s across the 1026-series estate.
   */
  listEpisodeFiles(seriesId: number): Promise<SonarrEpisodeFile[]> {
    return this.http.requestJson('GET', 'episodefile', z.array(sonarrEpisodeFileSchema), {
      query: { seriesId },
    });
  }

  /**
   * `GET /history?episodeId=&eventType=1` — latest grab for a fix target (D-03/D-15).
   * Newest first (the *arr default sort is honored explicitly). The paged `/history`
   * endpoint binds `eventType` to the INTEGER enum; the string `grabbed` yields HTTP 400.
   */
  getEpisodeGrabHistory(episodeId: number, signal?: AbortSignal): Promise<ArrPage<SonarrHistoryRecord>> {
    return this.http.requestJson('GET', 'history', pagedSchema(sonarrHistoryRecordSchema), {
      signal,
      query: {
        ...this.historyQuery({ pageSize: 20 }),
        episodeId,
        eventType: SONARR_GRABBED_EVENT_TYPE,
      },
    });
  }

  /** Episode-level wanted feed (paged) — spot checks only, never mirrored (D-08). */
  async getWantedMissing(params: WantedMissingParams = {}): Promise<ArrPage<SonarrEpisode>> {
    const page = await this.http.requestJson('GET', 'wanted/missing', pagedSchema(sonarrEpisodeSchema), {
      query: { page: params.page ?? 1, pageSize: params.pageSize ?? 50 },
    });
    return { ...page, records: await this.ofLibrary(Promise.resolve(page.records), (e) => e.seriesId) };
  }

  /**
   * `GET /queue?seriesIds=` — the LIVE download queue for one series, read-only (PLAN-015 /
   * D-20). Filtered server-side by `seriesIds` (verified live 2026-07-07); the caller maps each
   * record back to its episode/season target via `episodeId`/`seasonNumber`. Returns just the
   * records (percent = `(size - sizeleft) / size`). Every page: a show with several packs queued has one record per
   * episode, and a Fix must not miss one (DESIGN-005 D-15, OP1563).
   */
  getQueue(seriesId: number): Promise<SonarrQueueRecord[]> {
    return this.getQueueOf([seriesId]);
  }

  /** The same for several series in one read (OP1571): `seriesIds` is a list there (Sonarr 4.0.20.3012). */
  getQueueOf(seriesIds: readonly number[]): Promise<SonarrQueueRecord[]> {
    return this.getQueueOfParents(sonarrQueueRecordSchema, 'seriesIds', seriesIds);
  }

  /** DESIGN-046 D-02 (PLAN-065) — the WHOLE Sonarr queue, paged (the janitor reads every errored grab). */
  getQueueAll(signal?: AbortSignal): Promise<SonarrQueueRecord[]> {
    return this.ofLibrary(this.getQueueAllRecords(sonarrQueueRecordSchema, signal), (q) => q.seriesId);
  }

  /**
   * ADR-109 C-05 / DESIGN-055 D-07 (PLAN-077 P2) — `GET /manualimport?downloadId=`: the *arr's manual-import view of one
   * finished download (each video file, its mapping onto episodes, and its rejections). Sends ONLY the download id:
   * Sonarr 4.0.20 lists the series folder instead whenever a `seriesId` rides along (see schemas/manual-import.ts).
   */
  getManualImport(downloadId: string): Promise<SonarrManualImportCandidate[]> {
    return this.http.requestJson('GET', 'manualimport', z.array(sonarrManualImportCandidateSchema), {
      query: { downloadId, filterExistingFiles: true },
    });
  }

  /**
   * ADR-109 C-02 / DESIGN-055 D-04 rule 7 (PLAN-077 P4) — `GET /manualimport?seriesId=&seasonNumber=&filterExistingFiles=
   * false`: the *arr's manual-import view of one season's LIBRARY files (each with its `episodeFileId`, quality,
   * languages and release group), what the Episode Re-map sends back with new `episodeIds`. Sonarr 4.0.20.3012's
   * `ManualImportController.GetMediaFiles` takes the series branch whenever `seriesId` is present
   * (`GetMediaFiles(seriesId, seasonNumber)`), which lists the series folder's files, never a download.
   */
  listSeasonImportCandidates(seriesId: number, seasonNumber: number): Promise<SonarrManualImportCandidate[]> {
    return this.http.requestJson('GET', 'manualimport', z.array(sonarrManualImportCandidateSchema), {
      query: { seriesId, seasonNumber, filterExistingFiles: false },
    });
  }

  /** DESIGN-055 D-16 — `GET /system/task`: when Sonarr starts its own scheduled commands next, and what its own clock says (null: it did not tell). */
  async listTasks(): Promise<{ tasks: SonarrTask[]; now: Date | null }> {
    let said: string | null = null;
    const tasks = await this.http.requestJson('GET', 'system/task', z.array(sonarrTaskSchema), { onHeaders: (h) => (said = h.get('date')) });
    const now = new Date(said ?? NaN);
    return { tasks, now: Number.isNaN(now.getTime()) ? null : now };
  }

  /**
   * DESIGN-055 D-16 — `GET /parse?title=&path=`: the episodes Sonarr reads in this file's name, as its scan of the library does. Without a
   * title it answers nothing, whatever the path; with both it reads the path.
   */
  parsePath(path: string): Promise<SonarrParsedPath> {
    return this.http.requestJson('GET', 'parse', sonarrParsedPathSchema, { query: { title: path.split(/[/\\]/).at(-1)!, path } });
  }

  /**
   * DESIGN-055 D-04 rule 8 (PLAN-077 P4) — `GET /rename?seriesId=&seasonNumber=`: the files of a season whose name on
   * disk differs from what the naming format would give them (Sonarr's own "Preview Rename"). After a re-map and its
   * RenameFiles, a moved file still listed here was not renamed (its new name was taken; Sonarr skips, never
   * overwrites).
   */
  listRenamePreview(seriesId: number, seasonNumber: number): Promise<SonarrRenamePreview[]> {
    return this.http.requestJson('GET', 'rename', z.array(sonarrRenamePreviewSchema), {
      query: { seriesId, seasonNumber },
    });
  }

  // ---------- ADR-093 / DESIGN-052 D-11 / D-14 / D-23 (PLAN-072) — the Release Block's identity reads ----------

  /** `GET /episodefile?seriesId=` with the identity fields (release name, group, quality, size) — D-11. */
  listEpisodeFileReleases(seriesId: number): Promise<SonarrEpisodeFileRelease[]> {
    return this.http.requestJson('GET', 'episodefile', z.array(sonarrEpisodeFileReleaseSchema), {
      query: { seriesId },
    });
  }

  /**
   * ADR-109 / DESIGN-055 D-09 (PLAN-077 P1) — `GET /release?episodeId=`: a live interactive search for one episode,
   * every release the indexers return with the *arr's decision, in its decision order. Searches every indexer.
   */
  listEpisodeReleases(episodeId: number): Promise<ArrRelease[]> {
    return this.releaseHttp.requestJson('GET', 'release', z.array(arrReleaseSchema), {
      query: { episodeId },
    });
  }

  /**
   * ADR-109 / DESIGN-055 D-09 — `GET /release?seriesId=&seasonNumber=`: a live interactive search for one season
   * (season packs and single episodes, grouped by episode). Searches every indexer.
   */
  listSeasonReleases(seriesId: number, seasonNumber: number): Promise<ArrRelease[]> {
    return this.releaseHttp.requestJson('GET', 'release', z.array(arrReleaseSchema), {
      query: { seriesId, seasonNumber },
    });
  }

  /** DESIGN-055 D-16 — `GET /config/mediamanagement`: the settings a Checked Swap depends on. */
  getMediaManagement(): Promise<SonarrMediaManagement> {
    return this.http.requestJson('GET', 'config/mediamanagement', sonarrMediaManagementSchema);
  }

  /** DESIGN-055 D-16 decision 14 — `GET /qualityprofile/{id}`: the best entry of a show's profile, which the Keep Mark uses. */
  getQualityLadder(qualityProfileId: number): Promise<SonarrQualityLadder> {
    return this.http.requestJson('GET', `qualityprofile/${qualityProfileId}`, sonarrQualityLadderSchema);
  }

  /** DESIGN-055 D-16 decision 14 — `GET /episodefile/{id}`, or null when Sonarr has no such file. */
  findEpisodeFile(id: number): Promise<SonarrEpisodeFileRecord | null> {
    return orNullOn404(() => this.http.requestJson('GET', `episodefile/${id}`, sonarrEpisodeFileRecordSchema));
  }

  /** DESIGN-055 D-16 — `GET /notification`: which connections take which events (never their settings). */
  listConnections(): Promise<SonarrConnection[]> {
    return this.http.requestJson('GET', 'notification', z.array(sonarrConnectionSchema));
  }

  /** `GET /history/series?seriesId=` — every history record of one series (the grab ⇄ import join filters). */
  getSeriesReleaseHistory(seriesId: number, signal?: AbortSignal): Promise<ArrReleaseHistoryRecord[]> {
    return this.http.requestJson('GET', 'history/series', z.array(arrReleaseHistoryRecordSchema), {
      query: { seriesId },
      signal,
    });
  }

  /** `GET /series/{id}`, or null when Sonarr answers 404 (the series is gone — D-14 step 7's settle). */
  findSeries(id: number): Promise<SonarrSeries | null> {
    return orNullOn404(() => this.getSeriesById(id));
  }

  /** `GET /importlistexclusion/paged?pageSize=1` — the import-list exclusion count (D-23 visibility). */
  async countImportListExclusions(): Promise<number> {
    const page = await this.http.requestJson(
      'GET',
      'importlistexclusion/paged',
      arrPagedCountSchema,
      {
        query: { page: 1, pageSize: 1 },
      },
    );
    return page.totalRecords;
  }

  /** ADR-097 / DESIGN-052 D-27 — `GET /importlistexclusion/paged`, every page: the series import-list exclusions. */
  listImportListExclusions(): Promise<ArrImportListExclusion[]> {
    return readAllImportListExclusions(this.http, 'importlistexclusion/paged', sonarrImportListExclusionSchema);
  }
}

/** Radarr v3 read client (D-01: live 6.0.x, `/api/v3`). */
export class RadarrClient extends ArrReadClientBase {
  constructor(options: ArrClientOptions) {
    super(options, '/api/v3');
  }

  listMovies(): Promise<RadarrMovie[]> {
    return this.http.requestJson('GET', 'movie', z.array(radarrMovieSchema));
  }

  /**
   * DESIGN-035 D-16 — `GET /api/v3/collection` → every TMDb Collection Radarr tracks, with its full
   * member set (`movies[]`). The collections-sync title-matches each to a mirrored plex_collections
   * row and splits its members into held/wanted against the app's media_items ledger (the
   * *arr-native full-membership source for the movie Wanted tiles).
   */
  listCollections(): Promise<RadarrCollection[]> {
    return this.http.requestJson('GET', 'collection', z.array(radarrCollectionSchema));
  }

  getMovieById(id: number): Promise<RadarrMovie> {
    return this.http.requestJson('GET', `movie/${id}`, radarrMovieSchema);
  }

  /** `GET /movie/lookup?term=tmdb:{id}` — tombstoned-movie metadata, no add (DESIGN-008 D-05). */
  lookupMovie(term: string): Promise<RadarrLookup[]> {
    return this.http.requestJson('GET', 'movie/lookup', z.array(radarrLookupSchema), {
      query: { term },
    });
  }

  getHistory(params: HistoryPageParams = {}): Promise<ArrPage<RadarrHistoryRecord>> {
    return this.http.requestJson('GET', 'history', pagedSchema(radarrHistoryRecordSchema), {
      query: this.historyQuery(params),
    });
  }

  getHistorySince(date: string | Date, eventType?: string): Promise<RadarrHistoryRecord[]> {
    return this.http.requestJson('GET', 'history/since', z.array(radarrHistoryRecordSchema), {
      query: { date: toIso(date), eventType },
    });
  }

  /**
   * `GET /history/movie?movieId=&eventType=grabbed` — latest grab for a fix target
   * (D-03/D-15). Radarr's per-movie history endpoint returns a plain array.
   */
  getMovieGrabHistory(movieId: number): Promise<RadarrHistoryRecord[]> {
    return this.http.requestJson('GET', 'history/movie', z.array(radarrHistoryRecordSchema), {
      query: { movieId, eventType: 'grabbed' },
    });
  }

  /** Movie-level wanted feed (paged). */
  getWantedMissing(params: WantedMissingParams = {}): Promise<ArrPage<RadarrMovie>> {
    return this.http.requestJson('GET', 'wanted/missing', pagedSchema(radarrMovieSchema), {
      query: { page: params.page ?? 1, pageSize: params.pageSize ?? 50 },
    });
  }

  /**
   * `GET /queue?movieIds=` — the LIVE download queue for one movie, read-only (PLAN-015 /
   * D-20). Filtered server-side by `movieIds` (verified live 2026-07-07); the movie IS the fix
   * target (radarr has no children). Returns just the records. One page — the whole queue is
   * `getQueueAll`.
   */
  async getQueue(movieId: number): Promise<RadarrQueueRecord[]> {
    const page = await this.http.requestJson('GET', 'queue', pagedSchema(radarrQueueRecordSchema), {
      query: { page: 1, pageSize: QUEUE_PAGE_SIZE, movieIds: movieId },
    });
    return page.records;
  }

  /** The queue of several movies in one read (OP1571): `movieIds` is a list there (Radarr 6.4.4.10685). */
  getQueueOf(movieIds: readonly number[]): Promise<RadarrQueueRecord[]> {
    return this.getQueueOfParents(radarrQueueRecordSchema, 'movieIds', movieIds);
  }

  /** DESIGN-046 D-02 (PLAN-065) — the WHOLE Radarr queue, paged (the janitor reads every errored grab). */
  getQueueAll(): Promise<RadarrQueueRecord[]> {
    return this.getQueueAllRecords(radarrQueueRecordSchema);
  }

  /**
   * ADR-109 C-05 / DESIGN-055 D-07 (PLAN-077 P2) — `GET /manualimport?downloadId=`: Radarr's manual-import view of one
   * finished download. Only the download id is sent, the queue's own "Manual Import" request.
   */
  getManualImport(downloadId: string): Promise<RadarrManualImportCandidate[]> {
    return this.http.requestJson('GET', 'manualimport', z.array(radarrManualImportCandidateSchema), {
      query: { downloadId, filterExistingFiles: true },
    });
  }

  // ---------- ADR-093 / DESIGN-052 D-11 / D-14 / D-23 (PLAN-072) — the Release Block's identity reads ----------

  /** `GET /moviefile?movieId=` — the movie's file(s) with the identity fields (D-11). */
  listMovieFiles(movieId: number): Promise<RadarrMovieFile[]> {
    return this.http.requestJson('GET', 'moviefile', z.array(radarrMovieFileSchema), {
      query: { movieId },
    });
  }

  /**
   * ADR-109 / DESIGN-055 D-09 (PLAN-077 P1) — `GET /release?movieId=`: a live interactive search for one movie, every
   * release the indexers return with Radarr's decision, in its decision order. Searches every indexer.
   */
  listMovieReleases(movieId: number): Promise<ArrRelease[]> {
    return this.releaseHttp.requestJson('GET', 'release', z.array(arrReleaseSchema), {
      query: { movieId },
    });
  }

  /** `GET /history/movie?movieId=` — every history record of one movie (the grab ⇄ import join filters). */
  getMovieReleaseHistory(movieId: number): Promise<ArrReleaseHistoryRecord[]> {
    return this.http.requestJson('GET', 'history/movie', z.array(arrReleaseHistoryRecordSchema), {
      query: { movieId },
    });
  }

  /** `GET /movie/{id}`, or null when Radarr answers 404 (the movie is gone — D-14 step 7's settle). */
  findMovie(id: number): Promise<RadarrMovie | null> {
    return orNullOn404(() => this.getMovieById(id));
  }

  /** `GET /exclusions/paged?pageSize=1` — the import-list exclusion count (D-23 visibility). */
  async countImportListExclusions(): Promise<number> {
    const page = await this.http.requestJson('GET', 'exclusions/paged', arrPagedCountSchema, {
      query: { page: 1, pageSize: 1 },
    });
    return page.totalRecords;
  }

  /** ADR-097 / DESIGN-052 D-27 — `GET /exclusions/paged`, every page: the movie import-list exclusions. */
  listImportListExclusions(): Promise<ArrImportListExclusion[]> {
    return readAllImportListExclusions(this.http, 'exclusions/paged', radarrImportListExclusionSchema);
  }
}

/** Lidarr v1 read client (D-01: live 3.1.x, `/api/v1`). */
export class LidarrClient extends ArrReadClientBase {
  constructor(options: ArrClientOptions) {
    super(options, '/api/v1');
  }

  listArtists(): Promise<LidarrArtist[]> {
    return this.http.requestJson('GET', 'artist', z.array(lidarrArtistSchema));
  }

  getArtistById(id: number): Promise<LidarrArtist> {
    return this.http.requestJson('GET', `artist/${id}`, lidarrArtistSchema);
  }

  /** `GET /artist/lookup?term=lidarr:{mbid}` — tombstoned-artist metadata, no add (DESIGN-008 D-05). */
  lookupArtist(term: string): Promise<LidarrLookup[]> {
    return this.http.requestJson('GET', 'artist/lookup', z.array(lidarrLookupSchema), {
      query: { term },
    });
  }

  getHistory(params: HistoryPageParams = {}): Promise<ArrPage<LidarrHistoryRecord>> {
    return this.http.requestJson('GET', 'history', pagedSchema(lidarrHistoryRecordSchema), {
      query: this.historyQuery(params),
    });
  }

  getHistorySince(date: string | Date, eventType?: string): Promise<LidarrHistoryRecord[]> {
    return this.http.requestJson('GET', 'history/since', z.array(lidarrHistoryRecordSchema), {
      query: { date: toIso(date), eventType },
    });
  }

  /** `GET /album?artistId=` — fix-target picker, resolved LIVE, never synced (D-06). */
  listAlbums(artistId: number): Promise<LidarrAlbum[]> {
    return this.http.requestJson('GET', 'album', z.array(lidarrAlbumSchema), {
      query: { artistId },
    });
  }

  /**
   * `GET /history?albumId=&eventType=1` — latest grab for a fix target (D-03/D-15).
   * The paged `/history` endpoint binds `eventType` to the INTEGER enum; the string
   * `grabbed` yields HTTP 400.
   */
  getAlbumGrabHistory(albumId: number): Promise<ArrPage<LidarrHistoryRecord>> {
    return this.http.requestJson('GET', 'history', pagedSchema(lidarrHistoryRecordSchema), {
      query: {
        ...this.historyQuery({ pageSize: 20 }),
        albumId,
        eventType: LIDARR_GRABBED_EVENT_TYPE,
      },
    });
  }

  /**
   * ADR-094 / DESIGN-046 D-14 — `GET /history?downloadId=&eventType=1` — the grab(s) of one download, newest first.
   * The janitor reads the grab's `sourceTitle`: the release title exactly as the indexer posted it, which is what a
   * release-profile term is tested against. Read-only; `data` URL keys are never read (only `sourceTitle`).
   */
  getDownloadGrabs(downloadId: string): Promise<ArrPage<LidarrHistoryRecord>> {
    return this.http.requestJson('GET', 'history', pagedSchema(lidarrHistoryRecordSchema), {
      query: {
        ...this.historyQuery({ pageSize: 10 }),
        downloadId,
        eventType: LIDARR_GRABBED_EVENT_TYPE,
      },
    });
  }

  /**
   * ADR-061 / DESIGN-032 D-02 (PLAN-038) — `GET /track?albumId=` — the compose drill's music
   * LEAF list (track-level ticketing, owner ruling Q-02). Read-only, resolved live like
   * listAlbums; never synced.
   */
  listTracks(albumId: number): Promise<LidarrTrack[]> {
    return this.http.requestJson('GET', 'track', z.array(lidarrTrackSchema), {
      query: { albumId },
    });
  }

  /** `GET /trackfile?albumId=` — the Fix fallback's delete targets (D-03). */
  listTrackFiles(albumId: number): Promise<LidarrTrackFile[]> {
    return this.http.requestJson('GET', 'trackfile', z.array(lidarrTrackFileSchema), {
      query: { albumId },
    });
  }

  /** `GET /metadataprofile` — Restore maps Lidarr metadata profiles BY NAME (D-16). */
  listMetadataProfiles(): Promise<LidarrMetadataProfile[]> {
    return this.http.requestJson('GET', 'metadataprofile', z.array(lidarrMetadataProfileSchema));
  }

  /** Album-level wanted feed (paged). */
  getWantedMissing(params: WantedMissingParams = {}): Promise<ArrPage<LidarrAlbum>> {
    return this.http.requestJson('GET', 'wanted/missing', pagedSchema(lidarrAlbumSchema), {
      query: { page: params.page ?? 1, pageSize: params.pageSize ?? 50 },
    });
  }

  /**
   * `GET /queue?artistIds=` — the LIVE download queue for one artist, read-only (PLAN-015 /
   * D-20; Lidarr's queue lives under `/api/v1`). Filtered server-side by `artistIds` (verified
   * live 2026-07-07); the caller maps each record back to its album target via `albumId`.
   * Returns just the records. One page — the whole queue is `getQueueAll`.
   */
  async getQueue(artistId: number): Promise<LidarrQueueRecord[]> {
    const page = await this.http.requestJson('GET', 'queue', pagedSchema(lidarrQueueRecordSchema), {
      query: { page: 1, pageSize: QUEUE_PAGE_SIZE, artistIds: artistId },
    });
    return page.records;
  }

  /** DESIGN-046 D-02 (PLAN-065) — the WHOLE Lidarr queue, paged (the janitor reads every errored grab). */
  getQueueAll(): Promise<LidarrQueueRecord[]> {
    return this.getQueueAllRecords(lidarrQueueRecordSchema);
  }
}

export interface SeerrRequestParams {
  take?: number;
  skip?: number;
  sort?: string;
}

/** Jellyseerr 3.3 v1 read client — request attribution + identity probe (D-03). */
export class SeerrClient {
  private readonly http: ArrHttp;

  constructor(options: ArrClientOptions) {
    this.http = new ArrHttp({ ...options, apiBasePath: '/api/v1' });
  }

  getStatus(): Promise<SeerrStatus> {
    return this.http.requestJson('GET', 'status', seerrStatusSchema);
  }

  getMainSettings(): Promise<SeerrMainSettings> {
    return this.http.requestJson('GET', 'settings/main', seerrMainSettingsSchema);
  }

  /** DESIGN-055 P7 decision 11: only the title and Seerr media identity needed to guard a staff smoke fixture. */
  getMovieIssueTarget(
    tmdbId: number,
  ): Promise<{ title: string; mediaInfo?: { id: number; tmdbId: number } | null }> {
    return this.http.requestJson(
      'GET',
      `movie/${encodeURIComponent(String(tmdbId))}`,
      z.object({
        title: z.string(),
        mediaInfo: z.object({ id: z.number().int(), tmdbId: z.number().int() }).nullish(),
      }),
    );
  }

  getRequests(params: SeerrRequestParams = {}): Promise<SeerrRequestPage> {
    return this.http.requestJson('GET', 'request', seerrRequestPageSchema, {
      query: {
        take: params.take ?? 100,
        skip: params.skip ?? 0,
        sort: params.sort ?? 'added',
      },
    });
  }

  /**
   * ADR-093 / DESIGN-052 D-02 — every Seerr user (id, plex.tv account id, user type), paged `take=100` to completion
   * under a 50-page cap (a longer list throws rather than answer a partial roster).
   */
  async listUsers(): Promise<SeerrUserSummary[]> {
    const out: SeerrUserSummary[] = [];
    for (let page = 0; page < 50; page += 1) {
      const body = await this.http.requestJson('GET', 'user', seerrUserPageSchema, {
        query: { take: 100, skip: page * 100 },
      });
      out.push(...body.results);
      if (body.results.length === 0 || out.length >= body.pageInfo.results) return out;
    }
    throw new Error('seerr: the user list did not end within 50 pages');
  }

  /**
   * ADR-111 C-03 / DESIGN-055 D-10 (PLAN-077 P7) — one Seerr user (`GET /api/v1/user/{id}`): its id, permission bits, type
   * and shown name only. Null when Seerr has no such user (404). The bridge reads its user here before any write.
   */
  async getUser(userId: number): Promise<SeerrUserDetail | null> {
    try {
      return await this.http.requestJson('GET', `user/${encodeURIComponent(String(userId))}`, seerrUserDetailSchema);
    } catch (error) {
      if (error instanceof ArrHttpError && error.status === 404) return null;
      throw error;
    }
  }

  /** `GET /api/v1/user/{id}/watchlist?page=` — ONE raw page (classify with `readUserWatchlist`). */
  getUserWatchlistPage(userId: number, page: number): Promise<SeerrWatchlistPage> {
    return this.http.requestJson(
      'GET',
      `user/${encodeURIComponent(String(userId))}/watchlist`,
      seerrWatchlistPageSchema,
      { query: { page } },
    );
  }

  /** A user's whole watchlist, classified by content (DESIGN-052 D-02 — see seerr-watchlist.ts). Never throws. */
  readUserWatchlist(
    userId: number,
    options: ReadSeerrWatchlistOptions = {},
  ): Promise<SeerrWatchlistAnswer> {
    return readSeerrUserWatchlist((page) => this.getUserWatchlistPage(userId, page), options);
  }

  /**
   * ADR-093 C-11 / DESIGN-052 D-17 — a user's two watchlist sync flags (`GET /api/v1/user/{id}/settings/main`; a
   * missing flag reads false). Only the flags cross this boundary: the body also carries the user's name and email.
   */
  getUserWatchlistSync(userId: number): Promise<SeerrUserWatchlistSync> {
    return this.http.requestJson(
      'GET',
      `user/${encodeURIComponent(String(userId))}/settings/main`,
      seerrUserWatchlistSyncSchema,
    );
  }

  /** DESIGN-052 D-17 — Seerr's Sonarr servers (`GET /api/v1/settings/sonarr`): ids, names, `tags`, `animeTags` only. */
  listSonarrServers(): Promise<SeerrSonarrServerSummary[]> {
    return this.http.requestJson('GET', 'settings/sonarr', z.array(seerrSonarrServerSummarySchema));
  }

  /**
   * ADR-111 C-01 / DESIGN-055 D-10 (PLAN-077 P3) — ONE page of Seerr issues (`GET /api/v1/issue`), every status by
   * default, newest first. `listAllIssues` pages to the end.
   */
  getIssuePage(params: SeerrIssuePageParams = {}): Promise<SeerrIssuePage> {
    return this.http.requestJson('GET', 'issue', seerrIssuePageSchema, {
      query: {
        take: params.take ?? SEERR_ISSUE_PAGE_SIZE,
        skip: params.skip ?? 0,
        filter: params.filter ?? 'all',
        sort: params.sort ?? 'added',
      },
    });
  }

  /**
   * DESIGN-055 D-10 — every Seerr issue (all statuses), newest first, paged `take=100` to completion under a 50-page
   * cap: a longer list throws rather than answer a partial mirror (the sync marks issues missing from a COMPLETE read).
   */
  async listAllIssues(): Promise<SeerrIssue[]> {
    const out: SeerrIssue[] = [];
    const seen = new Set<number>();
    for (let page = 0; page < SEERR_ISSUE_MAX_PAGES; page += 1) {
      const body = await this.getIssuePage({ take: SEERR_ISSUE_PAGE_SIZE, skip: page * SEERR_ISSUE_PAGE_SIZE });
      for (const issue of body.results) {
        // An issue filed while paging shifts the pages by one; never count it twice.
        if (seen.has(issue.id)) continue;
        seen.add(issue.id);
        out.push(issue);
      }
      if (body.results.length < SEERR_ISSUE_PAGE_SIZE || out.length >= body.pageInfo.results) return out;
    }
    throw new Error(`seerr: the issue list did not end within ${SEERR_ISSUE_MAX_PAGES} pages`);
  }

  /**
   * DESIGN-055 D-10 — one issue (`GET /api/v1/issue/{id}`), with its comments and their authors; null when Seerr has
   * no such issue (404: never filed, or deleted). The webhook and the `/r/seerr/<id>` link read through here.
   */
  async getIssue(issueId: number): Promise<SeerrIssue | null> {
    try {
      return await this.http.requestJson('GET', `issue/${encodeURIComponent(String(issueId))}`, seerrIssueSchema);
    } catch (error) {
      if (error instanceof ArrHttpError && error.status === 404) return null;
      throw error;
    }
  }
}

/** DESIGN-055 D-10 — the issue list's page size and page cap. */
export const SEERR_ISSUE_PAGE_SIZE = 100;
export const SEERR_ISSUE_MAX_PAGES = 50;

export interface SeerrIssuePageParams {
  take?: number;
  skip?: number;
  filter?: 'all' | 'open' | 'resolved';
  sort?: 'added' | 'modified';
}

/**
 * ADR-016 / DESIGN-005 D-19 — Bazarr read client (subtitle-state pre-read for the
 * missing_subtitles Fix). Base path `/api` (no v3), auth header `X-API-KEY` (exact casing,
 * unlike the *arr `X-Api-Key`). GET list filters use bracket-array params (`radarrid[]=`,
 * `episodeid[]=`) and the response is Bazarr's `{data: [...]}` envelope. Verified live
 * against Bazarr 1.5.6 (2026-07-06). BC-03 ACL: only the consumed subset (schemas/bazarr.ts)
 * enters the app.
 */
export class BazarrClient {
  private readonly http: ArrHttp;

  constructor(options: ArrClientOptions) {
    this.http = new ArrHttp({ ...options, apiBasePath: '/api', apiKeyHeader: 'X-API-KEY' });
  }

  /** `GET /api/movies?radarrid[]=` — the movie's subtitle state; null when Bazarr knows no such movie. */
  async getMovieSubtitleState(radarrMovieId: number): Promise<BazarrMovieSubtitle | null> {
    const { data } = await this.http.requestJson(
      'GET',
      'movies',
      bazarrEnvelopeSchema(bazarrMovieSubtitleSchema),
      { query: { 'radarrid[]': radarrMovieId } },
    );
    return data.find((m) => m.radarrId === radarrMovieId) ?? data[0] ?? null;
  }

  /** `GET /api/episodes?episodeid[]=` — the episode's subtitle state; null when Bazarr knows no such episode. */
  async getEpisodeSubtitleState(sonarrEpisodeId: number): Promise<BazarrEpisodeSubtitle | null> {
    const { data } = await this.http.requestJson(
      'GET',
      'episodes',
      bazarrEnvelopeSchema(bazarrEpisodeSubtitleSchema),
      { query: { 'episodeid[]': sonarrEpisodeId } },
    );
    return data.find((e) => e.sonarrEpisodeId === sonarrEpisodeId) ?? data[0] ?? null;
  }
}

export interface ArrReadClients {
  sonarr: SonarrClient;
  radarr: RadarrClient;
  lidarr: LidarrClient;
  seerr: SeerrClient;
}

/**
 * D-18 env factory: build all four read clients from `SONARR_URL`/`SONARR_API_KEY`
 * (+ RADARR_/LIDARR_/SEERR_). URLs default to the in-cluster service DNS
 * (ARR_CLUSTER_URL_DEFAULTS); missing keys throw ArrConfigError.
 */
export function arrReadClientsFromEnv(
  env: Record<string, string | undefined> = process.env,
): ArrReadClients {
  const config: ArrEnvConfig = assertArrEnv(env);
  return {
    sonarr: new SonarrClient(config.sonarr),
    radarr: new RadarrClient(config.radarr),
    lidarr: new LidarrClient(config.lidarr),
    seerr: new SeerrClient(config.seerr),
  };
}

export { ARR_CLUSTER_URL_DEFAULTS, assertArrEnv };
export type { ArrEnvConfig };

// ADR-018 / DESIGN-008 — metadata-harvest read clients (consumed by the sync harvest).
export { TautulliClient } from './tautulli';
export type { TautulliClientOptions, TautulliHistoryParams } from './tautulli';
export { TmdbClient } from './tmdb';
export type { TmdbClientOptions } from './tmdb';
export { TvdbClient } from './tvdb';
export type { TvdbClientOptions } from './tvdb';
export { MaintainerrClient } from './maintainerr';
export type { MaintainerrClientOptions } from './maintainerr';
// ADR-079 / DESIGN-004 D-25 (PLAN-064) — the front-page uptime badge's keyless Gatus read
// client (current status + windowed uptime ratios for one endpoint key; no write surface).
export { GatusClient } from './gatus';
export type { GatusClientOptions, GatusUptimeWindow } from './gatus';

// ADR-093 / DESIGN-052 D-02 (PLAN-072) — the Seerr watchlist content rules.
export * from './seerr-watchlist';
