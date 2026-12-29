// OP1563 / DESIGN-005 D-17: Force Search on a season or a whole show and the download queue, end to end (router, domain,
// embedded Postgres 16, a fetch-stubbed Sonarr). An episode with a copy on its way or stopped is not searched again, the
// other missing ones are, and nothing is ever marked failed or deleted.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import * as schema from '@hnet/db/schema';
import { bootMigratedDb, caller, createUser, makeCtx, seedMediaItem, sessionUser, wireShape, type TestDb } from './helpers';
import { episodeJson, historyPage, stubArrBundle } from './arr-stubs';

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
 * Season 3: E1 on disk. `queue` places a record on [season, episode], or on no episode at all.
 */
async function show(queue: Queued[] = [], queueStatus = 200) {
  const series = (nextSeries += 1000);
  const id = (s: number, e: number) => series + s * 100 + e;
  const episode = (s: number, e: number, o: Record<string, unknown> = {}) => episodeJson(id(s, e), s, e, { seriesId: series, hasFile: false, episodeFileId: 0, ...o });
  const stub = stubArrBundle([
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
    { method: 'POST', path: '/api/v3/command', status: 201, body: { id: 1, name: 'Search' } },
  ]);
  const member = await createUser(tdb.db);
  const item = await seedMediaItem(tdb.db, 'sonarr', { title: `Show ${series}`, arrItemId: series });
  const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));
  const season = (seasonNumber: number) => ({ mediaItemId: item.id, scope: 'season' as const, seasonNumber });
  const whole = { mediaItemId: item.id, scope: 'show' as const };
  return {
    api, stub, item, series, id, season, whole,
    searched: () => stub.callsFor('POST', '/api/v3/command').map((c) => c.body),
    writes: () => stub.calls.filter((c) => c.method !== 'GET' && c.url.pathname !== '/api/v3/command'),
    reads: () => stub.calls.filter((c) => c.method === 'GET').map((c) => c.url.pathname.split('/').pop()),
    events: () => tdb.db.select().from(schema.ledgerEvents).where(eq(schema.ledgerEvents.mediaItemId, item.id)),
  };
}

const left = (s: number, e: number, state = 'on_its_way') => expect.objectContaining({ seasonNumber: s, label: `S0${s}E0${e} · Episode ${e}`, state });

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
    expect(event!.payload).toMatchObject({ scope: 'season', seasonNumber: 1, searchedEpisodeIds: [t.id(1, 4)], leftOut: [left(1, 2), left(1, 3, 'stopped')] });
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

  it('searches a season with a copy by id and every other season with something missing as a whole', async () => {
    const t = await show([{ at: [1, 2] }]);
    const result = await t.api.fix.forceSearch(t.whole);
    expect(t.searched()).toEqual([
      { name: 'EpisodeSearch', episodeIds: [t.id(1, 3), t.id(1, 4)] },
      { name: 'SeasonSearch', seriesId: t.series, seasonNumber: 2 },
    ]);
    expect(result).toMatchObject({ outcome: 'searched', leftOut: [left(1, 2)] });
    expect(t.reads()).toEqual(['queue', 'episode']);
    // One press is one entry, and the copy that was left out is not this search's progress.
    expect(await t.events()).toHaveLength(1);
    expect(await t.api.fix.searchProgress(t.whole)).toMatchObject({ phase: 'searching' });
  });

  it('skips only the season whose download does not say which episodes it holds', async () => {
    const t = await show([{ at: null, season: 1, status: 'paused' }]);
    const result = await t.api.fix.forceSearch(t.whole);
    expect(t.searched()).toEqual([{ name: 'SeasonSearch', seriesId: t.series, seasonNumber: 2 }]);
    expect(result).toMatchObject({ outcome: 'searched', unplaced: [{ label: 'Season 1', state: 'stopped' }] });
  });

  it('searches nothing when a download names no season either, or when every missing episode has a copy', async () => {
    const unknown = await show([{ at: null }]);
    expect(await unknown.api.fix.forceSearch(unknown.whole)).toMatchObject({
      outcome: 'on_its_way', unplaced: [{ label: unknown.item.title, state: 'on_its_way' }],
    });
    const covered = await show([{ at: [1, 2] }, { at: [1, 3] }, { at: [1, 4] }, { at: [2, 1] }, { at: [2, 2] }]);
    expect((await covered.api.fix.forceSearch(covered.whole)).leftOut).toHaveLength(5);
    expect([unknown.searched(), covered.searched(), await covered.events()]).toEqual([[], [], []]);
  });
});
