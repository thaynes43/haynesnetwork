// ADR-093 / DESIGN-052 D-11 / D-13 / D-17 / D-23 (PLAN-072) — the field subsets the Release Block, the Deleted-Release
// Record and the Seerr enrollment read and write (strip mode; nothing past these shapes enters the app).
//
// Verified against the deployed upstream sources (Radarr 6.4.4, Sonarr 4.0.20, Seerr 3.4.1):
// - `GET/POST/PUT /api/v3/releaseprofile` (ReleaseProfileController + ReleaseProfileResource, identical on both *arrs):
//   `{id, name, enabled, required, ignored, indexerId, tags}`; `required` / `ignored` are string arrays on the way
//   out (the POST/PUT also accept one comma-separated string, which this app never sends).
// - `GET /api/v3/moviefile?movieId=` (MovieFileResource) and `GET /api/v3/episodefile?seriesId=`
//   (EpisodeFileResource): `relativePath`, `sceneName`, `originalFilePath`, `releaseGroup`, `quality.quality`
//   (`name`, `resolution`, `source`, `modifier`), `size`.
// - History records carry `data` as a camel-cased string dictionary: an import's `fileId` / `importedPath`, a grab's
//   `indexer` / `releaseGroup`. A grab's `data` ALSO carries `downloadUrl` / `nzbInfoUrl` (indexer API keys): only the
//   named keys are ever read, and no URL is stored or logged (D-05).
// - ADR-097 / DESIGN-052 D-27: Radarr `GET/POST /api/v3/exclusions` (`{id, tmdbId, movieTitle, movieYear}`; the POST
//   validator refuses a tmdb id that is already excluded) and Sonarr `GET/POST /api/v3/importlistexclusion`
//   (`{id, tvdbId, title}`; the same refusal), each with a `/paged` list.
// - Seerr `GET /api/v1/user/{id}/settings/main` (UserSettingsGeneralResponse) — read here for the two watchlist sync
//   flags only; the write client echoes the whole body (D-17).
import { z } from 'zod';

/** A Radarr/Sonarr release profile (`/api/v3/releaseprofile`). */
export const arrReleaseProfileSchema = z.object({
  id: z.number().int(),
  name: z.string().nullish(),
  enabled: z.boolean().nullish(),
  required: z
    .union([z.array(z.string()), z.string()])
    .nullish()
    .transform(splitTerms),
  ignored: z
    .union([z.array(z.string()), z.string()])
    .nullish()
    .transform(splitTerms),
  indexerId: z.number().int().nullish(),
  tags: z.array(z.number().int()).nullish(),
});
export type ArrReleaseProfile = z.infer<typeof arrReleaseProfileSchema>;

/** The body this app POSTs / PUTs (`id` only on a PUT). Terms always travel as an array (never a joined string). */
export interface ArrReleaseProfileInput {
  id?: number;
  name: string;
  enabled: boolean;
  required: string[];
  ignored: string[];
  indexerId: number;
  tags: number[];
}

/**
 * ADR-094 / DESIGN-046 D-14 — a Lidarr release profile (`/api/v1/releaseprofile`, Lidarr 3.1.6 ReleaseProfileResource):
 * `{id, enabled, required, ignored, indexerId, tags}`. Unlike Radarr and Sonarr it has NO `name`, so the janitor finds
 * its own profile by its sentinel term, not by name. Terms may come back as one comma-separated string, as on the others.
 */
export const lidarrReleaseProfileSchema = z.object({
  id: z.number().int(),
  enabled: z.boolean().nullish(),
  required: z
    .union([z.array(z.string()), z.string()])
    .nullish()
    .transform(splitTerms),
  ignored: z
    .union([z.array(z.string()), z.string()])
    .nullish()
    .transform(splitTerms),
  indexerId: z.number().int().nullish(),
  tags: z.array(z.number().int()).nullish(),
});
export type LidarrReleaseProfile = z.infer<typeof lidarrReleaseProfileSchema>;

/** The body the janitor POSTs / PUTs to Lidarr (`id` only on a PUT; no `name`, which Lidarr does not have). */
export interface LidarrReleaseProfileInput {
  id?: number;
  enabled: boolean;
  required: string[];
  ignored: string[];
  indexerId: number;
  tags: number[];
}

function splitTerms(value: string[] | string | null | undefined): string[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value;
  return value
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

/** A file resource's full quality (`quality.quality`): the name (`Remux-2160p`), resolution, source and modifier. */
export const arrReleaseQualitySchema = z
  .object({
    quality: z
      .object({
        id: z.number().int().nullish(),
        name: z.string().nullish(),
        resolution: z.number().int().nullish(),
        source: z.string().nullish(),
        modifier: z.string().nullish(),
      })
      .nullish(),
    /** DESIGN-055 D-09 — the release's revision (`version` 2+ is a PROPER or REPACK). */
    revision: z.object({ version: z.number().int().nullish(), real: z.number().int().nullish() }).nullish(),
  })
  .nullish();
export type ArrReleaseQuality = z.infer<typeof arrReleaseQualitySchema>;

/**
 * ADR-109 / DESIGN-055 D-08, D-09 (PLAN-077 P1) — a file's media info, as the language check reads it: the audio and
 * subtitle languages Sonarr and Radarr read from the file itself, each one `/`-separated string of ISO 639-2 codes
 * (`"por/eng"`, verified live 2026-10-12 on Regular Show: The Lost Tapes S01E12).
 */
export const arrFileMediaInfoSchema = z
  .object({
    audioLanguages: z.string().nullish(),
    subtitles: z.string().nullish(),
    /**
     * DESIGN-055 D-16 — the file's own length, whole seconds (`"21:12"`, `"1:02:03"`: Sonarr 4.0.20.3012's
     * `MediaInfoResource.FormatRuntime` drops the fraction), its audio track count and its picture size (`"0x0"`: none).
     * Other jobs read this shape too, so a value of another kind reads as absent and never fails the file.
     */
    runTime: z.string().nullish().catch(undefined),
    audioStreamCount: z.number().int().nullish().catch(undefined),
    resolution: z.string().nullish().catch(undefined),
    /** DESIGN-055 D-16: Sonarr's word for the picture's range: `''` (SDR), `HDR10`, `DV HDR10`, and `DV` alone when nothing but Dolby Vision is in it. */
    videoDynamicRangeType: z.string().nullish().catch(undefined),
  })
  .nullish();
export type ArrFileMediaInfo = z.infer<typeof arrFileMediaInfoSchema>;

/**
 * The identity fields of a Radarr movie file or a Sonarr episode file (D-11), plus what the Replacement Preview and the
 * language check read (DESIGN-055 D-08, D-09): the custom-format score the *arr gives the file, its edition (Radarr),
 * and its media info.
 */
const releaseFileShape = {
  id: z.number().int(),
  relativePath: z.string().nullish(),
  sceneName: z.string().nullish(),
  originalFilePath: z.string().nullish(),
  releaseGroup: z.string().nullish(),
  quality: arrReleaseQualitySchema,
  size: z.number().nullish(),
  customFormatScore: z.number().nullish(),
  edition: z.string().nullish(),
  mediaInfo: arrFileMediaInfoSchema,
  /** DESIGN-055 D-05 (PLAN-077 P4) — when the *arr added the file (ISO), the Title Check backfill's import time. */
  dateAdded: z.string().nullish(),
};

/** `GET /api/v3/moviefile?movieId=` element. */
export const radarrMovieFileSchema = z.object({
  ...releaseFileShape,
  movieId: z.number().int().nullish(),
});
export type RadarrMovieFile = z.infer<typeof radarrMovieFileSchema>;

/** `GET /api/v3/episodefile?seriesId=` element, with the identity fields (the metadata subset lives in sonarr.ts). */
export const sonarrEpisodeFileReleaseSchema = z.object({
  ...releaseFileShape,
  seriesId: z.number().int().nullish(),
  seasonNumber: z.number().int().nullish(),
});
export type SonarrEpisodeFileRelease = z.infer<typeof sonarrEpisodeFileReleaseSchema>;

/**
 * One history record, as the identity join reads it (`GET /history/movie?movieId=`, `GET /history/series?seriesId=`):
 * the event type, the release name (`sourceTitle`), the `downloadId` that links an import to its grab, and ONLY the
 * named `data` keys (never `downloadUrl` / `nzbInfoUrl`, which carry indexer keys).
 */
export const arrReleaseHistoryRecordSchema = z
  .object({
    id: z.number().int(),
    eventType: z.string(),
    date: z.string().nullish(),
    sourceTitle: z.string().nullish(),
    downloadId: z.string().nullish(),
    episodeId: z.number().int().nullish(),
    quality: z
      .object({
        quality: z
          .object({ name: z.string().nullish(), resolution: z.number().int().nullish() })
          .nullish(),
      })
      .nullish(),
    data: z.record(z.string(), z.unknown()).nullish(),
  })
  .transform((r) => {
    const str = (key: string): string | null => {
      const v = r.data?.[key];
      return typeof v === 'string' && v.trim().length > 0 ? v : null;
    };
    return {
      id: r.id,
      eventType: r.eventType,
      date: r.date ?? null,
      sourceTitle: r.sourceTitle ?? null,
      downloadId: r.downloadId ?? null,
      episodeId: r.episodeId ?? null,
      qualityName: r.quality?.quality?.name ?? null,
      /** An import's file id (`data.fileId`, a numeric string upstream). */
      fileId: (() => {
        const v = str('fileId');
        return v !== null && /^\d+$/.test(v) ? Number(v) : null;
      })(),
      importedPath: str('importedPath'),
      releaseGroup: str('releaseGroup'),
      indexer: str('indexer'),
      /**
       * DESIGN-055 D-09 / DESIGN-005 D-25 — a grab's `data.releaseSource` (`InteractiveSearch`, `Rss`, ...): whether the
       * *arr's own Redownload Failed searches after the grab is marked failed.
       */
      releaseSource: str('releaseSource'),
      /** DESIGN-055 D-16 — the name of the download client a grab went to. Absent when the *arr does not say. */
      ...(str('downloadClientName') !== null ? { downloadClientName: str('downloadClientName')! } : {}),
      /** DESIGN-055 D-16: why a download failed, in the words of its client (`downloadFailed` records). Absent otherwise. */
      ...(str('message') !== null ? { message: str('message')! } : {}),
    };
  });
export type ArrReleaseHistoryRecord = z.infer<typeof arrReleaseHistoryRecordSchema>;

/** A paged list envelope's record count (`/exclusions/paged`, `/importlistexclusion/paged`). */
export const arrPagedCountSchema = z.object({ totalRecords: z.number().int() });

/**
 * ADR-097 / DESIGN-052 D-27 — one import-list exclusion, normalized across the two *arrs: Radarr 6.4.4's
 * `ImportListExclusionResource` (`/api/v3/exclusions`: `{id, tmdbId, movieTitle, movieYear}`) and Sonarr 4.0.20's
 * (`/api/v3/importlistexclusion`: `{id, tvdbId, title}`). An exclusion stops the *arr's own import lists and Kometa from
 * adding the title; a person's request (Seerr, `POST /movie` / `POST /series`) is not checked against it.
 */
export interface ArrImportListExclusion {
  id: number;
  tmdbId: number | null;
  tvdbId: number | null;
  title: string | null;
  year: number | null;
}

/** Radarr's exclusion resource (`GET /exclusions/paged` records, the `POST /exclusions` answer). */
export const radarrImportListExclusionSchema = z
  .object({
    id: z.number().int(),
    tmdbId: z.number().int(),
    movieTitle: z.string().nullish(),
    movieYear: z.number().int().nullish(),
  })
  .transform(
    (e): ArrImportListExclusion => ({
      id: e.id,
      tmdbId: e.tmdbId,
      tvdbId: null,
      title: e.movieTitle ?? null,
      year: e.movieYear ?? null,
    }),
  );

/** Sonarr's exclusion resource (`GET /importlistexclusion/paged` records, the `POST /importlistexclusion` answer). */
export const sonarrImportListExclusionSchema = z
  .object({
    id: z.number().int(),
    tvdbId: z.number().int(),
    title: z.string().nullish(),
  })
  .transform(
    (e): ArrImportListExclusion => ({
      id: e.id,
      tmdbId: null,
      tvdbId: e.tvdbId,
      title: e.title ?? null,
      year: null,
    }),
  );

/** A paged exclusion envelope (`{page, pageSize, totalRecords, records}`), the records parsed by `record`. */
export const arrPagedExclusionsSchema = <T extends z.ZodTypeAny>(record: T) =>
  z.object({ totalRecords: z.number().int(), records: z.array(record) });

/** DESIGN-052 D-17 — a Seerr user's two watchlist sync flags (`GET /api/v1/user/{id}/settings/main`). */
export const seerrUserWatchlistSyncSchema = z
  .object({
    watchlistSyncMovies: z.boolean().nullish(),
    watchlistSyncTv: z.boolean().nullish(),
  })
  .transform((s) => ({ movies: s.watchlistSyncMovies === true, tv: s.watchlistSyncTv === true }));
export type SeerrUserWatchlistSync = z.infer<typeof seerrUserWatchlistSyncSchema>;

/**
 * DESIGN-052 D-17 — one Seerr Sonarr server (`GET /api/v1/settings/sonarr`), as the anime-tags preflight reads it: its
 * id and name and the two tag lists. The whole object (it carries the Sonarr API key) never leaves the write client.
 */
export const seerrSonarrServerSummarySchema = z.object({
  id: z.number().int(),
  name: z.string().nullish(),
  is4k: z.boolean().nullish(),
  isDefault: z.boolean().nullish(),
  tags: z.array(z.number().int()).nullish(),
  animeTags: z.array(z.number().int()).nullish(),
});
export type SeerrSonarrServerSummary = z.infer<typeof seerrSonarrServerSummarySchema>;
