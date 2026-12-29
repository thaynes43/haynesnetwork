// OP1563 / DESIGN-005 D-17: Force Search on a season or a whole show and the download queue, end to end (router, domain,
// embedded Postgres 16, a fetch-stubbed Sonarr). An episode with a copy on its way or stopped is not searched again, the
// other missing ones are, and nothing is ever marked failed or deleted.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { ArrHttpError, ArrTimeoutError } from '@hnet/arr';
import * as schema from '@hnet/db/schema';
import { evaluateActivityFailures, FOUND_NOTHING_WINDOW_MS } from '@hnet/domain';
import { bootMigratedDb, caller, createUser, makeCtx, openFixRun, seedMediaItem, sessionUser, wireShape, type TestDb } from './helpers';
import { episodeJson, historyPage, seriesJson, stubArrBundle } from './arr-stubs';

let tdb: TestDb;
beforeAll(async () => {
  tdb = await bootMigratedDb();
}, 120_000);
afterAll(async () => {
  await tdb.stop();
});

interface Queued { at: [number, number] | null; season?: number | null; status?: string; state?: string }
let nextSeries = 98_000;

/**
 * Season 1: E1 on disk, E2 to E4 missing, E5 missing and not monitored, E6 not aired. Season 2: E1 and E2 missing.
 * Season 3: E1 on disk. Specials are not monitored. `queue` places a record on [season, episode], or on no episode at all.
 */
async function show(queue: Queued[] = [], queueStatus = 200, monitoredSeasons = [1, 2, 3]) {
  const series = (nextSeries += 1000);
  const id = (s: number, e: number) => series + s * 100 + e;
  const episode = (s: number, e: number, o: Record<string, unknown> = {}) => episodeJson(id(s, e), s, e, { seriesId: series, hasFile: false, episodeFileId: 0, ...o });
  const routes: Parameters<typeof stubArrBundle>[0] = [
    {
      path: '/api/v3/episode',
      body: [
        episode(1, 1, { hasFile: true, episodeFileId: 1 }), episode(1, 2), episode(1, 3), episode(1, 4),
        episode(1, 5, { monitored: false }), episode(1, 6, { airDateUtc: '2999-01-01T00:00:00Z' }),
        episode(2, 1), episode(2, 2),
        episode(3, 1, { hasFile: true, episodeFileId: 2 }),
      ],
    },
    {
      path: '/api/v3/queue',
      status: queueStatus,
      body: historyPage(
        queue.map((q, i) => ({
          id: i + 1, seriesId: series, episodeId: q.at ? id(...q.at) : null, seasonNumber: q.at ? q.at[0] : (q.season ?? null),
          downloadId: `d-${i}`, title: 'New', status: q.status ?? 'downloading', trackedDownloadState: q.state ?? 'downloading',
          trackedDownloadStatus: 'ok', size: 100, sizeleft: 40,
        })),
      ),
    },
    {
      path: `/api/v3/series/${series}`,
      body: { id: series, seasons: [0, 1, 2, 3].map((seasonNumber) => ({ seasonNumber, monitored: monitoredSeasons.includes(seasonNumber) })) },
    },
    { method: 'POST', path: '/api/v3/command', status: 201, body: { id: 1, name: 'Search' } },
  ];
  const stub = stubArrBundle(routes);
  const member = await createUser(tdb.db);
  const item = await seedMediaItem(tdb.db, 'sonarr', { title: `Show ${series}`, arrItemId: series });
  const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));
  const season = (seasonNumber: number) => ({ mediaItemId: item.id, scope: 'season' as const, seasonNumber });
  const whole = { mediaItemId: item.id, scope: 'show' as const };
  return {
    api, stub, routes, item, series, id, season, whole,
    searched: () => stub.callsFor('POST', '/api/v3/command').map((c) => c.body),
    writes: () => stub.calls.filter((c) => c.method !== 'GET' && c.url.pathname !== '/api/v3/command'),
    reads: () => stub.calls.filter((c) => c.method === 'GET').map((c) => c.url.pathname.split('/')[3]),
    events: () => tdb.db.select().from(schema.ledgerEvents).where(eq(schema.ledgerEvents.mediaItemId, item.id)),
  };
}

const left = (s: number, e: number, state = 'on_its_way') => expect.objectContaining({ seasonNumber: s, label: `S0${s}E0${e} · Episode ${e}`, state });

describe('Force Search while a one-press Fix is at work on an episode (DESIGN-055 D-16)', () => {
  type At = [number, number];
  /** A run on `on`, with `spare` as its spare episode; `queue` as Sonarr lists it. */
  const held = async (on: At[], spare: At, queue: Queued[] = []) => {
    const t = await show(queue);
    const end = await openFixRun(tdb.db, {
      mediaItemId: t.item.id, seriesId: t.series, seasonNumber: on[0]![0], episodeIds: on.map((at) => t.id(...at)), spare: { episodeId: t.id(...spare), seasonNumber: spare[0] },
    });
    return { ...t, end };
  };
  const repaired = (s: number, e: number) => left(s, e, 'being_repaired');
  const refused = async (press: Promise<unknown>) => wireShape(await press.then(() => null, (e: unknown) => e), 'x');

  it.each<{ queue: string; records: Queued[] }>([
    { queue: 'does not show', records: [] },
    { queue: 'shows downloading', records: [{ at: [1, 1] }] },
    { queue: 'shows paused', records: [{ at: [1, 1], status: 'paused' }] },
    { queue: 'shows finished', records: [{ at: [1, 1], status: 'completed', state: 'importBlocked' }] },
  ])('a season leaves out the episode and the spare one, whose download the queue $queue', async ({ records }) => {
    const t = await held([[1, 1]], [1, 2], records);
    const result = await t.api.fix.forceSearch(t.season(1));
    expect(t.searched()).toEqual([{ name: 'EpisodeSearch', episodeIds: [t.id(1, 3), t.id(1, 4)] }]);
    expect(result).toMatchObject({ outcome: 'searched', leftOut: [repaired(1, 1), repaired(1, 2)], missingOnly: ['Season 1'] });
    const [event] = (await t.events()).filter((e) => e.eventType === 'search_requested');
    expect(event!.payload).toMatchObject({ plannedEpisodeIds: [t.id(1, 3), t.id(1, 4)], leftOut: [repaired(1, 1), repaired(1, 2)] });
    // The season of neither is searched as ever, and so is this one once the run is over.
    await t.api.fix.forceSearch(t.season(3));
    await t.end();
    if (records.length === 0) await t.api.fix.forceSearch(t.season(1));
    expect(t.searched().slice(1)).toEqual([3, ...(records.length === 0 ? [1] : [])].map((seasonNumber) => ({ name: 'SeasonSearch', seriesId: t.series, seasonNumber })));
  });

  it('a show searches both seasons by episode and the others as seasons', async () => {
    const t = await held([[1, 1]], [2, 1]);
    const result = await t.api.fix.forceSearch(t.whole);
    expect(t.searched()).toEqual([
      { name: 'EpisodeSearch', episodeIds: [t.id(1, 2), t.id(1, 3), t.id(1, 4), t.id(2, 2)] },
      { name: 'SeasonSearch', seriesId: t.series, seasonNumber: 3 },
    ]);
    expect(result).toMatchObject({ outcome: 'searched', leftOut: [repaired(1, 1), repaired(2, 1)] });
  });

  it('a season with nothing else to look for is not searched, and no budget is used', async () => {
    const t = await held([[3, 1]], [1, 2]);
    expect(await t.api.fix.forceSearch(t.season(3))).toMatchObject({ outcome: 'on_its_way', eventId: null, commandName: null, leftOut: [repaired(3, 1)] });
    expect([t.searched(), (await t.events()).filter((e) => e.eventType === 'search_requested')]).toEqual([[], []]);
  });

  // With the import check on, queue-aware-search.ts refuses it (episode-fix-dead-ends.test.ts).
  it('one episode of the file, or the spare one, is refused with the import check off', async () => {
    const t = await held([[1, 1], [1, 2]], [1, 3]);
    const press = (e: number) => t.api.fix.forceSearch({ mediaItemId: t.item.id, scope: 'episode', targetChildId: t.id(1, e) });
    for (const e of [1, 2, 3]) expect((await refused(press(e))).data).toMatchObject({ appCode: 'FIX_REFUSED', refusal: 'being_repaired' });
    expect([t.searched(), (await t.events()).filter((x) => x.eventType === 'search_requested')]).toEqual([[], []]);
    await press(4);
    expect(t.searched()).toEqual([{ name: 'EpisodeSearch', episodeIds: [t.id(1, 4)] }]);
    await t.end();
    await press(3);
    expect(t.searched()).toHaveLength(2);
  });

  /** Force Search on a failed import in Activity, by an admin. */
  const inActivity = async (t: { series: number; stub: { bundle: Parameters<typeof makeCtx>[2] } }, episodeId: number | null) => {
    const sourceRef = `arr:sonarr:${t.series}${episodeId === null ? '' : `:${episodeId}`}`;
    await evaluateActivityFailures({
      db: tdb.db, scannedSources: ['arr'],
      failures: [{ source: 'arr', sourceRef, kind: 'tv', section: null, failureKind: 'import_blocked', failureReason: 'x', title: 'Show', year: 2020, sourceApp: 'sonarr', downstreamUrl: null }],
    });
    const [row] = await tdb.db.select().from(schema.activityImportFailures).where(eq(schema.activityImportFailures.sourceRef, sourceRef));
    const admin = await createUser(tdb.db, { admin: true });
    const press = () => caller(makeCtx(tdb.db, sessionUser(admin), t.stub.bundle)).activity.forceSearch({ failureId: row!.id });
    const pressed = async () => (await tdb.db.select().from(schema.activityImportFailures).where(eq(schema.activityImportFailures.id, row!.id)))[0]!.lastAction;
    return { press, pressed };
  };

  it('Activity refuses for the episode or the spare one, with nothing written down', async () => {
    const t = await held([[1, 1]], [1, 2]);
    for (const e of [1, 2]) {
      const a = await inActivity(t, t.id(1, e));
      expect(await refused(a.press())).toMatchObject({ message: 'This episode is being repaired right now, so it was not searched.', data: { refusal: 'being_repaired' } });
      expect(await a.pressed()).toBeNull();
    }
    expect(t.searched()).toEqual([]);
    expect(await (await inActivity(t, t.id(1, 3))).press()).toMatchObject({ ok: true });
    await t.end();
    await (await inActivity(t, t.id(1, 1))).press();
    expect(t.searched()).toEqual([3, 1].map((e) => ({ name: 'EpisodeSearch', episodeIds: [t.id(1, e)] })));
  });

  it('Activity searches the rest of a show, and says what it left out', async () => {
    const t = await held([[1, 1]], [2, 1]);
    const a = await inActivity(t, null);
    expect(await a.press()).toMatchObject({ ok: true, leftOut: 'S01E01 · Episode 1 and S02E01 · Episode 1 are being repaired, so they were not searched.' });
    expect(t.searched()).toEqual([
      { name: 'EpisodeSearch', episodeIds: [t.id(1, 2), t.id(1, 3), t.id(1, 4), t.id(2, 2)] },
      { name: 'SeasonSearch', seriesId: t.series, seasonNumber: 3 },
    ]);
    await t.end();
    expect(await a.press()).toEqual({ ok: true, failureId: expect.any(String) });
    expect(t.searched().at(-1)).toEqual({ name: 'SeriesSearch', seriesId: t.series });
  });

  it('Activity says so when nothing else of the show is left to search for', async () => {
    const t = await show([], 200, [3]);
    await openFixRun(tdb.db, { mediaItemId: t.item.id, seriesId: t.series, seasonNumber: 3, episodeIds: [t.id(3, 1)], spare: { episodeId: t.id(1, 2), seasonNumber: 1 } });
    expect(await refused((await inActivity(t, null)).press())).toMatchObject({
      message: 'S01E02 · Episode 2 and S03E01 · Episode 1 are being repaired, so they were not searched. There is nothing else to search for.',
      data: { refusal: 'being_repaired' },
    });
    expect(t.searched()).toEqual([]);
  });

  it('Add and search leaves them out, and the report says so', async () => {
    const t = await show();
    const tvdbId = 5_000_000 + t.series;
    await tdb.db.update(schema.mediaItems).set({ tvdbId, monitored: false }).where(eq(schema.mediaItems.id, t.item.id));
    const stub = stubArrBundle([
      { path: '/api/v3/series', body: [seriesJson(t.series, { tvdbId, monitored: false })] },
      { method: 'PUT', path: '/api/v3/series/editor', status: 202, body: [] },
      ...t.routes,
    ]);
    const editor = await createUser(tdb.db);
    const api = caller(makeCtx(tdb.db, sessionUser(editor, { ledger: 'edit' }), stub.bundle));
    const add = async () => (await api.ledgerAdmin.run({ id: (await api.ledgerAdmin.bulkAddAndSearch({ arrKind: 'sonarr', mediaItemIds: [t.item.id], searchOnAdd: true })).runId })).results[0];
    const searched = () => stub.callsFor('POST', '/api/v3/command').map((c) => c.body);
    const end = await openFixRun(tdb.db, { mediaItemId: t.item.id, seriesId: t.series, seasonNumber: 1, episodeIds: [t.id(1, 1)], spare: { episodeId: t.id(2, 1), seasonNumber: 2 } });
    expect(await add()).toMatchObject({ ok: true, outcome: 'monitored', searched: true, searchNote: 'S01E01 · Episode 1 and S02E01 · Episode 1 are being repaired, so they were not searched.' });
    expect(searched()).toEqual([
      { name: 'EpisodeSearch', episodeIds: [t.id(1, 2), t.id(1, 3), t.id(1, 4), t.id(2, 2)] },
      { name: 'SeasonSearch', seriesId: t.series, seasonNumber: 3 },
    ]);
    await end();
    await tdb.db.update(schema.mediaItems).set({ monitored: false }).where(eq(schema.mediaItems.id, t.item.id));
    expect(await add()).toEqual(expect.not.objectContaining({ searchNote: expect.anything() }));
    expect(searched().at(-1)).toEqual({ name: 'SeriesSearch', seriesId: t.series });
  });
});

describe('Force Search on a season', () => {
  it('with nothing of that season in the queue, is still the one season search, so packs are found', async () => {
    const t = await show();
    const result = await t.api.fix.forceSearch(t.season(1));
    expect(result.outcome).toBe('searched');
    expect(result.leftOut).toBeUndefined();
    expect(t.searched()).toEqual([{ name: 'SeasonSearch', seriesId: t.series, seasonNumber: 1 }]);
    expect(t.reads()).toEqual(['queue']);

    const beside = await show([{ at: [2, 1] }, { at: [1, 2], state: 'failed' }, { at: [1, 3], state: 'importBlocked' }, { at: null, season: 2 }]);
    await beside.api.fix.forceSearch(beside.season(1));
    expect(beside.searched()).toEqual([{ name: 'SeasonSearch', seriesId: beside.series, seasonNumber: 1 }]);
  });

  it('searches the other missing episodes by id, and names the ones with a copy', async () => {
    const t = await show([{ at: [1, 2] }, { at: [1, 3], status: 'paused' }]);
    const result = await t.api.fix.forceSearch(t.season(1));
    expect(t.searched()).toEqual([{ name: 'EpisodeSearch', episodeIds: [t.id(1, 4)] }]);
    expect(result).toMatchObject({ outcome: 'searched', leftOut: [left(1, 2), left(1, 3, 'stopped')] });
    expect(t.reads()).toEqual(['queue', 'episode']);
    expect(t.writes()).toEqual([]);
    const [event] = await t.events();
    expect(event!.payload).toMatchObject({ scope: 'season', seasonNumber: 1, plannedEpisodeIds: [t.id(1, 4)], leftOut: [left(1, 2), left(1, 3, 'stopped')] });
    // Only what was searched is followed.
    const live = await t.api.fix.searchProgress(t.season(1));
    expect(live.perChild?.map((c) => c.childId)).toEqual([t.id(1, 4)]);
    expect(live).toMatchObject({ phase: 'searching' });
    expect(live.progressPct).toBeUndefined();
  });

  it.each([
    { status: 'downloading', outcome: 'on_its_way', state: 'on_its_way' },
    { status: 'warning', outcome: 'stopped', state: 'stopped' },
  ])('searches nothing and uses no budget when every missing episode has a copy ($outcome)', async ({ status, outcome, state }) => {
    const t = await show([{ at: [2, 1] }, { at: [2, 2], status }]);
    expect(await t.api.fix.forceSearch(t.season(2))).toMatchObject({
      outcome, eventId: null, commandName: null, targetLabel: 'Season 2', leftOut: [left(2, 1), left(2, 2, state)],
    });
    expect([t.searched(), t.writes(), await t.events()]).toEqual([[], [], []]);
  });

  it.each([{ season: 1 }, { season: null }])('searches nothing when a download does not say which episodes it holds (season $season)', async ({ season }) => {
    const t = await show([{ at: null, season }]);
    expect(await t.api.fix.forceSearch(t.season(1))).toMatchObject({
      outcome: 'on_its_way', unplaced: [{ label: 'Season 1', state: 'on_its_way' }],
    });
    expect([t.searched(), await t.events()]).toEqual([[], []]);
  });

  it('sends nothing when the queue cannot be read', async () => {
    const t = await show([], 500);
    for (const target of [t.season(1), t.whole]) {
      const err = await t.api.fix.forceSearch(target).catch((e: unknown) => e);
      expect(wireShape(err, 'fix.forceSearch').data).toMatchObject({ appCode: 'ARR_UPSTREAM_UNAVAILABLE' });
    }
    expect([t.searched(), await t.events()]).toEqual([[], []]);
  });
});

describe('Force Search on a whole show', () => {
  it('with nothing in the queue, is still the one show search', async () => {
    const t = await show();
    await t.api.fix.forceSearch(t.whole);
    expect(t.searched()).toEqual([{ name: 'SeriesSearch', seriesId: t.series }]);
    expect(t.reads()).toEqual(['queue']);
  });

  it('searches a season with a copy by id and every other monitored season as a whole, complete ones too', async () => {
    const t = await show([{ at: [1, 2] }]);
    const result = await t.api.fix.forceSearch(t.whole);
    expect(t.searched()).toEqual([
      { name: 'EpisodeSearch', episodeIds: [t.id(1, 3), t.id(1, 4)] },
      { name: 'SeasonSearch', seriesId: t.series, seasonNumber: 2 },
      { name: 'SeasonSearch', seriesId: t.series, seasonNumber: 3 },
    ]);
    expect(result).toMatchObject({ outcome: 'searched', leftOut: [left(1, 2)] });
    expect(result.failed).toBeUndefined();
    expect(result.missingOnly).toEqual(['Season 1']);
    expect(t.reads()).toEqual(['queue', 'episode', 'series']);
    // One press is one entry, and the copy that was left out is not this search's progress.
    const events = await t.events();
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).toMatchObject({ plannedEpisodeIds: [t.id(1, 3), t.id(1, 4)], plannedSeasons: [2, 3] });
    expect(await t.api.fix.searchProgress(t.whole)).toMatchObject({ phase: 'searching' });
  });

  it('searches what the show search would: no season that is not monitored, or with none monitored the missing episodes', async () => {
    const some = await show([{ at: [1, 2] }], 200, [2]);
    expect((await some.api.fix.forceSearch(some.whole)).missingOnly).toBeUndefined();
    expect(some.searched()).toEqual([{ name: 'SeasonSearch', seriesId: some.series, seasonNumber: 2 }]);
    const none = await show([{ at: [1, 2] }], 200, []);
    await none.api.fix.forceSearch(none.whole);
    expect(none.searched()).toEqual([{ name: 'EpisodeSearch', episodeIds: [none.id(1, 3), none.id(1, 4), none.id(2, 1), none.id(2, 2)] }]);
  });

  let refused = 0;
  const HTTP_500 = new ArrHttpError(500, 'POST', 'http://sonarr.test/api/v3/command');
  /** The commands `fails` picks fail with `error`: by default Sonarr answers with an HTTP error. */
  const refusing = async (
    t: Awaited<ReturnType<typeof show>>,
    fails: (command: { name: string; seasonNumber?: number }) => boolean,
    error: Error = HTTP_500,
  ) => {
    const sonarr = t.stub.bundle.write.sonarr;
    const [bySeason, byId] = [sonarr.searchSeason.bind(sonarr), sonarr.searchEpisodes.bind(sonarr)];
    const refuse = () => {
      refused += 1;
      return Promise.reject(error);
    };
    refused = 0;
    sonarr.searchSeason = (series, seasonNumber) => (fails({ name: 'SeasonSearch', seasonNumber }) ? refuse() : bySeason(series, seasonNumber));
    sonarr.searchEpisodes = (ids) => (fails({ name: 'EpisodeSearch' }) ? refuse() : byId(ids));
    return t.api.fix.forceSearch(t.whole);
  };

  it('carries on when one search fails, and names its season to the person and in the log', async () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    const season = await show([{ at: [1, 2] }]);
    expect(await refusing(season, (c) => c.seasonNumber === 2)).toMatchObject({ outcome: 'searched', failed: ['Season 2'] });
    expect(season.searched()).toHaveLength(2);
    // The event is what was planned, committed before the first command and never changed after it.
    const [event] = await season.events();
    expect(event!.payload).toMatchObject({ plannedEpisodeIds: [season.id(1, 3), season.id(1, 4)], plannedSeasons: [2, 3] });
    expect(JSON.stringify(event!.payload)).not.toContain('failed');
    expect(warn.mock.calls.map(([line]) => JSON.parse(line as string) as unknown)).toEqual([
      { level: 'warn', time: expect.any(String), msg: '[force-search] search_failed', eventId: event!.id, failedSeasons: [2], nothingSent: false, code: 'ARR_HTTP_ERROR' },
    ]);

    const byId = await show([{ at: [1, 2] }]);
    expect(await refusing(byId, (c) => c.name === 'EpisodeSearch')).toMatchObject({ outcome: 'searched', failed: ['Season 1'] });
    warn.mockRestore();
  });

  it.each([
    ['a timeout', new ArrTimeoutError('POST', 'http://sonarr.test/api/v3/command', 30_000), 'ARR_TIMEOUT'],
    ['a dropped connection', new TypeError('fetch failed'), 'NETWORK_ERROR'],
  ])('stops at %s, and names that season and every one not tried', async (_name, error, code) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = await show([{ at: [1, 2] }]);
    expect(await refusing(t, (c) => c.seasonNumber !== undefined, error)).toMatchObject({ outcome: 'searched', failed: ['Season 2', 'Season 3'] });
    expect(refused).toBe(1);
    expect(t.searched()).toEqual([{ name: 'EpisodeSearch', episodeIds: [t.id(1, 3), t.id(1, 4)] }]);
    expect(JSON.parse(log.mock.calls[0]![0] as string)).toMatchObject({ failedSeasons: [2, 3], nothingSent: false, code });

    const first = await show([{ at: [1, 2] }]);
    const err = await refusing(first, () => true, error).catch((e: unknown) => e);
    expect(refused).toBe(1);
    expect(wireShape(err, 'fix.forceSearch').data).toMatchObject({ appCode: 'ARR_UPSTREAM_UNAVAILABLE' });
    expect(JSON.parse(log.mock.calls[1]![0] as string)).toMatchObject({ failedSeasons: [1, 2, 3], nothingSent: true });
    log.mockRestore();
  });

  it('does not show a search that failed as running for good', async () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = await show([{ at: [1, 2] }]);
    await refusing(t, (c) => c.seasonNumber === 2);
    expect((await t.api.fix.searchProgress(t.whole)).phase).toBe('searching');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + FOUND_NOTHING_WINDOW_MS });
    try {
      const ended = await t.api.fix.searchProgress(t.whole);
      expect(ended.phase).toBe('nothing_found');
      expect(ended.perChild).toBeUndefined();
    } finally {
      vi.useRealTimers();
      warn.mockRestore();
    }
  });

  it('is an error only when nothing could be sent', async () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = await show([{ at: [1, 2] }]);
    const err = await refusing(t, () => true).catch((e: unknown) => e);
    expect(wireShape(err, 'fix.forceSearch').data).toMatchObject({ appCode: 'ARR_UPSTREAM_UNAVAILABLE' });
    expect((await t.events())[0]!.payload).toMatchObject({ plannedSeasons: [2, 3] });
    expect(JSON.parse(warn.mock.calls[0]![0] as string)).toMatchObject({ failedSeasons: [1, 2, 3], nothingSent: true });
    warn.mockRestore();
  });

  it('skips only the season whose download does not say which episodes it holds', async () => {
    const t = await show([{ at: null, season: 1, status: 'paused' }]);
    const result = await t.api.fix.forceSearch(t.whole);
    expect(t.searched()).toEqual([2, 3].map((seasonNumber) => ({ name: 'SeasonSearch', seriesId: t.series, seasonNumber })));
    expect(result).toMatchObject({ outcome: 'searched', unplaced: [{ label: 'Season 1', state: 'stopped' }] });
  });

  it('searches nothing when a download names no season either, or when every season has only copies to wait for', async () => {
    const unknown = await show([{ at: null }]);
    expect(await unknown.api.fix.forceSearch(unknown.whole)).toMatchObject({
      outcome: 'on_its_way', unplaced: [{ label: unknown.item.title, state: 'on_its_way' }],
    });
    const covered = await show([{ at: [1, 2] }, { at: [1, 3] }, { at: [1, 4] }, { at: [2, 1] }, { at: [2, 2] }, { at: [3, 1] }]);
    expect((await covered.api.fix.forceSearch(covered.whole)).leftOut).toHaveLength(6);
    expect([unknown.searched(), covered.searched(), await covered.events()]).toEqual([[], [], []]);
  });
});
