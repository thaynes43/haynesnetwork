// OP1571 / DESIGN-043 D-02, DESIGN-005 D-15: a collection's "Search Missing" and the download queue, end to end (router,
// domain, embedded Postgres 16, a fetch-stubbed Sonarr and Radarr). One read of the queue serves the whole collection,
// what has a copy on its way or stopped is left out, and each title says how much that was.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import * as schema from '@hnet/db/schema';
import { forceSearchArrCollection, recordSearchRequest, setRoleMediaActionBudget, syncPlexCollections, upsertPlexLibraries } from '@hnet/domain';
import { bootMigratedDb, caller, createUser, makeCtx, openFixRun, seedMediaItem, sessionUser, type TestDb } from './helpers';
import { episodeJson, historyPage, stubArrBundle, type ArrStubRoute } from './arr-stubs';

let tdb: TestDb;
const libraries: Record<'sonarr' | 'radarr', string> = { sonarr: '', radarr: '' };
beforeAll(async () => {
  tdb = await bootMigratedDb();
  await upsertPlexLibraries({
    db: tdb.db, slug: 'haynesops',
    libraries: [{ sectionKey: '1', name: 'HOps Movies', mediaType: 'movie' }, { sectionKey: '2', name: 'HOps TV', mediaType: 'show' }],
  });
  for (const [kind, key] of [['radarr', '1'], ['sonarr', '2']] as const) {
    const [row] = await tdb.db.select({ id: schema.plexLibraries.id }).from(schema.plexLibraries)
      .where(and(eq(schema.plexLibraries.serverId, schema.SEEDED_PLEX_SERVER_IDS.haynesops), eq(schema.plexLibraries.sectionKey, key)));
    libraries[kind] = row!.id;
  }
}, 120_000);
afterAll(async () => {
  await tdb.stop();
});
afterEach(() => {
  vi.restoreAllMocks();
});

let nextId = 700_000;
type Queued = { of: number; at?: [number, number] | null; status?: string; state?: string };

/**
 * A collection of `n` missing titles. A show has E1 to E3 of Season 1 and E1 of Season 2, nothing on disk. `queue` places
 * a record on a title by its number, and on an episode (`null`: the record names none).
 */
async function collection(kind: 'sonarr' | 'radarr', n: number, queue: Queued[] = [], o: { queueStatus?: number; routes?: ArrStubRoute[] } = {}) {
  const base = (nextId += 1000);
  const arrId = (i: number) => base + i;
  const episodeId = (i: number, [s, e]: [number, number]) => arrId(i) * 1000 + s * 100 + e;
  const items: Array<Awaited<ReturnType<typeof seedMediaItem>>> = [];
  for (let i = 1; i <= n; i += 1) {
    items.push(await seedMediaItem(tdb.db, kind, { title: `Title ${String(i).padStart(2, '0')} of ${base}`, arrItemId: arrId(i), onDiskFileCount: 0 }));
  }
  await syncPlexCollections({
    db: tdb.db,
    collections: [{
      plexLibraryId: libraries[kind], ratingKey: `c-${base}`, title: `Collection ${base}`, childCount: 0, createdBy: 'kometa', category: 'Sequels',
      members: [], fullyRead: true, wantedMemberIds: items.map((i) => i.id), wantedResolved: true,
    }],
    scopedLibraryIds: [libraries[kind]],
  });
  const records = queue.map((q, i) => ({
    id: i + 1, downloadId: `d-${i}`, title: 'New', size: 100, sizeleft: 40, trackedDownloadStatus: 'ok',
    status: q.status ?? 'downloading', trackedDownloadState: q.state ?? 'downloading',
    ...(kind === 'radarr'
      ? { movieId: arrId(q.of) }
      : { seriesId: arrId(q.of), episodeId: q.at ? episodeId(q.of, q.at) : null, seasonNumber: q.at?.[0] ?? null }),
  }));
  const stub = stubArrBundle([
    ...(o.routes ?? []),
    { path: '/api/v3/queue', status: o.queueStatus ?? 200, body: historyPage(records) },
    {
      path: '/api/v3/episode',
      body: (url: URL) => {
        const i = Number(url.searchParams.get('seriesId')) - base;
        return ([[1, 1], [1, 2], [1, 3], [2, 1]] as Array<[number, number]>).map(([s, e]) =>
          episodeJson(episodeId(i, [s, e]), s, e, { seriesId: arrId(i), hasFile: false, episodeFileId: 0 }));
      },
    },
    { path: /^\/api\/v3\/series\/\d+$/, body: { seasons: [1, 2].map((seasonNumber) => ({ seasonNumber, monitored: true })) } },
    { method: 'POST', path: '/api/v3/command', status: 201, body: { id: 1, name: 'Search' } },
  ]);
  const press = async (user = { admin: true }) => {
    const u = await createUser(tdb.db, user);
    return caller(makeCtx(tdb.db, sessionUser(u), stub.bundle)).ledger.forceSearchCollection({ ratingKey: `c-${base}`, arrKind: kind });
  };
  /** The domain search itself, on the titles in their own order, with a smaller cap. */
  const run = async (o: { cap?: number; requesterId?: string } = {}) =>
    forceSearchArrCollection({
      db: tdb.db, arr: stub.bundle, cap: o.cap, mediaItemIds: items.map((i) => i.id),
      requesterId: o.requesterId ?? (await createUser(tdb.db, { admin: true })).id, requesterIsAdmin: o.requesterId === undefined,
    });
  return {
    press, run, stub, items, arrId, episodeId,
    sentMovies: () => stub.callsFor('POST', '/api/v3/command').map((c) => (c.body as { movieIds: number[] }).movieIds[0]! - base),
    title: (i: number) => items[i - 1]!.title,
    sent: () => stub.callsFor('POST', '/api/v3/command').map((c) => c.body),
    reads: () => stub.calls.filter((c) => c.method === 'GET').map((c) => c.url.pathname.split('/')[3]),
    events: () => tdb.db.select().from(schema.ledgerEvents)
      .where(and(eq(schema.ledgerEvents.eventType, 'search_requested'), inArray(schema.ledgerEvents.mediaItemId, items.map((i) => i.id)))),
  };
}
const byTitle = (rows: ReadonlyArray<{ title: string }>) => [...rows].sort((a, b) => a.title.localeCompare(b.title));

describe('Search Missing on a TV collection', () => {
  it('with nothing queued sends what it always sent, one search per show, after one read of the queue', async () => {
    const t = await collection('sonarr', 5);
    const res = await t.press();
    expect(res).toMatchObject({ candidates: 5, searched: 5, failed: 0, rateLimited: false, queueUnread: false, notSearched: [] });
    expect(t.sent()).toHaveLength(5);
    expect(t.sent()).toEqual(expect.arrayContaining([1, 2, 3, 4, 5].map((i) => ({ name: 'SeriesSearch', seriesId: t.arrId(i) }))));
    expect(t.reads()).toEqual(['queue']);
    const asked = t.stub.callsFor('GET', '/api/v3/queue')[0]!.url.searchParams.getAll('seriesIds').map(Number).sort();
    expect(asked).toEqual([1, 2, 3, 4, 5].map(t.arrId));
    expect(await t.events()).toHaveLength(5);
  });

  it('leaves out the episodes with a copy, show by show, and counts them', async () => {
    const t = await collection('sonarr', 4, [
      { of: 1, at: [1, 1] }, { of: 1, at: [1, 2], status: 'paused' },
      ...([[1, 1], [1, 2], [1, 3], [2, 1]] as Array<[number, number]>).map((at) => ({ of: 2, at })),
      { of: 3, at: null },
      { of: 4, at: [1, 1], state: 'failed' },
    ]);
    const res = await t.press();
    expect(res).toMatchObject({ candidates: 4, searched: 2, failed: 0, queueUnread: false });
    expect(byTitle(res.notSearched)).toEqual([
      { mediaItemId: t.items[0]!.id, title: t.title(1), onItsWay: 1, stopped: 1, unplaced: null, failedSeasons: 0 },
      { mediaItemId: t.items[1]!.id, title: t.title(2), onItsWay: 4, stopped: 0, unplaced: null, failedSeasons: 0 },
      { mediaItemId: t.items[2]!.id, title: t.title(3), onItsWay: 0, stopped: 0, unplaced: 'on_its_way', failedSeasons: 0 },
    ]);
    expect(t.sent()).toHaveLength(3);
    expect(t.sent()).toEqual(expect.arrayContaining([
      { name: 'EpisodeSearch', episodeIds: [t.episodeId(1, [1, 3])] },
      { name: 'SeasonSearch', seriesId: t.arrId(1), seasonNumber: 2 },
      { name: 'SeriesSearch', seriesId: t.arrId(4) },
    ]));
    expect(t.reads().filter((r) => r === 'queue')).toHaveLength(1);
    // A show with nothing left to search uses no budget and leaves no search on record.
    const events = await t.events();
    expect(events.map((e) => e.mediaItemId).sort()).toEqual([t.items[0]!.id, t.items[3]!.id].sort());
    expect(events.find((e) => e.mediaItemId === t.items[0]!.id)!.payload).toMatchObject({
      scope: 'show', plannedEpisodeIds: [t.episodeId(1, [1, 3])], plannedSeasons: [2],
    });
  });

  it.each([{ queued: false }, { queued: true }])('leaves out an episode that is being repaired and its spare one (its download in the queue: $queued)', async ({ queued }) => {
    const t = await collection('sonarr', 3, queued ? [{ of: 1, at: [1, 1] }] : []);
    const id = (at: [number, number]) => t.episodeId(1, at);
    const end = await openFixRun(tdb.db, { mediaItemId: t.items[0]!.id, seriesId: t.arrId(1), seasonNumber: 1, episodeIds: [id([1, 1])], spare: { episodeId: id([1, 2]), seasonNumber: 1 } });
    const res = await t.press();
    await end();
    expect(res).toMatchObject({ candidates: 3, searched: 3, failed: 0 });
    expect(res.notSearched).toEqual([{ mediaItemId: t.items[0]!.id, title: t.title(1), onItsWay: 0, stopped: 0, beingRepaired: 2, unplaced: null, failedSeasons: 0 }]);
    expect(t.sent()).toHaveLength(4);
    expect(t.sent()).toEqual(expect.arrayContaining([
      { name: 'EpisodeSearch', episodeIds: [id([1, 3])] },
      { name: 'SeasonSearch', seriesId: t.arrId(1), seasonNumber: 2 },
      { name: 'SeriesSearch', seriesId: t.arrId(2) },
      { name: 'SeriesSearch', seriesId: t.arrId(3) },
    ]));
    expect(t.reads().filter((r) => r === 'queue')).toHaveLength(1);
  });

  it('counts the seasons of a show whose search failed, and goes on with the other shows', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = await collection('sonarr', 2, [{ of: 1, at: [1, 1] }]);
    const write = t.stub.bundle.write.sonarr;
    write.searchSeason = () => Promise.reject(new TypeError('fetch failed'));
    const res = await t.press();
    expect(res).toMatchObject({ searched: 2, failed: 0, notSearched: [{ title: t.title(1), onItsWay: 1, failedSeasons: 1 }] });
  });

  it('sends nothing when the queue cannot be read, and says so', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = await collection('sonarr', 3, [], { queueStatus: 500 });
    expect(await t.press()).toMatchObject({ candidates: 3, searched: 0, failed: 0, queueUnread: true, notSearched: [] });
    expect(t.sent()).toEqual([]);
    expect(await t.events()).toEqual([]);
    expect(JSON.parse(log.mock.calls[0]![0] as string)).toMatchObject({ level: 'warn', msg: '[collection-search] queue_unread', arrKind: 'sonarr' });

    // A dropped connection is the same.
    const dropped = await collection('sonarr', 1);
    dropped.stub.bundle.read.sonarr.getQueueOf = () => Promise.reject(new TypeError('fetch failed'));
    expect(await dropped.press()).toMatchObject({ searched: 0, queueUnread: true });
    expect(dropped.sent()).toEqual([]);
  });

  it('reads the queue once for up to 100 shows, and not at all when there are none', async () => {
    const t = await collection('sonarr', 3);
    const admin = await createUser(tdb.db, { admin: true });
    const run = (mediaItemIds: string[]) =>
      forceSearchArrCollection({ db: tdb.db, arr: t.stub.bundle, requesterId: admin.id, requesterIsAdmin: true, mediaItemIds, cap: 2 });
    expect(await run([])).toMatchObject({ candidates: 0, searched: 0, queueUnread: false });
    expect(t.stub.calls).toEqual([]);
    expect(await run(t.items.map((i) => i.id))).toMatchObject({ candidates: 3, searched: 2 });
    expect(t.stub.callsFor('GET', '/api/v3/queue').map((c) => c.url.searchParams.getAll('seriesIds').length)).toEqual([3]);
  });

  it('stops at the hourly budget as before, and a show left out does not use any of it', async () => {
    const t = await collection('sonarr', 3, ([[1, 1], [1, 2], [1, 3], [2, 1]] as Array<[number, number]>).map((at) => ({ of: 1, at })));
    const member = await createUser(tdb.db);
    const admin = await createUser(tdb.db, { admin: true });
    const [role] = await tdb.db.select({ roleId: schema.users.roleId }).from(schema.users).where(eq(schema.users.id, member.id));
    await setRoleMediaActionBudget({ db: tdb.db, roleId: role!.roleId!, actorId: admin.id, fixPerHour: 1 });
    const report = await forceSearchArrCollection({ db: tdb.db, arr: t.stub.bundle, requesterId: member.id, mediaItemIds: t.items.map((i) => i.id) });
    expect(report).toMatchObject({ searched: 1, rateLimited: true, notSearched: [{ title: t.title(1), onItsWay: 4 }] });
    expect(t.sent()).toEqual([{ name: 'SeriesSearch', seriesId: t.arrId(2) }]);
  });
});

describe('Search Missing on a movie collection', () => {
  it('leaves out a movie with a copy, after one read of the queue', async () => {
    const t = await collection('radarr', 4, [{ of: 1 }, { of: 2, status: 'paused' }, { of: 3, state: 'failed' }]);
    const res = await t.press();
    expect(res).toMatchObject({ candidates: 4, searched: 2, failed: 0, queueUnread: false });
    expect(byTitle(res.notSearched)).toEqual([
      { mediaItemId: t.items[0]!.id, title: t.title(1), onItsWay: 1, stopped: 0, unplaced: null, failedSeasons: 0 },
      { mediaItemId: t.items[1]!.id, title: t.title(2), onItsWay: 0, stopped: 1, unplaced: null, failedSeasons: 0 },
    ]);
    expect(t.sent()).toHaveLength(2);
    expect(t.sent()).toEqual(expect.arrayContaining([3, 4].map((i) => ({ name: 'MoviesSearch', movieIds: [t.arrId(i)] }))));
    expect(t.reads()).toEqual(['queue']);
    expect(await t.events()).toHaveLength(2);
  });

  it('sends nothing when the queue cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = await collection('radarr', 2, [], { queueStatus: 500 });
    expect(await t.press()).toMatchObject({ searched: 0, queueUnread: true });
    expect(t.sent()).toEqual([]);
  });
});

// A press sends at most `cap` searches. What it did not get to has to come first next time, or it is never searched.
describe('Search Missing on a collection longer than one press', () => {
  const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

  it('goes on with the titles the last press did not get to, for whoever presses', async () => {
    const t = await collection('radarr', 30);
    expect(await t.press()).toMatchObject({ candidates: 30, searched: 25, notLookedAt: 5, searchAgain: true, rateLimited: false });
    expect(t.sentMovies()).toEqual(upTo(25));
    expect(await t.press()).toMatchObject({ candidates: 30, searched: 25, notLookedAt: 5 });
    // The five that were left, then the ones searched longest ago.
    expect(t.sentMovies().slice(25)).toEqual([26, 27, 28, 29, 30, ...upTo(20)]);
  });

  it('puts a title searched from its own page behind the others', async () => {
    const t = await collection('radarr', 3);
    const { id: requesterId } = await createUser(tdb.db, { admin: true });
    for (const i of [1, 0]) await recordSearchRequest({ db: tdb.db, requesterId, requesterIsAdmin: true, mediaItemId: t.items[i]!.id });
    expect(await t.press()).toMatchObject({ searched: 3, notLookedAt: 0, searchAgain: false });
    expect(t.sentMovies()).toEqual([3, 2, 1]);
  });

  it('counts only searched and failed titles towards the cap', async () => {
    const t = await collection('radarr', 6, [{ of: 1 }, { of: 2, status: 'paused' }, { of: 4 }]);
    const report = await t.run({ cap: 2 });
    expect(report).toMatchObject({ candidates: 6, searched: 2, notLookedAt: 1, searchAgain: true });
    expect(report.notSearched.map((r) => r.title)).toEqual([1, 2, 4].map(t.title));
    expect(t.sentMovies()).toEqual([3, 5]);

    const broken = await collection('radarr', 3, [], { routes: [{ method: 'POST', path: '/api/v3/command', status: 500, body: {} }] });
    // Both tries are on record, so the next press starts with the third.
    expect(await broken.run({ cap: 2 })).toMatchObject({ searched: 0, failed: 2, notLookedAt: 1, searchAgain: true });
  });

  it('gives no slot to a title that fails before its search is on record, which stays first in line', async () => {
    const t = await collection('sonarr', 6, [{ of: 1, at: [1, 1] }, { of: 2, at: [1, 1] }]);
    const { sonarr } = t.stub.bundle.read;
    sonarr.listEpisodes = () => Promise.reject(new TypeError('fetch failed'));
    expect(await t.run({ cap: 3 })).toMatchObject({ searched: 3, failed: 2, notLookedAt: 1, searchAgain: true });
    expect(t.sent()).toEqual([3, 4, 5].map((i) => ({ name: 'SeriesSearch', seriesId: t.arrId(i) })));
    expect(await t.events()).toHaveLength(3);
  });

  it('stops when as many in a row as it may search fail that way: the *arr is not answering', async () => {
    const t = await collection('sonarr', 5, [1, 2, 3, 4].map((of) => ({ of, at: [1, 1] as [number, number] })));
    let reads = 0;
    t.stub.bundle.read.sonarr.listEpisodes = () => ((reads += 1), Promise.reject(new TypeError('fetch failed')));
    expect(await t.run({ cap: 3 })).toMatchObject({ searched: 0, failed: 3, notLookedAt: 2, searchAgain: false });
    expect(reads).toBe(3);
  });

  // Those titles come first next time, one after another: a press could stop there before it reached a new title.
  it('promises no more titles once as many as it may search failed that way, in a row or not', async () => {
    const t = await collection('sonarr', 7, [1, 3, 5].map((of) => ({ of, at: [1, 1] as [number, number] })));
    t.stub.bundle.read.sonarr.listEpisodes = () => Promise.reject(new TypeError('fetch failed'));
    expect(await t.run({ cap: 3 })).toMatchObject({ searched: 3, failed: 3, notLookedAt: 1, searchAgain: false });

    const fewer = await collection('sonarr', 6, [1, 3].map((of) => ({ of, at: [1, 1] as [number, number] })));
    fewer.stub.bundle.read.sonarr.listEpisodes = () => Promise.reject(new TypeError('fetch failed'));
    expect(await fewer.run({ cap: 3 })).toMatchObject({ searched: 3, failed: 2, notLookedAt: 1, searchAgain: true });
  });

  it('reads the queue 100 titles at a time, and only as far as it gets', async () => {
    const t = await collection('radarr', 104, upTo(101).map((of) => ({ of })));
    const reads = () => t.stub.callsFor('GET', '/api/v3/queue').filter((c) => c.url.searchParams.get('page') === '1').map((c) => c.url.searchParams.getAll('movieIds').length);
    expect(await t.run({ cap: 2 })).toMatchObject({ searched: 2, notLookedAt: 1, queueUnread: false });
    expect(t.sentMovies()).toEqual([102, 103]);
    expect(reads()).toEqual([100, 4]);

    const short = await collection('radarr', 101);
    expect(await short.run({ cap: 1 })).toMatchObject({ searched: 1, notLookedAt: 100 });
    expect(short.stub.callsFor('GET', '/api/v3/queue')).toHaveLength(1);
  });

  it('stops where the queue can no longer be read, and keeps what it did', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = await collection('radarr', 102, upTo(99).map((of) => ({ of })));
    const { radarr } = t.stub.bundle.read;
    const read = radarr.getQueueOf.bind(radarr);
    let n = 0;
    radarr.getQueueOf = (ids) => ((n += 1) === 1 ? read(ids) : Promise.reject(new TypeError('fetch failed')));
    const report = await t.run();
    expect(report).toMatchObject({ searched: 1, queueUnread: true, notLookedAt: 2, searchAgain: false });
    expect(report.notSearched).toHaveLength(99);
    expect(t.sentMovies()).toEqual([100]);
  });

  it('does not say another press goes on when the hourly budget is used up', async () => {
    const t = await collection('radarr', 4);
    const member = await createUser(tdb.db);
    const admin = await createUser(tdb.db, { admin: true });
    const [role] = await tdb.db.select({ roleId: schema.users.roleId }).from(schema.users).where(eq(schema.users.id, member.id));
    const budget = (fixPerHour: number) => setRoleMediaActionBudget({ db: tdb.db, roleId: role!.roleId!, actorId: admin.id, fixPerHour });
    await budget(3);
    expect(await t.run({ cap: 2, requesterId: member.id })).toMatchObject({ searched: 2, notLookedAt: 2, rateLimited: false, searchAgain: true });
    await budget(4);
    expect(await t.run({ cap: 2, requesterId: member.id })).toMatchObject({ searched: 2, notLookedAt: 2, rateLimited: true, searchAgain: false });
  });
});
