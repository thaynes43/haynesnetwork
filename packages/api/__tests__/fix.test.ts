// DESIGN-005 D-15/D-17 — fix router integration tests: embedded PG16 + fetch-stubbed
// *arr bundles (ADR-010). Covers AC-07 (blocklist + search with the right ids), AC-08
// (delete + search fallback), the R-47 rate limit, the failure path, and R-46
// visibility (myFixes / adminList).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, eq } from 'drizzle-orm';
import * as schema from '@hnet/db/schema';
import {
  carryTitleCheckForward,
  claimEpisodeFixRun,
  finishEpisodeFixRun,
  MEDIA_ACTION_BUDGET_FALLBACK,
  setRepairGuideRemedies,
  startEpisodeFixRun,
  tombstoneMissingItems,
} from '@hnet/domain';
import {
  bootMigratedDb,
  caller,
  createUser,
  makeCtx,
  seedMediaItem,
  sessionUser,
  wireShape,
  type TestDb,
} from './helpers';
import { episodeJson, grabHistoryJson, historyPage, movieJson, seriesHistoryRoute, stubArrBundle } from './arr-stubs';

let tdb: TestDb;

beforeAll(async () => {
  tdb = await bootMigratedDb();
}, 120_000);

afterAll(async () => {
  await tdb.stop();
});

function sonarrHappyRoutes(grabId = 771) {
  return [
    {
      path: '/api/v3/episode',
      body: [episodeJson(50101, 1, 1), episodeJson(50102, 1, 2), episodeJson(50103, 1, 3)],
    },
    {
      path: '/api/v3/history',
      body: historyPage([
        grabHistoryJson(grabId, '2026-07-01T10:00:00Z', { episodeId: 50102, seriesId: 501 }),
      ]),
    },
    seriesHistoryRoute([{ id: grabId, date: '2026-07-01T10:00:00Z', episodeId: 50102, seriesId: 501 }]),
    { method: 'POST', path: new RegExp(`^/api/v3/history/failed/\\d+$`), body: {} },
    {
      method: 'POST',
      path: '/api/v3/command',
      status: 201,
      body: { id: 9001, name: 'EpisodeSearch' },
    },
  ];
}

async function fixRow(fixId: string) {
  const [row] = await tdb.db
    .select()
    .from(schema.fixRequests)
    .where(eq(schema.fixRequests.id, fixId));
  if (!row) throw new Error(`fix ${fixId} not found`);
  return row;
}

async function eventsFor(mediaItemId: string) {
  return tdb.db
    .select({ eventType: schema.ledgerEvents.eventType, payload: schema.ledgerEvents.payload })
    .from(schema.ledgerEvents)
    .where(eq(schema.ledgerEvents.mediaItemId, mediaItemId))
    .orderBy(asc(schema.ledgerEvents.createdAt));
}

describe('fix.create — safe wrong-file refusal for one episode (DESIGN-055 D-15)', () => {
  it('keeps the requested and adjacent files out of legacy writes on a repeated or alternate report', async () => {
    const member = await createUser(tdb.db);
    const seriesId = 1815;
    const item = await seedMediaItem(tdb.db, 'sonarr', { title: 'Frontier Patrol', arrItemId: seriesId });
    const fileReported = 97_007;
    const fileAdjacent = 97_006;
    const adjacent = episodeJson(18_156, 1, 6, { seriesId, title: 'Rough Stock', episodeFileId: fileAdjacent });
    const reported = episodeJson(18_157, 1, 7, { seriesId, title: 'The Dawn Ride', episodeFileId: fileReported });
    const flag = await carryTitleCheckForward({
      db: tdb.db,
      seriesId,
      mediaItemId: item.id,
      oldFileId: 90_007,
      newFileId: fileReported,
      names: ['Frontier.Patrol.S01E07.Rough.Stock.1080p.WEB-DL-GRP'],
      episodes: [adjacent, reported],
      fileEpisodeIds: [reported.id],
    });
    expect(flag.verdict).toBe('disagrees');

    const stub = stubArrBundle([{ path: '/api/v3/episode', body: [adjacent, reported] }]);
    const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));
    const input = { mediaItemId: item.id, targetChildId: reported.id };
    for (const reason of ['wrong_content', 'other', 'wrong_content'] as const) {
      const error = await api.fix.create({
        ...input,
        reason,
        ...(reason === 'other' ? { reasonText: "This file plays S01E06" } : {}),
      }).catch((e: unknown) => e);
      expect(wireShape(error, 'fix.create')).toMatchObject({
        data: { code: 'PRECONDITION_FAILED', appCode: 'FIX_REFUSED' },
        message: "Couldn't fix this episode. Replacing it could remove the current file before the new one is in place.",
      });
    }
    expect(stub.calls.map((call) => [call.method, call.url.pathname])).toEqual(
      Array.from({ length: 3 }, () => [['GET', '/api/v3/queue'], ['GET', '/api/v3/episode']]).flat(),
    );
    expect(await eventsFor(item.id)).toEqual([]);

    const { before } = await setRepairGuideRemedies({
      db: tdb.db,
      actorId: null,
      remedies: { replacement_preview: true },
    });
    try {
      for (const reason of ['wrong_content', 'other'] as const) {
        const error = await api.fix.preview({ ...input, reason }).catch((e: unknown) => e);
        expect(wireShape(error, 'fix.preview')).toMatchObject({
          data: { appCode: 'FIX_REFUSED' },
          message: "Couldn't fix this episode. Replacing it could remove the current file before the new one is in place.",
        });
      }
      expect(stub.callsFor('GET', '/api/v3/release')).toHaveLength(0);
    } finally {
      await setRepairGuideRemedies({ db: tdb.db, actorId: null, remedies: before });
    }

    const unknownEpisode = await api.fix.create({
      ...input, targetChildId: reported.id + 1, reason: 'wrong_content',
    }).catch((error: unknown) => error);
    expect(wireShape(unknownEpisode, 'fix.create').data.code).toBe('NOT_FOUND');

    const missing = stubArrBundle([{
      path: '/api/v3/episode',
      body: [adjacent, { ...reported, episodeFileId: 0, hasFile: false }],
    }]);
    const missingApi = caller(makeCtx(tdb.db, sessionUser(member), missing.bundle));
    const missingEpisode = await missingApi.fix.create({ ...input, reason: 'wrong_content' }).catch((error: unknown) => error);
    expect(wireShape(missingEpisode, 'fix.create')).toMatchObject({
      data: { appCode: 'FIX_REFUSED' },
      message: "Couldn't fix this episode. There isn't a current file to replace.",
    });
    expect(missing.calls.every((call) => call.method === 'GET')).toBe(true);

    const unavailable = stubArrBundle([{ path: '/api/v3/episode', status: 503, body: {} }]);
    const unavailableApi = caller(makeCtx(tdb.db, sessionUser(member), unavailable.bundle));
    const error = await unavailableApi.fix.create({
      ...input, reason: 'other', reasonText: 'This file plays the wrong episode.',
    }).catch((e: unknown) => e);
    expect(wireShape(error, 'fix.create')).toMatchObject({
      data: { code: 'PRECONDITION_FAILED', appCode: 'FIX_REFUSED' },
      message: "Couldn't fix this episode. The media manager didn't confirm which file is on it.",
    });
    expect(unavailable.calls.every((call) => call.method === 'GET')).toBe(true);
    expect(await eventsFor(item.id)).toEqual([]);
  });
});

describe('fix.create — primary path (AC-07)', () => {
  it.each([
    { reason: 'other', reasonText: 'Playback cuts out', seriesId: 65_001 },
    { reason: 'wont_play_corrupt', seriesId: 65_101 },
  ] as const)('observes the acknowledged $reason search after responding, even when the first read is still active', async ({ seriesId, ...report }) => {
    const member = await createUser(tdb.db);
    const episodeId = seriesId + 1;
    const item = await seedMediaItem(tdb.db, 'sonarr', { title: `Command Observation Test ${seriesId}`, arrItemId: seriesId });
    const tasks: Array<() => Promise<void>> = [];
    let queuedAt = '';
    let commandReads = 0;
    const stub = stubArrBundle([
      { path: '/api/v3/episode', body: [episodeJson(episodeId, 1, 2, { seriesId })] },
      { path: '/api/v3/history', body: historyPage([grabHistoryJson(65_003, '2026-07-01T10:00:00Z', { episodeId, seriesId })]) },
      seriesHistoryRoute([{ id: 65_003, date: '2026-07-01T10:00:00Z', episodeId, seriesId }]),
      { method: 'POST', path: '/api/v3/history/failed/65003', body: {} },
      { method: 'POST', path: '/api/v3/command', status: 201, body: () => {
        queuedAt = new Date().toISOString();
        return { id: 65_004, name: 'EpisodeSearch' };
      } },
      { path: '/api/v3/command/65004', body: () => ({
        id: 65_004,
        name: 'EpisodeSearch',
        body: { episodeIds: [episodeId] },
        trigger: 'manual',
        queued: queuedAt,
        started: queuedAt,
        ended: new Date().toISOString(),
        status: ++commandReads === 1 ? 'started' : 'completed',
        message: commandReads === 1 ? null : 'Episode search completed. 0 reports downloaded.',
      }) },
    ]);
    const api = caller({
      ...makeCtx(tdb.db, sessionUser(member), stub.bundle),
      afterResponse: (task) => { tasks.push(task); },
    });
    const result = await api.fix.create({ mediaItemId: item.id, targetChildId: episodeId, ...report });
    expect(result.status).toBe('search_triggered');
    expect(commandReads).toBe(0);
    expect(tasks).toHaveLength(1);
    await tasks[0]!();
    expect(commandReads).toBe(2);
    expect((await fixRow(result.id)).status).toBe('failed');
    expect(await eventsFor(item.id)).toContainEqual(expect.objectContaining({
      eventType: 'fix_failed', payload: expect.objectContaining({ reason: 'no_download' }),
    }));
    expect(stub.callsFor('POST', '/api/v3/command')).toHaveLength(1);
  }, 15_000);

  it('blocklists the grab behind the current file, triggers the search, and records everything', async () => {
    const member = await createUser(tdb.db);
    const item = await seedMediaItem(tdb.db, 'sonarr', { title: 'Alpha Show', arrItemId: 501 });
    const stub = stubArrBundle(sonarrHappyRoutes());
    const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));

    const result = await api.fix.create({
      mediaItemId: item.id,
      targetChildId: 50102,
      reason: 'wrong_language',
    });
    expect(result.status).toBe('search_triggered');
    expect(result.pathTaken).toBe('blocklist_search');
    expect(result.targetLabel).toBe('S01E02 · Episode 2');

    // The destructive calls hit the right *arr endpoints with the right ids.
    const failed = stub.callsFor('POST', '/api/v3/history/failed/');
    expect(failed).toHaveLength(1);
    expect(failed[0]!.url.pathname).toBe('/api/v3/history/failed/771');
    // The series history: it holds the import that names the current file's download (D-15, OP1559).
    const grabLookups = stub.callsFor('GET', '/api/v3/history');
    expect(grabLookups.map((c) => [c.url.pathname, c.url.searchParams.get('seriesId')])).toEqual([['/api/v3/history/series', '501']]);
    const commands = stub.callsFor('POST', '/api/v3/command');
    expect(commands).toHaveLength(1);
    expect(commands[0]!.body).toEqual({ name: 'EpisodeSearch', episodeIds: [50102] });

    // The fix row is the audit record (D-09): status, path, ordered actions.
    const row = await fixRow(result.id);
    expect(row.status).toBe('search_triggered');
    expect(row.pathTaken).toBe('blocklist_search');
    expect(row.targetArrChildId).toBe(50102);
    expect(row.reason).toBe('wrong_language');
    const steps = row.actionsTaken.map((a) => a.step);
    // D-25: Redownload Failed is read before the mark (off here, the ADR-098 state), so the Fix searches itself.
    expect(steps).toEqual(['created', 'resolve_grab', 'redownload_check', 'mark_failed', 'trigger_search']);
    expect(row.actionsTaken[1]).toMatchObject({ grabHistoryId: 771, ok: true });
    expect(row.actionsTaken[2]).toMatchObject({ autoRedownloadFailed: false, arrSearches: false });
    expect(row.actionsTaken[4]).toMatchObject({ commandId: 9001, commandName: 'EpisodeSearch' });

    // Ledger events: fix_requested + fix_actioned (D-09 lifecycle markers).
    const events = await eventsFor(item.id);
    expect(events.map((e) => e.eventType)).toEqual(['fix_requested', 'fix_actioned']);
    expect(events[0]!.payload).toMatchObject({ fixRequestId: result.id, reason: 'wrong_language' });
  });

  it('requires an episode target for sonarr (FIX_TARGET_REQUIRED)', async () => {
    const member = await createUser(tdb.db);
    const item = await seedMediaItem(tdb.db, 'sonarr', { title: 'Beta Show', arrItemId: 502 });
    const stub = stubArrBundle([]);
    const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));

    const err = await api.fix
      .create({ mediaItemId: item.id, reason: 'wrong_content' })
      .catch((e: unknown) => e);
    const shape = wireShape(err, 'fix.create');
    expect(shape.data.code).toBe('UNPROCESSABLE_CONTENT');
    expect(shape.data.appCode).toBe('FIX_TARGET_REQUIRED');
    expect(stub.calls).toHaveLength(0); // rejected before any *arr call
  });

  it('rejects fixes on tombstoned items (LEDGER_ITEM_TOMBSTONED)', async () => {
    const member = await createUser(tdb.db);
    const item = await seedMediaItem(tdb.db, 'radarr', { title: 'Gone Movie', arrItemId: 601 });
    await tombstoneMissingItems({ db: tdb.db, arrKind: 'radarr', seenArrItemIds: [] });
    const stub = stubArrBundle([]);
    const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));

    const err = await api.fix
      .create({ mediaItemId: item.id, reason: 'wont_play_corrupt' })
      .catch((e: unknown) => e);
    const shape = wireShape(err, 'fix.create');
    expect(shape.data.code).toBe('PRECONDITION_FAILED');
    expect(shape.data.appCode).toBe('LEDGER_ITEM_TOMBSTONED');
  });
});

describe('fix.create — exactly one search per Fix (DESIGN-005 D-25, issue #646)', () => {
  let nextArtist = 700;
  const lidarrAlbum = (artistId: number) => ({
    id: artistId * 10 + 1,
    artistId,
    foreignAlbumId: '11111111-2222-3333-4444-555555555555',
    title: 'First Light',
    albumType: 'Album',
    monitored: true,
    anyReleaseOk: true,
    releaseDate: '2019-05-17T00:00:00Z',
    statistics: { trackFileCount: 2, trackCount: 2, totalTrackCount: 2, sizeOnDisk: 9 },
  });
  /** A Lidarr album Fix whose grab came from `releaseSource`, against Lidarr's Redownload Failed settings. */
  async function lidarrFix(
    config: { autoRedownloadFailed: boolean; autoRedownloadFailedFromInteractiveSearch?: boolean } | 'error',
    releaseSource = 'Search',
  ) {
    const member = await createUser(tdb.db);
    const artistId = (nextArtist += 1);
    const albumId = artistId * 10 + 1;
    const item = await seedMediaItem(tdb.db, 'lidarr', {
      title: `Artist ${artistId}`,
      arrItemId: artistId,
      rootFolder: '/data/media/music',
    });
    const stub = stubArrBundle([
      { path: '/api/v1/album', body: [lidarrAlbum(artistId)] },
      {
        path: '/api/v1/history',
        body: historyPage([
          grabHistoryJson(781, '2026-07-01T10:00:00Z', {
            albumId,
            artistId,
            data: { indexer: 'TestIndexer', releaseSource },
          }),
        ]),
      },
      config === 'error'
        ? { path: '/api/v1/config/downloadclient', status: 500, body: { message: 'boom' } }
        : { path: '/api/v1/config/downloadclient', body: { ...config, id: 1 } },
      { method: 'POST', path: /^\/api\/v1\/history\/failed\/\d+$/, body: {} },
      { method: 'POST', path: '/api/v1/command', status: 201, body: { id: 9004, name: 'AlbumSearch' } },
    ]);
    const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));
    return { api, stub, item, albumId };
  }

  it("Lidarr with Redownload Failed on: the mark-failed is the one search trigger, the Fix sends no AlbumSearch", async () => {
    const { api, stub, item, albumId } = await lidarrFix({ autoRedownloadFailed: true, autoRedownloadFailedFromInteractiveSearch: true });
    const result = await api.fix.create({ mediaItemId: item.id, targetChildId: albumId, reason: 'wont_play_corrupt' });
    expect(result).toMatchObject({ status: 'search_triggered', pathTaken: 'blocklist_search' });
    // The setting is read BEFORE the mark, then exactly one write: the mark. No search command from the Fix.
    const order = stub.calls.map((c) => `${c.method} ${c.url.pathname}`);
    expect(order.indexOf('GET /api/v1/config/downloadclient')).toBeLessThan(order.indexOf('POST /api/v1/history/failed/781'));
    expect(stub.callsFor('POST', '/api/v1/history/failed/')).toHaveLength(1);
    expect(stub.callsFor('POST', '/api/v1/command')).toHaveLength(0);
    const row = await fixRow(result.id);
    expect(row.status).toBe('search_triggered');
    expect(row.actionsTaken.map((a) => a.step)).toEqual(['created', 'resolve_grab', 'redownload_check', 'mark_failed', 'trigger_search']);
    expect(row.actionsTaken[2]).toMatchObject({ autoRedownloadFailed: true, releaseSource: 'Search', arrSearches: true });
    expect(row.actionsTaken[4]).toMatchObject({ ok: true, skipped: true, searchedBy: 'lidarr' });
  });

  it('Redownload Failed off: the Fix sends its one AlbumSearch', async () => {
    const { api, stub, item, albumId } = await lidarrFix({ autoRedownloadFailed: false, autoRedownloadFailedFromInteractiveSearch: true });
    const result = await api.fix.create({ mediaItemId: item.id, targetChildId: albumId, reason: 'wont_play_corrupt' });
    expect(result.status).toBe('search_triggered');
    expect(stub.callsFor('POST', '/api/v1/command').map((c) => c.body)).toEqual([{ name: 'AlbumSearch', albumIds: [albumId] }]);
    const row = await fixRow(result.id);
    expect(row.actionsTaken[2]).toMatchObject({ step: 'redownload_check', arrSearches: false });
    expect(row.actionsTaken[4]).toMatchObject({ step: 'trigger_search', commandId: 9004 });
  });

  it('an interactive-search grab while its interactive twin is off: the *arr will not search, so the Fix does', async () => {
    const { api, stub, item, albumId } = await lidarrFix(
      { autoRedownloadFailed: true, autoRedownloadFailedFromInteractiveSearch: false },
      'InteractiveSearch',
    );
    await api.fix.create({ mediaItemId: item.id, targetChildId: albumId, reason: 'wont_play_corrupt' });
    expect(stub.callsFor('POST', '/api/v1/command')).toHaveLength(1);
  });

  it('a failed Redownload Failed read fails the Fix before anything is marked or searched', async () => {
    const { api, stub, item, albumId } = await lidarrFix('error');
    await expect(
      api.fix.create({ mediaItemId: item.id, targetChildId: albumId, reason: 'wont_play_corrupt' }),
    ).rejects.toMatchObject({ code: 'BAD_GATEWAY' });
    expect(stub.callsFor('POST', '/api/v1/history/failed/')).toHaveLength(0);
    expect(stub.callsFor('POST', '/api/v1/command')).toHaveLength(0);
  });

  it('Sonarr season with Redownload Failed on: the marks are the search triggers, no SeasonSearch', async () => {
    const member = await createUser(tdb.db);
    const item = await seedMediaItem(tdb.db, 'sonarr', { title: 'Season Show Two', arrItemId: 804 });
    const stub = stubArrBundle([
      {
        path: '/api/v3/episode',
        body: [episodeJson(80401, 1, 1, { seriesId: 804 }), episodeJson(80402, 1, 2, { seriesId: 804 })],
      },
      {
        path: '/api/v3/history',
        body: (url: URL) =>
          historyPage([
            grabHistoryJson(900_000 + Number(url.searchParams.get('episodeId')), '2026-07-01T10:00:00Z', {
              episodeId: Number(url.searchParams.get('episodeId')),
              seriesId: 804,
              data: { releaseSource: 'Rss' },
            }),
          ]),
      },
      { path: '/api/v3/config/downloadclient', body: { autoRedownloadFailed: true, autoRedownloadFailedFromInteractiveSearch: true } },
      { method: 'POST', path: /^\/api\/v3\/history\/failed\/\d+$/, body: {} },
      { method: 'POST', path: '/api/v3/command', status: 201, body: { id: 9101, name: 'SeasonSearch' } },
    ]);
    const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));
    const result = await api.fix.create({ mediaItemId: item.id, scope: 'season', seasonNumber: 1, reason: 'wrong_version_quality' });
    expect(result.status).toBe('search_triggered');
    expect(stub.callsFor('POST', '/api/v3/history/failed/')).toHaveLength(2);
    expect(stub.callsFor('POST', '/api/v3/command')).toHaveLength(0);
    const row = await fixRow(result.id);
    expect(row.actionsTaken.at(-1)).toMatchObject({ step: 'trigger_search', skipped: true, searchedBy: 'sonarr' });
  });

  /** A Sonarr season Fix with Redownload Failed on; `grabOf` gives each episode's grab (or none). */
  async function seasonFixWithRedownloadOn(
    arrItemId: number,
    episodes: Array<{ id: number; hasFile: boolean }>,
    grabOf: (episodeId: number) => { id: number; downloadId: string } | null,
  ) {
    const member = await createUser(tdb.db);
    const item = await seedMediaItem(tdb.db, 'sonarr', { title: `Season Show ${arrItemId}`, arrItemId });
    const stub = stubArrBundle([
      {
        path: '/api/v3/episode',
        body: episodes.map((e, i) => episodeJson(e.id, 1, i + 1, { seriesId: arrItemId, hasFile: e.hasFile })),
      },
      {
        path: '/api/v3/history',
        body: (url: URL) => {
          const episodeId = Number(url.searchParams.get('episodeId'));
          const g = grabOf(episodeId);
          return historyPage(
            g
              ? [grabHistoryJson(g.id, '2026-07-01T10:00:00Z', { episodeId, seriesId: arrItemId, downloadId: g.downloadId, data: { releaseSource: 'Rss' } })]
              : [],
          );
        },
      },
      { path: '/api/v3/config/downloadclient', body: { autoRedownloadFailed: true, autoRedownloadFailedFromInteractiveSearch: true } },
      { method: 'POST', path: /^\/api\/v3\/history\/failed\/\d+$/, body: {} },
      { method: 'POST', path: '/api/v3/command', status: 201, body: { id: 9103, name: 'EpisodeSearch' } },
    ]);
    const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));
    const result = await api.fix.create({ mediaItemId: item.id, scope: 'season', seasonNumber: 1, reason: 'wrong_version_quality' });
    return { stub, result };
  }

  it('a season pack is marked once (one record per download, not per episode), and its missing episode is the *arr\'s to search', async () => {
    // E1 and E2 on disk from one pack download; E3 missing but grabbed in the same pack.
    const { stub, result } = await seasonFixWithRedownloadOn(
      806,
      [
        { id: 80601, hasFile: true },
        { id: 80602, hasFile: true },
        { id: 80603, hasFile: false },
      ],
      (episodeId) => ({ id: 960_000 + episodeId, downloadId: 'SABnzbd_nzo_pack' }),
    );
    expect(result.status).toBe('search_triggered');
    expect(stub.callsFor('POST', '/api/v3/history/failed/').map((c) => c.url.pathname)).toEqual([
      '/api/v3/history/failed/1040601',
    ]);
    expect(stub.callsFor('POST', '/api/v3/command')).toHaveLength(0);
  });

  it("a season's missing episode outside the re-searched downloads still gets the Fix's EpisodeSearch", async () => {
    // E1 on disk (its download is re-searched by the *arr); E2 missing, never grabbed; E3 missing, grabbed elsewhere.
    const { stub } = await seasonFixWithRedownloadOn(
      807,
      [
        { id: 80701, hasFile: true },
        { id: 80702, hasFile: false },
        { id: 80703, hasFile: false },
      ],
      (episodeId) =>
        episodeId === 80701
          ? { id: 970_701, downloadId: 'SABnzbd_nzo_e1' }
          : episodeId === 80703
            ? { id: 970_703, downloadId: 'SABnzbd_nzo_other' }
            : null,
    );
    expect(stub.callsFor('POST', '/api/v3/history/failed/')).toHaveLength(1);
    expect(stub.callsFor('POST', '/api/v3/command').map((c) => c.body)).toEqual([
      { name: 'EpisodeSearch', episodeIds: [80702, 80703] },
    ]);
  });

  it('Sonarr season where the *arr re-searches only some grabs: the Fix searches only the other episodes', async () => {
    const member = await createUser(tdb.db);
    const item = await seedMediaItem(tdb.db, 'sonarr', { title: 'Season Show Three', arrItemId: 805 });
    const stub = stubArrBundle([
      {
        path: '/api/v3/episode',
        body: [episodeJson(80501, 1, 1, { seriesId: 805 }), episodeJson(80502, 1, 2, { seriesId: 805 })],
      },
      {
        path: '/api/v3/history',
        body: (url: URL) => {
          const episodeId = Number(url.searchParams.get('episodeId'));
          return historyPage([
            grabHistoryJson(900_000 + episodeId, '2026-07-01T10:00:00Z', {
              episodeId,
              seriesId: 805,
              data: { releaseSource: episodeId === 80502 ? 'InteractiveSearch' : 'Rss' },
            }),
          ]);
        },
      },
      { path: '/api/v3/config/downloadclient', body: { autoRedownloadFailed: true, autoRedownloadFailedFromInteractiveSearch: false } },
      { method: 'POST', path: /^\/api\/v3\/history\/failed\/\d+$/, body: {} },
      { method: 'POST', path: '/api/v3/command', status: 201, body: { id: 9102, name: 'EpisodeSearch' } },
    ]);
    const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));
    await api.fix.create({ mediaItemId: item.id, scope: 'season', seasonNumber: 1, reason: 'wrong_version_quality' });
    expect(stub.callsFor('POST', '/api/v3/command').map((c) => c.body)).toEqual([
      { name: 'EpisodeSearch', episodeIds: [80502] },
    ]);
  });
});

describe('fix.create — fallback path (AC-08)', () => {
  it('deletes the file and searches when no grab history exists (radarr)', async () => {
    const member = await createUser(tdb.db);
    const item = await seedMediaItem(tdb.db, 'radarr', { title: 'Broken Movie', arrItemId: 602 });
    const stub = stubArrBundle([
      { path: '/api/v3/history/movie', body: [] }, // no grab history
      { path: '/api/v3/movie/602', body: movieJson(602, { movieFileId: 4501, hasFile: true }) },
      { method: 'DELETE', path: '/api/v3/moviefile/4501', body: {} },
      {
        method: 'POST',
        path: '/api/v3/command',
        status: 201,
        body: { id: 9002, name: 'MoviesSearch' },
      },
    ]);
    const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));

    const result = await api.fix.create({ mediaItemId: item.id, reason: 'wrong_version_quality' });
    expect(result.status).toBe('search_triggered');
    expect(result.pathTaken).toBe('delete_search');
    expect(result.targetLabel).toBeNull(); // radarr targets the movie itself

    expect(stub.callsFor('DELETE', '/api/v3/moviefile/4501')).toHaveLength(1);
    expect(stub.callsFor('POST', '/api/v3/history/failed/')).toHaveLength(0);
    const commands = stub.callsFor('POST', '/api/v3/command');
    expect(commands[0]!.body).toEqual({ name: 'MoviesSearch', movieIds: [602] });

    const row = await fixRow(result.id);
    expect(row.pathTaken).toBe('delete_search');
    expect(row.actionsTaken.map((a) => a.step)).toEqual([
      'created',
      'resolve_grab',
      'delete_file',
      'trigger_search',
    ]);
    expect(row.actionsTaken[1]).toMatchObject({ grabHistoryId: null });
  });

  it('deletes every track file for a lidarr album fix', async () => {
    const member = await createUser(tdb.db);
    const item = await seedMediaItem(tdb.db, 'lidarr', {
      title: 'Artist Seven',
      arrItemId: 7,
      rootFolder: '/data/media/music',
    });
    const stub = stubArrBundle([
      {
        path: '/api/v1/album',
        body: [
          {
            id: 71,
            artistId: 7,
            foreignAlbumId: '11111111-2222-3333-4444-555555555555',
            title: 'First Light',
            albumType: 'Album',
            monitored: true,
            anyReleaseOk: true,
            releaseDate: '2019-05-17T00:00:00Z',
            statistics: { trackFileCount: 2, trackCount: 2, totalTrackCount: 2, sizeOnDisk: 9 },
          },
        ],
      },
      { path: '/api/v1/history', body: historyPage([]) }, // no grabs (import-list era, Q-08)
      {
        path: '/api/v1/trackfile',
        body: [
          { id: 9001, albumId: 71 },
          { id: 9002, albumId: 71 },
        ],
      },
      { method: 'DELETE', path: /^\/api\/v1\/trackfile\/\d+$/, body: {} },
      {
        method: 'POST',
        path: '/api/v1/command',
        status: 201,
        body: { id: 9003, name: 'AlbumSearch' },
      },
    ]);
    const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));

    const result = await api.fix.create({
      mediaItemId: item.id,
      targetChildId: 71,
      reason: 'wont_play_corrupt',
    });
    expect(result.pathTaken).toBe('delete_search');
    expect(result.targetLabel).toBe('First Light');
    const deletes = stub.callsFor('DELETE', '/api/v1/trackfile/');
    expect(deletes.map((c) => c.url.pathname)).toEqual([
      '/api/v1/trackfile/9001',
      '/api/v1/trackfile/9002',
    ]);
    expect(stub.callsFor('POST', '/api/v1/command')[0]!.body).toEqual({
      name: 'AlbumSearch',
      albumIds: [71],
    });
  });
});

describe('fix.create — failures land failed + FIX_RECORDED_FAILED', () => {
  it('records the failed step and surfaces BAD_GATEWAY when the blocklist call 500s', async () => {
    const member = await createUser(tdb.db);
    const item = await seedMediaItem(tdb.db, 'sonarr', { title: 'Gamma Show', arrItemId: 503 });
    const stub = stubArrBundle([
      { path: '/api/v3/episode', body: [episodeJson(50301, 2, 1, { seriesId: 503 })] },
      {
        path: '/api/v3/history',
        body: historyPage([
          grabHistoryJson(881, '2026-07-01T10:00:00Z', { episodeId: 50301, seriesId: 503 }),
        ]),
      },
      seriesHistoryRoute([{ id: 881, date: '2026-07-01T10:00:00Z', episodeId: 50301, seriesId: 503 }]),
      {
        method: 'POST',
        path: /^\/api\/v3\/history\/failed\/\d+$/,
        status: 500,
        body: { message: 'boom' },
      },
    ]);
    const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));

    const err = await api.fix
      // A non-subtitle reason: missing_subtitles now routes to Bazarr (ADR-016), so it would
      // no longer take this blocklist path. This test exercises the *arr blocklist failure.
      .create({ mediaItemId: item.id, targetChildId: 50301, reason: 'wont_play_corrupt' })
      .catch((e: unknown) => e);
    const shape = wireShape(err, 'fix.create');
    expect(shape.data.code).toBe('BAD_GATEWAY');
    expect(shape.data.appCode).toBe('FIX_RECORDED_FAILED');

    // The row is terminal 'failed' with the response captured (R-46).
    const [row] = await tdb.db
      .select()
      .from(schema.fixRequests)
      .where(eq(schema.fixRequests.mediaItemId, item.id));
    expect(row!.status).toBe('failed');
    const failedStep = row!.actionsTaken.find((a) => a.step === 'mark_failed');
    expect(failedStep).toMatchObject({ ok: false, status: 500 });
    const events = await eventsFor(item.id);
    expect(events.map((e) => e.eventType)).toEqual(['fix_requested', 'fix_failed']);
  });
});

describe('fix.create — rate limit (R-47)', () => {
  it(`trips at request #${MEDIA_ACTION_BUDGET_FALLBACK + 1} within an hour with FIX_RATE_LIMIT_EXCEEDED`, async () => {
    const member = await createUser(tdb.db);
    const item = await seedMediaItem(tdb.db, 'sonarr', { title: 'Delta Show', arrItemId: 504 });
    const stub = stubArrBundle([
      {
        path: '/api/v3/episode',
        body: Array.from({ length: MEDIA_ACTION_BUDGET_FALLBACK + 1 }, (_, i) =>
          episodeJson(50400 + i + 1, 1, i + 1, { seriesId: 504 }),
        ),
      },
      {
        path: '/api/v3/history',
        body: (url: URL) =>
          historyPage([
            grabHistoryJson(
              900 + Number(url.searchParams.get('episodeId')),
              '2026-07-01T10:00:00Z',
              {
                episodeId: Number(url.searchParams.get('episodeId')),
                seriesId: 504,
              },
            ),
          ]),
      },
      seriesHistoryRoute(
        Array.from({ length: MEDIA_ACTION_BUDGET_FALLBACK + 1 }, (_, i) => ({
          id: 900 + 50400 + i + 1,
          date: '2026-07-01T10:00:00Z',
          episodeId: 50400 + i + 1,
          seriesId: 504,
        })),
      ),
      { method: 'POST', path: /^\/api\/v3\/history\/failed\/\d+$/, body: {} },
      {
        method: 'POST',
        path: '/api/v3/command',
        status: 201,
        body: { id: 1, name: 'EpisodeSearch' },
      },
    ]);
    const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));

    for (let i = 1; i <= MEDIA_ACTION_BUDGET_FALLBACK; i++) {
      const res = await api.fix.create({
        mediaItemId: item.id,
        targetChildId: 50400 + i,
        reason: 'wrong_language',
      });
      expect(res.status).toBe('search_triggered');
    }
    const err = await api.fix
      .create({
        mediaItemId: item.id,
        targetChildId: 50400 + MEDIA_ACTION_BUDGET_FALLBACK + 1,
        reason: 'wrong_language',
      })
      .catch((e: unknown) => e);
    const shape = wireShape(err, 'fix.create');
    expect(shape.data.code).toBe('TOO_MANY_REQUESTS');
    expect(shape.data.appCode).toBe('FIX_RATE_LIMIT_EXCEEDED');

    // Exactly MEDIA_ACTION_BUDGET_FALLBACK rows landed; the over-limit one never created a pending row.
    const rows = await tdb.db
      .select({ id: schema.fixRequests.id })
      .from(schema.fixRequests)
      .where(
        and(
          eq(schema.fixRequests.mediaItemId, item.id),
          eq(schema.fixRequests.requesterId, member.id),
        ),
      );
    expect(rows).toHaveLength(MEDIA_ACTION_BUDGET_FALLBACK);
  });

  it('dedupes an open fix on the same target (FIX_ALREADY_OPEN)', async () => {
    const member = await createUser(tdb.db);
    const other = await createUser(tdb.db);
    const item = await seedMediaItem(tdb.db, 'sonarr', { title: 'Epsilon Show', arrItemId: 505 });
    const stub = stubArrBundle([
      { path: '/api/v3/episode', body: [episodeJson(50501, 1, 1, { seriesId: 505 })] },
      {
        path: '/api/v3/history',
        body: historyPage([
          grabHistoryJson(991, '2026-07-01T10:00:00Z', { episodeId: 50501, seriesId: 505 }),
        ]),
      },
      seriesHistoryRoute([{ id: 991, date: '2026-07-01T10:00:00Z', episodeId: 50501, seriesId: 505 }]),
      { method: 'POST', path: /^\/api\/v3\/history\/failed\/\d+$/, body: {} },
      {
        method: 'POST',
        path: '/api/v3/command',
        status: 201,
        body: { id: 2, name: 'EpisodeSearch' },
      },
    ]);
    const first = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));
    await first.fix.create({
      mediaItemId: item.id,
      targetChildId: 50501,
      reason: 'wrong_language',
    });

    const second = caller(makeCtx(tdb.db, sessionUser(other), stub.bundle));
    const err = await second.fix
      .create({ mediaItemId: item.id, targetChildId: 50501, reason: 'wrong_content' })
      .catch((e: unknown) => e);
    const shape = wireShape(err, 'fix.create');
    expect(shape.data.code).toBe('CONFLICT');
    expect(shape.data.appCode).toBe('FIX_ALREADY_OPEN');
  });
});

describe('fix.forceSearch — roll-up scopes (media-hierarchy actions, D-17)', () => {
  it('whole-show search fires SeriesSearch and records a search_requested event', async () => {
    const member = await createUser(tdb.db);
    const item = await seedMediaItem(tdb.db, 'sonarr', { title: 'Show A', arrItemId: 801 });
    const stub = stubArrBundle([
      { method: 'POST', path: '/api/v3/command', status: 201, body: { id: 1, name: 'SeriesSearch' } },
    ]);
    const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));

    const result = await api.fix.forceSearch({ mediaItemId: item.id, scope: 'show' });
    expect(result).toMatchObject({ outcome: 'searched', repairRequestId: null, fixRequestId: null });
    expect(result.commandName).toBe('SeriesSearch');
    expect(stub.callsFor('POST', '/api/v3/command')[0]!.body).toEqual({
      name: 'SeriesSearch',
      seriesId: 801,
    });
    // Search-only: NO blocklist / delete, one audited event.
    expect(stub.callsFor('POST', '/api/v3/history/failed/')).toHaveLength(0);
    const events = await eventsFor(item.id);
    expect(events.map((e) => e.eventType)).toEqual(['search_requested']);
    expect(events[0]!.payload).toMatchObject({ scope: 'show', targetArrChildId: null });
  });

  it('season search fires SeasonSearch with seriesId + seasonNumber', async () => {
    const member = await createUser(tdb.db);
    const item = await seedMediaItem(tdb.db, 'sonarr', { title: 'Show B', arrItemId: 802 });
    const stub = stubArrBundle([
      { method: 'POST', path: '/api/v3/command', status: 201, body: { id: 2, name: 'SeasonSearch' } },
    ]);
    const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));

    const result = await api.fix.forceSearch({ mediaItemId: item.id, scope: 'season', seasonNumber: 3 });
    expect(result.targetLabel).toBe('Season 3');
    expect(stub.callsFor('POST', '/api/v3/command')[0]!.body).toEqual({
      name: 'SeasonSearch',
      seriesId: 802,
      seasonNumber: 3,
    });
  });

  it('whole-artist search fires ArtistSearch (lidarr)', async () => {
    const member = await createUser(tdb.db);
    const item = await seedMediaItem(tdb.db, 'lidarr', {
      title: 'Artist B',
      arrItemId: 88,
      rootFolder: '/data/media/music',
    });
    const stub = stubArrBundle([
      { method: 'POST', path: '/api/v1/command', status: 201, body: { id: 3, name: 'ArtistSearch' } },
    ]);
    const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));

    const result = await api.fix.forceSearch({ mediaItemId: item.id, scope: 'artist' });
    expect(result.commandName).toBe('ArtistSearch');
    expect(stub.callsFor('POST', '/api/v1/command')[0]!.body).toEqual({
      name: 'ArtistSearch',
      artistId: 88,
    });
  });
});

describe('fix.create — season roll-up (media-hierarchy actions)', () => {
  it('blocklists each on-disk episode grab in the season, then fires SeasonSearch', async () => {
    const member = await createUser(tdb.db);
    const item = await seedMediaItem(tdb.db, 'sonarr', { title: 'Season Show', arrItemId: 803 });
    const stub = stubArrBundle([
      {
        path: '/api/v3/episode',
        body: [
          episodeJson(80101, 1, 1, { seriesId: 803 }), // season 1 — untouched
          episodeJson(80301, 2, 1, { seriesId: 803 }), // season 2, on disk
          episodeJson(80302, 2, 2, { seriesId: 803 }), // season 2, on disk
          episodeJson(80303, 2, 3, { seriesId: 803, hasFile: false }), // season 2, missing
        ],
      },
      {
        path: '/api/v3/history',
        body: (url: URL) =>
          historyPage([
            grabHistoryJson(900_000 + Number(url.searchParams.get('episodeId')), '2026-07-01T10:00:00Z', {
              episodeId: Number(url.searchParams.get('episodeId')),
              seriesId: 803,
            }),
          ]),
      },
      { method: 'POST', path: /^\/api\/v3\/history\/failed\/\d+$/, body: {} },
      { method: 'POST', path: '/api/v3/command', status: 201, body: { id: 9100, name: 'SeasonSearch' } },
    ]);
    const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));

    const result = await api.fix.create({
      mediaItemId: item.id,
      scope: 'season',
      seasonNumber: 2,
      reason: 'wrong_version_quality',
    });
    expect(result.status).toBe('search_triggered');
    expect(result.pathTaken).toBe('blocklist_search');
    expect(result.targetLabel).toBe('Season 2');

    // Only the TWO on-disk season-2 episodes' grabs get blocklisted (E3 is missing).
    const failed = stub.callsFor('POST', '/api/v3/history/failed/').map((c) => c.url.pathname);
    expect(failed.sort()).toEqual([
      '/api/v3/history/failed/980301',
      '/api/v3/history/failed/980302',
    ]);
    // One SeasonSearch for the whole season.
    expect(stub.callsFor('POST', '/api/v3/command')[0]!.body).toEqual({
      name: 'SeasonSearch',
      seriesId: 803,
      seasonNumber: 2,
    });

    // The audit row carries the season scope (child null, season 2).
    const row = await fixRow(result.id);
    expect(row.targetScope).toBe('season');
    expect(row.targetSeason).toBe(2);
    expect(row.targetArrChildId).toBeNull();
    expect(row.status).toBe('search_triggered');
    const events = await eventsFor(item.id);
    expect(events.map((e) => e.eventType)).toEqual(['fix_requested', 'fix_actioned']);
  });
});

describe('fix.create — missing_subtitles routes to Bazarr (ADR-016 / D-19)', () => {
  const MISSING_EN = { name: 'English', code2: 'en', forced: false, hi: false };

  it('sonarr episode: fires the Bazarr series search; no *arr blocklist/command/delete', async () => {
    const member = await createUser(tdb.db);
    const item = await seedMediaItem(tdb.db, 'sonarr', { title: 'Subs Show', arrItemId: 507 });
    const stub = stubArrBundle([
      { path: '/api/v3/episode', body: [episodeJson(50701, 1, 1, { seriesId: 507 })] },
      {
        path: '/api/episodes', // Bazarr subtitle-state pre-read
        body: {
          data: [
            {
              sonarrSeriesId: 507,
              sonarrEpisodeId: 50701,
              season: 1,
              episode: 1,
              title: 'Chapter 1',
              missing_subtitles: [MISSING_EN],
            },
          ],
        },
      },
      { method: 'PATCH', path: '/api/series', status: 204 }, // Bazarr search-missing
    ]);
    const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));

    const result = await api.fix.create({
      mediaItemId: item.id,
      targetChildId: 50701,
      reason: 'missing_subtitles',
    });
    expect(result.status).toBe('search_triggered');
    expect(result.pathTaken).toBe('bazarr_subtitle');
    expect(result.targetLabel).toBe('S01E01 · Episode 1');

    // The Bazarr series-level search fired with the right series id.
    const patch = stub.callsFor('PATCH', '/api/series');
    expect(patch).toHaveLength(1);
    expect(patch[0]!.url.searchParams.get('seriesid')).toBe('507');
    expect(patch[0]!.url.searchParams.get('action')).toBe('search-missing');
    // The ADR-007 destructive/re-grab surface was NEVER touched.
    expect(stub.callsFor('POST', '/api/v3/history/failed/')).toHaveLength(0);
    expect(stub.callsFor('POST', '/api/v3/command')).toHaveLength(0);
    expect(stub.calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);

    const row = await fixRow(result.id);
    expect(row.pathTaken).toBe('bazarr_subtitle');
    const events = await eventsFor(item.id);
    expect(events.map((e) => e.eventType)).toEqual(['fix_requested', 'fix_actioned']);
  });

  it('radarr movie: fires PATCH /api/movies (radarrid); movie file untouched', async () => {
    const member = await createUser(tdb.db);
    const item = await seedMediaItem(tdb.db, 'radarr', { title: 'Subs Movie', arrItemId: 607 });
    const stub = stubArrBundle([
      {
        path: '/api/movies', // Bazarr subtitle-state pre-read
        body: { data: [{ radarrId: 607, title: 'Subs Movie', missing_subtitles: [MISSING_EN] }] },
      },
      { method: 'PATCH', path: '/api/movies', status: 204 }, // Bazarr search-missing
    ]);
    const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));

    const result = await api.fix.create({ mediaItemId: item.id, reason: 'missing_subtitles' });
    expect(result.pathTaken).toBe('bazarr_subtitle');
    expect(result.targetLabel).toBeNull();

    const patch = stub.callsFor('PATCH', '/api/movies');
    expect(patch).toHaveLength(1);
    expect(patch[0]!.url.searchParams.get('radarrid')).toBe('607');
    expect(patch[0]!.url.searchParams.get('action')).toBe('search-missing');
    expect(stub.callsFor('POST', '/api/v3/history/failed/')).toHaveLength(0);
    expect(stub.callsFor('POST', '/api/v3/command')).toHaveLength(0);
    expect(stub.calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
  });

  it('lidarr: missing_subtitles is unsupported → UNPROCESSABLE_CONTENT / SUBTITLE_FIX_UNSUPPORTED', async () => {
    const member = await createUser(tdb.db);
    const item = await seedMediaItem(tdb.db, 'lidarr', {
      title: 'Subs Artist',
      arrItemId: 707,
      rootFolder: '/data/media/music',
    });
    const stub = stubArrBundle([]);
    const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));

    const err = await api.fix
      .create({ mediaItemId: item.id, targetChildId: 71, reason: 'missing_subtitles' })
      .catch((e: unknown) => e);
    const shape = wireShape(err, 'fix.create');
    expect(shape.data.code).toBe('UNPROCESSABLE_CONTENT');
    expect(shape.data.appCode).toBe('SUBTITLE_FIX_UNSUPPORTED');
    expect(stub.calls).toHaveLength(0); // rejected before any *arr/Bazarr call, no orphan row

    const rows = await tdb.db
      .select({ id: schema.fixRequests.id })
      .from(schema.fixRequests)
      .where(eq(schema.fixRequests.mediaItemId, item.id));
    expect(rows).toHaveLength(0);
  });
});

describe('fix.myFixes / fix.adminList (R-46)', () => {
  it('members see exactly their own; admins see all with requester + raw actions', async () => {
    const member = await createUser(tdb.db);
    const admin = await createUser(tdb.db, { admin: true });
    const item = await seedMediaItem(tdb.db, 'sonarr', { title: 'Zeta Show', arrItemId: 506 });
    const stub = stubArrBundle([
      {
        path: '/api/v3/episode',
        body: [
          episodeJson(50601, 1, 1, { seriesId: 506 }),
          episodeJson(50602, 1, 2, { seriesId: 506 }),
        ],
      },
      {
        path: '/api/v3/history',
        body: (url: URL) =>
          historyPage([
            grabHistoryJson(
              1000 + Number(url.searchParams.get('episodeId')),
              '2026-07-01T10:00:00Z',
              {
                episodeId: Number(url.searchParams.get('episodeId')),
                seriesId: 506,
              },
            ),
          ]),
      },
      seriesHistoryRoute([50601, 50602].map((episodeId) => ({ id: 1000 + episodeId, date: '2026-07-01T10:00:00Z', episodeId, seriesId: 506 }))),
      { method: 'POST', path: /^\/api\/v3\/history\/failed\/\d+$/, body: {} },
      {
        method: 'POST',
        path: '/api/v3/command',
        status: 201,
        body: { id: 3, name: 'EpisodeSearch' },
      },
    ]);

    const memberApi = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));
    const created = await memberApi.fix.create({
      mediaItemId: item.id,
      targetChildId: 50601,
      reason: 'other',
      reasonText: 'audio drops out at 12:34',
    });
    const adminApi = caller(makeCtx(tdb.db, sessionUser(admin), stub.bundle));
    await adminApi.fix.create({
      mediaItemId: item.id,
      targetChildId: 50602,
      reason: 'wrong_language',
    });

    const mine = await memberApi.fix.myFixes();
    expect(mine.some((f) => f.id === created.id)).toBe(true);
    expect(mine.every((f) => f.item.title.length > 0)).toBe(true);
    // Another user's fix on the same item never leaks into myFixes.
    const mineIds = new Set(mine.map((f) => f.id));
    const all = await adminApi.fix.adminList({});
    const admins = all.items.filter((f) => f.item.id === item.id && !mineIds.has(f.id));
    expect(admins.length).toBeGreaterThan(0);

    const memberRow = all.items.find((f) => f.id === created.id)!;
    expect(memberRow.requester?.displayName).toBe(member.displayName);
    expect(memberRow.reasonText).toBe('audio drops out at 12:34');
    expect(memberRow.actionsTaken.map((a) => a.step)).toContain('mark_failed');

    // Status filter narrows.
    const searchTriggered = await adminApi.fix.adminList({ status: 'search_triggered' });
    expect(searchTriggered.items.every((f) => f.status === 'search_triggered')).toBe(true);
    expect(memberRow.run).toBeNull();
  });

  it("shows staff a one-press Fix's run, and the report of a run staff started", async () => {
    const admin = await createUser(tdb.db, { admin: true });
    const item = await seedMediaItem(tdb.db, 'sonarr', { title: 'Eta Show', arrItemId: 559 });
    const { runId, fixRequestId } = await startEpisodeFixRun({
      db: tdb.db,
      mediaItemId: item.id,
      requesterId: null,
      seriesId: 559,
      seasonNumber: 1,
      episodeId: 987_654,
      episodeIds: [987_654],
      oldFile: { id: 1, path: '/tv/a.mkv', size: 1 },
      label: 'S01E01',
    });
    await claimEpisodeFixRun({ db: tdb.db, owner: 'w' });
    await finishEpisodeFixRun({ db: tdb.db, runId, owner: 'w', state: 'not_fixed', reason: 'No other release.', report: { title: 'T', body: 'What was tried.', ticket: 'It could not be fixed.', season: 1, episode: 1 } });
    const api = caller(makeCtx(tdb.db, sessionUser(admin), stubArrBundle([]).bundle));
    const row = (await api.fix.adminList({})).items.find((f) => f.id === fixRequestId)!;
    expect(row).toMatchObject({ requester: null, reason: 'auto', run: { state: 'not_fixed', reason: 'No other release.', report: expect.stringContaining('What was tried.') } });
  });

  it('rejects reasonText without reason=other at the schema edge', async () => {
    const member = await createUser(tdb.db);
    const api = caller(makeCtx(tdb.db, sessionUser(member), stubArrBundle([]).bundle));
    await expect(
      api.fix.create({
        mediaItemId: '00000000-0000-4000-8000-00000000aaaa',
        reason: 'wrong_language',
        reasonText: 'should not be here',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});

// PLAN-015 / ADR-028 — the live Action Progress Phase queries (fix.progress / fix.searchProgress).
describe('fix.progress / fix.searchProgress (PLAN-015 action feedback)', () => {
  const queuePage = (records: unknown[]) => ({
    page: 1,
    pageSize: 200,
    sortKey: 'timeleft',
    sortDirection: 'ascending',
    totalRecords: records.length,
    records,
  });
  const downloadingQueueRec = (episodeId: number, seriesId: number) => ({
    id: 1,
    status: 'downloading',
    trackedDownloadStatus: 'ok',
    trackedDownloadState: 'downloading',
    size: 1000,
    sizeleft: 100,
    seriesId,
    episodeId,
  });

  it('fix.progress derives downloading + pct against the live queue; own-fix vs admin auth', async () => {
    const member = await createUser(tdb.db);
    const other = await createUser(tdb.db);
    const admin = await createUser(tdb.db, { admin: true });
    const item = await seedMediaItem(tdb.db, 'sonarr', { title: 'Prog Show', arrItemId: 907 });
    // The Fix follows only its own search's download, so Sonarr answers with that search and its one grab (D-15).
    let searchedAt = '';
    const command = () => ({
      id: 1,
      name: 'EpisodeSearch',
      trigger: 'manual',
      body: { episodeIds: [90701] },
      queued: searchedAt,
      started: searchedAt,
      ended: searchedAt,
      status: 'completed',
      message: 'Episode search completed. 1 reports downloaded.',
    });
    const stub = stubArrBundle([
      { path: '/api/v3/episode', body: [episodeJson(90701, 1, 1, { seriesId: 907 })] },
      {
        path: '/api/v3/history',
        body: () => historyPage([
          ...(searchedAt
            ? [grabHistoryJson(7702, searchedAt, { episodeId: 90701, seriesId: 907, data: { releaseSource: 'UserInvokedSearch' } })]
            : []),
          grabHistoryJson(7701, '2026-07-01T10:00:00Z', { episodeId: 90701, seriesId: 907 }),
        ]),
      },
      seriesHistoryRoute([{ id: 7701, date: '2026-07-01T10:00:00Z', episodeId: 90701, seriesId: 907 }]),
      { method: 'POST', path: /^\/api\/v3\/history\/failed\/\d+$/, body: {} },
      { method: 'POST', path: '/api/v3/command', status: 201, body: () => {
        searchedAt = new Date().toISOString();
        return { id: 1, name: 'EpisodeSearch' };
      } },
      { path: '/api/v3/command/1', body: command },
      { path: '/api/v3/command', body: () => [command()] },
      { path: '/api/v3/queue', body: () => queuePage(searchedAt ? [{ ...downloadingQueueRec(90701, 907), downloadId: 'dl-7702' }] : []) },
    ]);

    const memberApi = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));
    const created = await memberApi.fix.create({
      mediaItemId: item.id,
      targetChildId: 90701,
      reason: 'wrong_language',
    });

    // Owner sees the live phase.
    const progress = await memberApi.fix.progress({ fixRequestId: created.id });
    expect(progress.phase).toBe('downloading');
    expect(progress.progressPct).toBe(90);

    // Admin sees any fix.
    const adminApi = caller(makeCtx(tdb.db, sessionUser(admin), stub.bundle));
    await expect(adminApi.fix.progress({ fixRequestId: created.id })).resolves.toMatchObject({
      phase: 'downloading',
    });

    // Another member cannot (NOT_FOUND — no leak).
    const otherApi = caller(makeCtx(tdb.db, sessionUser(other), stub.bundle));
    const err = await otherApi.fix.progress({ fixRequestId: created.id }).catch((e: unknown) => e);
    expect(wireShape(err, 'fix.progress').data.code).toBe('NOT_FOUND');
  });

  it('fix.searchProgress derives the phase for a Force-Search target', async () => {
    const member = await createUser(tdb.db);
    const item = await seedMediaItem(tdb.db, 'sonarr', { title: 'Search Show', arrItemId: 908 });
    const stub = stubArrBundle([
      { path: '/api/v3/episode', body: [episodeJson(90801, 1, 1, { seriesId: 908 })] },
      { method: 'POST', path: '/api/v3/command', status: 201, body: { id: 1, name: 'EpisodeSearch' } },
      { path: '/api/v3/queue', body: queuePage([downloadingQueueRec(90801, 908)]) },
    ]);
    const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));

    await api.fix.forceSearch({ mediaItemId: item.id, scope: 'episode', targetChildId: 90801 });
    const progress = await api.fix.searchProgress({
      mediaItemId: item.id,
      scope: 'episode',
      targetChildId: 90801,
    });
    expect(progress.phase).toBe('downloading');
    expect(progress.progressPct).toBe(90);
  });
});
