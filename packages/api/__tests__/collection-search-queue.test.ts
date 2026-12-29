// OP1571 / DESIGN-043 D-02, DESIGN-005 D-15: a collection's "Search Missing" and the download queue, end to end (router,
// domain, embedded Postgres 16, a fetch-stubbed Sonarr and Radarr). One read of the queue serves the whole collection,
// what has a copy on its way or stopped is left out, and each title says how much that was.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import * as schema from '@hnet/db/schema';
import { forceSearchArrCollection, setRoleMediaActionBudget, syncPlexCollections, upsertPlexLibraries } from '@hnet/domain';
import { bootMigratedDb, caller, createUser, makeCtx, seedMediaItem, sessionUser, type TestDb } from './helpers';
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
  return {
    press, stub, items, arrId, episodeId,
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

  it('reads the queue only for the shows it may search, and not at all when there are none', async () => {
    const t = await collection('sonarr', 3);
    const admin = await createUser(tdb.db, { admin: true });
    const run = (mediaItemIds: string[]) =>
      forceSearchArrCollection({ db: tdb.db, arr: t.stub.bundle, requesterId: admin.id, requesterIsAdmin: true, mediaItemIds, cap: 2 });
    expect(await run([])).toMatchObject({ candidates: 0, searched: 0, queueUnread: false });
    expect(t.stub.calls).toEqual([]);
    expect(await run(t.items.map((i) => i.id))).toMatchObject({ candidates: 3, searched: 2 });
    expect(t.stub.callsFor('GET', '/api/v3/queue')[0]!.url.searchParams.getAll('seriesIds')).toHaveLength(2);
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
