// OP1563 / DESIGN-005 D-15 — a season Fix and the download queue, end to end (router, domain, embedded Postgres 16, a
// fetch-stubbed Sonarr). An episode with a copy on its way, or found with its download stopped, is left out: its file is
// not deleted, its download is not marked failed, and it is not searched again. Both season paths, guards on and off.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import * as schema from '@hnet/db/schema';
import {
  allRemediesOff,
  closeFixManually,
  completeFixRequests,
  createFixRequest,
  ingestLedgerEvents,
  resetReleaseSearchState,
  setRepairGuideRemedies,
} from '@hnet/domain';
import { bootMigratedDb, caller, createUser, makeCtx, openFixRun, seedMediaItem, sessionUser, wireShape, type TestDb } from './helpers';
import { episodeJson, grabHistoryJson, historyPage, stubArrBundle, type ArrStubRoute } from './arr-stubs';

let tdb: TestDb;
beforeAll(async () => {
  tdb = await bootMigratedDb();
}, 120_000);
afterAll(async () => {
  await tdb.stop();
});

const GUARDS_ON = { ...allRemediesOff(), replacement_preview: true, season_guard: true } as const;
let nextSeries = 96_000;

const closeFix = async (fixRequestId: string) =>
  closeFixManually({ db: tdb.db, fixRequestId, actorId: (await createUser(tdb.db)).id, actorIsAdmin: true });

/** `episode: null` is a record that names no episode; `download` defaults to one of its own. */
type Queued = { episode: number | null; season?: number | null; download?: string; status?: string; state?: string; tracked?: string };

/**
 * Season 1: E1 to E3 on disk, E4 and E5 missing (E5 is not monitored). `grabs` maps an episode to its downloads, oldest
 * first; `files` lets two episodes share one file; `redownload` is Sonarr's own Redownload Failed. E1 of Season 2 is there to prove it is never touched,
 * and its E2 is missing (OP1572).
 */
async function season(input: {
  grabs?: Record<number, string[]>;
  queue?: () => Queued[];
  queueStatus?: number;
  files?: Record<number, number>;
  redownload?: boolean;
  /** Episodes whose newest grab is this many seconds old. */
  grabbedAgo?: Record<number, number>;
  /** The air date of the missing E4: null for none. */
  airs?: string | null;
  routes?: ArrStubRoute[];
} = {}) {
  const series = (nextSeries += 100);
  const id = (n: number) => series + n;
  const file = (n: number) => series * 10 + (input.files?.[n] ?? n);
  const grabIds: Record<string, number> = {};
  const history = Object.entries(input.grabs ?? {}).flatMap(([n, downloads]) =>
    downloads.map((downloadId, i) => {
      const ago = i === downloads.length - 1 ? input.grabbedAgo?.[Number(n)] : undefined;
      const date = ago === undefined ? `2026-0${7 + i}-01T10:00:00Z` : new Date(Date.now() - ago * 1000).toISOString();
      const grab = grabHistoryJson(series + 40 + Number(n) * 5 + i, date, { episodeId: id(Number(n)), seriesId: series, downloadId });
      grabIds[downloadId] ??= grab.id;
      return grab;
    }),
  );
  const episodes = [1, 2, 3, 4, 5].map((n) =>
    episodeJson(id(n), 1, n, { seriesId: series, hasFile: n <= 3, episodeFileId: n <= 3 ? file(n) : 0, monitored: n !== 5, ...(n === 4 && input.airs !== undefined ? { airDateUtc: input.airs ?? undefined } : {}) }),
  );
  const queue = input.queue ?? (() => []);
  const stub = stubArrBundle([
    ...(input.routes ?? []),
    { path: '/api/v3/episode', body: [...episodes, episodeJson(id(21), 2, 1, { seriesId: series }), episodeJson(id(22), 2, 2, { seriesId: series, hasFile: false, episodeFileId: 0 })] },
    {
      path: '/api/v3/queue',
      status: input.queueStatus ?? 200,
      body: (url: URL) => {
        const all = queue().map((q, i) => ({
            id: i + 1, seriesId: series, episodeId: q.episode === null ? null : id(q.episode),
            seasonNumber: q.season === undefined ? 1 : q.season, downloadId: q.download ?? `queued-${q.episode}`,
            title: 'Show.S01.NEW', status: q.status ?? 'downloading', trackedDownloadState: q.state ?? 'downloading',
            trackedDownloadStatus: q.tracked ?? 'ok', size: 100, sizeleft: 40,
        }));
        const [page, size] = [Number(url.searchParams.get('page')), Number(url.searchParams.get('pageSize'))];
        return { ...historyPage(all.slice((page - 1) * size, page * size)), page, totalRecords: all.length };
      },
    },
    { path: '/api/v3/config/downloadclient', body: { autoRedownloadFailed: input.redownload ?? false, autoRedownloadFailedFromInteractiveSearch: true } },
    { path: '/api/v3/history/series', body: history },
    {
      path: '/api/v3/history',
      body: (url: URL) =>
        historyPage(
          history
            .filter((h) => String((h as { episodeId?: number }).episodeId) === url.searchParams.get('episodeId'))
            .sort((a, b) => String(b.date).localeCompare(String(a.date))),
        ),
    },
    { path: '/api/v3/episodefile', body: [1, 2, 3].map((n) => ({ id: file(n), seriesId: series, seasonNumber: 1, relativePath: `Show - S01E0${n}.mkv`, size: 1 })) },
    {
      path: '/api/v3/release',
      body: [{ guid: 'g', indexerId: 1, title: 'Show.S01.1080p.WEB-DL-NEW', releaseGroup: 'NEW', approved: true, rejections: [], seasonNumber: 1, fullSeason: true, episodeNumbers: [], size: 9 }],
    },
    { method: 'POST', path: /^\/api\/v3\/history\/failed\/\d+$/, body: {} },
    { method: 'DELETE', path: /^\/api\/v3\/episodefile\/\d+$/, body: {} },
    { method: 'POST', path: '/api/v3/command', status: 201, body: { id: 9001, name: 'Search' } },
  ]);
  const member = await createUser(tdb.db);
  const item = await seedMediaItem(tdb.db, 'sonarr', { title: `Show ${series}`, arrItemId: series });
  const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));
  const target = { mediaItemId: item.id, scope: 'season' as const, seasonNumber: 1 };
  return {
    api, stub, item, member, target, id, series,
    fix: () => api.fix.create({ ...target, reason: 'wont_play_corrupt' }),
    fixes: () => tdb.db.select().from(schema.fixRequests).where(eq(schema.fixRequests.mediaItemId, item.id)),
    marked: () => stub.callsFor('POST', '/api/v3/history/failed/').map((c) => Number(c.url.pathname.split('/').pop())),
    deleted: () => stub.callsFor('DELETE', '/api/v3/episodefile/').map((c) => Number(c.url.pathname.split('/').pop()) - series * 10),
    searched: () => stub.callsFor('POST', '/api/v3/command').map((c) => c.body),
    grab: (download: string) => grabIds[download]!,
  };
}

const SOLO = { 1: ['a'], 2: ['b'], 3: ['c'] };
const ON_ITS_WAY = 'New copies of these episodes are already on their way, so nothing was changed. If an episode is still wrong once its new copy is in, use Fix again.';
const STOPPED = 'New copies of these episodes were found, but a download has stopped, so nothing was changed. Staff can get it going again.';

describe.each([
  { guards: 'on', remedies: GUARDS_ON },
  { guards: 'off', remedies: allRemediesOff() },
])('a season Fix with the guards $guards', ({ guards, remedies }) => {
  beforeEach(async () => {
    await setRepairGuideRemedies({ db: tdb.db, remedies, actorId: null });
    resetReleaseSearchState();
  });

  it('with nothing in the queue, still searches the whole season', async () => {
    const t = await season({ grabs: SOLO });
    expect((await t.fix()).leftOut).toBeUndefined();
    expect(t.marked()).toEqual([t.grab('a'), t.grab('b'), t.grab('c')]);
    expect(t.searched()).toEqual([{ name: 'SeasonSearch', seriesId: t.series, seasonNumber: 1 }]);
  });

  it.each([
    { copy: 'on its way', queued: {}, state: 'on_its_way' },
    { copy: 'about to be added', queued: { status: 'completed', state: 'importPending' }, state: 'on_its_way' },
    { copy: 'stopped', queued: { status: 'paused' }, state: 'stopped' },
  ])('leaves out an episode whose copy is $copy, and says so', async ({ queued, state }) => {
    const t = await season({ grabs: { ...SOLO, 2: ['b', 'queued-2'] }, queue: () => [{ episode: 2, ...queued }] });
    const result = await t.fix();
    expect(t.marked()).toEqual([t.grab('a'), t.grab('c')]);
    expect(t.deleted()).toEqual([]);
    // E4 is missing and monitored, as a season search would look for; E5 is not monitored.
    expect(t.searched()).toEqual([{ name: 'EpisodeSearch', episodeIds: [t.id(1), t.id(3), t.id(4)] }]);
    expect(result.leftOut).toEqual([{ episodeId: t.id(2), label: 'S01E02 · Episode 2', state }]);
    const [row] = await t.fixes();
    expect(row!.actionsTaken).toContainEqual(
      expect.objectContaining({ step: 'left_out', episodes: [{ episodeId: t.id(2), label: 'S01E02 · Episode 2', state }] }),
    );
    if (guards === 'on') {
      await closeFix(row!.id);
      expect((await t.api.fix.preview(t.target)).plan).toMatchObject({ leftOut: [{ episodeId: t.id(2), state }], wholeSeason: false });
    }
  });

  it('deletes no file of an episode with a copy on its way, nor a file it shares', async () => {
    // No download records at all: the delete path. E2 and E3 are one file.
    const t = await season({ queue: () => [{ episode: 2 }], files: { 3: 2 } });
    const result = await t.fix();
    expect(result.pathTaken).toBe('delete_search');
    expect(t.deleted()).toEqual([1]);
    expect(t.searched()).toEqual([{ name: 'EpisodeSearch', episodeIds: [t.id(1), t.id(4)] }]);
    expect(result.leftOut?.map((e) => e.episodeId)).toEqual([t.id(2), t.id(3)]);
  });

  it('does not search a missing episode a second time', async () => {
    const t = await season({ grabs: SOLO, queue: () => [{ episode: 4 }] });
    const result = await t.fix();
    expect(t.marked()).toHaveLength(3);
    expect(t.searched()).toEqual([{ name: 'EpisodeSearch', episodeIds: [t.id(1), t.id(2), t.id(3)] }]);
    expect(result.leftOut?.map((e) => e.episodeId)).toEqual([t.id(4)]);
  });

  it('marks an old pack that also held that episode, when nothing would search for it again', async () => {
    const t = await season({ grabs: { 1: ['pack'], 2: ['pack', 'queued-2'], 3: ['pack'] }, queue: () => [{ episode: 2 }] });
    const result = await t.fix();
    expect(t.marked()).toEqual([t.grab('pack')]);
    expect(t.searched()).toEqual([{ name: 'EpisodeSearch', episodeIds: [t.id(1), t.id(3), t.id(4)] }]);
    expect(result.packKept).toBeUndefined();
    expect(result.leftOut?.map((e) => e.episodeId)).toEqual([t.id(2)]);
  });

  it.each([
    { why: 'it is the download in the queue', redownload: false, grabs: { 1: ['pack'], 2: ['pack'], 3: ['c'] }, download: 'pack' },
    { why: 'the media manager would search for that episode again', redownload: true, grabs: { 1: ['pack'], 2: ['pack', 'queued-2'], 3: ['c'] }, download: undefined },
  ])('does not mark a pack when $why', async ({ redownload, grabs, download }) => {
    const t = await season({ redownload, grabs, queue: () => [{ episode: 2, download }] });
    const result = await t.fix();
    expect(t.marked()).toEqual([t.grab('c')]);
    expect(t.searched()).not.toContainEqual(expect.objectContaining({ episodeIds: expect.arrayContaining([t.id(2)]) }));
    if (guards === 'on') {
      const [row] = await t.fixes();
      await closeFix(row!.id);
      expect((await t.api.fix.preview(t.target)).plan).toMatchObject({
        heldBack: [{ chosen: [{ episodeId: t.id(1) }], others: [{ episodeId: t.id(2) }], copyFound: true }],
      });
    } else {
      expect(result.packKept).toEqual(['S01E01 · Episode 1']);
    }
  });

  it.each([
    { queued: {}, message: ON_ITS_WAY, refusal: 'on_its_way' },
    { queued: { status: 'warning' }, message: STOPPED, refusal: 'download_stopped' },
  ])('refuses with $refusal when no episode is left, and writes nothing', async ({ queued, message, refusal }) => {
    const t = await season({ grabs: SOLO, queue: () => [{ episode: 1 }, { episode: 2 }, { episode: 3, ...queued }, { episode: 4 }] });
    const err = await t.fix().catch((e: unknown) => e);
    expect(wireShape(err, 'fix.create')).toMatchObject({ message, data: { appCode: 'FIX_REFUSED', refusal } });
    if (guards === 'on') {
      const preview = await t.api.fix.preview(t.target).catch((e: unknown) => e);
      expect(wireShape(preview, 'fix.preview')).toMatchObject({ message, data: { refusal } });
      expect(t.stub.callsFor('GET', '/api/v3/release')).toEqual([]);
    }
    expect([t.marked(), t.deleted(), t.searched(), await t.fixes()]).toEqual([[], [], [], []]);
  });

  it('searches the missing episodes when every episode on disk has a copy coming', async () => {
    const t = await season({ grabs: SOLO, queue: () => [{ episode: 1 }, { episode: 2, status: 'paused' }, { episode: 3 }] });
    if (guards === 'on') {
      expect((await t.api.fix.preview(t.target)).plan).toMatchObject({ actionable: true, marks: [], deletes: [], searchEpisodeIds: [t.id(4)] });
      // Someone who picked only episodes that have a copy coming asked for nothing else.
      const picked = await t.api.fix.create({ ...t.target, reason: 'wont_play_corrupt', episodeIds: [t.id(1)] }).catch((e: unknown) => e);
      expect(wireShape(picked, 'fix.create').data).toMatchObject({ refusal: 'on_its_way' });
    }
    const result = await t.fix();
    expect([t.marked(), t.deleted()]).toEqual([[], []]);
    expect(t.searched()).toEqual([{ name: 'EpisodeSearch', episodeIds: [t.id(4)] }]);
    expect(result).toMatchObject({ pathTaken: 'blocklist_search', grabBlocked: false, fileRemoved: false });
    expect(result.leftOut?.map((e) => e.episodeId)).toEqual([t.id(1), t.id(2), t.id(3)]);
    expect((await t.fixes())[0]!.actionsTaken).toContainEqual(expect.objectContaining({ step: 'mark_failed', skipped: true }));
  });

  it.each([
    { queued: {}, refusal: 'on_its_way', says: 'S01E02 · Episode 2, which already has a new copy on its way' },
    { queued: { status: 'paused' }, refusal: 'download_stopped', says: 'S01E02 · Episode 2, whose new copy was found but has stopped downloading' },
  ])('names the episode when every download left is held for its copy ($refusal), and writes nothing', async ({ queued, refusal, says }) => {
    const t = await season({ redownload: true, grabs: { 1: ['pack'], 2: ['pack', 'queued-2'], 3: ['pack'] }, queue: () => [{ episode: 2, ...queued }] });
    const shape = wireShape(await t.fix().catch((e: unknown) => e), 'fix.create');
    expect(shape.data).toMatchObject({ appCode: 'FIX_REFUSED', refusal });
    expect(shape.message).toContain(says);
    expect([t.marked(), t.deleted(), t.searched(), await t.fixes()]).toEqual([[], [], [], []]);
  });

  it.each([
    { record: 'only the season', season: 1, status: 'downloading', refusal: 'on_its_way' },
    { record: 'neither season nor episode', season: null, status: 'paused', refusal: 'download_stopped' },
  ])('changes nothing when a queued download names $record', async ({ season: seasonNumber, status, refusal }) => {
    const t = await season({ grabs: SOLO, queue: () => [{ episode: null, season: seasonNumber, status }] });
    const shape = wireShape(await t.fix().catch((e: unknown) => e), 'fix.create');
    expect(shape.data).toMatchObject({ appCode: 'FIX_REFUSED', refusal });
    expect(shape.message).toContain('does not say which episodes it holds');
    expect([t.marked(), t.deleted(), t.searched(), await t.fixes()]).toEqual([[], [], [], []]);
  });

  it('leaves out an episode grabbed under two minutes ago, before the queue shows it', async () => {
    const t = await season({ grabs: { ...SOLO, 2: ['b', 'new-2'] }, grabbedAgo: { 2: 90 } });
    const result = await t.fix();
    expect(t.marked()).toEqual([t.grab('a'), t.grab('c')]);
    expect(t.searched()).toEqual([{ name: 'EpisodeSearch', episodeIds: [t.id(1), t.id(3), t.id(4)] }]);
    expect(result.leftOut).toEqual([{ episodeId: t.id(2), label: 'S01E02 · Episode 2', state: 'on_its_way' }]);
  });

  it('marks a download grabbed over two minutes ago that the queue does not show', async () => {
    const t = await season({ grabs: { ...SOLO, 2: ['b', 'new-2'] }, grabbedAgo: { 2: 150 } });
    expect((await t.fix()).leftOut).toBeUndefined();
    expect(t.marked()).toEqual([t.grab('a'), t.grab('new-2'), t.grab('c')]);
  });

  it('believes the queue about a new download that has already failed', async () => {
    const t = await season({ grabs: { ...SOLO, 2: ['b', 'new-2'] }, grabbedAgo: { 2: 90 }, queue: () => [{ episode: 2, download: 'new-2', state: 'failed' }] });
    expect((await t.fix()).leftOut).toBeUndefined();
    expect(t.marked()).toEqual([t.grab('a'), t.grab('new-2'), t.grab('c')]);
  });

  it.each([
    { when: 'airs later', airs: '2999-01-01T00:00:00Z' },
    { when: 'has no air date', airs: null },
  ])('does not count a missing episode that $when', async ({ airs }) => {
    const some = await season({ airs, grabs: SOLO, queue: () => [{ episode: 2 }] });
    await some.fix();
    expect(some.searched()).toEqual([{ name: 'EpisodeSearch', episodeIds: [some.id(1), some.id(3)] }]);
    const all = await season({ airs, grabs: SOLO, queue: () => [{ episode: 1 }, { episode: 2 }, { episode: 3 }] });
    expect(wireShape(await all.fix().catch((e: unknown) => e), 'fix.create').data).toMatchObject({ refusal: 'on_its_way' });
    expect(all.searched()).toEqual([]);
    // Sonarr searches again for the marked downloads itself: the Fix searches for the rest, here E3, which has no record.
    // (With the season guard, an episode with no record is left for its own Fix.)
    if (guards === 'on') return;
    const rest = await season({ airs, grabs: { 1: ['a'], 2: ['b'] }, redownload: true });
    await rest.fix();
    expect(rest.searched()).toEqual([{ name: 'EpisodeSearch', episodeIds: [rest.id(3)] }]);
  });

  it('reads every page of the queue, and passes over a download that names another season or has failed', async () => {
    const t = await season({
      grabs: SOLO,
      queue: () => [{ episode: null, season: 2 }, { episode: null, state: 'failed' }, ...Array.from({ length: 200 }, () => ({ episode: 21, season: 2 })), { episode: 2 }],
    });
    const result = await t.fix();
    expect(result.leftOut?.map((e) => e.episodeId)).toEqual([t.id(2)]);
    expect(t.marked()).toEqual([t.grab('a'), t.grab('c')]);
  });

  it('leaves out a copy that is grabbed while the downloads are being read', async () => {
    // The history already names the new copy when the queue first shows it: its record must never be the one marked.
    const t: Awaited<ReturnType<typeof season>> = await season({
      grabs: { ...SOLO, 2: ['b', 'queued-2'] },
      queue: () => (t.stub.callsFor('GET', '/api/v3/history').length > 0 ? [{ episode: 2 }] : []),
    });
    const result = await t.fix();
    expect(t.marked()).toEqual([t.grab('a'), t.grab('c')]);
    expect(t.searched()).toEqual([{ name: 'EpisodeSearch', episodeIds: [t.id(1), t.id(3), t.id(4)] }]);
    expect(result.leftOut?.map((e) => e.episodeId)).toEqual([t.id(2)]);
  });

  it('lets an episode it left out be fixed again once its copy is in, and still holds the others', async () => {
    let queued: Queued[] = [{ episode: 2 }];
    const t = await season({ grabs: { ...SOLO, 2: ['b', 'queued-2'] }, queue: () => queued });
    await t.fix();
    queued = [];
    const episode = (n: number) => t.api.fix.create({ mediaItemId: t.item.id, scope: 'episode', reason: 'wont_play_corrupt', targetChildId: t.id(n) });
    expect(await episode(2)).toMatchObject({ status: 'search_triggered' });
    for (const again of [() => episode(1), () => t.fix()]) {
      expect(wireShape(await again().catch((e: unknown) => e), 'fix.create').data).toMatchObject({ appCode: 'FIX_ALREADY_OPEN' });
    }
  });

  it('"Search again" searches what the Fix is for, on disk or not, until the Fix is closed', async () => {
    let queued: Queued[] = [{ episode: 2 }];
    const t = await season({ grabs: { ...SOLO, 2: ['b', 'queued-2'] }, queue: () => queued });
    const { id: fixId } = await t.fix();
    const again = async () => {
      const before = t.searched().length;
      const result = await t.api.fix.forceSearch(t.target);
      return { result, sent: t.searched().slice(before) };
    };
    // E1 and E3 still have their blocked files; E4 is missing.
    const first = await again();
    expect(first.sent).toEqual([{ name: 'EpisodeSearch', episodeIds: [t.id(1), t.id(3), t.id(4)] }]);
    expect(first.result).toMatchObject({ outcome: 'searched', missingOnly: ['Season 1'], fixing: true, leftOut: [{ episodeId: t.id(2) }] });
    const followed = (await t.api.fix.searchProgress(t.target)).perChild?.map((c) => c.childId);
    expect(followed).toEqual([t.id(1), t.id(3), t.id(4)]);
    // One of them has its new copy on the way now.
    queued = [{ episode: 2 }, { episode: 3 }];
    expect((await again()).sent).toEqual([{ name: 'EpisodeSearch', episodeIds: [t.id(1), t.id(4)] }]);
    queued = [1, 2, 3, 4].map((episode) => ({ episode }));
    expect(await again()).toMatchObject({ sent: [], result: { outcome: 'on_its_way', fixing: true } });
    // With no Fix open, what is on disk is not searched one by one.
    queued = [{ episode: 2 }];
    await closeFix(fixId);
    const closed = await again();
    expect(closed.sent).toEqual([{ name: 'EpisodeSearch', episodeIds: [t.id(4)] }]);
    expect(closed.result.fixing).toBeUndefined();
  });

  it('goes ahead beside an open Fix of an episode only while that episode has a copy coming', async () => {
    let queued: Queued[] = [];
    const t = await season({ grabs: SOLO, queue: () => queued });
    const other = await createUser(tdb.db);
    await createFixRequest({ db: tdb.db, requesterId: other.id, mediaItemId: t.item.id, reason: 'wont_play_corrupt', scope: 'episode', targetArrChildId: t.id(2) });
    const refused = wireShape(await t.fix().catch((e: unknown) => e), 'fix.create');
    expect(refused).toMatchObject({ message: 'A fix for part of this season is already open.' });
    queued = [{ episode: 2 }];
    if (guards === 'on') expect((await t.api.fix.preview(t.target)).plan).toMatchObject({ leftOut: [{ episodeId: t.id(2) }] });
    expect((await t.fix()).leftOut?.map((e) => e.episodeId)).toEqual([t.id(2)]);
    expect(t.marked()).toEqual([t.grab('a'), t.grab('c')]);
  });

  it('sees a copy that turns up while the Fix is being planned', async () => {
    let reads = 0;
    const t = await season({ queue: () => ((reads += 1) === 1 ? [] : [{ episode: 2 }]) });
    await t.fix();
    expect(t.deleted()).toEqual([1, 3]);
    expect(t.searched()).toEqual([{ name: 'EpisodeSearch', episodeIds: [t.id(1), t.id(3), t.id(4)] }]);
  });

  it('keeps leaving out a copy that came in while the Fix was being planned', async () => {
    let reads = 0;
    const t = await season({ grabs: { ...SOLO, 2: ['b', 'queued-2'] }, queue: () => ((reads += 1) === 2 ? [{ episode: 2 }] : []) });
    expect((await t.fix()).leftOut?.map((e) => e.episodeId)).toEqual([t.id(2)]);
    expect(t.marked()).toEqual([t.grab('a'), t.grab('c')]);
  });

  it('writes nothing when the queue cannot be read', async () => {
    const t = await season({ grabs: SOLO, queueStatus: 500 });
    const err = await t.fix().catch((e: unknown) => e);
    expect(wireShape(err, 'fix.create').data).toMatchObject({ appCode: 'ARR_UPSTREAM_UNAVAILABLE' });
    expect([t.marked(), t.deleted(), t.searched(), await t.fixes()]).toEqual([[], [], [], []]);
  });

  it('is not stopped by a download that failed or is stuck, or by one of another season', async () => {
    const t = await season({
      grabs: SOLO,
      queue: () => [{ episode: 1, state: 'failed' }, { episode: 2, status: 'completed', state: 'importBlocked', tracked: 'warning' }, { episode: 21 }],
    });
    await t.fix();
    expect(t.marked()).toHaveLength(3);
    expect(t.searched()).toEqual([{ name: 'SeasonSearch', seriesId: t.series, seasonNumber: 1 }]);
  });

  // OP1572: a stuck copy of a missing episode, in a download the Fix marks.
  const STUCK = { status: 'completed', state: 'importBlocked', tracked: 'warning' };

  it.each([
    { redownload: false, searched: (t: { series: number; id: (n: number) => number }) => [{ name: 'SeasonSearch', seriesId: t.series, seasonNumber: 1 }, { name: 'EpisodeSearch', episodeIds: [t.id(22)] }] },
    { redownload: true, searched: () => [] },
  ])('searches a missing episode of another season whose stuck copy is in a pack it marks (Redownload Failed $redownload)', async ({ redownload, searched }) => {
    const t = await season({ redownload, grabs: { 1: ['pack'], 2: ['pack'], 3: ['pack'], 4: ['pack'], 22: ['pack'] }, queue: () => [{ episode: 22, season: 2, download: 'pack', ...STUCK }] });
    expect(await t.fix()).toMatchObject({ grabBlocked: true, alsoSearched: [expect.stringMatching(/^S02E02/)] });
    expect(t.marked()).toEqual([t.grab('pack')]);
    expect(t.searched()).toEqual(searched(t));
    const [row] = await t.fixes();
    // On record from the start, before the search: no one-press Fix takes that episode (DESIGN-055 D-16).
    expect(row!.actionsTaken[0]).toMatchObject({ step: 'created', alsoSearches: [t.id(22)] });
    expect(row!.actionsTaken).toContainEqual(expect.objectContaining({ step: 'search_others', ok: true, episodes: [{ episodeId: t.id(22), label: expect.stringMatching(/^S02E02/) }] }));
    expect(row!.actionsTaken).toContainEqual(expect.objectContaining({ step: 'mark_failed', ok: true, downloadId: 'pack' }));
    // Its import is not the Fix's own.
    await ingestLedgerEvents({
      db: tdb.db, source: 'sonarr',
      events: [{ mediaItemId: t.item.id, eventType: 'imported', source: 'sonarr', occurredAt: new Date(Date.now() + 1000), sourceEventId: `imp-${t.series}-22`, payload: { episodeId: t.id(22), arrInstanceId: 'main' } }],
    });
    await completeFixRequests({ db: tdb.db });
    expect(await t.fixes()).toMatchObject([{ status: 'search_triggered' }]);
  });

  it('adds no search for a stuck copy of a missing episode of its own season, which the season search covers', async () => {
    const t = await season({ grabs: { ...SOLO, 4: ['a'] }, queue: () => [{ episode: 4, download: 'a', ...STUCK }] });
    expect(await t.fix()).not.toHaveProperty('alsoSearched');
    expect(t.searched()).toEqual([{ name: 'SeasonSearch', seriesId: t.series, seasonNumber: 1 }]);
  });

  it('is not stopped by a stuck record that names no episode', async () => {
    const t = await season({ grabs: { 1: ['pack'], 2: ['b'], 3: ['c'] }, queue: () => [{ episode: null, download: 'pack', ...STUCK }] });
    expect(await t.fix()).toMatchObject({ grabBlocked: true });
    expect(t.marked()).toHaveLength(3);
  });

  it('leaves a pack to staff while an open Fix waits for a missing episode of it in another season', async () => {
    const t = await season({ grabs: { 1: ['pack'], 2: ['b'], 3: ['c'], 22: ['pack'] }, queue: () => [{ episode: 22, season: 2, download: 'pack', ...STUCK }] });
    const open = await createFixRequest({ db: tdb.db, requesterId: t.member.id, mediaItemId: t.item.id, scope: 'episode', targetArrChildId: t.id(22), episodeSeasons: new Map([[t.id(22), 2]]), reason: 'wont_play_corrupt' });
    const err = await t.fix().catch((e: unknown) => e);
    expect(wireShape(err, 'fix.create')).toMatchObject({ message: expect.stringMatching(/also holds S02E02.*, which is being repaired/), data: { appCode: 'FIX_REFUSED', refusal: 'nothing_safe' } });
    expect([t.marked(), t.searched()]).toEqual([[], []]);
    await closeFix(open.fixRequestId);
    expect(await t.fix()).toMatchObject({ grabBlocked: true });
  });

  it('is not completed by the copy it left out, only by another episode of the show', async () => {
    const t = await season({ grabs: { ...SOLO, 2: ['b', 'queued-2'] }, queue: () => [{ episode: 2 }] });
    const { id: fixId } = await t.fix();
    const imported = (n: number) => ({
      mediaItemId: t.item.id, eventType: 'imported' as const, source: 'sonarr' as const, occurredAt: new Date(Date.now() + 1000 * n), sourceEventId: `imp-${t.series}-${n}`,
      payload: { episodeId: t.id(n), arrInstanceId: 'main' },
    });
    const status = async () => (await t.fixes()).find((f) => f.id === fixId)!.status;
    await ingestLedgerEvents({ db: tdb.db, source: 'sonarr', events: [imported(2)] });
    await completeFixRequests({ db: tdb.db });
    expect(await status()).toBe('search_triggered');
    const followed = (await t.api.fix.progress({ fixRequestId: fixId })).perChild?.map((c) => c.childId);
    expect(followed).toEqual([t.id(1), t.id(3), t.id(4), t.id(5)]);
    await ingestLedgerEvents({ db: tdb.db, source: 'sonarr', events: [imported(3)] });
    await completeFixRequests({ db: tdb.db });
    expect(await status()).toBe('completed');
  });

  describe('while a one-press Fix is at work on an episode (DESIGN-055 D-16)', () => {
    let end = async () => {};
    afterEach(async () => {
      await end();
      end = async () => {};
    });
    const held = async (on: number[], spare: number, input: Parameters<typeof season>[0] = {}) => {
      const t = await season({ grabs: SOLO, ...input });
      const seasonOf = (n: number) => (n > 20 ? 2 : 1);
      end = await openFixRun(tdb.db, { mediaItemId: t.item.id, seriesId: t.series, seasonNumber: seasonOf(on[0]!), episodeIds: on.map(t.id), spare: { episodeId: t.id(spare), seasonNumber: seasonOf(spare) } });
      return t;
    };
    const repaired = (t: Awaited<ReturnType<typeof season>>, n: number) => ({ episodeId: t.id(n), label: `S01E0${n} · Episode ${n}`, state: 'being_repaired' });
    const own = async (t: Awaited<ReturnType<typeof season>>) => (await t.fixes()).filter((f) => f.targetScope === 'season');

    it.each<{ queue: string; records: Queued[] }>([
      { queue: 'does not show', records: [] },
      { queue: 'shows downloading', records: [{ episode: 2 }] },
      { queue: 'shows finished', records: [{ episode: 2, status: 'completed', state: 'importBlocked', tracked: 'warning' }] },
    ])('leaves out that episode and the spare one, whose download the queue $queue', async ({ records }) => {
      const t = await held([2], 4, { queue: () => records });
      if (guards === 'on') expect((await t.api.fix.preview(t.target)).plan).toMatchObject({ leftOut: [repaired(t, 2), repaired(t, 4)], wholeSeason: false });
      const result = await t.fix();
      expect(result.leftOut).toEqual([repaired(t, 2), repaired(t, 4)]);
      expect([t.marked(), t.deleted()]).toEqual([[t.grab('a'), t.grab('c')], []]);
      expect(t.searched()).toEqual([{ name: 'EpisodeSearch', episodeIds: [t.id(1), t.id(3)] }]);
      expect((await own(t))[0]!.actionsTaken).toContainEqual(expect.objectContaining({ step: 'left_out', episodes: [repaired(t, 2), repaired(t, 4)] }));
    });

    it('deletes no file of that episode, nor one it shares', async () => {
      const t = await held([2, 3], 4, { grabs: {}, files: { 3: 2 } });
      await t.fix();
      expect([t.marked(), t.deleted()]).toEqual([[], [1]]);
      expect(t.searched()).toEqual([{ name: 'EpisodeSearch', episodeIds: [t.id(1)] }]);
    });

    it('leaves out the spare episode of a run in another season', async () => {
      const t = await held([21], 4);
      expect((await t.fix()).leftOut).toEqual([repaired(t, 4)]);
      expect(t.searched()).toEqual([{ name: 'EpisodeSearch', episodeIds: [t.id(1), t.id(2), t.id(3)] }]);
    });

    it('is as ever in a season the run has nothing in', async () => {
      const t = await held([21], 22);
      expect(await t.fix()).not.toHaveProperty('leftOut');
      expect(t.searched()).toEqual([{ name: 'SeasonSearch', seriesId: t.series, seasonNumber: 1 }]);
    });

    it('writes nothing when nothing else is left, and says why', async () => {
      const t = await held([1, 2, 3], 4);
      const err = await t.fix().catch((e: unknown) => e);
      expect(wireShape(err, 'fix.create')).toMatchObject({
        message: 'These episodes are being repaired right now, so nothing was changed. If one is still wrong after that, use Fix again.',
        data: { appCode: 'FIX_REFUSED', refusal: 'being_repaired' },
      });
      expect([t.marked(), t.deleted(), t.searched(), await own(t)]).toEqual([[], [], [], []]);
    });

    it('does not mark a pack that Sonarr would answer with a search for that episode', async () => {
      const t = await held([2], 4, { grabs: { 1: ['pack'], 2: ['pack'], 3: ['c'] }, redownload: true });
      const result = await t.fix();
      expect(t.marked()).toEqual([t.grab('c')]);
      if (guards === 'off') expect(result).toMatchObject({ packKept: ['S01E01 · Episode 1'], packKeptForRepair: true });
      const searches = t.searched().flatMap((s): Array<string | number> => (s as { episodeIds?: number[] }).episodeIds ?? ['a whole season']);
      expect(searches.filter((s) => s === 'a whole season' || s === t.id(2) || s === t.id(4))).toEqual([]);
    });

    it('is refused when the pack is all there is, and names the episode', async () => {
      const t = await held([2], 4, { grabs: { 1: ['pack'], 2: ['pack'], 3: ['pack'] }, redownload: true });
      const err = await t.fix().catch((e: unknown) => e);
      expect(wireShape(err, 'fix.create')).toMatchObject({
        message: 'Nothing in this season can be fixed safely right now. It came in the same pack as S01E02 · Episode 2, which is being repaired. Use Fix again once that is done.',
        data: { refusal: 'being_repaired' },
      });
      expect([t.marked(), t.searched(), await own(t)]).toEqual([[], [], []]);
    });
  });

  it('refuses a season while an episode in it is being fixed, before any release search, and the reverse', async () => {
    const t = await season();
    const [other] = [await createUser(tdb.db)];
    const open = (o: Record<string, unknown>) =>
      createFixRequest({ db: tdb.db, requesterId: other.id, mediaItemId: t.item.id, reason: 'wont_play_corrupt', ...o });
    const { fixRequestId } = await open({ scope: 'episode', targetArrChildId: t.id(3) });
    const attempts = [() => t.fix() as Promise<unknown>, ...(guards === 'on' ? [() => t.api.fix.preview(t.target)] : [])];
    for (const attempt of attempts) {
      const err = await attempt().catch((e: unknown) => e);
      expect(wireShape(err, 'fix.create')).toMatchObject({ message: 'A fix for part of this season is already open.', data: { appCode: 'FIX_ALREADY_OPEN' } });
    }
    expect(t.stub.callsFor('GET', '/api/v3/release')).toEqual([]);
    await closeFix(fixRequestId);

    await open({ scope: 'season', seasonNumber: 1 });
    const episode = { mediaItemId: t.item.id, scope: 'episode' as const, reason: 'wont_play_corrupt' as const };
    const err = await t.api.fix.create({ ...episode, targetChildId: t.id(1) }).catch((e: unknown) => e);
    expect(wireShape(err, 'fix.create')).toMatchObject({ message: 'A fix that covers this episode is already open.' });
    expect([t.marked(), t.deleted(), t.searched()]).toEqual([[], [], []]);
    // The other season is free.
    await t.api.fix.create({ ...episode, targetChildId: t.id(21) }).catch((e: unknown) => {
      expect(wireShape(e, 'fix.create').data.appCode).not.toBe('FIX_ALREADY_OPEN');
    });
  });
});

describe('"Search again" after a Fix that did not act on every episode', () => {
  const again = async (t: Awaited<ReturnType<typeof season>>) => {
    const before = t.searched().length;
    await t.api.fix.forceSearch(t.target);
    return t.searched().slice(before);
  };

  it('searches only the episodes that were picked, by their downloads or by their deleted files', async () => {
    await setRepairGuideRemedies({ db: tdb.db, remedies: GUARDS_ON, actorId: null });
    resetReleaseSearchState();
    for (const grabs of [SOLO, undefined]) {
      const t = await season({ grabs, queue: () => [{ episode: 2 }] });
      await t.api.fix.create({ ...t.target, reason: 'wont_play_corrupt', episodeIds: [t.id(1)] });
      expect(await again(t)).toEqual([{ name: 'EpisodeSearch', episodeIds: [t.id(1), t.id(4)] }]);
    }
  });

  it('searches an episode with no download record that the Fix searched too', async () => {
    await setRepairGuideRemedies({ db: tdb.db, remedies: { ...allRemediesOff(), replacement_preview: true }, actorId: null });
    resetReleaseSearchState();
    // E3 is on disk with no record. The Fix searches it by id beside a copy, or with the whole season when nothing is queued.
    for (const before of [[{ episode: 2 }], []]) {
      let queued: Queued[] = before;
      const t = await season({ grabs: { 1: ['a'], 2: ['b'] }, queue: () => queued });
      await t.fix();
      expect(t.searched()).toEqual([
        before.length > 0
          ? { name: 'EpisodeSearch', episodeIds: [t.id(1), t.id(3), t.id(4)] }
          : { name: 'SeasonSearch', seriesId: t.series, seasonNumber: 1 },
      ]);
      queued = [{ episode: 2 }];
      expect(await again(t)).toEqual([{ name: 'EpisodeSearch', episodeIds: [t.id(1), t.id(3), t.id(4)] }]);
    }
  });

  it('takes no episode from a subtitle request, or from a Fix of another season', async () => {
    await setRepairGuideRemedies({ db: tdb.db, remedies: allRemediesOff(), actorId: null });
    const t = await season({ grabs: SOLO, queue: () => [{ episode: 2 }], routes: [{ method: 'PATCH', path: '/api/series', body: {} }] });
    await t.api.fix.create({ ...t.target, seasonNumber: 2, reason: 'wont_play_corrupt' });
    await t.api.fix.create({ ...t.target, reason: 'missing_subtitles' });
    expect(await again(t)).toEqual([{ name: 'EpisodeSearch', episodeIds: [t.id(4)] }]);
  });
});

describe('a pack held for the copy of an episode that was not picked', () => {
  it.each([
    { queued: {}, state: 'on_its_way', refusal: 'on_its_way' },
    { queued: { status: 'paused' }, state: 'stopped', refusal: 'download_stopped' },
  ])('says that copy is $state', async ({ queued, state, refusal }) => {
    await setRepairGuideRemedies({ db: tdb.db, remedies: GUARDS_ON, actorId: null });
    resetReleaseSearchState();
    const t = await season({ redownload: true, grabs: { 1: ['pack'], 2: ['pack', 'queued-2'], 3: ['c'] }, queue: () => [{ episode: 2, ...queued }] });
    const picked = { ...t.target, episodeIds: [t.id(1)] };
    expect((await t.api.fix.preview(picked)).plan).toMatchObject({
      leftOut: [],
      heldBack: [{ chosen: [{ episodeId: t.id(1) }], others: [{ episodeId: t.id(2), state }], copyFound: true }],
    });
    const err = await t.api.fix.create({ ...picked, reason: 'wont_play_corrupt' }).catch((e: unknown) => e);
    expect(wireShape(err, 'fix.create').data).toMatchObject({ appCode: 'FIX_REFUSED', refusal });
    expect([t.marked(), t.searched()]).toEqual([[], []]);
  });
});

describe('picked episodes beside one that is being repaired (DESIGN-055 D-16)', () => {
  it('records that one as left out, and gives only the picked ones as a reason to refuse', async () => {
    await setRepairGuideRemedies({ db: tdb.db, remedies: GUARDS_ON, actorId: null });
    resetReleaseSearchState();
    const t = await season({ grabs: SOLO, queue: () => [{ episode: 3 }] });
    const end = await openFixRun(tdb.db, { mediaItemId: t.item.id, seriesId: t.series, seasonNumber: 1, episodeIds: [t.id(2)], spare: { episodeId: t.id(22), seasonNumber: 2 } });
    const pick = (n: number) => t.api.fix.create({ ...t.target, episodeIds: [t.id(n)], reason: 'wont_play_corrupt' });
    const errs = [await pick(3).catch((e: unknown) => e), await pick(2).catch((e: unknown) => e)];
    const done = await pick(1).finally(end);
    expect(errs.map((e) => wireShape(e, 'fix.create'))).toMatchObject([
      { message: ON_ITS_WAY, data: { refusal: 'on_its_way' } },
      { message: 'This episode is being repaired right now, so nothing was changed. If it is still wrong after that, use Fix again.', data: { refusal: 'being_repaired' } },
    ]);
    expect(done.leftOut).toMatchObject([{ episodeId: t.id(2), state: 'being_repaired' }]);
    expect([t.marked(), t.searched()]).toEqual([[t.grab('a')], [{ name: 'EpisodeSearch', episodeIds: [t.id(1)] }]]);
  });
});

describe('a stuck copy of a missing episode in a pack, with some episodes picked (OP1572)', () => {
  it('is searched too, and its import does not complete the Fix', async () => {
    await setRepairGuideRemedies({ db: tdb.db, remedies: GUARDS_ON, actorId: null });
    resetReleaseSearchState();
    const t = await season({ grabs: { 1: ['pack'], 2: ['b'], 3: ['c'], 4: ['pack'] }, queue: () => [{ episode: 4, download: 'pack', status: 'completed', state: 'importBlocked', tracked: 'warning' }] });
    const picked = { ...t.target, episodeIds: [t.id(1)] };
    const { plan } = await t.api.fix.preview(picked);
    expect(plan).toMatchObject({ kind: 'season', packStuck: [{ episodeId: t.id(4), search: true }], searchEpisodeIds: [t.id(1)] });
    expect(await t.api.fix.create({ ...picked, reason: 'wont_play_corrupt', planDigest: plan!.digest })).toMatchObject({ alsoSearched: [expect.stringMatching(/^S01E04/)] });
    expect(t.marked()).toEqual([t.grab('pack')]);
    expect(t.searched()).toEqual([{ name: 'EpisodeSearch', episodeIds: [t.id(1)] }, { name: 'EpisodeSearch', episodeIds: [t.id(4)] }]);
    await ingestLedgerEvents({
      db: tdb.db, source: 'sonarr',
      events: [{ mediaItemId: t.item.id, eventType: 'imported', source: 'sonarr', occurredAt: new Date(Date.now() + 1000), sourceEventId: `imp-${t.series}-4`, payload: { episodeId: t.id(4), arrInstanceId: 'main' } }],
    });
    await completeFixRequests({ db: tdb.db });
    expect(await t.fixes()).toMatchObject([{ status: 'search_triggered' }]);
  });
});

describe('a confirmed season preview', () => {
  it('is refused when a copy turned up since, so nothing happens that was not shown', async () => {
    await setRepairGuideRemedies({ db: tdb.db, remedies: GUARDS_ON, actorId: null });
    resetReleaseSearchState();
    let queued: Queued[] = [];
    const t = await season({ grabs: SOLO, queue: () => queued });
    const { plan } = await t.api.fix.preview(t.target);
    queued = [{ episode: 2 }];
    const err = await t.api.fix.create({ ...t.target, reason: 'wont_play_corrupt', planDigest: plan!.digest }).catch((e: unknown) => e);
    expect(wireShape(err, 'fix.create').data.appCode).toBe('FIX_PLAN_CHANGED');
    expect([t.marked(), t.searched(), await t.fixes()]).toEqual([[], [], []]);
  });
});
