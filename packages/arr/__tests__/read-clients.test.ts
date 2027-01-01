// Read-surface tests: every D-03 read endpoint parses its recorded fixture through the
// D-02 zod subset, offline, via the injected fetch stub (DESIGN-005 test strategy).
import { describe, expect, it } from 'vitest';
import { LidarrClient, RadarrClient, SeerrClient, SonarrClient } from '../src/read';
import { fixture, stubFetch, TEST_OPTS } from './helpers';

function sonarr(routes: Parameters<typeof stubFetch>[0]) {
  const stub = stubFetch(routes);
  return {
    client: new SonarrClient({
      baseUrl: 'http://sonarr.test:8989',
      fetchImpl: stub.fetchImpl,
      ...TEST_OPTS,
    }),
    ...stub,
  };
}

describe('SonarrClient (v3)', () => {
  it('sends the API key as X-Api-Key and hits /api/v3', async () => {
    const { client, calls } = sonarr([
      { path: '/api/v3/system/status', body: fixture('sonarr.system-status') },
    ]);
    const status = await client.getSystemStatus();
    expect(status.version).toBe('4.0.18.2978');
    expect(status.appName).toBe('Sonarr');
    expect(calls[0]?.headers.get('x-api-key')).toBe('test-api-key');
    expect(calls[0]?.url.pathname).toBe('/api/v3/system/status');
  });

  it('parses the series list to exactly the D-02 subset (unknown fields stripped)', async () => {
    const { client } = sonarr([{ path: '/api/v3/series', body: fixture('sonarr.series-list') }]);
    const series = await client.listSeries();
    expect(series.length).toBeGreaterThan(0);
    const first = series[0]!;
    expect(first.tvdbId).toBeTypeOf('number');
    expect(first.statistics.totalEpisodeCount).toBeTypeOf('number');
    expect(first.seasonFolder).toBeTypeOf('boolean');
    // BC-03 ACL: fields outside the (extended) contract never enter the app.
    expect(first).not.toHaveProperty('seasons');
    expect(first).not.toHaveProperty('overview');
    // DESIGN-008 D-02: ratings/images/genres/runtime are now IN the contract (parsed metadata).
    expect(first.images?.some((i) => i.coverType === 'poster')).toBe(true);
    expect(first.genres).toBeDefined();
    expect(first.ratings?.value).toBeTypeOf('number');
    expect(first.runtime).toBeTypeOf('number');
  });

  it('reads a series Sonarr has not refreshed yet (no statistics) as nothing on disk, and keeps the rest of the list', async () => {
    // Live 2026-10-13: "Zodiac (2028)", added 2026-10-09, came back without `statistics`, which failed the whole read.
    const list = fixture('sonarr.series-list') as Array<Record<string, unknown>>;
    const unrefreshed: Record<string, unknown> = { ...list[0]!, id: 1082, title: 'Zodiac (2028)' };
    delete unrefreshed.statistics;
    const { client } = sonarr([{ path: '/api/v3/series', body: [...list, unrefreshed] }]);
    const series = await client.listSeries();
    expect(series).toHaveLength(list.length + 1);
    expect(series.at(-1)).toMatchObject({
      id: 1082,
      statistics: { episodeFileCount: 0, episodeCount: 0, totalEpisodeCount: 0, sizeOnDisk: 0 },
    });
    expect(series[0]!.statistics.totalEpisodeCount).toBe((list[0]!.statistics as { totalEpisodeCount: number }).totalEpisodeCount);
  });

  it('fetches a single series by id', async () => {
    const { client, calls } = sonarr([
      { path: '/api/v3/series/1', body: fixture('sonarr.series-byid') },
    ]);
    const series = await client.getSeriesById(1);
    expect(series.id).toBe(1);
    expect(series.rootFolderPath).toBe('/data/haynestower/Media/TV Shows');
    expect(calls[0]?.url.pathname).toBe('/api/v3/series/1');
    // OP1563: which seasons it monitors, from the same resource.
    expect((await client.getSeasonMonitoring(1))[0]).toEqual({ seasonNumber: 1, monitored: true });
  });

  it('parses quality profiles, root folders, and tags', async () => {
    const { client } = sonarr([
      { path: '/api/v3/qualityprofile', body: fixture('sonarr.qualityprofile') },
      { path: '/api/v3/rootfolder', body: fixture('sonarr.rootfolder') },
      { path: '/api/v3/tag', body: fixture('sonarr.tag') },
    ]);
    const [profiles, folders, tags] = await Promise.all([
      client.listQualityProfiles(),
      client.listRootFolders(),
      client.listTags(),
    ]);
    expect(profiles[0]).toMatchObject({ id: 1, name: 'Any' });
    expect(folders[0]?.path).toBe('/data/haynestower/Media/TV Shows');
    expect(tags[0]).toEqual({ id: 1, label: 'mediarequests' });
  });

  it('pages history with the D-03 sort params and per-kind target ids', async () => {
    const { client, calls } = sonarr([
      { path: '/api/v3/history', body: fixture('sonarr.history-page') },
    ]);
    const page = await client.getHistory({ page: 1, pageSize: 5 });
    expect(page.totalRecords).toBeTypeOf('number');
    expect(page.records[0]?.episodeId).toBeTypeOf('number');
    expect(page.records[0]?.seriesId).toBeTypeOf('number');
    expect(page.records[0]?.eventType).toBe('grabbed');
    expect(page.records[0]?.quality?.quality.name).toBeTypeOf('string');
    const params = calls[0]!.url.searchParams;
    expect(params.get('page')).toBe('1');
    expect(params.get('pageSize')).toBe('5');
    expect(params.get('sortKey')).toBe('date');
    expect(params.get('sortDirection')).toBe('descending');
  });

  it('fetches incremental history via /history/since?date=', async () => {
    const { client, calls } = sonarr([
      { path: '/api/v3/history/since', body: fixture('sonarr.history-since') },
    ]);
    const since = new Date('2026-07-02T00:00:00.000Z');
    const records = await client.getHistorySince(since);
    expect(records.length).toBeGreaterThan(0);
    expect(calls[0]?.url.searchParams.get('date')).toBe(since.toISOString());
  });

  it('reads the failed-download handling settings and history since a date by event type (ADR-098, D-24)', async () => {
    const { client, calls } = sonarr([
      {
        path: '/api/v3/config/downloadclient',
        // Live-shaped (Sonarr 4.0.20, 2026-10-03), with fields the ACL must strip.
        body: {
          enableCompletedDownloadHandling: true,
          autoRedownloadFailed: true,
          autoRedownloadFailedFromInteractiveSearch: true,
          id: 1,
        },
      },
      { path: '/api/v3/history/since', body: [] },
    ]);
    expect(await client.getDownloadClientConfig()).toEqual({
      autoRedownloadFailed: true,
      autoRedownloadFailedFromInteractiveSearch: true,
    });
    await client.getHistorySince(new Date('2026-10-02T06:20:00Z'), 'downloadFailed');
    expect(calls[1]?.url.searchParams.get('eventType')).toBe('downloadFailed');
    expect(calls[1]?.url.searchParams.get('date')).toBe('2026-10-02T06:20:00.000Z');
  });

  it('parses wanted/missing pages as episodes', async () => {
    const { client } = sonarr([
      { path: '/api/v3/wanted/missing', body: fixture('sonarr.wanted-missing') },
    ]);
    const page = await client.getWantedMissing({ page: 1, pageSize: 5 });
    expect(page.records[0]?.seasonNumber).toBeTypeOf('number');
    expect(page.records[0]?.episodeNumber).toBeTypeOf('number');
    expect(page.records[0]?.hasFile).toBe(false);
  });

  it('lists episodes for a series (fix-target picker, D-06 live proxy)', async () => {
    const { client, calls } = sonarr([
      { path: '/api/v3/episode', body: fixture('sonarr.episode-list') },
    ]);
    const episodes = await client.listEpisodes(1);
    expect(calls[0]?.url.searchParams.get('seriesId')).toBe('1');
    expect(episodes).toHaveLength(3);
    expect(episodes[0]).toMatchObject({ id: 101, seasonNumber: 1, episodeNumber: 1 });
    expect(episodes[0]?.episodeFileId).toBe(3101);
    expect(episodes[2]?.episodeFileId).toBeUndefined(); // optional when never on disk
    expect(episodes[0]).not.toHaveProperty('overview');
  });

  it('lists episode files with the normalized resolution int (DESIGN-008 D-02 resolution fix)', async () => {
    const { client, calls } = sonarr([
      {
        path: '/api/v3/episodefile',
        body: [
          { id: 3101, seriesId: 1, quality: { quality: { id: 4, name: 'WEBDL-1080p', resolution: 1080 } } },
          { id: 3102, seriesId: 1, quality: { quality: { id: 9, name: 'HDTV-720p', resolution: 720 } } },
        ],
      },
    ]);
    const files = await client.listEpisodeFiles(1);
    expect(calls[0]?.url.searchParams.get('seriesId')).toBe('1');
    expect(files).toHaveLength(2);
    expect(files[0]?.quality?.quality?.resolution).toBe(1080);
    expect(files[1]?.quality?.quality?.resolution).toBe(720);
  });

  it('fetches the latest grab for an episode via history?episodeId=&eventType=1 (integer enum)', async () => {
    const { client, calls } = sonarr([
      { path: '/api/v3/history', body: fixture('sonarr.history-page') },
    ]);
    const page = await client.getEpisodeGrabHistory(102);
    expect(page.records.length).toBeGreaterThan(0);
    const params = calls[0]!.url.searchParams;
    expect(params.get('episodeId')).toBe('102');
    // Paged /history binds eventType to the INTEGER enum — the string 'grabbed' 400s
    // upstream (fix/history-eventtype-enum). grabbed === 1. Responses still return the string.
    expect(params.get('eventType')).toBe('1');
    expect(page.records[0]?.eventType).toBe('grabbed');
    expect(params.get('sortKey')).toBe('date');
    expect(params.get('sortDirection')).toBe('descending');
  });
});

// DESIGN-055 D-16 decision 16: the Staging Show is no part of the library.
describe('SonarrClient with a show left out', () => {
  const shows = fixture('sonarr.series-list') as Array<{ id: number; tvdbId: number }>;
  const [one] = shows;
  const rows = [1, 2].map((n) => ({ id: n, seriesId: n === 1 ? 88 : 77, episodeId: n, eventType: 'downloadFolderImported', date: '2027-01-01T00:00:00Z', sourceTitle: `t${n}`, title: `t${n}`, downloadId: `d${n}`, data: {}, size: 1, sizeleft: 0, status: 'completed', quality: { quality: { id: 3, name: 'WEBDL-1080p' }, revision: { version: 1, real: 0 } }, languages: [] }));
  const page = { page: 1, pageSize: 10, totalRecords: 2, records: rows };
  const client = (leaveOut?: { seriesId: number | null; tvdbId: number | null }) => {
    const { fetchImpl } = stubFetch([
      { path: '/api/v3/series', body: shows },
      { path: '/api/v3/queue', body: page },
      { path: '/api/v3/history', body: page },
      { path: '/api/v3/history/since', body: rows },
    ]);
    return new SonarrClient({ baseUrl: 'http://sonarr.test:8989', fetchImpl, ...TEST_OPTS, ...(leaveOut ? { leaveOut: async () => leaveOut } : {}) });
  };

  it('goes by the TVDB id in the list of shows, so a show that is named before it is added is never in it', async () => {
    const all = await client().listSeries();
    const left = await client({ seriesId: null, tvdbId: one!.tvdbId }).listSeries();
    expect(left).toEqual(all.filter((s) => s.tvdbId !== one!.tvdbId));
    expect(left).toHaveLength(all.length - 1);
    expect(await client({ seriesId: one!.id, tvdbId: null }).listSeries()).toEqual(left);
  });

  it('leaves its queue and history out of every read of the whole, and not out of one that names a show', async () => {
    const c = client({ seriesId: 88, tvdbId: 1 });
    const ids = (r: Array<{ seriesId?: number | null }>) => r.map((x) => x.seriesId);
    expect(ids(await c.getQueueAll())).toEqual([77]);
    expect(ids((await c.getHistory()).records)).toEqual([77]);
    expect(ids(await c.getHistorySince(new Date(0)))).toEqual([77]);
    expect(ids((await c.getImportHistoryPage({ page: 1 })).records)).toEqual([77]);
    expect(ids(await c.getImportHistorySince(new Date(0)))).toEqual([77]);
    expect(ids(await c.getQueue(88))).toEqual([88, 77]);
    expect(ids(await client().getQueueAll())).toEqual([88, 77]);
  });
});

describe('RadarrClient (v3)', () => {
  function radarr(routes: Parameters<typeof stubFetch>[0]) {
    const stub = stubFetch(routes);
    return {
      client: new RadarrClient({
        baseUrl: 'http://radarr.test:7878',
        fetchImpl: stub.fetchImpl,
        ...TEST_OPTS,
      }),
      ...stub,
    };
  }

  it('reads a movie without statistics (the adapter falls back to hasFile)', async () => {
    const movie = fixture('radarr.movie-byid') as Record<string, unknown>;
    const unrefreshed: Record<string, unknown> = { ...movie };
    delete unrefreshed.statistics;
    const { client } = radarr([{ path: '/api/v3/movie', body: [unrefreshed] }]);
    const [read] = await client.listMovies();
    expect(read!.statistics).toBeUndefined();
    expect(read!.hasFile).toBe(movie.hasFile);
  });

  it('parses system status, movie list + byId with unknown fields stripped', async () => {
    const { client } = radarr([
      { path: '/api/v3/system/status', body: fixture('radarr.system-status') },
      { path: '/api/v3/movie', body: fixture('radarr.movie-list') },
      { path: '/api/v3/movie/1', body: fixture('radarr.movie-byid') },
    ]);
    expect((await client.getSystemStatus()).appName).toBe('Radarr');
    const movies = await client.listMovies();
    expect(movies[0]?.tmdbId).toBeTypeOf('number');
    expect(movies[0]?.statistics?.movieFileCount).toBeTypeOf('number');
    expect(movies[0]).not.toHaveProperty('overview');
    // DESIGN-008 D-02: Radarr's multi-source ratings + images/genres/runtime are parsed.
    expect(movies[0]!.images?.some((i) => i.coverType === 'poster')).toBe(true);
    expect(movies[0]!.ratings).toBeDefined();
    expect(movies[0]!.genres).toBeDefined();
    expect(movies[0]!.runtime).toBeTypeOf('number');
    const movie = await client.getMovieById(1);
    expect(movie.minimumAvailability).toBe('released');
    expect(movie.isAvailable).toBe(true);
  });

  it('parses profiles/rootfolders/tags and paged history (movieId target)', async () => {
    const { client } = radarr([
      { path: '/api/v3/qualityprofile', body: fixture('radarr.qualityprofile') },
      { path: '/api/v3/rootfolder', body: fixture('radarr.rootfolder') },
      { path: '/api/v3/tag', body: fixture('radarr.tag') },
      { path: '/api/v3/history', body: fixture('radarr.history-page') },
      { path: '/api/v3/history/since', body: fixture('radarr.history-since') },
    ]);
    expect((await client.listQualityProfiles()).length).toBeGreaterThan(0);
    expect((await client.listRootFolders())[0]?.path).toContain('/data/');
    expect(await client.listTags()).toEqual([{ id: 1, label: 'mediarequests' }]);
    const page = await client.getHistory({ pageSize: 5 });
    expect(page.records[0]?.movieId).toBeTypeOf('number');
    expect((await client.getHistorySince('2026-07-02T00:00:00Z')).length).toBeGreaterThan(0);
  });

  it('parses GET /diskspace to the {path,label,freeSpace,totalSpace} subset (PLAN-013)', async () => {
    const { client, calls } = radarr([
      {
        path: '/api/v3/diskspace',
        // Live-shaped: the HaynesTower array (78.8% used) + an unrelated config mount, each with
        // extra fields the BC-03 ACL must strip.
        body: [
          {
            path: '/data/haynestower',
            label: 'haynestower',
            freeSpace: 112_430_400_000_000,
            totalSpace: 529_960_000_000_000,
            accessible: true, // stripped
          },
          { path: '/config', freeSpace: 5_000_000_000, totalSpace: 20_000_000_000 },
        ],
      },
    ]);
    const disks = await client.getDiskSpace();
    expect(calls[0]?.url.pathname).toBe('/api/v3/diskspace');
    const tower = disks.find((d) => d.path === '/data/haynestower')!;
    expect(tower.totalSpace).toBe(529_960_000_000_000);
    expect(tower.freeSpace).toBe(112_430_400_000_000);
    // (1 - free/total) ≈ 78.8% used — the number the utilization card cross-checks against.
    expect(Math.round((1 - tower.freeSpace / tower.totalSpace) * 1000) / 10).toBe(78.8);
    expect(tower).not.toHaveProperty('accessible'); // strip mode
  });

  it('parses wanted/missing pages as movies (rootFolderPath optional there)', async () => {
    const { client } = radarr([
      { path: '/api/v3/wanted/missing', body: fixture('radarr.wanted-missing') },
    ]);
    const page = await client.getWantedMissing();
    expect(page.records[0]?.hasFile).toBe(false);
    expect(page.records[0]?.tmdbId).toBeTypeOf('number');
  });

  it('fetches the latest grab via history/movie?movieId=&eventType=grabbed (plain array)', async () => {
    const historyPage = fixture<{ records: unknown[] }>('radarr.history-page');
    const { client, calls } = radarr([
      { path: '/api/v3/history/movie', body: historyPage.records },
    ]);
    const records = await client.getMovieGrabHistory(42);
    expect(records.length).toBeGreaterThan(0);
    const params = calls[0]!.url.searchParams;
    expect(calls[0]?.url.pathname).toBe('/api/v3/history/movie');
    expect(params.get('movieId')).toBe('42');
    expect(params.get('eventType')).toBe('grabbed');
  });
});

describe('LidarrClient (v1)', () => {
  function lidarr(routes: Parameters<typeof stubFetch>[0]) {
    const stub = stubFetch(routes);
    return {
      client: new LidarrClient({
        baseUrl: 'http://lidarr.test:8686',
        fetchImpl: stub.fetchImpl,
        ...TEST_OPTS,
      }),
      ...stub,
    };
  }

  it('uses /api/v1 and parses artists (foreignArtistId, not mbId)', async () => {
    const { client, calls } = lidarr([
      { path: '/api/v1/system/status', body: fixture('lidarr.system-status') },
      { path: '/api/v1/artist', body: fixture('lidarr.artist-list') },
      { path: /^\/api\/v1\/artist\/\d+$/, body: fixture('lidarr.artist-byid') },
    ]);
    expect((await client.getSystemStatus()).appName).toBe('Lidarr');
    expect(calls[0]?.url.pathname).toBe('/api/v1/system/status');
    const artists = await client.listArtists();
    expect(artists[0]?.foreignArtistId).toMatch(/^[0-9a-f-]{36}$/);
    expect(artists[0]?.metadataProfileId).toBeTypeOf('number');
    expect(artists[0]?.statistics?.trackFileCount).toBeTypeOf('number');
    // Fixture's last artist is the never-refreshed one — statistics absent by design.
    expect(artists.at(-1)?.statistics).toBeUndefined();
    // DESIGN-008 D-02: artist images/genres/ratings are parsed (artists have no runtime).
    expect(artists[0]!.images?.some((i) => i.coverType === 'poster')).toBe(true);
    expect(artists[0]!.genres).toBeDefined();
    expect(artists[0]!.ratings?.value).toBeTypeOf('number');
    const artist = await client.getArtistById(2);
    expect(artist.artistName).toBe('$NOT');
  });

  it('parses history (albumId+artistId, null downloadId tolerated) and wanted albums', async () => {
    const { client } = lidarr([
      { path: '/api/v1/history', body: fixture('lidarr.history-page') },
      { path: '/api/v1/history/since', body: fixture('lidarr.history-since') },
      { path: '/api/v1/wanted/missing', body: fixture('lidarr.wanted-missing') },
      { path: '/api/v1/qualityprofile', body: fixture('lidarr.qualityprofile') },
      { path: '/api/v1/rootfolder', body: fixture('lidarr.rootfolder') },
      { path: '/api/v1/tag', body: fixture('lidarr.tag') },
    ]);
    const page = await client.getHistory({ pageSize: 5 });
    expect(page.records[0]?.albumId).toBeTypeOf('number');
    expect(page.records[0]?.artistId).toBeTypeOf('number');
    expect(page.records[0]?.eventType).toBe('trackFileImported');
    expect((await client.getHistorySince('2026-07-02T00:00:00Z')).length).toBeGreaterThan(0);
    const wanted = await client.getWantedMissing({ pageSize: 5 });
    expect(wanted.records[0]?.foreignAlbumId).toBeTypeOf('string');
    expect(wanted.records[0]?.albumType).toBeTypeOf('string');
    expect((await client.listTags()).map((t) => t.label)).toContain('spotifyalbums');
    expect((await client.listQualityProfiles())[0]?.name).toBe('Any');
    expect((await client.listRootFolders())[0]?.path).toBe('/data/media/music');
  });

  it('GET /diskspace hits the v1 base path and parses the subset (PLAN-013 music array)', async () => {
    const { client, calls } = lidarr([
      {
        path: '/api/v1/diskspace',
        body: [
          {
            path: '/data/cephfs-hdd',
            label: 'cephfs',
            freeSpace: 130_450_000_000_000,
            totalSpace: 174_840_000_000_000,
          },
        ],
      },
    ]);
    const disks = await client.getDiskSpace();
    expect(calls[0]?.url.pathname).toBe('/api/v1/diskspace'); // Lidarr v1, not v3
    expect(disks[0]?.path).toBe('/data/cephfs-hdd');
    expect(disks[0]?.totalSpace).toBe(174_840_000_000_000);
  });

  it('lists albums for an artist (fix-target picker, D-06 live proxy)', async () => {
    const { client, calls } = lidarr([
      { path: '/api/v1/album', body: fixture('lidarr.album-list') },
    ]);
    const albums = await client.listAlbums(7);
    expect(calls[0]?.url.searchParams.get('artistId')).toBe('7');
    expect(albums).toHaveLength(2);
    expect(albums[0]).toMatchObject({ id: 71, title: 'First Light', monitored: true });
    expect(albums[0]?.statistics?.trackFileCount).toBe(12);
    expect(albums[1]?.releaseDate).toBeNull();
    expect(albums[0]).not.toHaveProperty('overview');
  });

  // ADR-061 / DESIGN-032 D-02 (PLAN-038) — the compose drill's music LEAF list.
  it('lists an album\'s tracks (ticket locator drill)', async () => {
    const { client, calls } = lidarr([
      {
        path: '/api/v1/track',
        body: [
          { id: 501, albumId: 71, trackNumber: '1', title: 'Opening', hasFile: true },
          { id: 502, albumId: 71, trackNumber: 2, title: 'Second', hasFile: false },
          { id: 503, albumId: 71, title: 'Untracked' },
        ],
      },
    ]);
    const tracks = await client.listTracks(71);
    expect(calls[0]?.url.searchParams.get('albumId')).toBe('71');
    expect(tracks).toHaveLength(3);
    expect(tracks[0]).toMatchObject({ id: 501, trackNumber: '1', hasFile: true });
    expect(tracks[1]?.trackNumber).toBe(2);
  });

  it('fetches album grab history, track files, and metadata profiles', async () => {
    const { client, calls } = lidarr([
      { path: '/api/v1/history', body: fixture('lidarr.history-page') },
      { path: '/api/v1/trackfile', body: fixture('lidarr.trackfile-list') },
      { path: '/api/v1/metadataprofile', body: fixture('lidarr.metadataprofile') },
    ]);
    const page = await client.getAlbumGrabHistory(71);
    const params = calls[0]!.url.searchParams;
    expect(params.get('albumId')).toBe('71');
    // Paged /history binds eventType to the INTEGER enum — grabbed === 1 (the string
    // form 400s upstream; fix/history-eventtype-enum). Responses still return the string.
    expect(params.get('eventType')).toBe('1');
    expect(typeof page.records[0]?.eventType).toBe('string');

    const files = await client.listTrackFiles(71);
    expect(calls[1]?.url.searchParams.get('albumId')).toBe('71');
    expect(files.map((f) => f.id)).toEqual([9001, 9002]);

    const profiles = await client.listMetadataProfiles();
    expect(profiles[0]).toEqual({ id: 1, name: 'Standard' });
  });
});

describe('SeerrClient (Jellyseerr 3.3 v1)', () => {
  function seerr(routes: Parameters<typeof stubFetch>[0]) {
    const stub = stubFetch(routes);
    return {
      client: new SeerrClient({
        baseUrl: 'http://seerr.test:5055',
        fetchImpl: stub.fetchImpl,
        ...TEST_OPTS,
      }),
      ...stub,
    };
  }

  it('parses status and settings/main (apiKey never passes the schema)', async () => {
    const { client } = seerr([
      { path: '/api/v1/status', body: fixture('seerr.status') },
      { path: '/api/v1/settings/main', body: fixture('seerr.settings-main') },
    ]);
    expect((await client.getStatus()).version).toBe('3.3.0');
    const settings = await client.getMainSettings();
    expect(settings.applicationTitle).toBe('Jellyseerr');
    expect(settings).not.toHaveProperty('apiKey');
  });

  it('pages requests with take/skip/sort and parses the attribution subset', async () => {
    const { client, calls } = seerr([
      { path: '/api/v1/request', body: fixture('seerr.requests') },
    ]);
    const page = await client.getRequests({ take: 5, skip: 0 });
    expect(page.pageInfo.pageSize).toBe(5);
    const request = page.results[0]!;
    expect(request.type).toMatch(/^(movie|tv)$/);
    expect(request.media.tmdbId).toBeTypeOf('number');
    expect(request.requestedBy.email).toContain('@example.test'); // fixtures are sanitized
    expect(request.requestedBy).not.toHaveProperty('permissions');
    const params = calls[0]!.url.searchParams;
    expect(params.get('take')).toBe('5');
    expect(params.get('skip')).toBe('0');
    expect(params.get('sort')).toBe('added');
  });
});

describe('paged /history integer eventType contract (fix/history-eventtype-enum)', () => {
  // A stub that mirrors the REAL paged /history: `eventType` is bound to the INTEGER
  // enum, so a lowercase string 400s with the ASP.NET ValidationProblemDetails shape.
  // This is the regression guard for the prod bug where the client sent the string form
  // and Sonarr/Lidarr answered HTTP 400 "The value 'grabbed' is not valid."
  function strictHistoryFetch() {
    const calls: URL[] = [];
    const fetchImpl = (async (input: unknown) => {
      const url = new URL(String(input));
      calls.push(url);
      const eventType = url.searchParams.get('eventType');
      if (eventType !== null && !/^\d+$/.test(eventType)) {
        return new Response(
          JSON.stringify({
            type: 'https://tools.ietf.org/html/rfc7231#section-6.5.1',
            title: 'One or more validation errors occurred.',
            status: 400,
            errors: { eventType: [`The value '${eventType}' is not valid.`] },
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          page: 1,
          pageSize: 20,
          sortKey: 'date',
          sortDirection: 'descending',
          totalRecords: 1,
          records: [
            {
              id: 5,
              eventType: 'grabbed',
              date: '2026-07-01T10:00:00Z',
              episodeId: 102,
              seriesId: 501,
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;
    return { fetchImpl, calls };
  }

  it('getEpisodeGrabHistory sends the integer enum and resolves against a strict server', async () => {
    const { fetchImpl, calls } = strictHistoryFetch();
    const client = new SonarrClient({
      baseUrl: 'http://sonarr.test:8989',
      fetchImpl,
      ...TEST_OPTS,
    });
    const page = await client.getEpisodeGrabHistory(102);
    expect(page.records[0]?.eventType).toBe('grabbed'); // response side stays the string
    expect(calls[0]!.searchParams.get('eventType')).toBe('1'); // filter side is the integer
  });

  it('the strict server 400s the legacy string filter (the exact prod failure)', async () => {
    const { fetchImpl } = strictHistoryFetch();
    const res = await fetchImpl(
      'http://sonarr.test:8989/api/v3/history?episodeId=102&eventType=grabbed',
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { errors: { eventType: string[] } };
    expect(body.errors.eventType[0]).toContain("'grabbed' is not valid");
  });
});

// PLAN-015 / DESIGN-005 D-20 — the download-queue read client (Action Feedback). Verifies the
// BC-03 zod subset (unknown fields stripped, consumed fields parsed) and the server-side filter
// param per kind (verified live 2026-07-07: ?seriesIds= / ?movieIds= / ?artistIds= narrow /queue).
describe('queue read client (getQueue, PLAN-015 D-20)', () => {
  /** A rich (real-shaped) queue record with fields OUTSIDE the consumed subset (must be stripped). */
  function queueRecord(overrides: Record<string, unknown> = {}) {
    return {
      id: 55,
      status: 'downloading',
      trackedDownloadStatus: 'ok',
      trackedDownloadState: 'downloading',
      size: 1000,
      sizeleft: 250,
      estimatedCompletionTime: '2026-07-07T12:00:00Z',
      timeleft: '00:05:00',
      downloadId: 'abc123',
      title: 'Some.Release.1080p',
      errorMessage: '',
      statusMessages: [{ title: 'warn', messages: ['slow'] }],
      // fields the ACL must drop:
      protocol: 'torrent',
      downloadClient: 'qbittorrent',
      indexer: 'SecretTracker',
      outputPath: '/downloads/secret',
      ...overrides,
    };
  }
  const paged = (records: unknown[]) => ({
    page: 1,
    pageSize: 200,
    sortKey: 'timeleft',
    sortDirection: 'ascending',
    totalRecords: records.length,
    records,
  });

  it('sonarr: filters by seriesIds and parses the subset (episodeId/seasonNumber kept, extras stripped)', async () => {
    const stub = stubFetch([
      {
        path: '/api/v3/queue',
        body: paged([queueRecord({ seriesId: 587, episodeId: 53156, seasonNumber: 9 })]),
      },
    ]);
    const client = new SonarrClient({
      baseUrl: 'http://sonarr.test:8989',
      fetchImpl: stub.fetchImpl,
      ...TEST_OPTS,
    });
    const records = await client.getQueue(587);
    expect(stub.calls[0]?.url.pathname).toBe('/api/v3/queue');
    expect(stub.calls[0]?.url.searchParams.get('seriesIds')).toBe('587');
    expect(stub.calls[0]?.url.searchParams.get('pageSize')).toBe('200');
    expect(records).toHaveLength(1);
    const r = records[0]!;
    expect(r).toMatchObject({
      id: 55,
      status: 'downloading',
      trackedDownloadState: 'downloading',
      size: 1000,
      sizeleft: 250,
      seriesId: 587,
      episodeId: 53156,
      seasonNumber: 9,
    });
    // BC-03 ACL: transport/indexer fields never enter the app.
    expect(r).not.toHaveProperty('protocol');
    expect(r).not.toHaveProperty('indexer');
    expect(r).not.toHaveProperty('outputPath');
  });

  it('radarr: filters by movieIds and keeps movieId', async () => {
    const stub = stubFetch([
      { path: '/api/v3/queue', body: paged([queueRecord({ movieId: 2010 })]) },
    ]);
    const client = new RadarrClient({
      baseUrl: 'http://radarr.test:7878',
      fetchImpl: stub.fetchImpl,
      ...TEST_OPTS,
    });
    const records = await client.getQueue(2010);
    expect(stub.calls[0]?.url.searchParams.get('movieIds')).toBe('2010');
    expect(records[0]!.movieId).toBe(2010);
  });

  // OP1571: Sonarr 4.0.20 and Radarr 6.4.4 bind `seriesIds` and `movieIds` as lists, so one read can cover a collection.
  it('getQueueOf reads one queue for several parents, page by page, and asks nothing for none', async () => {
    const all = Array.from({ length: 250 }, (_, i) => queueRecord({ id: i + 1, seriesId: 1 + (i % 3), movieId: 1 + (i % 3), episodeId: i }));
    for (const [Client, param] of [[SonarrClient, 'seriesIds'], [RadarrClient, 'movieIds']] as const) {
      const q = pagingQueue(all);
      const client = new Client({ baseUrl: 'http://arr.test', fetchImpl: q.fetchImpl, ...TEST_OPTS });
      expect(await client.getQueueOf([1, 2, 3])).toHaveLength(250);
      expect(q.calls.map((u) => u.searchParams.get('page'))).toEqual(['1', '2']);
      for (const u of q.calls) {
        expect(u.searchParams.getAll(param)).toEqual(['1', '2', '3']);
        expect(u.searchParams.get('sortKey')).toBe('title');
      }
      // No filter would be the whole queue.
      expect(await client.getQueueOf([])).toEqual([]);
      expect(q.calls).toHaveLength(2);
    }
  });

  it('lidarr: hits /api/v1/queue, filters by artistIds, keeps artistId/albumId', async () => {
    const stub = stubFetch([
      { path: '/api/v1/queue', body: paged([queueRecord({ artistId: 5973, albumId: 41 })]) },
    ]);
    const client = new LidarrClient({
      baseUrl: 'http://lidarr.test:8686',
      fetchImpl: stub.fetchImpl,
      ...TEST_OPTS,
    });
    const records = await client.getQueue(5973);
    expect(stub.calls[0]?.url.pathname).toBe('/api/v1/queue');
    expect(stub.calls[0]?.url.searchParams.get('artistIds')).toBe('5973');
    expect(records[0]).toMatchObject({ artistId: 5973, albumId: 41 });
  });

  /**
   * A paging `/queue` stub over `all`: serves `page`/`pageSize` slices with the given `totalRecords`
   * (default: the true count), recording every request URL.
   */
  function pagingQueue(all: unknown[], totalRecords = all.length) {
    const calls: URL[] = [];
    const fetchImpl = (async (input: unknown) => {
      const url = new URL(String(input));
      calls.push(url);
      const page = Number(url.searchParams.get('page'));
      const pageSize = Number(url.searchParams.get('pageSize'));
      const records = all.slice((page - 1) * pageSize, page * pageSize);
      return new Response(
        JSON.stringify({ page, pageSize, sortKey: 'timeleft', sortDirection: 'ascending', totalRecords, records }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;
    return { calls, fetchImpl };
  }

  // Issue #556 — the whole-instance queue is `getQueueAll`, paged to totalRecords. The single-page
  // `getQueue` REQUIRES a parent id: unfiltered, its one 200-record page silently dropped Sonarr's tail
  // (212 items on 2026-09-23), so the Activity scan flapped those failures open/closed run to run.
  it('getQueueAll reads the WHOLE unfiltered queue across pages, up to totalRecords', async () => {
    const all = Array.from({ length: 262 }, (_, i) =>
      queueRecord({ id: i + 1, seriesId: 1000 + i, episodeId: 50_000 + i }),
    );
    const q = pagingQueue(all);
    const client = new SonarrClient({
      baseUrl: 'http://sonarr.test:8989',
      fetchImpl: q.fetchImpl,
      ...TEST_OPTS,
    });
    const records = await client.getQueueAll();
    expect(records).toHaveLength(262);
    expect(new Set(records.map((r) => r.id)).size).toBe(262);
    expect(q.calls.map((u) => u.searchParams.get('page'))).toEqual(['1', '2']);
    for (const u of q.calls) {
      expect(u.pathname).toBe('/api/v3/queue');
      expect(u.searchParams.get('pageSize')).toBe('250');
      expect(u.searchParams.has('seriesIds')).toBe(false); // unfiltered — the whole instance queue
    }
  });

  // OP1563 N4 — Sonarr's default order is the time left, which changes between two pages.
  it('sonarr getQueue asks for a fixed order, and returns a record served on two pages once', async () => {
    const all = Array.from({ length: 450 }, (_, i) => queueRecord({ id: i + 1, seriesId: 587, episodeId: 50_000 + i }));
    // A record that came in first moved everything down by one before the second page was read.
    const shifted = [queueRecord({ id: 999, seriesId: 587, episodeId: 60_000 }), ...all];
    const q = pagingQueue(all);
    const client = new SonarrClient({
      baseUrl: 'http://sonarr.test:8989',
      fetchImpl: ((input: unknown) =>
        new URL(String(input)).searchParams.get('page') === '1' ? q.fetchImpl(String(input)) : later.fetchImpl(String(input))) as typeof fetch,
      ...TEST_OPTS,
    });
    const later = pagingQueue(shifted);
    const ids = (await client.getQueue(587)).map((r) => r.id);
    expect(ids).toEqual(all.map((r) => (r as { id: number }).id));
    for (const u of [...q.calls, ...later.calls]) {
      expect(u.searchParams.get('sortKey')).toBe('title');
      expect(u.searchParams.get('sortDirection')).toBe('ascending');
    }
  });

  it('sonarr getQueue stops when a page past the end is the last page again, as Sonarr answers', async () => {
    const last = Array.from({ length: 3 }, (_, i) => queueRecord({ id: i + 1, seriesId: 587, episodeId: 1 + i }));
    let calls = 0;
    const client = new SonarrClient({
      baseUrl: 'http://sonarr.test:8989',
      fetchImpl: (async () => {
        if ((calls += 1) > 5) throw new Error('runaway paging');
        return new Response(JSON.stringify({ ...paged(last), totalRecords: 4 }), { status: 200, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch,
      ...TEST_OPTS,
    });
    expect(await client.getQueue(587)).toHaveLength(3);
    expect(calls).toBe(2);
  });

  it('getQueueAll stops on an empty page even when totalRecords over-counts (no runaway paging)', async () => {
    const all = Array.from({ length: 3 }, (_, i) => queueRecord({ id: i + 1, movieId: 10 + i }));
    const q = pagingQueue(all, 999); // the envelope claims far more than exists
    const client = new RadarrClient({
      baseUrl: 'http://radarr.test:7878',
      fetchImpl: q.fetchImpl,
      ...TEST_OPTS,
    });
    const records = await client.getQueueAll();
    expect(records).toHaveLength(3);
    expect(q.calls.map((u) => u.searchParams.get('page'))).toEqual(['1', '2']); // page 2 came back empty
  });
});
