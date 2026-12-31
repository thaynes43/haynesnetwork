# DESIGN-005: *arr media ledger, Fix, and failsafe Restore — Phase 2

- **Status:** Accepted
- **Last updated:** 2026-12-31 (**D-26**, OP1615: the fields of an event, a title and the Activity lists that a member
  gets).
  Before that 2026-12-29 (**D-15**, OP1562: a season Fix and a search of a season, show or collection leave out the
  episodes that an open one-press Fix holds).
  Before that 2026-12-29 (**D-09/D-15**, OP1572: a Fix on one episode leaves its file's download alone while
  another episode's copy in it is still coming, and searches for the missing episodes too when their copy in it is stuck;
  Force Search leaves a download to staff while any open Fix waits for another episode in it, but not for the Fix that
  marked that download failed itself).
  Before that 2026-12-29 (**D-09/D-15**, OP1571: a Fix and a Repair Request take the same title lock, and a season
  Fix does not hold up a repair of an episode it left out; a collection's Search Missing leaves out what has a copy in the
  queue, and the next press goes on with the titles the last one did not get to).
  Before that 2026-12-29 (**D-15/D-17/D-20**, OP1563: Force Search on a season or a show leaves out the episodes
  that have a copy in the queue, searches what an open season Fix is for, and goes on past a failed search; a season Fix
  counts a copy grabbed a moment ago and only missing episodes that have aired).
  Before that 2026-12-29 (**D-09/D-15**, OP1563: two file Fixes that cover the same episode are never open
  together, and a season Fix leaves out an episode whose new copy was already found).
  Before that 2026-12-29 (**D-09/D-15/D-19**, OP1559: an episode's Fix reads the queue first and marks only the
  download its current file came from; a subtitle request and a file repair no longer hold each other up).
  Before that 2026-10-13 (**D-15 pointer**: the language-aware Wrong language, DESIGN-055 D-08, PLAN-077 P6).
  Before that 2026-10-13 (**D-17 pointer**: the Release Pick behind Force Search, DESIGN-055 D-06, PLAN-077 P5).
  Before that 2026-10-13 (**D-15 pointer**: the Episode Re-map behind a TV Fix, DESIGN-055 D-04, PLAN-077 P4).
  Before that 2026-10-12 (**D-15/D-17 pointer**: queue-aware Force Search and the Import Check, DESIGN-055 D-07,
  PLAN-077 P2). Before that 2026-10-03 (**D-25** — a Fix makes exactly one search: when the *arr's own Redownload
  Failed will search after the grab is marked failed, the Fix sends no search command of its own; issue #646,
  the ADR-098 principle). Prior: 2026-10-03 (**D-24** — *arr history that is ingested before its title's
  `media_items` row exists is attached once the row appears, for every *arr and every event type, not
  only Seerr requests). Prior: 2026-07-28 (**D-23** — the flat Fix/Force-Search budget becomes a
  per-role budget, ADR-080 / PLAN-041 Gap B / PRD R-236); 2026-07-11 (**D-22** — TV season posters +
  episode thumbnails from the matched Plex title, ADR-048 / PRD R-158, PLAN-030)

> **Amended 2026-07-05 (Library sub-tabs + My Fixes relocation):** the `/library` page is now a
> **Movies · TV · Music · My Fixes** sub-tab shell (WAI-ARIA tablist; active tab via the `?tab=`
> query param, default **Movies**, no "All" tab). Each media tab scopes `ledger.search` to one fixed
> `arrKind` (movies→radarr, TV→sonarr, music→lidarr); the **My Fixes** tab hosts `fix.myFixes`,
> relocated out of the account menu (DESIGN-004 D-08). The standalone `/my-fixes` route redirects to
> `/library?tab=my-fixes`. See the amendments in **D-15** (Library UI) and **D-17** (surface + the
> query-param-vs-routes decision). No backend/router change — `ledger.search` already scopes by
> `arrKind` and `fix.myFixes` is unchanged.

- **Satisfies:** PRD-001 R-40..R-47 (ledger, history, wanted, Fix), R-50..R-52 (Restore),
  AC-07..AC-09, US-06, US-07; governed by ADR-007 (Fix semantics), ADR-008 (one-way sync,
  two write-backs), ADR-003 (Postgres/Drizzle + transactional audit), ADR-006 (single
  image), ADR-010 (test layers). Bounded context: DDD-002 **BC-03 Media Ledger** (ACL —
  external *arr/Seerr models never leak past `packages/arr` adapters).
- **Companions:** DESIGN-001 (conventions D-01, reserved names D-15, audit rules D-10/D-12),
  DESIGN-003 (procedure ladder, error taxonomy D-13, reserved router names).

## Overview

Phase 2 gives haynesnetwork its media brain: a **ledger** synced one-way from Sonarr,
Radarr, and Lidarr (they stay the source of truth — CLAUDE.md hard rule 4), request
attribution read from Jellyseerr, a user-facing **Fix** flow implementing ADR-007's
mark-failed + search semantics, and the admin-only **Restore** failsafe that can rebuild a
lost *arr database from recorded settings.

Everything in §D-01..§D-03 was verified **read-only against the live instances on
2026-07-03** (GET probes via the LAN ingresses) plus the published OpenAPI specs for the
`develop` branches those instances run. Write endpoints are listed for Phase 2 mutations
but were **never called**.

**Definition of success:** an implementation agent can build `packages/arr`, migration
`0003`, the domain writers, and the three routers from this doc alone, and AC-07..AC-09
are satisfiable against the live stack.

## Detailed design

### D-01 Live topology and API versions (verified 2026-07-03)

| Service | Version (live `system/status` / `status`) | API base | In-cluster DNS (verified `svc` + ports) | LAN ingress (dev only) |
|---|---|---|---|---|
| Sonarr | 4.0.18.2978 (develop) | `/api/v3` | `http://sonarr.media.svc.cluster.local:8989` | `https://sonarr.haynesops.com` |
| Radarr | 6.0.0.10217 (develop) | `/api/v3` | `http://radarr.media.svc.cluster.local:7878` | `https://radarr.haynesops.com` |
| Lidarr | 3.1.3.4968 (develop) | `/api/v1` | `http://lidarr.media.svc.cluster.local:8686` | `https://lidarr.haynesops.com` |
| Seerr | **Jellyseerr 3.3.0** (`applicationTitle: "Jellyseerr"`, media server type Plex) | `/api/v1` | `http://seerr.media.svc.cluster.local:5055` | `https://seerr.haynesops.com` |

Auth: header `X-Api-Key` on every call, all four services. Live scale at survey time:
1,018 series / 9,408 movies / 4,741 artists; wanted/missing totals 40,862 episodes
(Sonarr), 432 movies (Radarr), 640 albums (Lidarr). Quality profiles are identical
id-for-id on Sonarr/Radarr today (`1 Any … 9 FHD-UHD`); Lidarr has `1 Any, 2 Lossless,
3 Standard`. Root folders: `/data/haynestower/Media/TV Shows`, `…/Movies`,
`/data/media/music`. Live *arr tags: `mediarequests` (Sonarr+Radarr);
`spotifyalbums`/`spotifyartists`/`spotifyplaylist` (Lidarr — import-list provenance,
see Q-02).

> The instances do **not** serve their OpenAPI documents (`/api/v3/openapi.json` → 404);
> endpoint verification below used the specs published in the Sonarr/Radarr/Lidarr GitHub
> repos for the `develop` branches, cross-checked against live GETs.

### D-02 Fields consumed per entity (the sync contract)

Zod schemas in `packages/arr` parse **exactly these fields** and ignore the rest (ACL:
unknown fields never propagate). All field names below were confirmed present on live
responses.

| Ledger need | Sonarr `series` | Radarr `movie` | Lidarr `artist` |
|---|---|---|---|
| *arr item id | `id` | `id` | `id` |
| Title / year | `title`, `sortTitle`, `year` | `title`, `sortTitle`, `year` | `artistName`, `sortName` (no year) |
| External ids | `tvdbId` (always set), `imdbId?`, `tmdbId?` | `tmdbId` (always set), `imdbId?` | `foreignArtistId` (MusicBrainz artist id — **not** `mbId`) |
| Monitored | `monitored`, `monitorNewItems` | `monitored` | `monitored`, `monitorNewItems` |
| Quality profile | `qualityProfileId` (+ name via `GET qualityprofile`) | same | same, plus `metadataProfileId` |
| Root folder | `rootFolderPath`, `path` | `rootFolderPath`, `path` | `rootFolderPath`, `path` |
| Tags | `tags` (int ids → labels via `GET tag`) | same | same |
| On-disk stats | `statistics.{episodeFileCount, episodeCount, totalEpisodeCount, sizeOnDisk}` | `hasFile`, `movieFileId`, `sizeOnDisk`, `statistics.movieFileCount` | `statistics.{trackFileCount, trackCount, totalTrackCount, sizeOnDisk}` |
| Restore-fidelity extras | `seriesType`, `seasonFolder`, `status`, `ended`, `added` | `minimumAvailability`, `status`, `isAvailable`, `added` | `artistType`, `status`, `added` |

Fix-granularity child entities (fetched **live**, never synced — D-06):

- Sonarr `GET /episode?seriesId=` → `{id, seasonNumber, episodeNumber, title, airDateUtc,
  hasFile, monitored, episodeFileId}`.
- Lidarr `GET /album?artistId=` → `{id, artistId, foreignAlbumId (MB release-group id),
  title, albumType, monitored, anyReleaseOk, releaseDate, statistics}`.

History records (`GET /history?page=…`, paged, `sortKey=date&sortDirection=descending`):
`{id, eventType, date, sourceTitle, downloadId, quality, data{indexer, releaseGroup,
downloadClient, …}}` plus the per-kind target id — `episodeId`+`seriesId` (Sonarr),
`movieId` (Radarr), `albumId`+`artistId` (Lidarr).

**History eventTypes** — observed live (recent 50/instance): Sonarr `grabbed`,
`downloadFolderImported`, `episodeFileDeleted`; Radarr `grabbed`,
`downloadFolderImported`; Lidarr `trackFileImported`. Full enums from the OpenAPI specs:

| Instance | Full eventType enum |
|---|---|
| Sonarr (`EpisodeHistoryEventType`) | `unknown, grabbed, seriesFolderImported, downloadFolderImported, downloadFailed, episodeFileDeleted, episodeFileRenamed, downloadIgnored` |
| Radarr (`MovieHistoryEventType`) | `unknown, grabbed, downloadFolderImported, downloadFailed, movieFileDeleted, movieFolderImported, movieFileRenamed, downloadIgnored` |
| Lidarr (`EntityHistoryEventType`) | `unknown, grabbed, artistFolderImported, trackFileImported, downloadFailed, trackFileDeleted, trackFileRenamed, albumImportIncomplete, downloadImported, trackFileRetagged, downloadIgnored` |

> **`eventType` is asymmetric — string in responses, INTEGER in the paged-`/history`
> filter.** History records RETURN the lowercase string (`"grabbed"`), but the paged
> `GET /history?…&eventType=` endpoint binds the query param to the INTEGER value of the
> enum above (0-based, in the order listed — `grabbed` = **1** for all three). Passing the
> string there returns HTTP 400 `{"errors":{"eventType":["The value 'grabbed' is not
> valid."]}}` (a prod bug — the *arr e2e stub was too lenient and accepted the string, so
> CI passed while Sonarr/Lidarr 400'd live). Verified read-only 2026-07-03: `?eventType=1`
> → 200 with `records[0].eventType === "grabbed"` on all three. The `@hnet/arr` schemas
> expose `SONARR_GRABBED_EVENT_TYPE` / `LIDARR_GRABBED_EVENT_TYPE` (= their enum index) for
> the filter; response-side zod keeps the string. Radarr's separate `GET /history/movie`
> path is tolerant and accepts the string (proven live 200) — left unchanged.

Jellyseerr request (`GET /request?take=&skip=&sort=added`): `{id, type ('movie'|'tv'),
status, createdAt, media{tmdbId, tvdbId, mediaType, status}, requestedBy{id, email,
plexUsername, plexId, displayName}}`. **Jellyseerr 3.3.0 has no music/Lidarr support**
(its published API spec contains zero `lidarr`/MusicBrainz references) — Lidarr items
have no Seerr attribution path (Q-02).

### D-03 Endpoint inventory

**Read (sync + fix resolution + restore diff)** — all verified live:

| Purpose | Sonarr (v3) | Radarr (v3) | Lidarr (v1) |
|---|---|---|---|
| Item list (full sync) | `GET /series` | `GET /movie` | `GET /artist` |
| Child list (fix target picker) | `GET /episode?seriesId=` | — (movie is the target) | `GET /album?artistId=` |
| Paged history | `GET /history?page=&pageSize=&sortKey=date&sortDirection=descending` | same | same |
| Incremental history | `GET /history/since?date=&eventType=` | same | same |
| Queue (action-feedback progress — PLAN-015 / D-20; read-only, join by `episodeId`/`movieId`/`albumId`) | `GET /queue?seriesIds=&pageSize=200&sortKey=title`, every page | `GET /queue?movieIds=&pageSize=200` | `GET /queue?artistIds=&pageSize=200` (`/api/v1`) |
| Latest grab for a target | `GET /history?episodeId=&eventType=1` (integer enum; `grabbed`=1) | `GET /history/movie?movieId=&eventType=grabbed` (tolerant path — string OK) | `GET /history?albumId=&eventType=1` (integer enum; `grabbed`=1) |
| Profiles / folders / tags | `GET /qualityprofile`, `GET /rootfolder`, `GET /tag` | same | same (+ metadata profile via item fields) |
| Wanted (spot checks) | `GET /wanted/missing?page=` (episode-level) | `GET /wanted/missing?page=` (movie-level) | `GET /wanted/missing?page=` (album-level) |

Seerr: `GET /request?take=&skip=&sort=added` (attribution), `GET /settings/main`
(identity probe), `GET /status` (version).

> **Latent `/history/since?eventType=` 400 risk.** The same eventType string-vs-integer
> asymmetry called out in D-02 also applies to the incremental endpoint. `getHistorySince`
> in `packages/arr/src/read.ts` binds its optional `eventType?: string` as a **raw string**
> query param — safe today only because sync calls it with `eventType` **undefined** (it
> filters by date + normalizes every returned type per the D-07 map, not by a server-side
> eventType filter). If a future caller ever passes a string eventType here, Sonarr/Lidarr
> will 400 exactly as the paged `/history` filter does; that path must pass the INTEGER enum
> (`SONARR_GRABBED_EVENT_TYPE` / `LIDARR_GRABBED_EVENT_TYPE`), same as the per-target grab
> lookups already do. Radarr's `/history/movie` remains tolerant of the string.

**Write (Phase 2 mutations — verified in the published OpenAPI specs, NEVER called
during this investigation):**

| Operation | Endpoint | Notes |
|---|---|---|
| Mark grab failed (blocklist) | `POST /api/v3/history/failed/{id}` (Sonarr, Radarr), `POST /api/v1/history/failed/{id}` (Lidarr) | `{id}` = the **history record id** of the grab; no request body. This is the modern endpoint on all three (the pre-v3 `POST /history/failed` with a body id is gone). |
| Delete file (fix fallback) | `DELETE /episodefile/{id}` · `DELETE /moviefile/{id}` · `DELETE /trackfile/{id}` (bulk variants exist) | Lidarr deletes at track-file granularity — an album fix deletes every track file of that album. |
| Trigger search | `POST /command` with `{name: 'EpisodeSearch', episodeIds: int[]}` · `{name: 'MoviesSearch', movieIds: int[]}` · `{name: 'AlbumSearch', albumIds: int[]}`. **Roll-up scopes (ADR-011, D-15) add:** `{name: 'SeasonSearch', seriesId, seasonNumber}` + `{name: 'SeriesSearch', seriesId}` (sonarr) and `{name: 'ArtistSearch', artistId}` (lidarr) | Command *names* are not enumerable read-only via REST; verified against the command class constants in each *arr's `develop` source (`EpisodeSearchCommand`, `MoviesSearchCommand`, `AlbumSearchCommand`, `SeasonSearchCommand` {`SeriesId`+`SeasonNumber`}, `SeriesSearchCommand`, `ArtistSearchCommand` {`ArtistId`}). Implemented as `searchEpisodes`/`searchSeason`/`searchSeries` (`SonarrWriteClient`), `searchMovies` (`RadarrWriteClient`), `searchAlbums`/`searchArtist` (`LidarrWriteClient`) in `packages/arr/src/write.ts`. |
| Re-add item (Restore) | `POST /series` · `POST /movie` · `POST /artist` | Payloads take the item resource + `addOptions` (`AddSeriesOptions{monitor, searchForMissingEpisodes,…}`, `AddMovieOptions{monitor, searchForMovie,…}`, `AddArtistOptions{monitor, monitored, searchForMissingAlbums,…}`). |
| Create tag (Restore prerequisite) | `POST /tag` `{label}` | All three; restore recreates missing tags by **label** before re-adding items. |
| Subtitle search (Bazarr — ADR-016 / D-19) | Movie: `PATCH /api/movies?radarrid=&action=search-missing` · Sonarr (episode/season): `PATCH /api/series?seriesid=&action=search-missing` (+ pre-read GETs `GET /api/movies?radarrid[]=` · `GET /api/episodes?episodeid[]=`) | Bazarr 1.5.6, base path `/api` (no `v3`), header `X-API-KEY`. Async/queued (HTTP 204 ~18ms, verified live 2026-07-06). The `missing_subtitles` Fix routes here instead of blocklist/delete — the media file is untouched. Bazarr 1.5.6 has no async per-episode action, so an episode fix uses the series-level search (`searchSeriesSubtitles`). |

### D-04 Granularity: one `media_items` row per series / movie / artist

The ledger row is the ***arr's top-level library entity**: Sonarr series, Radarr movie,
Lidarr artist. Justification:

1. **It is the unit Restore re-adds** (R-51): `POST /series|/movie|/artist` recreate whole
   series/artists — and it is the entity that carries the settings Restore must preserve
   (monitored, quality profile, root folder, tags).
2. **It is the unit the *arrs manage settings on** — profile/folder/tags live at this
   level; mirroring lower would denormalize without adding truth.
3. **Scale sanity:** ~15k rows total today vs. 100k+ if Sonarr episodes were mirrored
   (40,862 missing episodes alone). Episode/album detail is one live GET away when needed
   (D-06) and always fresher than a sync copy.

Fix targets finer grain (episode/album — ADR-007); D-06 covers how without a synced child
table.

### D-05 `media_items`

Follows every DESIGN-001 D-01 convention (uuid PKs, snake_case, `timestamptz`,
text + CHECK enums). New enum arrays land in `packages/db/src/schema/enums.ts`.

```ts
// packages/db/src/schema/media-items.ts
export const ARR_KINDS = ['sonarr', 'radarr', 'lidarr'] as const;           // DDD-001 T-22

export const mediaItems = pgTable(
  'media_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    arrKind: text('arr_kind').$type<ArrKind>().notNull(),
    arrInstanceId: text('arr_instance_id').notNull().default('main'),  // config slug, not FK — see below
    arrItemId: integer('arr_item_id').notNull(),        // series.id / movie.id / artist.id — NOT stable across an *arr rebuild
    // External ids — the durable identity that survives an *arr rebuild (R-50 diffing key)
    tvdbId: integer('tvdb_id'),                         // sonarr (required for kind)
    tmdbId: integer('tmdb_id'),                         // radarr (required for kind); sonarr optional extra
    imdbId: text('imdb_id'),
    musicbrainzArtistId: text('musicbrainz_artist_id'), // lidarr foreignArtistId (required for kind)
    title: text('title').notNull(),
    sortTitle: text('sort_title').notNull(),
    year: integer('year'),                              // null for artists
    monitored: boolean('monitored').notNull(),
    qualityProfileId: integer('quality_profile_id').notNull(),
    qualityProfileName: text('quality_profile_name').notNull(), // snapshot — ids differ on a fresh *arr; Restore maps BY NAME
    metadataProfileId: integer('metadata_profile_id'),  // lidarr only
    metadataProfileName: text('metadata_profile_name'), // lidarr only
    rootFolder: text('root_folder').notNull(),          // rootFolderPath
    arrTags: jsonb('arr_tags').notNull().default([]),   // LABEL snapshots, e.g. ["mediarequests"] — tag ids don't survive rebuilds
    // On-disk stats, normalized across kinds (sonarr episode files / radarr hasFile / lidarr track files)
    onDiskFileCount: integer('on_disk_file_count').notNull().default(0),
    expectedFileCount: integer('expected_file_count').notNull().default(0),
    sizeOnDisk: bigint('size_on_disk', { mode: 'number' }).notNull().default(0),
    // Kind-specific restore-fidelity extras (documented keys only — see D-02 row "Restore-fidelity extras"):
    //   sonarr: { seriesType, seasonFolder, monitorNewItems, status, ended }
    //   radarr: { minimumAvailability, status }
    //   lidarr: { monitorNewItems, artistType, status }
    arrAttrs: jsonb('arr_attrs').notNull().default({}),
    // Sync bookkeeping
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    deletedFromArrAt: timestamp('deleted_from_arr_at', { withTimezone: true }), // TOMBSTONE (DDD-001 T-41); null = live in the *arr
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('media_items_arr_kind_enum', sql`${t.arrKind} = ANY (ARRAY['sonarr','radarr','lidarr'])`),
    // Every row carries the external id its kind diffs/restores by (R-50/R-51):
    check('media_items_external_id_for_kind', sql`
      (${t.arrKind} = 'sonarr' AND ${t.tvdbId} IS NOT NULL) OR
      (${t.arrKind} = 'radarr' AND ${t.tmdbId} IS NOT NULL) OR
      (${t.arrKind} = 'lidarr' AND ${t.musicbrainzArtistId} IS NOT NULL)`),
    unique('media_items_arr_identity_unique').on(t.arrKind, t.arrInstanceId, t.arrItemId),
    index('media_items_kind_tvdb_idx').on(t.arrKind, t.tvdbId),
    index('media_items_kind_tmdb_idx').on(t.arrKind, t.tmdbId),
    index('media_items_kind_mbid_idx').on(t.arrKind, t.musicbrainzArtistId),
    index('media_items_sort_title_idx').on(t.sortTitle),
  ],
);
```

Decisions:

1. **`arr_instance_id` is a config slug (`'main'` today), not a FK.** Instance config is
   env-owned (D-18); a DB registry table would mirror env with drift risk and no reader.
   The column exists so a second instance (e.g. a future `sonarr-4k`) is a data change,
   not a migration.
2. **`arr_item_id` is bookkeeping, external ids are identity.** A rebuilt *arr assigns
   new internal ids; sync re-matches rows by `(arr_kind, arr_instance_id, external id)`
   and updates `arr_item_id` in place (D-14). The UNIQUE is on the *arr identity triple
   so the live mirror can never hold two rows for one *arr item.
3. **Snapshots by name** (`quality_profile_name`, `arr_tags` labels): numeric profile/tag
   ids are meaningless on a fresh instance; Restore resolves names/labels against the
   live target (D-16). This is exactly ADR-008's "enough to re-add" field set.
4. **Tombstone, never delete** (T-41): sync marks vanished rows `deleted_from_arr_at`
   and keeps them — R-41's "what was deleted when" and the DR value of the ledger both
   require it. Retention: keep forever at this scale (Q-03).

### D-06 No synced child table — fix targets resolve live

Fix targets an **episode** (Sonarr), the **movie itself** (Radarr), or an **album**
(Lidarr) per ADR-007. A synced `media_children` table was considered and rejected
(§Alternatives): it would add ~100k+ rows and a second staleness surface to serve a flow
that must consult the live *arr at execution time anyway (ADR-008 C-04 — Fix targets
*live* history). Instead:

- The fix UI's episode/album picker calls `ledger.children` (D-17), which proxies the
  live `GET /episode?seriesId=` / `GET /album?artistId=` through `packages/arr`.
- `fix_requests` records the chosen target denormalized (`target_arr_child_id` +
  `target_label`, D-09) — durable without a child FK.
- `ledger_events` carries child identifiers in `payload` (episode/album ids + labels from
  *arr history records); the FK lands on the parent `media_items` row.

Consequence: episode-level *wanted* browsing is also not mirrored (see D-08 + Q-05).

### D-07 `ledger_events`

```ts
export const LEDGER_EVENT_TYPES = [
  'grabbed', 'imported', 'deleted', 'download_failed',   // from *arr history (normalized)
  'requested',                                           // from Seerr
  'fix_requested', 'fix_actioned', 'fix_completed', 'fix_failed', // Fix lifecycle (D-09)
  'restored',                                            // Restore write-back (D-16)
  'search_requested',                                    // Force Search — search-only (D-17; migration 0004)
] as const;
export const LEDGER_EVENT_SOURCES = ['sonarr', 'radarr', 'lidarr', 'seerr', 'app'] as const;

export const ledgerEvents = pgTable(
  'ledger_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    mediaItemId: uuid('media_item_id').references(() => mediaItems.id, { onDelete: 'cascade' }),
      // nullable: a Seerr request can precede the *arr add, and *arr history can precede the
      // full sync that creates the item's row; sync backfills the FK when the item appears
      // (Seerr: tmdb/tvdb id kept in payload, D-14; *arr history: the *arr's own ids, D-24)
    eventType: text('event_type').$type<LedgerEventType>().notNull(),
    source: text('source').$type<LedgerEventSource>().notNull(),
    sourceEventId: text('source_event_id'),   // *arr history id / Seerr request id — dedupe key
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(), // source timestamp
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
    requestedByUserId: uuid('requested_by_user_id').references(() => users.id, { onDelete: 'set null' }),
      // resolved app user for 'requested' events (D-14 attribution); null = unattributed (ADR-008 C-05)
    payload: jsonb('payload').notNull(),      // sanitized source record + normalized bits: raw eventType,
                                              // sourceTitle, quality, indexer, releaseGroup, downloadId,
                                              // child target {episodeId|albumId, label}, external ids,
                                              // Seerr requestedBy {plexUsername, email}, fixRequestId, …
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('ledger_events_event_type_enum', sql`${t.eventType} = ANY (ARRAY[
      'grabbed','imported','deleted','download_failed','requested',
      'fix_requested','fix_actioned','fix_completed','fix_failed','restored',
      'search_requested'])`),
    check('ledger_events_source_enum',
      sql`${t.source} = ANY (ARRAY['sonarr','radarr','lidarr','seerr','app'])`),
    uniqueIndex('ledger_events_source_event_unique')
      .on(t.source, t.sourceEventId).where(sql`${t.sourceEventId} IS NOT NULL`),
      // idempotent re-ingestion: overlapping history polls upsert-skip on conflict
    index('ledger_events_item_occurred_idx').on(t.mediaItemId, t.occurredAt.desc()),
    index('ledger_events_type_occurred_idx').on(t.eventType, t.occurredAt.desc()),
  ],
);
```

Normalization map (raw eventType always preserved in `payload.rawEventType`):

| Normalized | Sonarr | Radarr | Lidarr |
|---|---|---|---|
| `grabbed` | `grabbed` | `grabbed` | `grabbed` |
| `imported` | `downloadFolderImported`, `seriesFolderImported` | `downloadFolderImported`, `movieFolderImported` | `trackFileImported`, `downloadImported`, `artistFolderImported` |
| `deleted` | `episodeFileDeleted` | `movieFileDeleted` | `trackFileDeleted` |
| `download_failed` | `downloadFailed` | `downloadFailed` | `downloadFailed` |
| (dropped, payload-only) | `episodeFileRenamed`, `downloadIgnored`, `unknown` | renames/ignored/unknown | renames/retagged/`albumImportIncomplete`/ignored/unknown |

Item-level removals (a series/movie/artist vanishing from the *arr) are not history
events; the full-sync tombstone pass writes a `deleted` event with `source` = the *arr and
`payload.kind = 'item_removed'` (vs `'file_deleted'` for history-sourced deletions), so
R-41's "what was deleted when" covers both shapes.

### D-08 Wanted = a view, not a table

**Decision: `wanted_items` is a SQL view over `media_items`** (the DESIGN-001 D-15
reserved name is claimed by the view), mirroring the D-11 precedent (one canonical
definition, `psql`-queryable, typed wrapper in `packages/domain`):

```sql
CREATE VIEW wanted_items AS
  SELECT id AS media_item_id, arr_kind, title, sort_title, year,
         expected_file_count, on_disk_file_count, size_on_disk, last_seen_at
    FROM media_items
   WHERE monitored
     AND deleted_from_arr_at IS NULL
     AND on_disk_file_count = 0;
```

Justification: DDD-001 T-27 already defines Wanted Item as *derived* ("a Monitored Media
Item with nothing on disk"), and a table would have to mirror Sonarr's 40,862-row
episode-level `wanted/missing` feed — pure duplication of *arr state with no attribution
or DR value added (the two things the ledger exists for). Partially-missing series
(`0 < on_disk_file_count < expected_file_count`) are browsable via a `ledger.search`
filter rather than the view. Episode-level wanted browsing, if ever wanted, proxies the
live `wanted/missing` endpoint (Q-05).

### D-09 `fix_requests` and the Fix lifecycle

```ts
export const FIX_REASONS = [
  'wont_play_corrupt', 'wrong_language', 'wrong_version_quality',
  'missing_subtitles', 'wrong_content', 'other',
] as const;                                              // R-45; DDD-001 T-30
export const FIX_STATUSES = [
  'pending', 'actioned', 'search_triggered', 'failed', 'completed',
] as const;                                              // Fix Lifecycle, DDD-001 T-43
export const FIX_PATHS = ['blocklist_search', 'delete_search'] as const; // AC-07 vs AC-08

export const fixRequests = pgTable(
  'fix_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    requesterId: uuid('requester_id').references(() => users.id, { onDelete: 'set null' }),
      // audit-grade row: outlives the user; requester email/displayName snapshotted in actionsTaken[0]
    mediaItemId: uuid('media_item_id').notNull()
      .references(() => mediaItems.id, { onDelete: 'restrict' }),
      // RESTRICT: fix history must not silently vanish; media_items rows tombstone, never delete (D-05)
    targetArrChildId: integer('target_arr_child_id'),    // episode id (sonarr) / album id (lidarr); NULL for radarr
    targetLabel: text('target_label'),                   // e.g. 'S06E02 · Rich' / album title — display-durable
    reason: text('reason').$type<FixReason>().notNull(),
    reasonText: text('reason_text'),
    status: text('status').$type<FixStatus>().notNull().default('pending'),
    pathTaken: text('path_taken').$type<FixPath>(),      // null until actioned
    actionsTaken: jsonb('actions_taken').notNull().default([]),
      // ordered steps incl. RAW *ARR RESPONSES (AC-07): [{step:'resolve_grab'|'mark_failed'|
      //  'delete_file'|'trigger_search', endpoint:'POST /api/v3/history/failed/123',
      //  ok:true, status:200, response:{…sanitized…}, at:'ISO'}]
    completedEventId: uuid('completed_event_id').references(() => ledgerEvents.id, { onDelete: 'set null' }),
      // the observed replacement-import event that closed the loop (ADR-007 C-06)
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('fix_requests_reason_enum', sql`${t.reason} = ANY (ARRAY['wont_play_corrupt',
      'wrong_language','wrong_version_quality','missing_subtitles','wrong_content','other'])`),
    check('fix_requests_status_enum', sql`${t.status} = ANY (ARRAY['pending','actioned',
      'search_triggered','failed','completed'])`),
    check('fix_requests_path_enum',
      sql`${t.pathTaken} IS NULL OR ${t.pathTaken} = ANY (ARRAY['blocklist_search','delete_search'])`),
    // reason_text required IFF reason = 'other' (R-45): free text rides only on 'other'
    check('fix_requests_reason_text_iff_other', sql`
      (${t.reason} = 'other' AND ${t.reasonText} IS NOT NULL AND btrim(${t.reasonText}) <> '')
      OR (${t.reason} <> 'other' AND ${t.reasonText} IS NULL)`),
    index('fix_requests_requester_created_idx').on(t.requesterId, t.createdAt.desc()),
    index('fix_requests_item_idx').on(t.mediaItemId),
    index('fix_requests_status_idx').on(t.status),
  ],
);
```

**Lifecycle (T-43)** — transitions only via the `packages/domain` writers (D-12):

```
pending ──(blocklist or delete succeeded)──> actioned ──(search command accepted)──> search_triggered
   │                                            │                                        │
   └──(any *arr call failed)──> failed <────────┘            (sync observes replacement import)
                                                                                          v
                                                                                      completed
```

- `pending`: row + `fix_requested` ledger event written in one transaction **before** any
  *arr call — a crash mid-fix leaves an admin-visible pending row, never a silent
  half-action.
- `actioned`: the destructive step landed (`POST history/failed/{id}` per the primary
  path, or file DELETE(s) on the fallback); `path_taken` set; `fix_actioned` event.
- `search_triggered`: `POST /command` accepted (command id recorded in `actions_taken`).
- `completed`: a later sync ingests an `imported` event for the same target
  (`media_item_id` + child id match); the matcher writer flips status, links
  `completed_event_id`, writes `fix_completed` (asynchronous by design — ADR-007 C-06).
  A season Fix has no child id, so any later import of the show completes it, except that of an episode the Fix left
  out (D-15, OP1563): that copy was coming anyway. Its live status leaves those episodes out too.
- `failed`: any step errored; response captured; surfaced to admins (R-46). Terminal
  alongside `completed`; users re-raise rather than retry in place.

**Single-episode Sonarr Fix (OP993; every search-based reason since OP1559, DESIGN-055 D-15).** The accepted `EpisodeSearch` command is
observed by its receipt and exact episode body. The progress query can show the result immediately;
sync records the outcome even if nobody has the page open. A completed command can report a grab
count while it is in memory, but Sonarr's stored command can have an empty message. In that case
report the evidence the app has: Sonarr finished the search and did not confirm whether a download
started. Only a search that reported 0 downloads, or a failed/cancelled command, closes the Fix. An
end that proves nothing (no confirmed download, an unconfirmed search beyond the existing 15-minute
observation window, or a search left to Redownload Failed for as long) is recorded once and leaves
the Fix open, so a second Fix on the episode is refused until the 48-hour sweep closes it (amended
2026-12-29, OP1559; these ends used to close the Fix). While that Fix is open the page asks the viewer to check back
later and offers no retry; once the sweep or `fix.close` closes it, the page, the lists and the sweep's `fix_failed`
event say nothing was confirmed, and the retry is offered. A proved end offers its retry once it is saved, not before. After a successful submission returns, the web server makes up to five short command
observations over two and a half minutes to capture the result before Sonarr discards its message.
A slow read is cancelled before the next observation so later slots can still capture a result.
Normal sync finishes reconciliation. No extra search or download action is issued.

To follow a replacement, require one grab reported by the command, a unique exact-episode
`UserInvokedSearch` grab with a download ID inside that command's execution window, and no concurrent
applicable search. The live queue is then scoped to that episode and download. Completion requires
a later Sonarr download-folder import for the same episode and download, with tracked download
client metadata, a file ID and a positive byte count matching the newly added file the episode
currently owns. A failed download closes only on that download's native failure history. An independent interactive grab, an untracked
manual import, another episode's event, and a file already in the library cannot close the Fix.
Existing open requests are subject to the same evidence checks. Terminal reasons and grab evidence
are appended to `actions_taken`. A Fix held by an unproved end has no recorded grab, so sync looks for one
from the import side: the newest tracked import for the episode completes it when Sonarr's grab history shows that
download was grabbed for this episode by a search since the Fix was opened, and the file passes the same current-file,
size and added-after-the-grab checks. An interactive or RSS grab never does (DESIGN-055 D-15). The established `failed` status releases the open-Fix lock after a proved end. The
usual import horizon still applies when the tracked download fails to yield verification. A completed
command with an empty message receives a short grace period for a confirming history read.

Sonarr's [command persistence](https://github.com/Sonarr/Sonarr/blob/v4.0.20.3012/src/NzbDrone.Core/Messaging/Commands/CommandRepository.cs),
[search result count](https://github.com/Sonarr/Sonarr/blob/v4.0.20.3012/src/NzbDrone.Core/IndexerSearch/EpisodeSearchService.cs),
and [history provenance](https://github.com/Sonarr/Sonarr/blob/v4.0.20.3012/src/NzbDrone.Core/History/HistoryService.cs)
define the evidence available to the app.

**Amendment — Fix budget raised 5 → 25 (owner ruling 2026-07-15).** The flat cap was raised to `25`
so the friends-and-family group effectively never hit it; the "5" figures below are historical.

**Amendment — the flat constant is retired for a PER-ROLE budget (ADR-080, PLAN-041 Gap B). See
D-23.** `FIX_RATE_LIMIT_PER_HOUR` is gone: the arr pool now draws the REQUESTER'S ROLE budget through
the `effectiveMediaActionBudget` resolver (admin ⇒ bypass → the role's `role_media_action_budgets` row
→ fallback `25`, today's constant). No role has a row on deploy, so behaviour is unchanged; the owner
tunes the Default role's number (stricter) in /admin → roles, audited, no redeploy. The shared-counter
mechanic below is untouched — only the number is now role-resolved. The "limit reached" copy states the
role's number, not a constant (ADR-080 C-07).

**Rate guard (R-47, PRD Q-05 default — historical, see D-23):** constant `FIX_RATE_LIMIT_PER_HOUR = 25` in
`packages/domain` — `createFixRequest` counts the requester's rows with
`created_at > now() - interval '1 hour'` inside the insert transaction (under a
per-requester `pg_advisory_xact_lock` so parallel submissions can't slip past) and throws
`FixRateLimitError` at the limit. Admins bypass. Additionally, **one open fix per
target**: an existing `pending`/`actioned`/`search_triggered` row for the same target
→ `FixAlreadyOpenError` (CONFLICT). The dedupe key is the **4-tuple**
`(media_item_id, target_scope, target_arr_child_id, target_season)` (migration 0006 added
`target_scope` + `target_season` — D-13/D-15) so two different sonarr **seasons** of one
show, which both carry a null `target_arr_child_id`, no longer collide on the old
2-tuple `(media_item_id, target_arr_child_id)`.
**Subtitles are separate work (2026-12-29, OP1559).** A `missing_subtitles` request touches no video file, so an open one
does not hold up a file repair of the same target (a Fix, a Repair Request, or the import of a repair's download), nor
the other way round. Two subtitle requests for one target still conflict, as do two file repairs.
**File Fixes that overlap (2026-12-29, OP1563).** A file Fix is also refused (`FixAlreadyOpenError`) while an open file
Fix of another scope covers the same episode: a season against each of its episodes, both ways, and a whole-title Fix
against everything in the title. Two seasons, or two episodes, stay independent, and subtitle requests neither block nor
are blocked. The refusal says that a fix that covers this, or part of it, is open, never whose it is.

- *The episode's season* comes from the live episode list the server reads while it plans (`episodeSeasons`), never from
  the client. When that list cannot be read the Fix fails before anything is written. When it does not hold the episode,
  the episode counts as covered, so the Fix is refused.
- *A left-out episode is not covered* (D-15 below). A season Fix records what it left out as it acts; from then on it does
  not hold those episodes, so Fix works on one once its copy is in. Until then the Fix holds the whole season. The other
  way round, an open Fix on an episode does not hold up a season Fix that leaves that episode out.
- *Nor is it for a Repair Request* (OP1571). A repair of episodes that the season Fix left out, every one of them, opens
  beside that Fix, and a season Fix opens beside such a repair. So Force Search can add a left-out episode's copy that got
  stuck later. `createRepairRequest`, the owned import (`owned-sonarr-import.ts`) and the retry on a Fix's or a search's
  progress use the same rule (`seasonFixLeftOut`). The staff tools `wrong-content-retry.ts` and `wrong-content-parts.ts` do
  not: beside an open season Fix they still refuse every episode it covers, left out or not, which is the safe side.
  Importing a left-out episode's copy neither completes nor fails the season Fix, whose completion skips the episodes it
  left out. An Episode Re-map or Season Re-map moves files across the season, so it and a season Fix still hold each other
  up.
- *What a Force Search would touch* (OP1571, OP1572). A removal takes a whole download, and an import takes one file, which
  can hold several episodes. Either goes to staff when an open file Fix still waits for one of the other episodes it would
  touch (`openFixWaitsFor`, DESIGN-055 D-07). A Fix does not wait for a download it marked failed itself: each
  `mark_failed` step records the `downloadId`, and a removal of that download is not held up by it. A Fix from before that
  was recorded is waited for as before. A Fix that would mark a download with a stuck copy of a missing episode asks
  the same, of open Repair Requests too (`openWorkWaitsFor`, D-15 rule 5). An open one-press Fix counts on every episode of
  its file and on its Staging Episode, whoever asks and whichever download it is (DESIGN-055 D-16).
- *What a Fix works on beside its target* (OP1562). `createFixRequest` takes `alsoReplaces`, the other episodes whose files
  a Wrong-Content Replace or a Second-Copy Fix removes, and `alsoSearches`, the other missing episodes it searches for (D-15
  rule 5). Both go on the `created` step. Under the title lock the Fix is refused when an open one-press Fix has one of
  them, and a one-press Fix does not start on the first kind or take either kind as its Staging Episode.
- *Two people at once.* The requester lock does not order two people, so `createFixRequest` takes a second
  `pg_advisory_xact_lock` per title (`fix_titles`, media item id), always straight after the requester lock.
  `createRepairRequest` takes the same two (`lockForNewRequest`, OP1571), so a Fix and a Repair Request also take turns, and
  each checks for the other's open rows after that: whichever comes second waits, then is refused. A one-press Fix takes
  them too before it looks for an open run (`startEpisodeFixRun`), and takes the title lock alone, also first, when it takes
  a Staging Episode (DESIGN-055 D-16). Nothing else takes the title lock. The writers take the locks first in their
  transaction, also where a staff tool passes its own (the Wrong-Content Replace, the Seerr bridge smoke test), so a caller
  that waits holds no row. One of them takes another
  advisory lock while it holds the title lock: the smoke test, when it saves its state (`seerr-bridge-smoke`). Whoever
  holds that lock reads and writes the smoke test's own app setting, ends, and never waits for a requester or title lock.
  So no two can wait for each other.
- *Early.* The preview and the guarded Fix run the same check before any release search (`assertFixAllowed`), reading the
  episode list, and for a season the queue, only when a Fix of another scope or a repair of one of the season's episodes is
  open on the title. The check in the transaction is the one that decides.

### D-10 `restore_runs`

The durable record of every Restore execution (R-52's audit + AC-09's report):

```ts
export const RESTORE_RUN_STATUSES = ['running', 'completed', 'completed_with_errors', 'failed'] as const;

export const restoreRuns = pgTable(
  'restore_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    arrKind: text('arr_kind').$type<ArrKind>().notNull(),
    arrInstanceId: text('arr_instance_id').notNull(),
    initiatedBy: uuid('initiated_by').references(() => users.id, { onDelete: 'set null' }), // admin (snapshot in preview)
    status: text('status').$type<RestoreRunStatus>().notNull().default('running'),
    preview: jsonb('preview').notNull(),   // the exact diff the admin approved: [{mediaItemId, title, externalId, tombstoned}]
    results: jsonb('results').notNull().default([]), // per item: {mediaItemId, ok, newArrItemId?|error?, at}
    itemCount: integer('item_count').notNull(),
    successCount: integer('success_count').notNull().default(0),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    check('restore_runs_arr_kind_enum', sql`${t.arrKind} = ANY (ARRAY['sonarr','radarr','lidarr'])`),
    check('restore_runs_status_enum', sql`${t.status} = ANY (ARRAY['running','completed','completed_with_errors','failed'])`),
    index('restore_runs_started_idx').on(t.startedAt.desc()),
  ],
);
```

### D-11 Sync bookkeeping: `sync_runs` + `sync_state`

Two small tables, one job each (DDD-001 T-37 prescribes `sync_runs`):

```ts
export const SYNC_SOURCES = ['sonarr', 'radarr', 'lidarr', 'seerr'] as const;
export const SYNC_RUN_KINDS = ['full', 'incremental'] as const;
export const SYNC_RUN_STATUSES = ['running', 'succeeded', 'failed', 'aborted'] as const;

// Observability: one append-only row per run (never updated after finish)
export const syncRuns = pgTable('sync_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  source: text('source').$type<SyncSource>().notNull(),          // CHECK: SYNC_SOURCES
  runKind: text('run_kind').$type<SyncRunKind>().notNull(),      // CHECK: SYNC_RUN_KINDS
  status: text('status').$type<SyncRunStatus>().notNull().default('running'), // CHECK: SYNC_RUN_STATUSES
  stats: jsonb('stats').notNull().default({}),  // {itemsSeen, upserted, tombstoned, eventsIngested, requestsMatched, …}
  error: text('error'),                          // incl. the mass-tombstone abort reason
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
});

// Cursor of record: one row per source (T-42 Sync Cursor), advanced in the SAME
// transaction as each committed ingestion batch — a crash never re-processes committed
// events (and re-delivery is harmless anyway via the D-07 dedupe unique index).
export const syncState = pgTable('sync_state', {
  id: uuid('id').primaryKey().defaultRandom(),
  source: text('source').$type<SyncSource>().notNull().unique(), // CHECK: SYNC_SOURCES
  historyCursor: timestamp('history_cursor', { withTimezone: true }), // max ingested history `date` / Seerr `createdAt`
  lastFullSyncAt: timestamp('last_full_sync_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
```

### D-12 Audit decision + new single-writers (DESIGN-001 D-15's open item)

**Decision: sibling audit tables, not `permission_audit` extension.** `permission_audit`
belongs to BC-02 Entitlements; Fix/Restore/Sync are BC-03 aggregates whose rows *are* the
audit record (`fix_requests`, `restore_runs`, `sync_runs` carry actor, actions, raw
responses, and timestamps — richer than a generic audit row could). The
`permission_audit` action CHECK is untouched by Phase 2.

The D-12 single-writer rule extends to every Phase 2 table. New writers in
`packages/domain` (the no-direct-writes guard test adds `media_items`, `ledger_events`,
`fix_requests`, `restore_runs`, `sync_runs`, `sync_state` to its watched list):

| Writer | Mutates | Transactionality |
|---|---|---|
| `startSyncRun` / `finishSyncRun` | `sync_runs` | run row brackets the batch writers |
| `upsertMediaItemsBatch` | `media_items`, `sync_state.last_full_sync_at` | per-batch tx; external-id re-match (D-14) |
| `tombstoneMissingItems` | `media_items.deleted_from_arr_at` + `ledger_events('deleted')` | one tx; enforces the mass-tombstone guard (D-14) |
| `ingestLedgerEvents` | `ledger_events` + `sync_state.history_cursor` | events + cursor advance in one tx; ON CONFLICT DO NOTHING on the dedupe index |
| `backfillEventAttribution` | `ledger_events.media_item_id` / `requested_by_user_id` | resolves formerly-unmatched Seerr events after items/users appear |
| `relinkArrHistoryEvents` | `ledger_events.media_item_id` (*arr-sourced history rows only) | one `UPDATE … FROM media_items` statement; attaches history ingested before its item's row existed (D-24) |
| `createFixRequest` | `fix_requests` + `ledger_events('fix_requested')` | one tx; rate limit + open-fix dedupe inside (D-09) |
| `recordFixAction` | `fix_requests.{status,path_taken,actions_taken}` + `ledger_events('fix_actioned'\|'fix_failed')` | one tx per lifecycle step |
| `completeFixRequests` | `fix_requests.{status,completed_event_id}` + `ledger_events('fix_completed')` | invoked by sync after import ingestion |
| `startRestoreRun` / `recordRestoreResult` / `finishRestoreRun` | `restore_runs` (+ `ledger_events('restored')` per success) | run row first; per-item results appended as each *arr POST returns |

Write-backs to the *arrs themselves are additionally confined by construction:
`packages/arr` exports its write surface from a separate entrypoint (D-18) that only
`recordFixAction`/restore writers may import — enforced by an ADR-010-style guard test.

### D-13 Migration numbering

Continues DESIGN-001 D-13:

| Migration | Contents | How produced |
|---|---|---|
| `0003_media_ledger.sql` | All D-05..D-11 tables, CHECKs, partial unique + indexes, and the `wanted_items` view | `drizzle-kit generate`; view appended by hand if drizzle-kit still doesn't emit `pgView` (DESIGN-001 Q-04's resolution applies here too) |
| `0004_search_requested_event.sql` | Relaxes (drop + re-add) the `ledger_events_event_type_enum` CHECK to admit `'search_requested'` — the Force Search audit event (D-17). Existing rows unaffected | hand-written ALTER TABLE; `LEDGER_EVENT_TYPES` extended in `packages/db/src/schema/enums.ts` in the same change |
| `0005_unaccent_search.sql` | `CREATE EXTENSION IF NOT EXISTS unaccent` — accent/diacritic-insensitive library search (owner report: "pokemon" must find "Pokémon"). The `ledger.search` router wraps `unaccent()` around both the `media_items` column and the LIKE pattern (still ILIKE for case). Idempotent; a no-op on re-run. No expression index — `unaccent()` is STABLE not IMMUTABLE, and a seq scan at ~17k rows is cheap (deferred). CNPG images and the embedded-PG16 test binary both ship contrib `unaccent` | hand-written; no schema/enum change |
| `0006_fix_target_scope.sql` | Media-hierarchy actions: adds `fix_requests.target_scope` (`text NOT NULL DEFAULT 'item'`, CHECK `item\|season\|episode\|album`) + `target_season` (`integer`, CHECK: non-null IFF scope `season`), backfilling existing rows from their kind + child id. Lets a Fix repair a whole sonarr **season** and, with scope + season now in the open-fix dedupe key, keeps two seasons of one show (both null child) from colliding (D-09) | hand-written ALTER TABLE; `FIX_TARGET_SCOPES` added to `packages/db/src/schema/enums.ts` in the same change |
| `0009_bazarr_subtitle_fix_path.sql` | Subtitle Fix via Bazarr (ADR-016 / D-19): relaxes (drop + re-add) the `fix_requests_path_enum` CHECK to admit the new FixPath `'bazarr_subtitle'`, keeping the `IS NULL OR` guard. Existing rows unaffected (additive) | hand-written ALTER TABLE; `FIX_PATHS` extended in `packages/db/src/schema/enums.ts` in the same change |

No seed data — every row arrives via sync.

### D-14 Sync architecture (ADR-008: strictly *arr → app)

#### Runner: Kubernetes CronJobs reusing the app image — recommended

| | **CronJob (chosen)** | In-process interval (rejected) |
|---|---|---|
| Single-writer guarantee | `concurrencyPolicy: Forbid` — by construction | needs advisory locks the moment `apps/web` scales past 1 replica |
| Failure isolation | a wedged sync can't degrade request serving; OOM/timeouts kill the Job, not the app | full sync of ~15k items + history bursts contend with user requests |
| Observability | Job history, per-run logs, k8s-native alerting | buried in app logs |
| Restart semantics | each run starts clean; cursor in `sync_state` resumes | `setInterval` state lost on every deploy/restart mid-run |
| ADR-006 single image | preserved — command override, same pattern as the migrator init container | trivially preserved |

The Dockerfile already proves the mechanism: the migrator runs `tsx` against a
`pnpm deploy`-flattened subtree of the same image. Phase 2 adds one more flattened
subtree (`pnpm --filter @hnet/sync deploy --legacy --prod /sync-deploy` → `/sync`;
the runner lives in its own `@hnet/sync` package so the CLI and orchestration stay
out of the ACL package — workspace-dep chain flattening verified, Q-07). **Command:**

```
tsx /sync/src/scripts/sync.ts --mode=incremental        # every 15 min ("*/15 * * * *")
tsx /sync/src/scripts/sync.ts --mode=full               # nightly 04:30 ("30 4 * * *")
```

Two CronJobs in the haynesnetwork HelmRelease (haynes-ops
`kubernetes/main/apps/frontend/haynesnetwork/app/helmrelease.yaml`), both
`concurrencyPolicy: Forbid`, `backoffLimit: 1` — as deployed, the `sync-incremental`
CronJob runs `"*/15 * * * *"` and `sync-full` runs `"30 4 * * *"` (04:30). The cursor in
`sync_state` makes missed/retried ticks harmless. Both share the app's ExternalSecret-fed
env (D-18). Fix/Restore are *not* CronJob work —
they run in-request in `apps/web` (user-facing latency, and they must report *arr
responses synchronously).

#### Full sync (per *arr instance): upsert + tombstone

1. `GET /qualityprofile` + `GET /tag` → id→name/label lookup maps.
2. `GET /series|/movie|/artist` (single unpaged call — verified fine at live scale).
3. For each item, adapt to the D-05 shape and **match an existing row**:
   a. by `(arr_kind, arr_instance_id, arr_item_id)`;
   b. else by `(arr_kind, arr_instance_id, external id)` — the rebuilt-*arr case:
      update `arr_item_id`, clear `deleted_from_arr_at` (un-tombstone), keep history.
   c. else insert (`first_seen_at = now()`).
   Batched upserts (`upsertMediaItemsBatch`, 500/tx); `last_seen_at = now()` on every
   matched row.
4. **Tombstone pass** (`tombstoneMissingItems`): live rows of that instance not seen in
   step 3 get `deleted_from_arr_at = now()` + a `deleted` ledger event
   (`payload.kind = 'item_removed'`).
5. **Mass-tombstone guard:** if the pass would tombstone more than
   `SYNC_TOMBSTONE_GUARD_PCT = 20%` of the instance's live rows (and more than 10 rows),
   the run **aborts** (`sync_runs.status = 'aborted'`, error recorded, tombstones NOT
   written). Rationale: a wiped/fresh *arr looks exactly like a mass deletion; blindly
   tombstoning would corrupt the very ledger Restore needs (R-50). An admin re-runs with
   `--force-tombstones` after confirming reality (threshold + override UX: Q-03).

#### Incremental history polling (per *arr): cursor + dedupe

- `GET /history/since?date=<sync_state.history_cursor>` (endpoint verified on all three;
  first run and large gaps fall back to paged
  `GET /history?page=…&sortKey=date&sortDirection=descending` walked until the cursor).
- Normalize per the D-07 map; resolve `media_item_id` via `seriesId`/`movieId`/`artistId`
  → `(arr_kind, arr_item_id)`; child ids and release metadata into `payload`.
- `ingestLedgerEvents` advances `sync_state.history_cursor = max(date)` in the same
  transaction; the partial unique index makes overlap re-delivery a no-op.
- A record whose target has no `media_items` row yet (the title was added to the *arr after
  the last full sync) is stored with `media_item_id = NULL`; the `relinkArrHistoryEvents`
  post-step attaches it once a later full sync creates the row (D-24).
- After ingestion, `completeFixRequests` matches new `imported` events against open
  `search_triggered` fixes (D-09).

#### Seerr request attribution (Jellyseerr 3.3.0)

- Poll `GET /request?take=100&skip=…&sort=added`, newest-first until `createdAt` ≤ the
  `seerr` cursor.
- Map request → item: `type='movie'` → `media.tmdbId` → radarr `media_items.tmdb_id`;
  `type='tv'` → `media.tvdbId` (fallback `tmdbId`) → sonarr row. No match yet (request
  precedes the *arr add) → event stored with `media_item_id = NULL` + external ids in
  payload; `backfillEventAttribution` re-resolves after later item syncs. **Music: no
  Seerr path exists** (D-02) — Lidarr items simply have no `requested` events (Q-02).
- Map `requestedBy` → app user: case-insensitive `requestedBy.email` vs `users.email`
  (both derive from the same Plex account via Authentik-with-Plex, so email is the
  expected join); fallback `plexUsername` vs `users.display_name` is recorded as a
  *suggestion* in payload but not auto-linked. Unresolved → `requested_by_user_id NULL`,
  rendered "unattributed" (ADR-008 C-05). Confidence unproven against real accounts —
  Q-01.

### D-15 Fix flow (ADR-007, AC-07/AC-08)

```mermaid
sequenceDiagram
    actor U as User (Member)
    participant W as apps/web (fix router)
    participant D as packages/domain
    participant A as owning *arr (via packages/arr)

    U->>W: ledger.detail → picks item (+ episode/album via ledger.children, live)
    U->>W: fix.create { mediaItemId, targetChildId?, reason, reasonText? }
    W->>D: createFixRequest (rate limit 25/h, open-fix dedupe)
    D-->>W: fix_requests row (pending) + fix_requested event  [one tx]
    W->>A: GET latest grab — paged /history?episodeId|albumId=&eventType=1 (INTEGER enum; grabbed=1); Radarr /history/movie?movieId=&eventType=grabbed (tolerant)
    alt grab history exists (primary — AC-07)
        W->>A: POST history/failed/{grabHistoryId}   ← blocklists the release
        A-->>W: 200
        W->>D: recordFixAction → actioned, path=blocklist_search (+responses)
    else no grab history (fallback — AC-08)
        W->>A: DELETE episodefile/{id} | moviefile/{id} | trackfile/{id}…
        A-->>W: 200 (cannot blocklist — limitation recorded on the row)
        W->>D: recordFixAction → actioned, path=delete_search (+responses)
    end
    W->>A: POST command { EpisodeSearch|MoviesSearch|AlbumSearch, ids }  (D-25: skipped when the *arr's own Redownload Failed searches after the mark)
    A-->>W: 201 (command id)
    W->>D: recordFixAction → search_triggered
    W-->>U: fix status + path taken
    Note over D,A: later: incremental sync ingests the replacement 'imported' event →<br/>completeFixRequests flips search_triggered → completed (ADR-007 C-06)
```

**Which download an episode's Fix marks, and when it waits (2026-12-29, OP1559).** For one Sonarr episode, on every
path that can mark or delete (the flow above, the guarded plan and the Language Replace), this replaces "the latest grab":

1. **The queue is read before anything is written**, and by the preview too. When a copy of the episode is on its way
   (a queue record that is downloading, waiting its turn, or finished and about to be added: `importPending` with
   `trackedDownloadStatus` `ok`), the Fix writes nothing, uses no budget and answers
   `FIX_REFUSED` (`on_its_way`): "A new copy of this episode is already on its way, so nothing was changed." When its
   download has stopped (client status `paused` or `warning`, which is how a stalled torrent reads), waiting would never
   end, so the answer is `FIX_REFUSED` (`download_stopped`), which says so and offers "Ask staff"; nothing is written
   then either. When the queue cannot be read it writes nothing (`ARR_UPSTREAM_UNAVAILABLE`). A failed or import-blocked
   download does not hold a Fix up. A subtitle request does not read the queue. The queue is read twice: when the Fix
   starts, and again right before its row is written, because working out the plan can take up to a minute. The refusal's
   reason reaches the client as `data.refusal`, beside `appCode`. Neither answer is a failure: the dialog shows it as a
   note (on its way) or a warning (stopped), with "Done" in place of the form, because pressing "Submit fix" again could
   only give the same answer. A real failure stays red and keeps the form.
2. **Only the download that imported the current file is marked failed.** The file's own import record in
   `GET /history/series` (`downloadFolderImported`, its `data.fileId`) names the `downloadId`; the record marked is the
   episode's newest grab of that download. The episode's newest grab is never a stand-in for it: it can be the good copy.
3. **When there is no such download, none is marked and nothing is deleted: the Fix only searches.** That covers a
   download already marked failed since its grab (marking it again adds nothing), a file whose import record or grab is
   gone, and an episode with no file. It is recorded as `path_taken = blocklist_search` with a `mark_failed` step that
   says `skipped` and why. Deleting instead was rejected: it would remove a file on less evidence than before.
   The admin list then reads "search only", not "blocklist+search".
   **An episode Sonarr has no grab for at all** keeps the delete path above (AC-08).
   **The one exception is the Language Replace** (DESIGN-055 D-08 rule 4): with no download to mark it still deletes the
   file, because the file was measured to lack the wanted language and a named replacement is in hand before anything is
   removed. Its preview says why nothing is blocked, and the skipped `mark_failed` step records it. When the replacement
   cannot be grabbed, the fallback search is an ordinary one: unless the old download is blocked it can pick the old
   release again, and the result (`mayFindOldRelease`) and the guide say so.
4. The result carries `grabBlocked` and `fileRemoved`, so the guide says only what was done.
5. **What another episode in the same download means (OP1572).** A mark goes by download, and this Fix searches for its
   own episode only. The Fix asks nothing: it reads the download's queue records and works it out (`restOfDownload`). A
   failed record never counts.

   | The other episode's record in that download | What the Fix does |
   | --- | --- |
   | Moving, paused or stalled, also when it names no episode | The download is neither marked nor removed. The bad file is deleted and the episode searched for by id; a skipped `mark_failed` step names the others (`path_taken = delete_search`). |
   | Stuck (finished, not added), and the episode has a file, or another copy moving or stopped in the queue; or the record names no episode, or one Sonarr does not list | It does not count. The download is marked and the episode searched for, as without it. |
   | Stuck, and the episode has no file | The download is marked and the episode searched for, and the other episode is searched for too, if it is monitored and has aired. |

   An episode with several records in the download takes the first row that fits one of them, and one episode in the first
   row decides for the whole download. The queue is read for this in the plan and again right before the row is written.
   When it shows more by then, the plan is made again, or refused if the person had confirmed a preview
   (`FIX_PLAN_CHANGED`); after three times it is refused too.
   - **The search for the others** is a command of its own, sent right after the Fix's search whether or not that one
     went out. One command for all would lose the asked episode's result: Sonarr reports a command by its last episode,
     and an error on one episode skips the rest (4.0.20.3012). It is recorded as the step `search_others`, with the
     episodes by id and label, and those not searched because they are not monitored or have not aired (`notSearched`).
     When Sonarr's Redownload Failed searches for them after the mark (D-25), the step says so and nothing is sent. The
     result names them (`alsoSearched`), or says their search could not be started (`notAlsoSearched`), which does not
     fail the Fix. It also names those not searched for (`packNotSearched`), and the preview and the result say why. Their import does not complete the Fix: `completeFixRequests` leaves them out for a season Fix, and an
     episode's Fix goes by its own episode.
   - **When someone else waits for one of them, staff.** While another open file Fix, or an open Repair Request that
     touches files, waits for such a missing episode, nothing is written (`nothing_safe`), and the answer names it.
   - **What a mark does to the queue.** Marking a grab failed blocks the release and records the failure, but leaves the
     download in Sonarr's queue (`FailedDownloadService.MarkAsFailed` publishes no tracked download, 4.0.20.3012). While
     it is there, Sonarr turns down any release that is no better than it, for every episode in it (`QueueSpecification`).
     For the asked episode that is as it was before OP1572. For the others it means that their search finds only something
     better than the stuck copy, until the download leaves the queue. The preview and the result say that it may find
     nothing. Force Search on such an episode removes the download (DESIGN-055 D-07), also while this Fix is open.
   - **A season Fix** marks by the same rule for a stuck copy: a missing episode of another season, or one that was not
     chosen, is searched for too (its own season search covers the rest), and the pack goes to staff while someone else
     waits for it.

   What follows is for the first row only.
   - **What stops a loop.** The old release is not blocked, so the Replacement Preview (DESIGN-055 D-09) always runs here,
     with the guards off too. The file goes only when Sonarr would take a different release; the same one is told by the
     file's names, by its group, quality and size, and by the name the download was grabbed under. Sonarr's own check
     agrees: while the download is in its queue, it turns down any release for its episodes that is no better
     (`QueueSpecification`, 4.0.20.3012; only `failedPending` is passed over). Each Fix sends one search. A next Fix finds
     the new file's own download and blocks that one as usual.
   - **When nothing safe is left, staff.** The same release again (`same_release`), nothing to replace the file
     (`no_replacement`), or a file that holds another episode as well (`nothing_safe`): nothing is written.
   - **A torrent keeps its files,** so Sonarr can add the old file once more when it next processes that download. The
     replacement was chosen as better than it, so it takes its place when it comes in.
   - **The Language Replace** does the same: the file goes, and the named release takes its place. If that grab fails, the
     fallback search can pick the old release, and the result says so (rule 3).

A failure after the Fix's row was written answers `FIX_RECORDED_FAILED`; `ARR_UPSTREAM_UNAVAILABLE` no longer claims a
record. Season, movie and music Fixes still use the latest grab, and movie and music Fixes do not read the queue.

**A season Fix leaves out an episode whose new copy was already found (2026-12-29, OP1563).** With the guards on or off:

1. **The queue is read first, and again right before the row is written**, every page of it. The downloads to mark are
   resolved before that last read, so a copy grabbed after it is never the one marked. An episode with a copy on its way
   or stopped (rule 1 above; a failed or import-blocked download does not count) is **left out**: its file is not
   deleted, its download is not marked and it is not searched. An episode that shares its file is left out with it. When the queue
   cannot be read, nothing is written. A copy whose record names no episode may hold any episode of its season, or of the
   show when it names no season either. Which episodes to leave out cannot be told then, so nothing is written
   (`on_its_way` or `download_stopped`). An episode's own Fix does not look at such a record. The pages are read in title
   order, since Sonarr's own order (the time left) changes between two pages, and a record met twice counts once.
   Sonarr records a grab in its history before its queue shows it, so an episode whose newest grab is under two minutes
   old has a copy on its way too, unless the queue shows that download as failed or stuck. This comes from the history the
   Fix reads anyway: with the guards off that is the history of the episodes on disk, and the show's only beside a copy.
2. **A copy that turns up while the Fix is planned** is left out as well. If the person had confirmed a preview, the Fix
   refuses instead (`FIX_PLAN_CHANGED`), so nothing happens that was not shown.
3. **A pack is left alone for a left-out episode in two cases only:** it is itself the queued or stopped download, or
   Sonarr's Redownload Failed would search after the mark, which covers every episode the pack was grabbed for (D-25).
   Any other old pack is marked as usual. With the season guard on, the other episodes of a pack left alone are held back
   for an episode Fix; with it off they are searched and their pack is not blocked.
4. **The rest is searched by id.** `SeasonSearch` would search the left-out episodes too, so the Fix sends
   `EpisodeSearch` for the season's other episodes that have a file, or are missing: monitored, and aired by Sonarr's air
   date. An episode with no air date has not aired. The search beside Redownload Failed (D-25) counts the same way.
   With nothing left out it is
   `SeasonSearch`, as before. When every episode on disk has a copy, a Fix of the whole season searches the missing ones
   and marks nothing.
5. **It refuses only when nothing is left**: `FIX_REFUSED` with `on_its_way` or `download_stopped` when every episode it
   would fix has a copy, or when all that is left came in a pack left alone. The second names the episode with the copy.
6. The result says what was done (`grabBlocked`, `fileRemoved`), and the preview (`leftOut`) and the result (`leftOut`,
   `packKept`) name the episodes, and each stopped one offers "Ask staff". The audit trail has a `left_out` step.

**Force Search on a season or a show reads the queue first too (2026-12-29, OP1563; `rollup-search.ts`).** It still
deletes and marks nothing. When the queue cannot be read, nothing is sent.

1. **Nothing of that season or show is queued** (a failed or stuck download does not count): the same `SeasonSearch` or
   `SeriesSearch` as before, so packs are still found. This is one more request to Sonarr than before.
2. **Some episodes have a copy on its way or stopped:** they are left out. The season's other **missing** episodes
   (monitored, aired, nothing on disk) are searched by id in one `EpisodeSearch`. By id Sonarr asks the indexers once per
   episode and finds no packs, so an episode on disk is not searched for an upgrade then, as it would be by a season search.
   **While a season Fix is open on that season, the episodes it acts on are searched too, on disk or not:** a Fix that
   marked the old download failed leaves the bad file in place. They come from the Fix's own record (`actedOnEpisodeIds`:
   the episodes in its `resolve_grab`, `mark_failed` and `delete_file` steps, and `searchEpisodeIds` in its `guard_plan`),
   so an episode it left out, held back or was not asked about is not among them. A row without `searchEpisodeIds`, from
   before it was recorded, is read from its steps alone. Those with a copy stay out. A subtitle request adds none.
3. **A whole show goes season by season, as Sonarr's own show search does** (`SeriesSearchService`, 4.0.20.3012): a season
   with a copy as in rule 2, and every other **monitored** season by its own `SeasonSearch`, complete ones included. With no
   season monitored, the missing episodes are searched by id. That is the queue, the episode list, the series, at most one
   `EpisodeSearch` for the show and one `SeasonSearch` per season.
4. **Nothing is left to search:** nothing is sent, no event is written and no budget is used. The outcome is `on_its_way`,
   or `stopped` when any of the downloads has stopped.
5. **A download that names no episode** may hold any of its season: that season is not searched. When it names no season
   either, nothing is. The result names these in `unplaced`.
6. The result names the episodes left out (`leftOut`), and so does the dialog, with "Ask staff" on a stopped one. Above six
   they are counted by season. It also names the seasons where only missing episodes are searched for (`missingOnly`), and
   says when the ones being fixed are too (`fixing`). After "Search again" on a finished season Fix this list takes the
   place of the Fix's own, so a stopped copy is named once.
7. **One search of several fails:** when Sonarr answers with an HTTP error, the rest are still sent. After a timeout or a
   dropped connection the rest are not tried, because a Sonarr that hangs could hold the request for 30 seconds per season.
   The result names the seasons whose search failed or was not tried (`failed`), as ones that "may not have started". It is
   an error only when nothing could be sent. Either way one warning goes to the server log with the event id, the season
   numbers and the kind of failure (`[force-search] search_failed`).
8. The `search_requested` event is committed before the first command and never changed after it, so it holds what was
   **planned**: `leftOut`, `unplaced`, `plannedEpisodeIds` and `plannedSeasons`. A failure is not in it.
9. The live status (D-20) follows the plan. A season's plan is one command, so a failure there is an error and nothing is
   followed. A show has one headline and no line per season, so a failed season is never shown as searching by itself; when
   nothing is grabbed the headline ends as `nothing_found` after the usual 15 minutes, failed seasons or not.

**The episodes an open one-press Fix holds are left out too (2026-12-29, OP1562, DESIGN-055 D-16, Proposed).** That is every
episode of the file being fixed, and the spare episode it uses. It holds for all three: a season Fix, a Force Search on a
season or show, and a collection's Search Missing.

- They count like episodes with a copy, by the same rules, whether or not a download for them is in the queue. Their state is
  `being_repaired`, whatever the queue says of them, because the queue lists the one-press Fix's own download as a copy.
- A season Fix or a search that leaves out everything answers with that: `FIX_REFUSED` with `being_repaired`, or `on_its_way`
  with the episodes in `leftOut`. No event is written and no budget is used. A collection counts them (`beingRepaired`).
- A Force Search on one of these episodes itself is refused with `being_repaired` while the `import_check` remedy is off. With
  it on, DESIGN-055 D-07 finds the open request and answers.
- With no one-press Fix open on the title nothing changes: the same requests to Sonarr, and one more read of our own database
  (one per 100 titles for a collection).

Known limit: rule 2 does not cover an open Fix of one episode, or a season Fix that completed on its first import while its
other episodes still wait. An episode of those that is on disk is not searched beside a copy.

It does not read the history, so a copy grabbed in the last moments that the queue does not show yet is searched again.

**A collection's "Search Missing" reads the queue first (2026-12-29, OP1571; `collection-arr-search.ts`, DESIGN-043 D-02).**
One `GET /queue` with the ids of up to 100 titles (`getQueueOf`; `seriesIds` and `movieIds` are lists in the source of Sonarr
4.0.20.3012 and Radarr 6.4.4.10685, and the running Radarr, 7.1.2.11103 on 2026-12-29, takes several ids too), 200 records a
page, then each title's own search. The next 100 are read only when the press gets that far:

- A show or movie with nothing queued: exactly the `SeriesSearch` or `MoviesSearch` it sent before.
- A show with copies: rules 2 to 8 above, from that one read. That is the episode list and, unless the whole show is held by
  a download that names no season, the series, then the searches that are left.
- A movie with a copy on its way or stopped: left out. A failed or stuck download is not a copy.
- A title with nothing left to search sends nothing, records no event and uses no budget.
- The queue cannot be read (an error, a timeout, a dropped connection): nothing is sent from there on, the result says so
  (`queueUnread`) and one warning goes to the server log. What an earlier 100 sent stays sent.

*The next press goes on where this one stopped.* A press sends at most 25 searches (`ARR_COLLECTION_FORCE_SEARCH_CAP`).

- The cap counts the searches put on record, sent or failed. A title left out whole does not count, and nor does one that
  fails before its search is on record (its episode list cannot be read): that one stays first in line, so it may not use a
  slot each press. As many of those in a row as the cap stop the press, because the *arr is not answering. So the titles
  behind them are out of reach while there are that many: every press meets those first, one after another.
- The titles go in the order of their last `search_requested` event, by anyone, on any part of the title: never searched
  first, then searched longest ago, then by sort title and id. So the next press starts with the ones the last press did not
  get to. The order is one lookup per title on the ledger's own indexes (measured on 376,500 events: 6 ms for 40 titles,
  76 ms for 800), with no migration.
- The result counts those titles (`notLookedAt`). The dialog says so, and adds "Search again to go on with them" only when
  that is so (`searchAgain`): a search went on record, the queue could be read, fewer titles than the cap failed before
  their search was on record, in a row or not (OP1572), and the hourly budget is not used up. A budget the press
  used up exactly is reported as the hourly limit, because another press would be refused.

For 25 titles with nothing queued that is 26 requests where it was 25. The budget, one event per searched title and
"one title's failure does not stop the rest" are unchanged. The result counts per title what was not searched (`notSearched`:
episodes on their way, stopped, a download that names no episode, seasons whose search failed), and the dialog lists it under "Not searched" (for shows "Not searched, or only in part") with a
link to each title, where its own Force Search says which episodes they are.

**The Repair Guide's guards (ADR-109 C-03, DESIGN-055 D-08, D-09; PLAN-077 P1, 2026-10-12).** For Sonarr and Radarr,
each guard runs only while its remedy is on in the audited `repair_guide_remedies` switch (every remedy ships off, and
with all of them off this flow is exactly as drawn above). With `replacement_preview` or `season_guard` on, the Fix
first reads a plan (`planFix`, also served read-only as `fix.preview`) and refuses before the pending row, so nothing
is written and no budget is used: a delete whose replacement is the Same Release or with nothing acceptable to replace
it, a pack blocklist the person did not choose, a season Fix with nothing safe to do. A season Fix marks only downloads
every on-disk episode of which the person chose. `language_check` refuses a Wrong language Fix when the wanted audio is
already in the file. The rules, and why each is shaped as it is, are DESIGN-055 D-09's P1 decisions.

**Queue-aware Force Search (ADR-109 C-05, DESIGN-055 D-07; PLAN-077 P2, 2026-10-12).** With the `import_check` remedy
on, Force Search on one Sonarr episode or one Radarr movie reads the *arr's queue for that target before it searches
(`fix.searchPlan`, read-only and free; the press sends the plan's digest back to `fix.forceSearch`, which now also takes
`planDigest` and `ontoEpisodeId` and returns `{outcome, eventId, repairRequestId, targetLabel, commandName}`). Nothing
queued searches as drawn above (`outcome: 'searched'`); a download on its way sends nothing; a stuck download gets the
Import Check (T-306), whose import is one Repair Request (`import_download`, DESIGN-055 D-02) with the *arr's own
`ManualImport` command; a failed or defective download is removed with blocklist and `skipRedownload` before the one
search, audited in the same `search_requested` event (`payload.queueRemoval`). The bulk collection search stays
search-only. Repair Requests draw on the same hourly budget (`countRecentFixBudget` counts them), and one open repair
or fix per grain is checked both ways. The decisions are DESIGN-055 D-07's P2 decisions.

**The Episode Re-map (ADR-109 C-02, C-03, DESIGN-055 D-04; PLAN-077 P4, 2026-10-13).** With the `episode_remap` remedy
on, a TV Fix whose file is really another episode of the show ("It's a different episode of this show"), or a season Fix
whose files are all one slot off, does not blocklist or delete anything: the guide plans an Episode Re-map
(`fix.remapSeason`, `fix.remapPlan`, read-only and free) and, on confirm, `fix.remap` moves the existing files onto the
right episodes with Sonarr's own `ManualImport`, one move at a time and highest first, then renames them. It is one
Repair Request (`remap`) on the shared hourly budget, holds the season's grain against any open Fix, and never deletes a
file. The decisions are DESIGN-055's P4 decisions.

**The Release Pick (ADR-109 C-02, C-06, DESIGN-055 D-06; PLAN-077 P5, 2026-10-13).** With the `release_pick` remedy on,
Force Search on one missing episode or a missing movie offers "See every release" (beside its search, and when the search
ends with nothing found), as does each episode a re-map leaves empty. `fix.releaseList` lists every release the *arr's
interactive search returns, with its reasons in plain words, each row Grab, Override (the owner's Q-01 ruling) or Not
allowed; `fix.releaseGrab` grabs the row the person confirmed (`POST /release`). Opening the list and the grab are one
unit each of the shared hourly budget; the grab is a Repair Request (`release_pick`). Fix itself is unchanged. The
decisions are DESIGN-055's P5 decisions.

**The language-aware Wrong language (ADR-109 C-02, C-07, DESIGN-055 D-08; PLAN-077 P6, 2026-10-13).** With
`language_check` on, a Wrong language Fix whose file already has the wanted audio still changes nothing in the *arr. The
guide names the track to pick and, with `audio_preference` on and that language the show's original one, offers to set
the show's preferred audio language in Plex for everyone (`fix.audioPreference`, read-only; `fix.setAudioPreference`, a
Repair Request `audio_preference`, each server read back). With `language_search` on, an episode or movie whose file
lacks it gets the Language Replace instead of the blind search: the plan (`fix.preview` with `wantedLanguage`) shows the
release with that audio that would replace the file, and `create` marks the grab failed (never a pack that also holds
other on-disk episodes), deletes the file and grabs that release (`POST /release`, the plain body), falling back to the
search if the *arr refuses the grab. With no such release nothing is removed; a season is fixed one episode at a time.
The decisions are DESIGN-055's P6 decisions.

Rules already fixed above: mandatory reason taxonomy with `reason_text` iff `other`
(D-09 CHECK), per-requester hourly rate limit — now the requester's ROLE budget (ADR-080 / D-23;
fallback `25`), every step's raw *arr response persisted in `actions_taken`,
any step failure → `failed` + `fix_failed` event. Target validation lives in
`createFixRequest`: sonarr requires an episode target, lidarr an album target, radarr
requires none (`FixTargetRequiredError` otherwise). Admin visibility = `fix.adminList`
(all rows, filterable); users see exactly their own via `fix.myFixes` (R-46).

**Fix targets a single child, never the whole show (owner feedback).** The detail page
renders the live per-episode (sonarr) / per-album (lidarr) list from `ledger.children`
with each child's on-disk state, and the Fix action lives on that row — the dialog
carries that specific episode/album, so a user repairs one broken thing rather than the
whole series. Radarr stays movie-level (the movie *is* the child). The old show-level
Fix button is gone for sonarr/lidarr.

**Force Search — the search-only sibling for MISSING content (D-17).** Content that is
Monitored but has nothing on disk is missing, not broken: it gets a **Force Search**
action, not Fix. Force Search triggers ONLY the owning *arr's search command (episode /
album / movie / whole-series `SeriesSearch`), with **no** `history/failed` (Blocklist),
**no** file delete, and no Fix Reason — a single confirm. It records an audited
`search_requested` `ledger_events` row (source `app`, attributed to the requester) via
the `recordSearchRequest` single-writer, and the `runForceSearch` orchestrator fires the
command after that audit row commits (search-only surface of `@hnet/arr/write`). Force
Search **shares the Fix hourly budget** (`countRecentFixBudget` counts a requester's
`fix_requests` + `search_requested` events against the requester's ROLE budget — ADR-080 / D-23,
superseding the retired flat `FIX_RATE_LIMIT_PER_HOUR`; admins bypass) so the two actions can't be
alternated to dodge R-47. UI rule everywhere
(library list, wanted rows, detail item + each episode/album): **on disk → Fix; not on
disk → Force Search.**

**Amendment (media-hierarchy actions, `feat/hierarchy-actions`) — roll-up scopes above
the child.** Both actions gained a **scope** so a user can act on a whole show / season /
album / artist, not only a single episode/album (owner request). The scope is optional on
`fix.create` / `fix.forceSearch` (omitted ⇒ the legacy per-kind default) and validated by
one shared `resolveSearchTarget` / `resolveFixTarget` (packages/domain `action-scope.ts`)
— the per-kind allow-list of (scope, child, season) tuples.

| Kind | Force Search scopes | Fix scopes |
|---|---|---|
| sonarr | `show` (SeriesSearch), `season` (SeasonSearch `{seriesId, seasonNumber}`), `episode` (EpisodeSearch) | `season`, `episode` |
| radarr | `item` (MoviesSearch — the movie) | `item` |
| lidarr | `artist` (ArtistSearch), `album` (AlbumSearch) | `album` |

- **Force Search** is search-only for every scope (never blocklist/delete). On a season or a show it leaves out the
  episodes with a copy in the queue, which can turn the one command into several (D-15, OP1563) — one audited
  `search_requested` event carrying `payload.scope` + `seasonNumber`. New write methods
  `SonarrWriteClient.searchSeason` and `LidarrWriteClient.searchArtist`.
- **Fix — season roll-up** (`runSeasonFix`, sonarr): resolves each ON-DISK episode's
  latest grab from the *live* per-episode `GET /history?episodeId=&eventType=grabbed`
  endpoint (deliberately reusing the production-verified per-target lookup rather than the
  paged `/history` feed, which would need the integer eventType enum), **blocklists each
  DISTINCT backing grab** (a season pack shares one id — deduped by a `Set`), then fires
  one `SeasonSearch`. No grab records for any on-disk episode ⇒ the AC-08 fallback deletes
  the season's episode files before the search. One `fix_requests` row (scope `season`,
  `target_season` set, child null) is the audit.
- **Whole-show / whole-artist Fix is deliberately NOT offered — Force-Search-only
  (judgment call).** Blocklisting every grab backing an entire series/discography is too
  broad and destructive to expose behind one click; on-disk *repair* stays at
  season/episode (sonarr) and album (lidarr) grain, which already covers the real repair
  need, while whole-show/artist **Force Search** covers the "just search everything" case.
  `resolveFixTarget` rejects `show`/`artist` with `FixTargetRequiredError`.
- **`fix_requests` target semantics (migration 0006):** `target_scope`
  (`item|season|episode|album`) + `target_season`; the open-fix dedupe key becomes
  `(media_item_id, target_scope, target_arr_child_id, target_season)` so two different
  seasons of one show no longer collide (both carry a null child id). `completeFixRequests`
  is unchanged: a season/item fix (null child) still closes on the next matching import
  (loose-but-safe — the imported payload carries `episodeId`, not a season, per D-06).
- **UI:** sonarr episodes render as **collapsible season sections** (collapsed by default;
  each summary is a phone-width touch target showing `Season N` + on-disk/total, with a
  season Force Search and — when the season has anything on disk — a season Fix); the
  whole-show Force Search sits in the section header. Lidarr keeps the flat album list
  (albums are the fix unit — no per-track scope, D-06) plus a whole-artist Force Search.
  `ledger.children` now also returns each child's `seasonNumber` (null for lidarr/radarr)
  so the client can group by season (D-06).

**Discrepancy vs. the verbatim owner request:** the owner said "Force Search per **Song**"
for music, but D-06 fixed the Lidarr granularity at the **album** (the *arr delete/search
unit) — there is no track/song scope in our fix targets. Implemented at album grain + a
whole-artist roll-up, matching the design rather than adding track-level scope creep.
Flagged here and in the PR report for owner sign-off.

**Amendment — uniform availability rule (owner 2026-07-04, after testing v0.3.0).** The
earlier "on disk → Fix; not on disk → Force Search" rule (above) was inconsistent across
grains in the UI (movies offered only one action; on-disk items hid Force Search behind a
Fix-only control). It is superseded by one rule applied at **every** repairable grain
(movie item, episode, season, album): **on disk → BOTH Fix and Force Search available;
not on disk → Force Search only.** Whole-**show** and whole-**artist** roll-ups stay
**Force-Search-only** at any state (Fix needs a repairable grab grain — `resolveFixTarget`
already rejects `show`/`artist`). This is purely a UI-availability change: it adds Force
Search to on-disk movies/episodes/albums/seasons where the UI previously exposed only Fix.
The backend already permits it — `resolveSearchTarget` allows every scope and `runForceSearch`
has no on-disk gate, so force-searching an on-disk item/episode/album was always accepted
server-side (verified: no domain or API change needed). Additionally, the library **list
tiles and wanted rows are now action-free** (no per-tile Fix/Force Search buttons — they
made tiles irregular and invited misclicks, owner screenshot): tiles keep their badges
(kind, on-disk, Wanted/Removed) and are a uniform click-through to `/library/[id]`, where
all actions live.

**Amendment — Library sub-tabs + My Fixes relocation (2026-07-05).** The `/library` page is a
**Movies · TV · Music · My Fixes** sub-tab shell (WAI-ARIA tablist; roving focus + Left/Right
arrow-key movement; the active tab is read from and written to the `?tab=` query param). Rules:

- **Default is Movies; there is NO "All" tab.** An unknown/missing `?tab=` falls back to `movies`.
- **Each media tab scopes the search to one fixed `arrKind`** — Movies→`radarr`, TV→`sonarr`,
  Music→`lidarr` — passed straight into the existing `ledger.search` (which already scopes by
  `arrKind`; no backend change). Per-tab scoped search box (e.g. "Search movies…"), the On-disk
  segmented filter, and the Wanted-only toggle render **only on the three media tabs**.
- **My Fixes** hides the search/On-disk/Wanted controls and renders the caller's fix/force-search
  ledger (`fix.myFixes` — unchanged) inline. This **relocates My Fixes out of the account/user
  menu** (superseding DESIGN-004 D-08's account-menu "My fixes" item); the standalone `/my-fixes`
  route now server-redirects to `/library?tab=my-fixes` so old deep links survive.
- The golden rule (CLAUDE.md hard rule 9 / DESIGN-004 D-14) still holds: switching tabs swaps the
  panel content but never re-orients the surrounding shell. Tiles remain action-free click-through
  to `/library/[id]` (above). The `/library/[id]` detail route and all tile rendering are unchanged.

### D-16 Restore flow (R-50..R-52, AC-09)

Explicitly **not automatic** — no code path triggers Restore but the two admin
procedures; sync never writes to a *arr.

1. **Diff (`restore.diff`, admin, read-only):** fetch the live item list from the target
   instance; index by external id; candidates = ledger rows of that
   `(arr_kind, arr_instance_id)` with `monitored = true` whose external id is absent from
   the live set. Tombstoned rows are *included* (the disaster that lost the *arr DB is
   exactly what tombstoned them — possibly behind the D-14 guard) and badged. Returns the
   preview list `{mediaItemId, title, year, externalId, qualityProfileName, rootFolder,
   arrTags, tombstonedAt?}` — never persisted; R-52's preview is the admin seeing this
   before step 2.
2. **Execute (`restore.execute`, admin):** input is the **explicit `mediaItemIds` list
   the admin approved** (re-validated against a fresh live diff; vanished/now-present
   items are skipped into the report — no TOCTOU re-adds). `startRestoreRun` persists the
   approved preview, then per item:
   - resolve `quality_profile_name` → live profile id (`GET qualityprofile`; no match →
     per-item failure, never a silent default), `root_folder` verified against
     `GET rootfolder`, `arr_tags` labels → live tag ids (`POST /tag` for missing labels —
     the one auxiliary write, part of the sanctioned Restore surface);
   - `POST /series` `{tvdbId, title, qualityProfileId, rootFolderPath, monitored: true,
     seasonFolder, seriesType, tags, addOptions: {monitor: 'all',
     searchForMissingEpisodes: false}}` — or the `/movie` (`tmdbId`,
     `minimumAvailability`, `searchForMovie: false`) / `/artist` (`foreignArtistId`,
     `metadataProfileId`, `searchForMissingAlbums: false`) analogue, kind-specific attrs
     from `arr_attrs`;
   - `recordRestoreResult` appends `{ok, newArrItemId | error}`; success also writes a
     `restored` ledger event and clears the row's tombstone + updates `arr_item_id`.
   Searches are deliberately **off** at add time — a 400-item restore must not carpet-bomb
   the indexers; the *arr's own RSS/missing loop backfills, and the admin can trigger
   searches selectively afterwards (default flagged for owner sign-off: Q-04).
3. **Report:** `finishRestoreRun` closes the run (`completed` /
   `completed_with_errors`); `restore.run` returns preview + per-item results — AC-09's
   success/failure report, durable in `restore_runs` (R-52 audit).

### D-17 tRPC surface additions

Three new routers in `packages/api` (DESIGN-003 reserved `ledger` and `fix`; `restore` is
claimed here as the third Phase 2 name — recorded so DESIGN-003's reservation comment can
be updated when next touched). Conventions carried over: zod v4 inputs, ISO-string
timestamps, `mapDomainErrors`, every mutation through a D-12 writer.

**Deviation from DESIGN-003 D-03 (no pagination):** `ledger.*` lists and `fix.adminList`
are cursor-paginated (`{cursor?, limit ≤ 100}`) — the ledger is 15k+ rows today, not
household-scale. Phase 1 routers are unchanged.

> **Amendment — Library UI shell + `?tab=` query param (2026-07-05).** The `/library` page groups
> these routers into a **Movies · TV · Music · My Fixes** sub-tab shell (D-15 amendment). The
> active sub-tab lives in the **`?tab=` query param** (values `movies|tv|music|my-fixes`, default
> `movies`), **not** in distinct nested route segments. Rationale:
> - **One page, one data client.** All tabs share the same tRPC hooks, search state, and layout
>   frame; a query param swaps the active `arrKind`/panel without a route transition, keeping tab
>   switches instant and the no-reorientation rule (D-15) trivial to honor.
> - **Shareable/bookmarkable + back-button friendly.** `useRouter().replace(..., {scroll:false})`
>   makes each tab a real URL (e.g. `/library?tab=tv`) without a history-entry-per-click storm.
> - **Cheap legacy bridge.** The removed `/my-fixes` route redirects to `/library?tab=my-fixes`
>   (DESIGN-004 D-08/D-11) — a one-line `redirect()` rather than a duplicated page.
> - **Cost:** `useSearchParams()` in a client page needs a `<Suspense>` boundary for `next build`,
>   so the page splits into a thin `LibraryPage` (Suspense) + `LibraryContent` (hooks/UI). Accepted.
>
> Rejected alternative — **`/library/movies|/tv|/music|/my-fixes` route segments:** heavier (four
> route files + shared-layout plumbing) for no user-visible gain over the query param at this
> single-page, four-tab scale; revisit only if a tab ever needs its own server data-loading
> boundary. `ledger.search` already accepts `arrKind` and `fix.myFixes` is unchanged, so the whole
> shell is a **frontend-only** change (no router/domain edit).

> **Amendment — context-aware `/library/[id]` back-link (2026-07-07, ADR-033 Part 2).** The item
> detail page previously hardcoded "← Library". It now renders a **context-aware back affordance**:
> origin surfaces append `?from=<key>` when they link to an item, and the detail page renders
> "← <Label>" from a **fixed dictionary** (`apps/web/lib/back-link.ts`, unit-tested):
> `trash-movies`→"Trash Movies" (`/trash?tab=movies`), `trash-tv`→"Trash TV", `bulletin`→"Bulletin"
> (`/bulletin?tab=messages`), `bulletin-feed`→"Bulletin" (`/bulletin`), `ledger`→"Ledger", and
> **default/absent/unknown → "Library"** (`/library`). Behaviour (`components/back-link.tsx`): when
> the previous history entry is in-app (the Navigation API's `canGoBack`, falling back to
> `history.state.idx` / a same-origin referrer) a click calls `history.back()` so the origin's
> scroll + filters are preserved; otherwise it navigates to the mapped href. The mapping is a
> **closed dictionary, never a raw URL from the query** — so `?from=` can never become an
> open-redirect surface (a garbage key falls to Library). Origin links wired: both trash walls (via
> the corner library-nav icon), the bulletin message chip + feed links, and the ledger title links.
> Frontend-only (no router/domain change).

```ts
// ---------- ledger (authed: browse/search is a Member feature, R-43) ----------
export const ledgerRouter = router({
  search: authedProcedure.input(z.object({
    query: z.string().trim().max(200).optional(),          // title ILIKE / sort_title prefix
    arrKind: z.enum(ARR_KINDS).optional(),
    onDisk: z.enum(['any', 'complete', 'partial', 'none']).default('any'),
    wanted: z.boolean().optional(),                        // shortcut to the D-08 view semantics
    includeTombstoned: z.boolean().default(false),
    cursor: z.string().optional(), limit: z.number().int().min(1).max(100).default(50),
  })).query(/* projected rows {id, arrKind, title, year, monitored, onDiskFileCount,
               expectedFileCount, sizeOnDisk, qualityProfileName, tombstoned} + nextCursor */),

  detail: authedProcedure.input(z.object({ id: z.uuid() }))
    .query(/* full media_item + latest ledger_events page (incl. requested-by displayName
              when attributed) + open/recent fix_requests for the item; a member's fields: D-26 */),

  events: authedProcedure.input(z.object({ mediaItemId: z.uuid(),
      cursor: z.string().optional(), limit: z.number().int().min(1).max(100).default(50) }))
    .query(/* event page for the detail view's "history" tab */),

  children: authedProcedure.input(z.object({ mediaItemId: z.uuid() }))
    .query(/* LIVE proxy (D-06): sonarr episodes / lidarr albums / [] for radarr;
              {arrChildId, label, hasFile, monitored, seasonNumber, episodeFileId} —
              fix target picker. seasonNumber (sonarr; null for lidarr/radarr) groups
              the detail list into collapsible season sections and scopes a season
              roll-up (D-15). episodeFileId (sonarr; null otherwise) is the AC-08
              fallback's DELETE target — see packages/domain/src/media-children.ts */),

  wanted: authedProcedure.input(z.object({ arrKind: z.enum(ARR_KINDS).optional(),
      cursor: z.string().optional(), limit: z.number().int().min(1).max(100).default(50) }))
    .query(/* wanted_items view (D-08), ordered by sort_title */),
});

// ---------- fix ----------
export const fixRouter = router({
  // As-built input (packages/api/src/routers/fix.ts): the ADR-011 media-hierarchy
  // roll-up added `scope` (ACTION_SCOPES = item|show|season|episode|album — the wire
  // accepts the full set for both mutations; the DOMAIN writer does the authoritative
  // per-kind validation) and `seasonNumber` (for scope 'season'). A shared
  // `refineScopeShape` enforces season⇒seasonNumber+no child, episode/album⇒child.
  create: authedProcedure.input(z.object({
    mediaItemId: z.uuid(),
    scope: z.enum(ACTION_SCOPES).optional(),               // omitted ⇒ legacy per-kind default; whole-show/artist rejected by the writer (Force-Search-only, D-15)
    targetChildId: z.number().int().positive().optional(), // episode (sonarr) / album (lidarr); required iff kind needs it (domain-validated)
    seasonNumber: z.number().int().min(0).optional(),      // sonarr season roll-up (scope 'season')
    reason: z.enum(FIX_REASONS),
    reasonText: z.string().trim().min(1).max(500).optional(), // required iff reason === 'other' (zod .refine + D-09 CHECK)
  }).refine(v => (v.reason === 'other') === (v.reasonText !== undefined),
    { error: 'reasonText is required exactly when reason is "other"' })
    .refine(refineScopeShape, { error: 'scope/target/season combination is invalid' }))
    .mutation(/* runFixRequest → D-15 orchestration (resolveFixTarget, action-scope.ts)
                 → returns {id, status, pathTaken, targetLabel} */),

  // Force Search (D-15/D-17, expanded write-back surface per ADR-011): search-only for
  // MISSING content — no reason, no blocklist, no delete. Same scope/season inputs as
  // create, but wider allow-list (whole-show 'show' / whole-artist 'artist' permitted —
  // resolveSearchTarget). Shares the Fix hourly budget.
  forceSearch: authedProcedure.input(z.object({
    mediaItemId: z.uuid(),
    scope: z.enum(ACTION_SCOPES).optional(),               // omitted ⇒ legacy default (radarr item / sonarr whole-series when no child, else episode / lidarr album)
    targetChildId: z.number().int().positive().optional(),
    seasonNumber: z.number().int().min(0).optional(),
    planDigest: z.string().optional(),                      // DESIGN-055 D-07: the confirmed fix.searchPlan
    ontoEpisodeId: z.number().int().positive().optional(),  // D-07 rule 4: "Import this download onto..."
  }).refine(refineScopeShape, { error: 'scope/target/season combination is invalid' }))
    .mutation(/* runForceSearch → recordSearchRequest ('search_requested') + the
                  *arr search command; queue-aware with the import_check remedy (D-15 note above) →
                  returns {outcome, eventId, repairRequestId, targetLabel, commandName} */),

  // Surfaced in the Library **My Fixes** sub-tab (`/library?tab=my-fixes`, 2026-07-05) —
  // relocated out of the account menu (DESIGN-004 D-08). The procedure itself is unchanged.
  myFixes: authedProcedure.query(/* caller's fix_requests, newest first:
    {id, item {title, arrKind}, targetLabel, reason, status, pathTaken, createdAt, updatedAt} */),

  adminList: adminProcedure.input(z.object({
    status: z.enum(FIX_STATUSES).optional(), requesterId: z.uuid().optional(),
    cursor: z.string().optional(), limit: z.number().int().min(1).max(100).default(50),
  })).query(/* all rows + requester {id, displayName} + actionsTaken (raw responses — R-46) */),
});

// ---------- restore (admin-only, R-52) ----------
export const restoreRouter = router({
  diff: adminProcedure.input(z.object({ arrKind: z.enum(ARR_KINDS),
      arrInstanceId: z.string().default('main') }))
    .query(/* D-16 step 1 preview list — live call, not persisted */),

  execute: adminProcedure.input(z.object({ arrKind: z.enum(ARR_KINDS),
      arrInstanceId: z.string().default('main'),
      mediaItemIds: z.array(z.uuid()).min(1).max(10_000) }))
    .mutation(/* startRestoreRun → per-item POSTs (D-16 step 2) → returns {runId};
                 execution is awaited for small sets, chunk-reported via restore.run for large */),

  run: adminProcedure.input(z.object({ id: z.uuid() }))
    .query(/* restore_runs row: status, counts, preview, per-item results (AC-09 report) */),

  runs: adminProcedure.query(/* recent runs, newest first */),
});
```

**Error taxonomy additions** (extends DESIGN-003 D-13's table in place, as it planned):

| Domain error | `appCode` | TRPC code | Thrown by |
|---|---|---|---|
| `FixRateLimitError` | `FIX_RATE_LIMIT_EXCEEDED` | `TOO_MANY_REQUESTS` | `createFixRequest` (R-47) |
| `FixAlreadyOpenError` | `FIX_ALREADY_OPEN` | `CONFLICT` | `createFixRequest` dedupe |
| `FixTargetRequiredError` | `FIX_TARGET_REQUIRED` | `UNPROCESSABLE_CONTENT` | sonarr/lidarr fix without child target |
| `ArrUpstreamError` | `ARR_UPSTREAM_UNAVAILABLE` | `BAD_GATEWAY` | any *arr/Seerr call failure surfaced to the client |
| `RestoreProfileUnmappedError` | `RESTORE_PROFILE_UNMAPPED` | `UNPROCESSABLE_CONTENT` | per-item in execute (also recorded in `results`) |
| `LedgerItemTombstonedError` | `LEDGER_ITEM_TOMBSTONED` | `PRECONDITION_FAILED` | `fix.create` on a tombstoned item (nothing to fix in the *arr) |

### D-18 `packages/arr` — clients, config, secrets

```
packages/arr/                        @hnet/arr (raw-TS workspace package, like siblings)
  src/
    config.ts          arrEnv / assertArrEnv — the env contract below
    http.ts            fetch wrapper: X-Api-Key header, timeouts, retry(2, idempotent GETs only)
    schemas/           zod parsers for exactly the D-02 field sets (sonarr.ts radarr.ts lidarr.ts seerr.ts)
    read.ts            ArrReadClient + SeerrReadClient (everything in D-03's read table)   ← sync, ledger.children, restore.diff
    write.ts           {Sonarr,Radarr,Lidarr}WriteClient (history/failed, file deletes, search commands, add-item, tag) ← ONLY importable by packages/domain fix/restore writers (guard test, D-12)
  __fixtures__/        sanitized recorded GET responses (test strategy)
```

> **The CronJob CLI is NOT in `packages/arr`.** `packages/arr` has no `scripts/`
> directory. As built (Q-07), the runner lives in its **own package `@hnet/sync`**
> (`packages/sync/src/scripts/sync.ts`, plus its orchestrator/adapter/normalizer
> modules — see `packages/sync/README.md` and D-14) so the CLI + orchestration stay out
> of the ACL package. `@hnet/sync` depends on `@hnet/arr/read` + `@hnet/domain` → `@hnet/db`.
> D-14/Q-07 are authoritative on this; the tree above is the ACL adapter only.

Read and write surfaces are **separate entrypoints** (`@hnet/arr/read`, `@hnet/arr/write`)
per ADR-008's enforceability requirement. Zod parsing is `strip`-mode with required
fields only — unknown *arr fields never enter the app (BC-03 ACL).

**Env contract** (per-instance; URLs are non-secret config, keys are secrets):

| Variable | Cluster value (HelmRelease env / ExternalSecret) | Local dev (`.env.local`) |
|---|---|---|
| `SONARR_URL` | `http://sonarr.media.svc.cluster.local:8989` | `https://sonarr.haynesops.com` |
| `RADARR_URL` | `http://radarr.media.svc.cluster.local:7878` | `https://radarr.haynesops.com` |
| `LIDARR_URL` | `http://lidarr.media.svc.cluster.local:8686` | `https://lidarr.haynesops.com` |
| `SEERR_URL` | `http://seerr.media.svc.cluster.local:5055` | `https://seerr.haynesops.com` |
| `BAZARR_URL` (ADR-016 / D-19) | `http://bazarr.media.svc.cluster.local:6767` | `https://bazarr.haynesops.com` |
| `SONARR_API_KEY` / `RADARR_API_KEY` / `LIDARR_API_KEY` / `SEERR_API_KEY` | ExternalSecret (below) | copied from the same 1Password fields |
| `BAZARR_API_KEY` (ADR-016 / D-19) | ExternalSecret (below) | copied from the same 1Password field |

> **Bazarr is not an *arr.** `BAZARR_URL`/`BAZARR_API_KEY` are read by a **separate**
> `assertBazarrEnv` (not `assertArrEnv`, whose `ARR_SERVICES` set is untouched), so sync —
> which never calls Bazarr — is not forced to carry the key. `assertBazarrEnv` is part of the
> fix/restore client bundle env (`arrClientBundleFromEnv`); `BAZARR_URL` defaults to the
> in-cluster service DNS, `BAZARR_API_KEY` is required. The Bazarr client uses base path
> `/api` (no `v3`) and auth header `X-API-KEY` (exact casing, unlike the *arr `X-Api-Key`).

These are server/CronJob-only values — they never reach client bundles, and the
`*.haynesops.com` dev URLs are backend config, not user-facing links (R-14 untouched; the
catalog CHECK still guards everything user-visible).

**ExternalSecret additions (haynes-ops, `kubernetes/main/apps/frontend/haynesnetwork/app/externalsecret.yaml`)** —
sources verified against the live cluster's existing ExternalSecrets in ns `media`:

| Secret key | 1Password item → field (`HaynesKube` vault) |
|---|---|
| `SONARR_API_KEY` | `media-stack` → `SONARR_API_KEY` (property already consumed by the media-ns `sonarr` ExternalSecret) |
| `RADARR_API_KEY` | `media-stack` → `RADARR_API_KEY` (same pattern) |
| `LIDARR_API_KEY` | `lidarr` → `LIDARR__AUTH__APIKEY` (the `lidarr` item is whole-item-extracted in ns `media`; we map the field to the clean name) |
| `SEERR_API_KEY` | today only exists as `HOMEPAGE_VAR_SEERR_API_KEY` (whole-item extract feeding `homepage-secret`, ns `frontend`); recommend the owner add a canonical `SEERR_API_KEY` field to `media-stack` — Q-06 |
| `BAZARR_API_KEY` (ADR-016 / D-19) | `media-stack` → `BAZARR_API_KEY` (Bazarr's own `config.yaml` `auth.apikey`; add the field to the item if absent). The haynesnetwork ExternalSecret already `dataFrom: extract: media-stack`, so it resolves once the field exists. Deploy wiring lands with the cluster change, not here. |

### D-19 Subtitle Fix via Bazarr (ADR-016)

The Fix reason `missing_subtitles` is **not a bad grab** — the media file is fine, only its
subtitles are missing. ADR-016 routes it to **Bazarr** (the estate's subtitle manager)
instead of the ADR-007 blocklist/delete + re-grab paths, adding a new FixPath
`bazarr_subtitle`.

**`runFixRequest` reason branch — placement.** In `packages/domain/src/fix-flow.ts`, after
the item load + `resolveFixTarget` but **before** the `scope === 'season'` → `runSeasonFix`
branch, a `if (input.reason === 'missing_subtitles') return runSubtitleFix(...)` short-circuit
diverts the flow. It sits before the season branch on purpose: a **season-scoped**
`missing_subtitles` fix must NOT fall into `runSeasonFix`'s blocklist/delete path —
`runSubtitleFix` handles episode **and** season scope uniformly via the single series-level
Bazarr call. `runSubtitleFix`:

1. guards kind ∈ {sonarr, radarr}, else `SubtitleFixUnsupportedError` — thrown **before**
   `createFixRequest` so no orphan `pending` row is left (Music never reaches here in normal
   use: the reason is not offered and the router rejects it);
2. resolves the display label read-only (sonarr episode → `listMediaChildren`; season →
   `Season N`; radarr → null, the movie is the target);
3. `createFixRequest` — the `pending` row + `fix_requested` event commit in one tx **before**
   any Bazarr call (D-09 crash-safety), reason `missing_subtitles`, `path_taken` null;
4. Bazarr **pre-read** (audit color — which languages are missing) then the **PATCH** search;
5. `recordFixAction` → `actioned` (`path_taken='bazarr_subtitle'`, step entries appended to
   `actions_taken`) then `search_triggered` — the resting state (fire-and-forget).

Any Bazarr `ArrError` reuses the existing `fail(...)` helper → `failed` + `fix_failed` +
`ArrUpstreamError` (D-17 / BAD_GATEWAY, `FIX_RECORDED_FAILED` since OP1559). Bazarr down = subtitle fix fails, no file touched
(fail-closed).

```mermaid
sequenceDiagram
    actor U as User (Member)
    participant W as apps/web (fix router)
    participant D as packages/domain
    participant B as Bazarr (via @hnet/arr)

    U->>W: fix.create { mediaItemId, targetChildId?/scope, reason: 'missing_subtitles' }
    W->>D: runFixRequest → reason branch → runSubtitleFix (kind guard: sonarr/radarr only)
    D-->>W: fix_requests row (pending) + fix_requested event  [one tx, before any Bazarr call]
    alt radarr (movie)
        W->>B: GET /api/movies?radarrid[]=<movieId>            (pre-read: missing languages)
        B-->>W: { data: [{ radarrId, missing_subtitles }] }
        W->>B: PATCH /api/movies?radarrid=<movieId>&action=search-missing
        B-->>W: 204 (queued)
    else sonarr (episode → pre-read; episode OR season → series-level search)
        opt episode scope
            W->>B: GET /api/episodes?episodeid[]=<episodeId>   (pre-read: missing languages)
            B-->>W: { data: [{ sonarrEpisodeId, missing_subtitles }] }
        end
        W->>B: PATCH /api/series?seriesid=<seriesId>&action=search-missing
        B-->>W: 204 (queued)
    end
    W->>D: recordFixAction → actioned (path=bazarr_subtitle) → search_triggered
    W-->>U: "Bazarr is searching for and downloading subtitles — the media file is untouched."
    Note over D,B: NO blocklist, NO file delete, NO *arr *Search command. Fire-and-forget:<br/>the fix rests at search_triggered and never auto-completes (completeFixRequests excludes it).
```

**Bazarr client (`@hnet/arr`).** `BazarrClient` (`@hnet/arr/read`) and `BazarrWriteClient`
(`@hnet/arr/write`, so the D-12 write-import confinement holds unchanged) both construct
`ArrHttp` with base path `/api` (no `v3`) and the `apiKeyHeader: 'X-API-KEY'` override (exact
casing, unlike the *arr `X-Api-Key`). `ArrHttp` gained `PATCH` in its method unions and an
optional `apiKeyHeader` (default `X-Api-Key`). Reads consume only the subset in
`packages/arr/src/schemas/bazarr.ts` (envelope `{data: [...]}`; movie: `radarrId`, `title`,
`missing_subtitles[{code2,name,forced,hi}]`; episode: `sonarrSeriesId`, `sonarrEpisodeId`,
`season`, `episode`, `title`, `missing_subtitles`) — BC-03 ACL. The bundle
(`ArrClientBundle`) gains `read.bazarr` + `write.bazarr`; `arrClientBundleFromEnv` builds them
via `assertBazarrEnv` (D-18).

**Per-kind reason offer rule.** `FIX_REASONS` is **unchanged** (all six values still valid).
`fixReasonsForKind(kind)` (`packages/domain/src/fix-reasons.ts`) returns all six for
sonarr/radarr and the five-minus-`missing_subtitles` set for lidarr. The web layer carries a
**framework-free mirror** in `apps/web/lib/media.ts` (repo convention: `lib/media.ts` never
imports `@hnet/domain`); the Fix dialog's reason list is `fixReasonsForKind(item.arrKind)`, so
Music never renders the "Missing subtitles" radio. The domain guard
`SubtitleFixUnsupportedError` (→ TRPC `UNPROCESSABLE_CONTENT`, appCode
`SUBTITLE_FIX_UNSUPPORTED`) is defense-in-depth.

**`completeFixRequests` exclusion (correctness).** A subtitle fix produces no `imported`
event, so it must never be auto-completed. Worse: a movie/season subtitle fix has a **null**
`target_arr_child_id`, and the completer matches any import on the item when the child is null
— so an unrelated later import (a normal re-grab of another file) would spuriously flip the
subtitle fix to `completed`. The completer's `open` query now filters
`path_taken IS DISTINCT FROM 'bazarr_subtitle'`; subtitle fixes rest at `search_triggered`.

**No dynamic hint under the reason radios (ADR-015 / hard rule 9).** The reason set is fixed
by kind **at dialog-open** and never changes on interaction, so there is no
reflow-on-interaction. Selecting `missing_subtitles` adds **no** field or hint — a dynamic
hint would reflow the dialog and was rejected. The Bazarr copy appears only in the post-submit
`done` block ("Bazarr is searching for and downloading subtitles — the media file itself is
untouched."), a three-way with the blocklist/delete copy.

**Env contract.** `BAZARR_URL` (defaulted) + `BAZARR_API_KEY` (required) via `assertBazarrEnv`
(D-18 table above). Migration `0009` relaxes the `fix_requests_path_enum` CHECK for
`'bazarr_subtitle'` (D-13). e2e adds a stub Bazarr server (`apps/web/e2e/support/stub-bazarr.ts`)
wired into the harness so `pnpm dev:local` and the Playwright suite drive the subtitle Fix
hermetically.

### D-20 Action-feedback progress model (ADR-028, PLAN-015)

The layer between `search_triggered` and `completed`: a **read-only, poll-on-demand projection**
that turns a Fix row (or the latest Force-Search event) + the *arr's live download queue + the
sync-ingested ledger milestones into a user-facing **Action Progress Phase** (T-90). Nothing here
writes; `FIX_STATUSES`/`LEDGER_EVENT_TYPES` are unchanged — no migration.

**The phase state machine (nine phases).**

```
searching → queued → grabbed → downloading → importing → completed        (the happy path)
     └──────────────────────────── nothing_found | stalled | failed        (the never-stuck terminals)
```

- `searching` — the wire-ack (the mutation resolved; the *arr accepted the command).
- `queued` — a queue record exists but the client is waiting (`status ∈ {queued,delay,paused}`, or a
  transient warning).
- `grabbed` — a `grabbed` milestone landed but the target isn't in the queue yet.
- `downloading` — a live queue record is pulling bytes; `progressPct = round((size - sizeleft)/size·100)`,
  `etaSeconds` from `estimatedCompletionTime`.
- `importing` — `trackedDownloadState ∈ {importing, importPending}`.
- `completed` — a matching `imported` milestone (or the durable row already `completed`).
- `nothing_found` — no grab + no queue record within the **15-min found-nothing window**.
- `stalled` — a non-terminal action past the **45-min stalled threshold** with no activity, OR a live
  record with `trackedDownloadStatus:'error'` / `importBlocked` / `importFailed` (immediate). Carries a
  retry affordance (re-issue the same action). When an open request still holds the episode, "Ask staff" stands in the
  retry's reserved place instead (DESIGN-055 D-15, OP1559).
- `failed` — the fix row is `failed`, or a `download_failed` milestone with an empty queue.

**Derivation table** (single target — `(row status | search event) × queue × history → phase`, in
precedence order; `derivePhaseForTarget` / `phaseFromQueueRecord` in
`packages/domain/src/action-progress.ts`):

| Condition | Phase |
|---|---|
| fix row `status = failed` | `failed` |
| fix row `status = completed` OR a matching `imported` milestone | `completed` (pct 100) |
| `path_taken = 'bazarr_subtitle'` | `searching` ("subtitles requested"; never stalls) |
| `download_failed` milestone + empty queue | `failed` |
| queue record `trackedDownloadState ∈ {failed, failedPending}` / `status = failed` | `failed` |
| queue record `trackedDownloadStatus = 'error'` | `stalled` (message) |
| queue record `trackedDownloadState ∈ {importing, importPending}` | `importing` |
| queue record `trackedDownloadState = imported` | `completed` |
| queue record `trackedDownloadState ∈ {importBlocked, importFailed, ignored}` | `stalled` (message) |
| queue record `status ∈ {queued, delay, paused}` | `queued` |
| queue record downloading (`status`/`state = downloading`) | `downloading` (pct, eta) |
| queue record `status = completed` (download done) | `importing` |
| no queue, a `grabbed` milestone, silent < 45 min | `grabbed` |
| no queue, a `grabbed` milestone, silent ≥ 45 min | `stalled` |
| no queue, no grab, age < 15 min | `searching` |
| no queue, no grab, age ≥ 15 min | `nothing_found` |

**The queue client (D-03 Queue row).** `getQueue(parentId?)` on the Sonarr/Radarr/Lidarr read
clients (`packages/arr/src/read.ts`), `GET /api/v3|v1/queue` filtered server-side by
`seriesIds`/`movieIds`/`artistIds` (**verified live 2026-07-07**; the app pod read the real queues
read-only). `queueRecordBaseSchema` (`schemas/common.ts`) zod-schemas only the consumed subset
(BC-03 ACL). Read side only — the D-12/D-18 `@hnet/arr/write` confinement is untouched.

**The projectors + procedures.** `computeFixProgress({fixRequestId, requesterId, requesterIsAdmin})`
and `computeSearchProgress({mediaItemId, scope, targetChildId?, seasonNumber?, requesterId, …})`
(`packages/domain/src/action-progress.ts`) each do exactly **one** live *arr read (the queue) + one
cheap `ledger_events` read of the milestones, then derive. Surfaced as tRPC **queries**
`fix.progress` / `fix.searchProgress` (`authedProcedure`; own-fix/own-search or admin, else
`NOT_FOUND` — no leak; kept on the fix router, which already owns `forceSearch`). Errors flow through
`mapDomainErrors` (`ARR_UPSTREAM_UNAVAILABLE` on a queue read failure — fail-closed to a transient
phase, never a false terminal).

**The client poll contract (for the Fable UX follow-up).** The browser polls the progress query via
`refetchInterval` **only while a progress surface is mounted and the phase is non-terminal**; it stops
on a terminal phase or when the surface unmounts. No server-side poller, no cron, no webhook/SSE in v1.

**Projection vs. authority (mermaid, read-only — mirrors D-15 but never mutates):**

```
client ──poll──▶ fix.progress / fix.searchProgress
                        │
                        ├─▶ arr.read.<kind>.getQueue(parentId)     (the one live *arr read)
                        └─▶ ledger_events (grabbed/imported/download_failed since the anchor)
                        ▼
                 derivePhaseForTarget → Action Progress Phase
```

The derived `completed` may lead the durable row: the projection reads a matching import live, before
`completeFixRequests` (D-15) flips `fix_requests.status` on the next sync. The cron matcher stays the
durable writer; the phase is a view. `computeFixProgress` treats the row's own terminals as authority.

### D-21 Roll-up cascade + the UI feedback states (ADR-014/015 discipline)

**Per-child mapping.** For a season / artist action the projector resolves the touched children via
`listMediaChildren` (D-06) — episodes filtered to `MediaChildTarget.seasonNumber` for a season; the
artist's albums for an artist — maps each child's queue records (keyed on `episodeId`/`albumId`) +
milestones to a per-child phase, and returns `perChild: [{childId, label, phase, progressPct}]`. The
**headline** phase is the **least-advanced non-terminal** child (`rollupHeadlinePhase`); all-terminal
resolves to `completed` if any child imported, else `stalled`, else `nothing_found`. Overall
`progressPct` sums size/sizeleft across every child's queue records. A whole-show Force Search is a
headline over the series queue (no per-episode fan-out — too many episodes). A season or show search that left episodes
out (D-15, OP1563) follows only the episodes it searched: the copies it found in the queue are not its progress.

**The wire contract for the Fable UX agent** (`ActionProgress`):

```ts
{ phase: 'queued'|'searching'|'grabbed'|'downloading'|'importing'
        |'completed'|'nothing_found'|'stalled'|'failed';
  progressPct?: number;   // 0–100, from size/sizeleft
  etaSeconds?: number;    // downloading only, from estimatedCompletionTime
  perChild?: { childId: number; label: string; phase: ActionPhase; progressPct?: number }[];
  message?: string; }     // the stall/terminal reason
```

**The UI states (SHIPPED 2026-07-07 with the backend vertical's UX follow-up).** The
`@hnet/ui` `PhaseChip` + `ProgressMeter` primitives (structure only; tones ride the token palette
incl. the new `--color-progress` "in motion" blue) render in three surfaces:

- **The dialogs** (`fix-dialog.tsx` / `force-search-dialog.tsx`): after submit the `done` block is a
  live `ActionProgressBlock` — chip headline, Seerr-style meter (percent + "~4 min left" ETA while
  downloading; indeterminate shimmer while searching/queued), plain-language copy per phase, a
  reserved retry slot that fills in on the never-stuck terminals, and the expandable per-child
  roll-up for season/artist scopes. Bazarr subtitle fixes keep the static fire-and-forget copy
  (nothing in the *arr pipeline to watch).
- **The item's action slots** (`item-detail.tsx` `ActionSlot`): while an open fix (or a
  session-submitted force search) targets a grain, the slot renders the live chip IN PLACE of the
  buttons — the anti-mashing lock is finally visible, and the `FixAlreadyOpenError` click can no
  longer happen. Buttons re-arm on `completed`/`failed`; on `nothing_found`/`stalled` (the fix row
  is still open server-side, so a fresh Fix would only 409) the chip pairs with the re-enabled
  Force Search as the retry, or with "Ask staff" where that could only be refused (DESIGN-055 D-15). Someone ELSE's open fix shows a static "Fix in progress" chip (the
  progress query is own-or-admin — never polled cross-user). Force-search locks are session-scoped
  (no durable row to rediscover on reload — accepted v1 trade-off).
- **My Fixes** (`my-fixes-panel.tsx`): in-flight rows (bounded to the newest 8) poll at the slow
  table cadence and show the compact chip + mini-meter; terminal rows keep the static badge and
  are never polled.

**Poll cadence (decided):** 2.5 s while `grabbed`/`downloading`/`importing`, 5 s while
`searching`/`queued` (8 s in the My Fixes table), stop on terminal or unmount; a failed status
check shows a transient warning chip and keeps retrying. **Test hook:** the found-nothing/stalled
windows accept `ACTION_FOUND_NOTHING_WINDOW_MS` / `ACTION_STALLED_THRESHOLD_MS` env overrides
(e2e/dev-local only — 30 s in the harness; the prod constants stand, ADR-028 C-06).

**Hard rule 9 (ADR-015):** progress renders in **reserved space** and deepens color / advances a
meter but **never** reflows or reorients neighbors — the action slot reserves width for the widest
state ("Downloading 100%" / "Nothing found" + retry), exactly as the ConfirmButton reserves the
armed-label width (ADR-014); the chip percent rides reserved tabular numerals; the e2e suite
asserts the locked row's bounding box is byte-identical across a phase transition. The
Fix/Force-Search entry points stay `Modal`s (multi-field/explanatory), never `window.confirm`.

**e2e.** `apps/web/e2e/support/stub-arr.ts` gains a scriptable `GET /api/v3/queue` + a `POST
/_stub/queue` control (server-side filtered by the parent id) so a Playwright spec can drive
queued → downloading → importing → empty-after-import deterministically once the UX lands.

### D-22 Season posters + episode thumbnails from the matched Plex title (ADR-048, PLAN-030)

The show-detail Seasons table gains ART, sourced from the EXACT Plex title the ledger item matched to
(ADR-047 `media_plex_matches`) — the same poster/still a user sees in Plex, served through the ADR-041
transcode proxy. No new external API (no TMDB stills); read-only.

- **Server (`@hnet/api`).** `resolveArtMatchForItem(db, gate, mediaItemId)` (`library-access.ts`) → the FIRST
  accessible match's `{serverSlug, ratingKey}` (same accessibility filter/ordering as `resolvePlexPlayTargets`;
  null when unmatched OR the caller can access none of its libraries). Two READ-ONLY ledger endpoints navigate
  the matched title on that server: **`ledger.plexSeasons({mediaItemId})`** → the show's season children →
  `{seasonNumber (Plex index), posterUrl}[]` (+ `available`); **`ledger.plexEpisodeArt({mediaItemId,
  seasonNumber})`** → the season whose `index === seasonNumber` → its episode children → `{episodeNumber (Plex
  index), stillUrl}[]` (+ `available`), fetched LAZILY per expanded season (a huge season never pulls art up
  front). Both re-gate the item (`itemAccessById` → NOT_FOUND for a hidden item) and degrade to
  `available:false` (no icons) on unmatched / inaccessible / Plex-unreachable — never a crash. `posterUrl` /
  `stillUrl` are **signed, item-scoped** `/api/library/plex-art` URLs (ADR-048): an HMAC over
  `(mediaItemId, serverSlug, thumb, size)` binds the thumb to the accessible item it was read for, so the
  proxy can transcode without re-reading Plex yet cannot be pointed at an inaccessible sibling title
  (THE INVARIANT). `ledger.children` now also returns `episodeNumber` (the Sonarr episode number) as the
  merge key.
- **Client (`item-detail.tsx`).** The sonarr season `<details>` becomes controlled (`openSeasons`) so each
  expanded season lazily loads its episode stills. Each season `<summary>` shows a small 2:3 poster
  (`.season__poster`, `MediaPoster` in `poster` shape) when `plexSeasons` has art for that season number —
  a reserved box (ADR-015 reflow-free); no icon when absent (PLAN-030 Q-01/Q-02). Each episode row
  (`childRow`) reserves a 16:9 still (`MediaPoster shape="still"`, the SAME reveal the Peloton drill-in uses —
  DESIGN-017 D-09 — not reinvented), merged onto the *arr row by `(seasonNumber, episodeNumber)`; a row with
  no Plex still keeps the tinted box, and when the show is unmatched no still box renders at all (the pre-030
  layout). Static rows — the still fades in over its reserved box, never re-orienting neighbors (ADR-015). No
  new hex (`.season__poster` / `.child-row .epi-still` reuse the token palette).
- **Correlation caveat.** A Sonarr↔Plex episode-number divergence just yields no still for that row (tinted
  box) — never a wrong thumb. Specials/Season-0 with no Plex art → no icon.

### D-23 Per-role media-action budget — the flat constant becomes role-resolved (ADR-080, PLAN-041 Gap B)

The arr pool's flat `FIX_RATE_LIMIT_PER_HOUR = 25` is retired for a PER-ROLE budget — the one mechanism
every media family draws (the books pool too — DESIGN-033 D-11; the coming ytdl leg — ADR-080 C-06). The
recovered owner ruling is binding: **no permission gating on Fix / Force Search — everyone can Fix; the
per-role rate limit governs** (a stricter Default is an owner act in /admin, not a release act).

- **Table + resolver.** New `role_media_action_budgets` (`role_id` PK/FK → roles, `fix_per_hour` int
  CHECK 0..1000; migration 0073). `effectiveMediaActionBudget(roleId | role)` resolves, in order:
  admin ⇒ **bypass** (returns unlimited — D-09 unchanged) → the role's row → **fallback 25** (today's
  constant). NO seed rows: absence IS today's behaviour, so deploy is zero-change.
- **Draw sites unchanged in mechanic.** `createFixRequest` (D-09) and `recordSearchRequest` (D-17) still
  count `countRecentFixBudget` (the SHARED arr-pool counter — Fix + Force Search, one advisory-lock key)
  under the same transaction; only the number they compare against is now the role's resolved budget.
  A budget of **0 blocks** that role's non-admin arr actions (ADR-080 C-05, the emergency lever).
- **Writer + surface.** The single-writer `setRoleMediaActionBudget` upserts the row AND co-writes an
  `update_media_action_budget` permission_audit row (before/after) in the SAME tx (hard rule 6); the
  Admin role has no editable budget (ROLE_IMMUTABLE). A per-role numeric control on /admin → roles
  (beside Books actions; Admin shown as implicit Unlimited) writes it via `roles.setMediaActionBudget`.
  The "limit reached" copy states the role's number, not a constant (C-07; owner copy rules).

### D-24 Attaching *arr history that arrived before its title row

**Problem (measured on the live ledger, 2026-10-03).** The incremental poll (D-14) runs far more often
than the full sync, which is the only writer that creates `media_items` rows. A title added to an *arr
and grabbed between two full syncs therefore has its `grabbed` / `imported` / `download_failed` /
file-`deleted` history ingested while no row exists, and those events land with `media_item_id =
NULL`. Only Seerr `requested` events were ever re-resolved (`backfillEventAttribution`), so every
other orphan stayed orphaned: 8,885 *arr history rows, among them 2,491 Sonarr, 166 Radarr and 28
Lidarr grabs. Per-title history (`ledger.events`, the Release Block's `ledger_grab` identity source,
anything counting re-downloads) under-counted those titles. The rows still carried everything needed
to attach them: `payload.arrInstanceId` plus the *arr's own target id (`seriesId` / `movieId` /
`artistId`, D-07).

**Decision.** A new single-writer `relinkArrHistoryEvents` (`packages/domain`, `ledger-ingest.ts`)
re-runs the ingest-time match once the row exists:

- Match key: `(ledger_events.source, payload.arrInstanceId, payload.seriesId | movieId | artistId)`
  → `media_items (arr_kind, arr_instance_id, arr_item_id)`, the same key `mediaItemIdsByArrItemId`
  uses at ingest. The triple is UNIQUE (D-05), so a match is never ambiguous. Child ids (`episodeId`,
  `albumId`) stay payload data; the FK is the parent title (D-06).
- Scope: every *arr source (`sonarr`, `radarr`, `lidarr`), every history event type, rows with a
  `source_event_id` (history, never the tombstone pass's always-linked `item_removed` rows), whoever
  asked for the title. Seerr `requested` rows stay with `backfillEventAttribution`.
- Tombstoned rows match, as they do at ingest: history may reference a title that has since left
  the *arr. A re-added title is covered too: the full sync re-matches its row by external id and moves
  `arr_item_id` to the new *arr id (D-14 step 3b), and the new id's orphaned grabs then attach.
- One `UPDATE … FROM media_items` statement: atomic, and idempotent by construction (an attached row
  no longer matches `media_item_id IS NULL`). A row whose title never reaches the ledger (added and
  removed between two full syncs) stays NULL without error. The payload id is compared as text
  (`arr_item_id::text = payload->>key`), so a malformed payload value can never fail the statement.
- Runs as a sync post-step on every `full` and `incremental` run, before `backfillEventAttribution`
  and `completeFixRequests` (so a newly attached import can close an open fix in the same run).
  Isolated like every post-step: a failure is logged and reported (`historyRelinkError`) and never
  fails the run. The per-kind count is reported as `SyncReport.historyRelink` and logged when non-zero.
- No separate backfill: the first run after deploy attaches every existing orphan whose title row now
  exists (8,883 of the 8,885 measured, in about 50 ms on the live database).

The ledger stays a synced copy of the *arrs (hard rule 4): the relink only re-reads what the *arr
already reported and writes nothing back. A rebuilt *arr that reissued old internal ids could, in
principle, attach a pre-rebuild orphan to a new title holding the same id; the ingest-time lookup has
the same exposure, and the *arrs' ids are never reused otherwise, so no extra guard is added.

### D-25 One search per Fix (2026-10-03, issue #646, the ADR-098 principle)

**Problem.** The primary path (D-15, AC-07) marks the grab failed with `POST /history/failed/{id}`, then sends
its own search command. Upstream (`HistoryController.MarkAsFailed` → `FailedDownloadService.MarkAsFailed(id)`,
Sonarr v4.0.20, Radarr v6.4.4, Lidarr v3.1.6) that publishes the *arr's DownloadFailedEvent with
`skipRedownload = false`, and the endpoint takes no parameter to change it. `RedownloadFailedDownloadService` then
searches by itself unless the *arr's Redownload Failed is off, or the grab came from an interactive search
(`data.releaseSource = InteractiveSearch`) while its interactive-search twin is off. All three *arrs ran it on, so
every primary-path Fix searched the indexers twice. ADR-098 turns it off in Sonarr and Radarr; Lidarr keeps it on.

**Decision: the Fix skips its own search when the *arr's will happen** (`arrSearchesAfterMarkFailed`, `fix-flow.ts`).

- Before the mark, the Fix reads `GET /config/downloadclient` (`getDownloadClientConfig`) and records it as the step
  `redownload_check` (`autoRedownloadFailed`, the interactive twin, the grab's `releaseSource`, and `arrSearches`).
  A failed read fails the Fix before anything is marked or searched (`failed`, nothing changed; the person retries).
- When the *arr will search: the mark is the one search trigger. The Fix sends no command and records
  `trigger_search` as `skipped: true, searchedBy: <kind>`; the status still moves to `search_triggered`, because a
  search was triggered. The *arr's search always covers the Fix's target: the grab's own episodes, movie or albums
  (a season or an artist search when the grab was all of it).
- When it will not: the Fix sends its one search, as before.
- The season roll-up marks **one record per distinct download** (keyed by `downloadId`; a record without one stands
  alone). Sonarr writes one grabbed record per episode, so a season pack's episodes have different history ids and
  one download; marking each of them published the download's failure once per episode (a blocklist entry each, and
  with Redownload Failed on a search each). The old "a season pack shares one id" premise was wrong.
- Season search: if the *arr searches after none of the marks, the SeasonSearch as before. If it searches after some
  or all, its search covers every episode of each such download (upstream: every grabbed record of the downloadId),
  so the Fix sends one EpisodeSearch for the season's other episodes: on-disk episodes of the other downloads or with
  no grab, and missing episodes, unless one was grabbed in a covered download (read from its grab history). Nothing
  left: no command, recorded as skipped. A failed coverage read after the marks fails the Fix (`resolve_coverage`)
  and searches nothing more; the *arr is already searching its part. The advisory review of PR #651 asked for the
  missing episodes, which the old SeasonSearch covered.
- The fallback path (no grab, D-15 AC-08) marks nothing, so it always sends its own search.

**Why not the other option.** Passing `skipRedownload` and always searching from the Fix (the janitor's choice in
ADR-098, DESIGN-046 D-23 rule 5) is not available here: only the queue removal (`DELETE /queue/{id}`) takes it, and a
Fix acts on an imported file's grab, which is no longer in the queue. Reading the setting is the only way to get one
search, and it keeps the Fix right whatever the setting is: Sonarr and Radarr search from the Fix once ADR-098's
change lands, Lidarr searches from its own handling.

### D-26 The fields a member gets (2026-12-31, OP1615)

A member's answer holds what the pages show. Admins get the whole record. The filter sits in the answer
(`packages/api/src/member-fields.ts`), and the stored data stays whole, because Fix completion, the Release Block and the
storage reports read it.

| Answer | A member gets |
|--------|---------------|
| `ledger.detail`, `ledger.events`: an event's `payload` | `sourceTitle`, cut to the file name when it is a path, and `message` of our own `fix_failed`. |
| `ledger.detail`: `rootFolder` | `null`, and the title page has no Root folder line. |
| `ledger.detail`, `trash.pending`: `arrTags` | The tags that do not stand for a person. Who asked for a title comes from `requesters` and `requestedByDisplayName`. |
| `trash.activity`: `payload` | `{}`. The page shows the title and the text. |
| `activity.list`: `downstreamUrl` | `null`, as `activity.failure` already answers. |

- **The payload is an allow-list.** A new payload field reaches members only when it is added to `memberEventPayload`.
- **`message` is safe to show because every writer uses a fixed sentence:** the four places in `fix-requests.ts` that
  store one take it from `episode-fix-search.ts`. A writer that stores another service's text needs another field.
- The release list ("See every release", DESIGN-055 D-06) keeps naming the indexer for everyone who may open it.

## Alternatives considered

- **Synced child table for episodes/albums** — rejected (D-06): ~100k+ rows mirroring
  state the fix flow must re-check live anyway; live proxy + denormalized target columns
  cover fix, events, and display. Revisit only if episode-level wanted browsing becomes a
  requirement (Q-05).
- **`wanted_items` as a synced table** from `wanted/missing` — rejected (D-08): duplicates
  40k+ *arr rows with zero attribution/DR value; the T-27 definition is derivable from
  `media_items` fields we already sync.
- **In-process sync interval** — rejected (D-14 table): multi-replica duplication,
  restart-mid-run loss, request-path contention; CronJob reuses the proven
  migrator-subtree image pattern.
- **`arr_instances` registry table** — rejected (D-05): env is the config authority
  (12-factor, matches DESIGN-002's env contract style); a table would drift from env.
- **Hard-deleting vanished items** — rejected (D-05): destroys R-41 deletion history and
  the R-50 restore source; tombstones + the D-14 guard keep both.
- **Extending `permission_audit` for fix/restore** — rejected (D-12): cross-context
  leakage; BC-03's own tables are richer audit records. DESIGN-001 D-10 explicitly
  deferred this choice here.
- **Deriving sync cursors from `max(ledger_events.occurred_at)`** — rejected (D-11):
  couples cursor progress to event retention/normalization choices; a dedicated
  `sync_state` row advances atomically with each batch.
- **Search-on-add during Restore** — rejected as default (D-16, Q-04): indexer
  carpet-bombing on bulk restores; the *arr's own missing-search loop backfills.
- **Storing Seerr requester only as text** — rejected: `requested_by_user_id` FK enables
  "my requests" queries later; unresolved attributions still keep the raw payload.

## Test strategy

Per ADR-010 (embedded PG16, no Docker, no live-API tests in CI):

- **Recorded fixtures** (`packages/arr/__fixtures__/`): sanitized JSON captured from the
  2026-07-03 GET probes — `system/status`, one page each of series/movie/artist,
  history pages showing each observed eventType, `qualityprofile`/`rootfolder`/`tag`,
  `wanted/missing` pages, Seerr `request` page (emails/usernames/plexIds replaced with
  `*.example.test` values; no API keys appear in any response body). Unit tests: every
  fixture parses through its zod schema; unknown-field stripping; D-07 normalization map;
  cursor math; env contract (`assertArrEnv`) failure modes.
- **Integration (embedded PG16):**
  - *Full sync:* fixture-driven upsert twice → idempotent; item vanishes → tombstone +
    `deleted(item_removed)` event; rebuilt-*arr simulation (same external ids, new
    `arr_item_id`s) → rows re-matched, ids updated, no duplicates, tombstones cleared;
    mass-tombstone guard aborts at >20% and writes `sync_runs.status='aborted'`.
  - *Incremental:* overlapping history batches → dedupe index holds (event count stable);
    cursor advances transactionally with the batch; Seerr request before item exists →
    NULL FK, then backfill resolves it after the item syncs; *arr history before its title
    row exists → NULL FK, then `relinkArrHistoryEvents` attaches it after the next full sync,
    re-runs are no-ops, other instances and never-synced titles stay NULL (D-24).
  - *Fix lifecycle:* every legal transition via the D-12 writers; illegal transitions
    throw; `reason_text` iff-other CHECK (SQLSTATE 23514 both directions); rate limit at
    25/h incl. the advisory-lock race test; open-fix dedupe, and overlap across scopes incl. two people at once
    (OP1563); `completeFixRequests` closes
    the loop from an ingested import event; failure path records responses and lands
    `failed`.
  - *Restore:* profile-name → id remapping (incl. unmapped failure), tag label
    recreation plan, run report counts, tombstone cleared + `arr_item_id` updated on
    success; `restore_runs` row survives requester deletion (SET NULL).
  - *Routers:* ladder checks (member blocked from `fix.adminList`/`restore.*`), appCode
    wire shapes for the six new errors, pagination cursors.
- **Guards (CI `test` job):** no-direct-writes extended to the six Phase 2 tables;
  new guard — `@hnet/arr/write` importable only from `packages/domain` (keeps ADR-008's
  "no other code path may call a mutating *arr endpoint" executable).
- **e2e (later, advisory):** a stub *arr HTTP server in `apps/web/e2e/support/`
  (mirroring the stub-OIDC pattern) serving the fixtures + accepting the write endpoints
  in-memory, so US-06's full journey (browse → fix → blocklist + search recorded) runs in
  Playwright without touching real instances. **No CI job ever calls the live APIs.**

## Open questions

| ID | Question | Resolution |
|----|----------|------------|
| Q-01 | Seerr↔app user mapping confidence: both emails should be the same Plex account's, but Jellyseerr local users, alias emails, or Plex Home users may not match `users.email`. Accept email-only auto-link with `plexUsername` as a recorded suggestion, or add an admin "link Seerr user" override UI? | Coordinator 2026-07-03: email-only auto-link for Phase 2, store plexUsername as suggestion, unmatched stays unattributed; admin link-override UI deferred until real mismatches appear. |
| Q-02 | Jellyseerr 3.3.0 has no music/Lidarr requests (verified: zero `lidarr` refs in its API spec), and the live Lidarr tags (`spotify*`) indicate import-list-driven adds. Is "Lidarr items are always unattributed" acceptable long-term, or should the spotify import-list provenance be surfaced as a pseudo-attribution? | Coordinator 2026-07-03: acceptable — surface import-list provenance as pseudo-attribution ('via Spotify import list') where tags allow; revisit if Jellyseerr adds music. |
| Q-03 | Tombstone retention (forever vs. prune after N years) and the mass-tombstone guard: is 20% / 10-row minimum the right threshold, and is a CLI `--force-tombstones` override enough, or does the admin UI need a confirmation flow? | Coordinator 2026-07-03: retain forever (it is a ledger); 20%/10-row guard + CLI --force-tombstones for Phase 2; admin-UI confirm flow deferred. |
| Q-04 | Restore defaults `searchFor* = false` (D-16) to protect indexers on bulk re-adds. Owner sign-off, or should small restores (< N items) search on add? | Coordinator 2026-07-03: searchFor*=false always for Phase 2 — indexer safety beats convenience; per-item manual search exists in the *arr UI. |
| Q-05 | Episode-level wanted browsing: R-42 is satisfied at item granularity per DDD-001 T-27, but Sonarr tracks 40,862 missing episodes. If per-episode wanted views are ever wanted, they proxy `wanted/missing` live rather than sync. Confirm item granularity is the accepted reading. | Coordinator 2026-07-03: item granularity confirmed; per-episode wanted views proxy live if ever needed. |
| Q-06 | `SEERR_API_KEY` sourcing: reuse the `HOMEPAGE_VAR_SEERR_API_KEY` field from the homepage-consumed items, or have the owner add a canonical `SEERR_API_KEY` field to `media-stack` for the haynesnetwork ExternalSecret? | Resolved 2026-07-03: SEERR_API_KEY already exists as a field in the media-stack item (the homepage ExternalSecret extracts it via dataFrom media-stack) — consume it directly; no owner action. |
| Q-07 | Does `pnpm --filter @hnet/arr deploy --legacy --prod` flatten the `@hnet/arr → @hnet/domain → @hnet/db` workspace chain into a runnable `/sync` subtree like the migrator's single-package case? | Resolved 2026-07-03 (sync-runner implementation): yes — the runner landed as its own package `@hnet/sync` (depending on `@hnet/arr` + `@hnet/domain` → `@hnet/db`), and `pnpm --filter @hnet/sync deploy --legacy --prod /sync-deploy` packs the whole workspace chain as real copies inside the deploy dir's own `.pnpm` store (no symlinks back into /repo); `tsx /sync/src/scripts/sync.ts` runs from the flattened subtree. No fallback needed. |
| Q-08 | Lidarr album-fix semantics: `POST /history/failed/{id}` verified to exist, but albums have multiple releases (`anyReleaseOk`) and multi-file grabs — does blocklisting one grab reliably dislodge a whole bad album, or does the Lidarr path need delete+search more often than Sonarr/Radarr? Recent live history showed only `trackFileImported` (import-list era), so grab coverage may be thin. | (open — needs a real broken album against the live instance) Partial finding, fix-flow implementation 2026-07-03 (stubbed only, no live write probes per the rule): the thin-grab-coverage case is handled by construction — a grab-less album falls to the AC-08 path, which enumerates `GET /trackfile?albumId=` and deletes EVERY track file before `AlbumSearch`, so multi-file albums are fully dislodged without relying on blocklist reach; whether one blocklisted grab suffices when grab history DOES exist remains unverified. |
