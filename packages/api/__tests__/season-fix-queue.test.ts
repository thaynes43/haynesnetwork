// OP1563 / DESIGN-005 D-15 — a season Fix and the download queue, end to end (router, domain, embedded Postgres 16, a
// fetch-stubbed Sonarr). An episode with a copy on its way, or found with its download stopped, is left out: its file is
// not deleted, its download is not marked failed, and it is not searched again. Both season paths, guards on and off.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import * as schema from '@hnet/db/schema';
import {
  allRemediesOff,
  completeFixRequests,
  createFixRequest,
  ingestLedgerEvents,
  resetReleaseSearchState,
  setRepairGuideRemedies,
} from '@hnet/domain';
import { bootMigratedDb, caller, createUser, makeCtx, seedMediaItem, sessionUser, wireShape, type TestDb } from './helpers';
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

type Queued = { episode: number; status?: string; state?: string; tracked?: string };

/**
 * Season 1: E1 to E3 on disk, E4 and E5 missing (E5 is not monitored). `grabs` maps an episode to its downloads, oldest
 * first; `files` lets two episodes share one file. E1 of Season 2 is there to prove it is never touched.
 */
async function season(input: {
  grabs?: Record<number, string[]>;
  queue?: () => Queued[];
  queueStatus?: number;
  files?: Record<number, number>;
  routes?: ArrStubRoute[];
} = {}) {
  const series = (nextSeries += 100);
  const id = (n: number) => series + n;
  const file = (n: number) => series * 10 + (input.files?.[n] ?? n);
  const grabIds: Record<string, number> = {};
  const history = Object.entries(input.grabs ?? {}).flatMap(([n, downloads]) =>
    downloads.map((downloadId, i) => {
      const grab = grabHistoryJson(series + 40 + Number(n) * 5 + i, `2026-0${7 + i}-01T10:00:00Z`, { episodeId: id(Number(n)), seriesId: series, downloadId });
      grabIds[downloadId] ??= grab.id;
      return grab;
    }),
  );
  const episodes = [1, 2, 3, 4, 5].map((n) =>
    episodeJson(id(n), 1, n, { seriesId: series, hasFile: n <= 3, episodeFileId: n <= 3 ? file(n) : 0, monitored: n !== 5 }),
  );
  const queue = input.queue ?? (() => []);
  const stub = stubArrBundle([
    ...(input.routes ?? []),
    { path: '/api/v3/episode', body: [...episodes, episodeJson(id(21), 2, 1, { seriesId: series })] },
    {
      path: '/api/v3/queue',
      status: input.queueStatus ?? 200,
      body: () =>
        historyPage(
          queue().map((q, i) => ({
            id: i + 1, seriesId: series, episodeId: id(q.episode), seasonNumber: 1, downloadId: `queued-${q.episode}`,
            title: 'Show.S01.NEW', status: q.status ?? 'downloading', trackedDownloadState: q.state ?? 'downloading',
            trackedDownloadStatus: q.tracked ?? 'ok', size: 100, sizeleft: 40,
          })),
        ),
    },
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
      await tdb.db.update(schema.fixRequests).set({ status: 'closed_manually' }).where(eq(schema.fixRequests.id, row!.id));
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

  it("does not mark a pack that also holds that episode, since the media manager may then search for it again", async () => {
    const t = await season({ grabs: { 1: ['pack'], 2: ['pack', 'queued-2'], 3: ['c'] }, queue: () => [{ episode: 2 }] });
    const result = await t.fix();
    expect(t.marked()).toEqual([t.grab('c')]);
    expect(t.searched()).not.toContainEqual(expect.objectContaining({ episodeIds: expect.arrayContaining([t.id(2)]) }));
    if (guards === 'on') {
      const [row] = await t.fixes();
      await tdb.db.update(schema.fixRequests).set({ status: 'closed_manually' }).where(eq(schema.fixRequests.id, row!.id));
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
    const t = await season({ grabs: SOLO, queue: () => [{ episode: 1 }, { episode: 2 }, { episode: 3, ...queued }] });
    const err = await t.fix().catch((e: unknown) => e);
    expect(wireShape(err, 'fix.create')).toMatchObject({ message, data: { appCode: 'FIX_REFUSED', refusal } });
    if (guards === 'on') {
      const preview = await t.api.fix.preview(t.target).catch((e: unknown) => e);
      expect(wireShape(preview, 'fix.preview')).toMatchObject({ message, data: { refusal } });
      expect(t.stub.callsFor('GET', '/api/v3/release')).toEqual([]);
    }
    expect([t.marked(), t.deleted(), t.searched(), await t.fixes()]).toEqual([[], [], [], []]);
  });

  it('refuses when every download left also holds that episode, and writes nothing', async () => {
    const t = await season({ grabs: { 1: ['pack'], 2: ['pack', 'queued-2'], 3: ['pack'] }, queue: () => [{ episode: 2 }] });
    const err = await t.fix().catch((e: unknown) => e);
    expect(wireShape(err, 'fix.create').data).toMatchObject({ appCode: 'FIX_REFUSED', refusal: 'nothing_safe' });
    expect([t.marked(), t.deleted(), t.searched(), await t.fixes()]).toEqual([[], [], [], []]);
  });

  it('sees a copy that turns up while the Fix is being planned', async () => {
    let reads = 0;
    const t = await season({ queue: () => ((reads += 1) === 1 ? [] : [{ episode: 2 }]) });
    await t.fix();
    expect(t.deleted()).toEqual([1, 3]);
    expect(t.searched()).toEqual([{ name: 'EpisodeSearch', episodeIds: [t.id(1), t.id(3), t.id(4)] }]);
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

  it('refuses a season while an episode in it is being fixed, before any release search, and the reverse', async () => {
    const t = await season();
    const [other] = [await createUser(tdb.db)];
    const open = (o: Record<string, unknown>) =>
      createFixRequest({ db: tdb.db, requesterId: other.id, mediaItemId: t.item.id, reason: 'wont_play_corrupt', ...o });
    const { fixRequestId } = await open({ scope: 'episode', targetArrChildId: t.id(3) });
    const attempts = [t.fix(), ...(guards === 'on' ? [t.api.fix.preview(t.target)] : [])];
    for (const attempt of attempts) {
      const err = await attempt.catch((e: unknown) => e);
      expect(wireShape(err, 'fix.create')).toMatchObject({ message: 'A fix for part of this season is already open.', data: { appCode: 'FIX_ALREADY_OPEN' } });
    }
    expect(t.stub.callsFor('GET', '/api/v3/release')).toEqual([]);
    await tdb.db.update(schema.fixRequests).set({ status: 'closed_manually' }).where(eq(schema.fixRequests.id, fixRequestId));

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
