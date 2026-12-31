// DESIGN-055 D-16 (OpenProject #1562) — the Fix Run's single writer: one open run per file, the lease, the state order, and
// an audit entry in the Fix Request in the same transaction as every change.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  episodeFixAttempts,
  episodeFixRuns,
  fixRequests,
  ledgerEvents,
  notificationOutbox,
  repairRequests,
  ticketReplies,
  tickets,
} from '@hnet/db';
import { eq, sql } from 'drizzle-orm';
import {
  EPISODE_FIX_LEASE_MS,
  EpisodeFixLeaseLostError,
  FixAlreadyOpenError,
  assertFixAllowed,
  beginEpisodeFixCall,
  beginEpisodeFixMarkCall,
  claimEpisodeFixRun,
  closeEpisodeFixAttempt,
  closeFixManually,
  createFixRequest,
  createRepairRequest,
  endUntouchedEpisodeFixRun,
  episodeFixWorkerSeenAt,
  expireStaleFixRequests,
  finishEpisodeFixRun,
  fixesFreedByRemoval,
  moveEpisodeFixRun,
  openEpisodeFixAttempt,
  openFixWaitsFor,
  openWorkWaitsFor,
  attemptsOnSameFile,
  qualityBeforeMark,
  patchEpisodeFixAttempt,
  readEpisodeFixRun,
  recentEpisodeFixAttempts,
  releaseEpisodeFixLease,
  renewEpisodeFixLease,
  requestEpisodeFixStop,
  setEpisodeFixEngine,
  setEpisodeFixEnding,
  settleEpisodeFixCall,
  settleEpisodeFixMarkCall,
  startEpisodeFixRun,
  tellStaffOfOpenEpisodeFixRun,
  type StartEpisodeFixRunInput,
  upsertMediaItemsBatch,
} from '../src/index';
import { bootMigratedDb, createUser, type TestDb } from './helpers';

const SERIES = 77;
const NOW = new Date('2026-12-29T12:00:00Z');
const later = (ms: number) => new Date(NOW.getTime() + ms);
const ME = 'worker-a';

let t: TestDb;
let mediaItemId: string;
let viewer: string;

beforeAll(async () => {
  t = await bootMigratedDb();
  await upsertMediaItemsBatch({
    db: t.db,
    arrKind: 'sonarr',
    items: [{ arrItemId: SERIES, tvdbId: 1, title: 'Some Show', sortTitle: 'some show', monitored: true, qualityProfileId: 1, qualityProfileName: 'Any', rootFolder: '/tv' }],
  });
  mediaItemId = (await t.db.query.mediaItems.findMany())[0]!.id;
  viewer = (await createUser(t.db)).id;
}, 240_000);
afterAll(async () => {
  await t?.stop();
});
beforeEach(async () => {
  await t.db.delete(episodeFixAttempts);
  await t.db.delete(episodeFixRuns);
  await t.db.delete(ledgerEvents);
  await t.db.delete(fixRequests);
  await t.db.delete(notificationOutbox);
  await t.db.delete(tickets);
});

const start = (o: Partial<StartEpisodeFixRunInput> = {}) =>
  startEpisodeFixRun({
    db: t.db,
    mediaItemId,
    requesterId: null,
    seriesId: SERIES,
    seasonNumber: 1,
    episodeId: 3,
    episodeIds: [3],
    oldFile: { id: 30, path: '/tv/Some Show/S01E03.mkv', size: 1000 },
    label: 'S01E03 · Three',
    now: NOW,
    ...o,
  });
const own = (runId: string, now = NOW) => ({ db: t.db, runId, owner: ME, now });
const claim = (owner = ME) => claimEpisodeFixRun({ db: t.db, owner });
/** Leases run on the database's clock, so a test lets one lapse there. */
const lapse = (runId: string) => t.db.update(episodeFixRuns).set({ leaseUntil: sql`clock_timestamp()` }).where(eq(episodeFixRuns.id, runId));
const leaseLeft = async (runId: string) => {
  const { rows } = await t.db.execute<{ left: number }>(sql`SELECT extract(epoch FROM lease_until - clock_timestamp())::float * 1000 AS left FROM episode_fix_runs WHERE id = ${runId}`);
  return rows[0]!.left;
};
const audit = async (fixRequestId: string) => (await t.db.select().from(fixRequests).where(eq(fixRequests.id, fixRequestId)))[0]!;
const RELEASE = { guid: 'g1', indexerId: 1, title: 'Some.Show.S01E03.1080p.WEB-GRP', body: { quality: {}, languages: [] } };
/** A run of ours with one release open, in `grabbing`. */
async function grabbing() {
  const run = await start();
  await claim();
  await moveEpisodeFixRun({ ...own(run.runId), to: 'choosing', set: { diagnosis: { cause: 'nothing_found' } } });
  await openEpisodeFixAttempt({ ...own(run.runId), stagingEpisodeIds: [5], stagingSeasonNumber: 0, release: RELEASE });
  return run;
}

describe('starting and joining', () => {
  it('opens one Fix Request and one run, with the file as it is now', async () => {
    const started = await start();
    const { run, fix } = await readEpisodeFixRun({ db: t.db, runId: started.runId });
    expect(run).toMatchObject({ state: 'diagnosing', leadEpisodeId: 3, oldFileId: 30, oldPath: '/tv/Some Show/S01E03.mkv', oldSize: 1000, finishedAt: null });
    expect(run.deadlineAt).toEqual(later(24 * 3_600_000));
    expect(fix.status).toBe('actioned');
    const row = await audit(started.fixRequestId);
    expect(row).toMatchObject({ reason: 'auto', pathTaken: 'checked_swap', targetArrChildId: 3 });
    expect(row.actionsTaken.map((a) => a.step)).toEqual(['created', 'fix_run_started']);
    expect((await t.db.select().from(ledgerEvents)).map((e) => e.eventType).sort()).toEqual(['fix_actioned', 'fix_requested']);
  });

  it('joins the open run of the same file, from either episode of a pair, also when two people press at once', async () => {
    const [a, b] = await Promise.all([start({ episodeIds: [3, 4] }), start({ episodeId: 4, episodeIds: [3, 4] })]);
    expect(a!.runId).toBe(b!.runId);
    expect([a!.joined, b!.joined].sort()).toEqual([false, true]);
    expect(await t.db.select().from(episodeFixRuns)).toHaveLength(1);
    expect((await audit(a!.fixRequestId)).actionsTaken.at(-1)!.step).toBe('fix_run_joined');
  });

  it('refuses while another Fix is open on any episode of the file', async () => {
    await start({ episodeId: 4, episodeIds: [4] });
    await t.db.delete(episodeFixRuns);
    await expect(start({ episodeIds: [3, 4] })).rejects.toThrow('already open');
  });

  it('starts for a file of two episodes beside a Fix or a re-map of another season', async () => {
    await createFixRequest({ db: t.db, requesterId: viewer, mediaItemId, scope: 'season', targetArrChildId: null, seasonNumber: 2, reason: 'wrong_language' });
    await createRepairRequest({ db: t.db, requesterId: viewer, mediaItemId, kind: 'remap', scope: 'season', seasonNumber: 3, targetChildIds: [31, 32], preview: {} });
    expect((await start({ episodeIds: [3, 4] })).joined).toBe(false);
    await t.db.delete(repairRequests);
  });

  it('refuses while a Fix of its season is open, and starts beside a Fix of another season', async () => {
    const season = (seasonNumber: number) => createFixRequest({ db: t.db, requesterId: viewer, mediaItemId, scope: 'season', targetArrChildId: null, seasonNumber, reason: 'wrong_language' });
    await season(2);
    await start({ episodeId: 9, episodeIds: [9], oldFile: { id: 90, path: '/tv/Some Show/S01E09.mkv', size: 1000 } });
    await t.db.delete(episodeFixRuns);
    await t.db.delete(fixRequests);
    await season(1);
    await expect(start()).rejects.toThrow('already open');
    expect(await t.db.select().from(episodeFixRuns)).toEqual([]);
  });
});

// The title's lock orders two people (`lockForNewRequest`): the run is committed with its request before the lock is given up.
describe('a one-press Fix and another request by two people at once', () => {
  type Db = { db?: typeof t.db };
  const seasons = new Map([[3, 1], [4, 1], [5, 0]]);
  const run = (o: Db) => start({ episodeIds: [3, 4], ...o });
  const fix = (o: Partial<Parameters<typeof createFixRequest>[0]>) =>
    createFixRequest({ db: t.db, requesterId: viewer, mediaItemId, scope: 'episode', targetArrChildId: 4, reason: 'wrong_language', episodeSeasons: seasons, ...o });
  /** A Fix of episode 6 in season 2 that works on others too. */
  const beside = (o: Partial<Parameters<typeof createFixRequest>[0]>) => fix({ targetArrChildId: 6, episodeSeasons: new Map([...seasons, [6, 2]]), ...o });
  const repair = (targetChildIds: number[], o: Partial<Parameters<typeof createRepairRequest>[0]> = {}) =>
    createRepairRequest({ db: t.db, requesterId: viewer, mediaItemId, kind: 'release_pick', scope: 'episode', seasonNumber: 1, targetChildIds, preview: {}, ...o });
  const others = [
    ['a repair of the pressed episode', (o: Db) => repair([3], o)],
    ['a repair of the other episode of the file', (o: Db) => repair([4], o)],
    ['a season re-map', (o: Db) => repair([6, 7], { kind: 'remap', scope: 'season', ...o })],
    ['a Fix of the other episode of the file', (o: Db) => fix(o)],
    ['a season Fix', (o: Db) => fix({ scope: 'season', targetArrChildId: null, seasonNumber: 1, ...o })],
    ['a Wrong-Content Replace that also removes the other episode of the file', (o: Db) => beside({ alsoReplaces: [4], ...o })],
  ] as const;
  const clear = async () => {
    await t.db.delete(repairRequests);
    await t.db.delete(episodeFixAttempts);
    await t.db.delete(episodeFixRuns);
    await t.db.delete(fixRequests);
  };
  afterEach(clear);

  /** Keeps `first`'s transaction open until `second` waits for a lock; what became of `second`. */
  const during = async (first: (o: Db) => Promise<unknown>, second: (o: Db) => Promise<unknown>) => {
    const settled: string[] = [];
    let other: Promise<unknown> = Promise.resolve();
    await t.db.transaction(async (tx) => {
      await first({ db: tx as unknown as typeof t.db });
      other = second({}).then(
        () => settled.push('created'),
        (e: unknown) => settled.push(e instanceof FixAlreadyOpenError ? 'refused' : String(e)),
      );
      for (let i = 0; i < 100 && settled.length === 0; i += 1) {
        const { rows } = await t.db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`);
        if (rows[0]!.n > 0) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(settled).toEqual([]);
    });
    await other;
    return settled;
  };

  it.each(others)('%s: whichever comes second waits, then is refused', async (_name, open) => {
    expect(await during(run, open)).toEqual(['refused']);
    await clear();
    expect(await during(open, run)).toEqual(['refused']);
    expect(await t.db.select().from(episodeFixRuns)).toEqual([]);
  });

  it('many at once: every call ends, with one thing open', async () => {
    for (let round = 0; round < 5; round += 1) {
      await clear();
      const results = await Promise.allSettled([run({}), repair([3, 4]), repair([3, 4], { requesterId: null }), fix({}), start({ requesterId: viewer, episodeId: 4, episodeIds: [3, 4] })]);
      for (const r of results) if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(FixAlreadyOpenError);
      const open = (await t.db.select().from(fixRequests)).length + (await t.db.select().from(repairRequests)).length;
      expect(open).toBe(1);
    }
  });

  const take = async (runId: string, o: Db = {}) =>
    openEpisodeFixAttempt({ ...own(runId), stagingEpisodeIds: [5], stagingSeasonNumber: 0, release: RELEASE, ...o });
  const onSpare = [
    ['a repair', (o: Db) => repair([5], { seasonNumber: 0, ...o })],
    ['a Fix', (o: Db) => fix({ targetArrChildId: 5, ...o })],
    ['a season Fix', (o: Db) => fix({ scope: 'season', targetArrChildId: null, seasonNumber: 0, ...o })],
    ['a Fix of another episode that searches for it too', (o: Db) => beside({ alsoSearches: [5], ...o })],
    ['a Wrong-Content Replace that names another episode first', (o: Db) => beside({ alsoReplaces: [5], ...o })],
    ['a season re-map, which may park a file there', (o: Db) => repair([8, 9], { kind: 'remap', scope: 'season', seasonNumber: 0, ...o })],
  ] as const;

  it.each(onSpare)('the spare episode goes to the run or to %s, never to both', async (_name, open) => {
    const { runId } = await run({});
    await claim();
    await moveEpisodeFixRun({ ...own(runId), to: 'choosing', set: { diagnosis: { cause: 'nothing_found' } } });
    expect(await during(open, (o) => take(runId, o))).toEqual(['refused']);
    const { run: row, attempts } = await readEpisodeFixRun({ db: t.db, runId });
    expect([row.state, row.stagingEpisodeIds, attempts]).toEqual(['choosing', [], []]);
    await t.db.delete(repairRequests);
    await t.db.update(fixRequests).set({ status: 'closed_manually' }).where(eq(fixRequests.requesterId, viewer));
    expect(await during((o) => take(runId, o), open)).toEqual(['refused']);
    expect((await readEpisodeFixRun({ db: t.db, runId })).run.state).toBe('grabbing');
  });

  it('is not held up by the subtitles of the file, or by a season Fix that left the whole file out; half of it is not enough', async () => {
    await fix({ reason: 'missing_subtitles' });
    const { fixRequestId } = await fix({ scope: 'season', targetArrChildId: null, seasonNumber: 1, leftOutEpisodeIds: [3, 4] });
    const leftOut = (ids: number[]) =>
      t.db.update(fixRequests).set({ actionsTaken: [{ step: 'left_out', at: NOW.toISOString(), ok: true, episodes: ids.map((episodeId) => ({ episodeId, label: 'E', state: 'on_its_way' })) }] }).where(eq(fixRequests.id, fixRequestId));
    await leftOut([3]);
    await expect(run({})).rejects.toThrow('already open');
    await leftOut([3, 4]);
    expect((await run({})).joined).toBe(false);
  });
});

describe('another Fix or repair while a run is open', () => {
  // Like every caller, with the seasons of the live episode list.
  const episodeSeasons = new Map([[3, 1], [4, 1], [5, 0], [6, 1]]);
  const fix = (o: Partial<Parameters<typeof createFixRequest>[0]>) =>
    createFixRequest({ db: t.db, requesterId: viewer, mediaItemId, scope: 'episode', targetArrChildId: 4, seasonNumber: null, reason: 'wrong_language', episodeSeasons, ...o });
  const repair = (targetChildIds: number[], scope: 'season' | 'episode' = 'episode') =>
    createRepairRequest({ db: t.db, requesterId: viewer, mediaItemId, kind: 'release_pick', scope, seasonNumber: 1, targetChildIds, preview: {} });

  it('is refused on either episode of the file and on its season, and allowed elsewhere', async () => {
    await start({ episodeIds: [3, 4] });
    await expect(fix({})).rejects.toThrow('A fix for this episode is already open.');
    await expect(assertFixAllowed({ db: t.db, requesterId: viewer, mediaItemId, scope: 'episode', targetArrChildId: 4, seasonNumber: null })).rejects.toThrow('already open');
    await expect(fix({ scope: 'season', targetArrChildId: null, seasonNumber: 1 })).rejects.toThrow('A fix for this season is already open.');
    await expect(repair([4])).rejects.toThrow('already open');
    await expect(repair([], 'season')).rejects.toThrow('already open');
    // Subtitles touch no video file, and another episode or season is another matter.
    await fix({ reason: 'missing_subtitles' });
    await fix({ targetArrChildId: 5 });
    await fix({ scope: 'season', targetArrChildId: null, seasonNumber: 2 });
    await repair([6]);
    await t.db.delete(repairRequests);
  });

  it('is refused on the spare episode and on its season too, where the files of the run lie', async () => {
    await grabbing(); // The spare episode is 5, in season 0.
    await expect(fix({ targetArrChildId: 5 })).rejects.toThrow('already open');
    await expect(fix({ scope: 'season', targetArrChildId: null, seasonNumber: 0 })).rejects.toThrow('already open');
    await expect(repair([5])).rejects.toThrow('already open');
    const remap = (seasonNumber: number, scope: 'season' | 'episode', targetChildIds: number[]) =>
      createRepairRequest({ db: t.db, requesterId: viewer, mediaItemId, kind: 'remap', scope, seasonNumber, targetChildIds, preview: {} });
    await expect(remap(0, 'season', [])).rejects.toThrow('already open');
    await expect(remap(0, 'episode', [5])).rejects.toThrow('already open');
    await fix({ targetArrChildId: 6 });
    await fix({ scope: 'season', targetArrChildId: null, seasonNumber: 2 });
  });

  it('is allowed again once the run has ended', async () => {
    const { runId } = await start({ episodeIds: [3, 4] });
    await claim();
    await finishEpisodeFixRun({ db: t.db, runId, owner: ME, state: 'stopped', reason: 'Stopped.', report: null, now: NOW });
    await fix({});
  });
});

// The Fixes and Force Searches that share a download with others (OP1571, OP1572) meet an open run here.
describe('what a Force Search or a Fix may touch while a run is open', () => {
  const seasons = new Map([[3, 1], [4, 1], [5, 0], [6, 1], [7, 2]]);
  const waits = (episodes: Array<[number | null, number | null]>, askedEpisodeId: number, removing: string | null = null) =>
    openFixWaitsFor({ db: t.db, mediaItemId, askedEpisodeId, seasons, removing, episodes: episodes.map(([episodeId, seasonNumber]) => ({ episodeId, seasonNumber })) });
  const onEverything = async () => {
    const { runId } = await start({ episodeIds: [3, 4] });
    await claim();
    await moveEpisodeFixRun({ ...own(runId), to: 'choosing', set: { diagnosis: { cause: 'nothing_found' } } });
    await openEpisodeFixAttempt({ ...own(runId), stagingEpisodeIds: [5], stagingSeasonNumber: 0, release: RELEASE });
    return runId;
  };

  it('a download that holds any episode of the file or the spare one is not removed or imported, whoever asks and for which episode', async () => {
    const runId = await onEverything();
    for (const id of [3, 4, 5]) for (const asked of [6, id]) for (const removing of [null, 'nzo-pack']) expect(await waits([[6, 1], [id, seasons.get(id)!]], asked, removing)).toBe(true);
    for (const season of [1, 0, null]) expect(await waits([[null, season]], 6)).toBe(true);
    expect(await waits([[6, 1], [7, 2]], 6)).toBe(false);
    expect(await waits([[null, 2]], 7)).toBe(false);
    await finishEpisodeFixRun({ db: t.db, runId, owner: ME, state: 'stopped', reason: 'Stopped.', report: null, now: NOW });
    expect(await waits([[3, 1], [5, 0]], 6)).toBe(false);
  });

  it('a season Fix goes ahead only when it leaves out every episode of the file and the spare one', async () => {
    const runId = await onEverything();
    const fix = (seasonNumber: number, leftOutEpisodeIds: number[]) =>
      createFixRequest({ db: t.db, requesterId: viewer, mediaItemId, scope: 'season', seasonNumber, reason: 'wont_play_corrupt', episodeSeasons: seasons, leftOutEpisodeIds });
    for (const season of [1, 0]) for (const out of [[], [3], [3, 4], [5], [4, 5, 6]]) await expect(fix(season, out)).rejects.toThrow('A fix for this season is already open.');
    await fix(1, [3, 4, 5, 6]);
    await fix(0, [3, 4, 5]);
    // The run goes on beside them, and both stay open.
    expect((await readEpisodeFixRun({ db: t.db, runId })).run.finishedAt).toBeNull();
    expect((await t.db.select().from(fixRequests)).map((f) => f.targetSeason).sort()).toEqual([0, 1, null]);
  });

  it('before it has a spare episode, a run holds its own episodes only', async () => {
    await start({ episodeIds: [3, 4] });
    const fix = (leftOutEpisodeIds: number[]) =>
      createFixRequest({ db: t.db, requesterId: viewer, mediaItemId, scope: 'season', seasonNumber: 1, reason: 'wont_play_corrupt', episodeSeasons: seasons, leftOutEpisodeIds });
    await expect(fix([3])).rejects.toThrow(FixAlreadyOpenError);
    await fix([3, 4]);
  });

  it('the second search of a Fix, for others in the download it marked, never takes one of them', async () => {
    await onEverything();
    const others = [3, 4, 5, 6].map((episodeId) => ({ episodeId, seasonNumber: seasons.get(episodeId)! }));
    expect([...(await openWorkWaitsFor({ db: t.db, mediaItemId, episodes: others }))].sort()).toEqual([3, 4, 5]);
    for (const id of [3, 4, 5]) {
      const fix = createFixRequest({ db: t.db, requesterId: viewer, mediaItemId, scope: 'episode', targetArrChildId: 7, reason: 'wrong_language', episodeSeasons: seasons, alsoSearches: [6, id] });
      await expect(fix).rejects.toThrow('Another episode that this fix would touch is being repaired right now.');
    }
    await createFixRequest({ db: t.db, requesterId: viewer, mediaItemId, scope: 'episode', targetArrChildId: 7, reason: 'wrong_language', episodeSeasons: seasons, alsoSearches: [6] });
  });

  it('nor does the search that a removal makes up for: the season Fix left the whole file out, or no run could start', async () => {
    const { fixRequestId } = await createFixRequest({ db: t.db, requesterId: viewer, mediaItemId, scope: 'season', targetArrChildId: null, seasonNumber: 1, reason: 'wrong_language', episodeSeasons: seasons, leftOutEpisodeIds: [3, 4] });
    const at = NOW.toISOString();
    await t.db.update(fixRequests).set({ status: 'search_triggered', actionsTaken: [
      { step: 'left_out', at, ok: true, episodes: [3, 4].map((episodeId) => ({ episodeId, label: 'E', state: 'on_its_way' })) },
      { step: 'mark_failed', at, ok: true, downloadId: 'nzo-pack', episodeIds: [6] },
    ] }).where(eq(fixRequests.id, fixRequestId));
    await start({ episodeIds: [3, 4] });
    const freed = await fixesFreedByRemoval({ db: t.db, mediaItemId, downloadId: 'nzo-pack', episodes: [3, 4, 6].map((episodeId) => ({ episodeId, seasonNumber: 1, hasFile: false, wanted: true })) });
    expect(freed.map((f) => f.episodeIds)).toEqual([[6]]);
  });
});

describe('the lease', () => {
  const writes = (runId: string) => [
    () => renewEpisodeFixLease(own(runId)),
    () => moveEpisodeFixRun({ ...own(runId), to: 'downloading' }),
    () => beginEpisodeFixCall({ ...own(runId), kind: 'grab', intent: {} }),
    () => patchEpisodeFixAttempt({ ...own(runId), set: { grabbed: true } }),
    () => setEpisodeFixEnding({ ...own(runId), ending: { state: 'not_fixed', reason: 'x', tellStaff: false } }),
    () => finishEpisodeFixRun({ ...own(runId), state: 'not_fixed', reason: 'x', report: null }),
  ];

  it('gives a run to one worker, and to another only after it lapsed', async () => {
    const { runId } = await start();
    const got = await Promise.all([claim('a'), claim('b')]);
    expect(got.filter(Boolean)).toEqual([runId]);
    expect(await claim('c')).toBeNull();
    await lapse(runId);
    expect(await claim('c')).toBe(runId);
  });

  it("goes by the database's clock, whatever a worker's own clock says", async () => {
    const { runId } = await start();
    await claim();
    expect(await leaseLeft(runId)).toBeGreaterThan(EPISODE_FIX_LEASE_MS - 60_000);
    await renewEpisodeFixLease(own(runId, later(10 * 86_400_000))); // Ten days ahead: still ours.
    await lapse(runId);
    await expect(renewEpisodeFixLease(own(runId, later(-10 * 86_400_000)))).rejects.toThrow(EpisodeFixLeaseLostError);
  });

  it('is renewed when a write is about to be sent, for longer than that call can take', async () => {
    const { runId } = await grabbing();
    await t.db.update(episodeFixRuns).set({ leaseUntil: sql`clock_timestamp() + interval '5 seconds'` }).where(eq(episodeFixRuns.id, runId));
    await beginEpisodeFixCall({ ...own(runId), kind: 'grab', intent: {} });
    expect(await leaseLeft(runId)).toBeGreaterThan(4 * 60_000); // The longest call, the grab, gives up after 2 minutes.
  });

  it('refuses every write once it lapsed, also when nobody else took the run', async () => {
    const { runId } = await grabbing();
    await lapse(runId);
    const { run, current } = await readEpisodeFixRun({ db: t.db, runId });
    for (const write of writes(runId)) await expect(write()).rejects.toThrow(EpisodeFixLeaseLostError);
    expect(await readEpisodeFixRun({ db: t.db, runId })).toMatchObject({ run: { state: run.state, ending: null }, current: { calls: current!.calls, grabbed: false } });
  });

  it('refuses every write of a worker that lost its lease', async () => {
    const { runId } = await grabbing();
    await lapse(runId);
    await claim('worker-b');
    for (const write of writes(runId)) await expect(write()).rejects.toThrow(EpisodeFixLeaseLostError);
    await releaseEpisodeFixLease(own(runId));
    expect((await readEpisodeFixRun({ db: t.db, runId })).run.leaseOwner).toBe('worker-b');
  });

  it('lets only the oldest open run of a series advance', async () => {
    const first = await start();
    const second = await start({ episodeId: 9, episodeIds: [9], now: later(1000) });
    expect(await claim()).toBe(first.runId);
    expect(await claim('b')).toBeNull();
    await releaseEpisodeFixLease(own(first.runId));
    expect(await claimEpisodeFixRun({ db: t.db, owner: ME, except: new Set([first.runId]) })).toBeNull();
    await claim();
    await finishEpisodeFixRun({ ...own(first.runId, later(3000)), state: 'stopped', reason: 'x', report: null });
    expect(await claim()).toBe(second.runId);
  });
});

describe('moving on', () => {
  it('writes an audit entry with every change, and keeps the Fix Request at actioned', async () => {
    const { runId, fixRequestId } = await grabbing();
    const id = await beginEpisodeFixCall({ ...own(runId), kind: 'grab', intent: { guid: 'g1' } });
    await patchEpisodeFixAttempt({ ...own(runId), set: { progressAt: NOW, progressLeft: 5 } });
    await patchEpisodeFixAttempt({ ...own(runId), set: { grabbed: true, downloadId: 'dl' } });
    await settleEpisodeFixCall({ ...own(runId), callId: id, result: { ok: true } });
    await settleEpisodeFixCall({ ...own(runId), callId: id, result: { ok: false } });
    await moveEpisodeFixRun({ ...own(runId), to: 'downloading' });
    const row = await audit(fixRequestId);
    expect(row.status).toBe('actioned');
    expect(row.actionsTaken.slice(2).map((a) => [a.step, a.to ?? a.call ?? a.downloadId])).toEqual([
      ['fix_run_state', 'choosing'],
      ['fix_run_state', 'grabbing'],
      ['fix_run_call', 'grab-1'],
      ['fix_run_facts', 'dl'],
      ['fix_run_result', 'grab-1'],
      ['fix_run_state', 'downloading'],
    ]);
    const { current } = await readEpisodeFixRun({ db: t.db, runId });
    expect(current!.calls).toEqual([{ id: 'grab-1', kind: 'grab', at: NOW.toISOString(), intent: { guid: 'g1' }, result: { ok: true }, resultAt: NOW.toISOString() }]);
  });

  it('saves the own quality of a file with the first mark, before that is sent, and writes an audit entry for each', async () => {
    const own1 = { quality: { id: 3, name: 'WEBDL-1080p' }, revision: { version: 1, real: 0 } };
    const top = { quality: { id: 21, name: 'Bluray-2160p Remux' }, revision: { version: 99, real: 99 } };
    const { runId, fixRequestId } = await start();
    await claim();
    const mark = { ...own(runId), kind: 'mark' as const, intent: { fileId: 30 }, set: { original: own1, marks: [top], propers: null } };
    // Only while the engine is on and nobody asked for a stop. Taking it off never waits for that.
    await expect(beginEpisodeFixMarkCall(mark)).rejects.toThrow('the engine is off');
    await expect(beginEpisodeFixMarkCall({ ...own(runId), kind: 'unmark', intent: {} })).rejects.toThrow('no mark');
    await setEpisodeFixEngine({ db: t.db, on: true, actorId: null });
    const id = await beginEpisodeFixMarkCall(mark);
    await settleEpisodeFixMarkCall({ ...own(runId), callId: id, result: { on: true } });
    await settleEpisodeFixMarkCall({ ...own(runId), callId: id, result: { on: false } });
    await requestEpisodeFixStop({ db: t.db, runId, actorId: null, now: NOW });
    await expect(beginEpisodeFixMarkCall(mark)).rejects.toThrow('asked the run to stop');
    await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
    await beginEpisodeFixMarkCall({ ...own(runId), kind: 'unmark', intent: { fileId: 30 } });
    const at = NOW.toISOString();
    expect((await readEpisodeFixRun({ db: t.db, runId })).run.keepMark).toEqual({
      original: own1,
      marks: [top],
      propers: null,
      calls: [{ id: 'mark-1', kind: 'mark', at, intent: { fileId: 30 }, result: { on: true }, resultAt: at }, { id: 'unmark-2', kind: 'unmark', at, intent: { fileId: 30 } }],
    });
    expect((await audit(fixRequestId)).actionsTaken.flatMap((a) => (a.call ? [[a.step, a.call]] : []))).toEqual([['fix_run_call', 'mark-1'], ['fix_run_result', 'mark-1'], ['fix_run_call', 'unmark-2']]);
    await expect(beginEpisodeFixMarkCall({ ...own(runId), owner: 'worker-b', kind: 'unmark', intent: {} })).rejects.toThrow(EpisodeFixLeaseLostError);
    // The own quality of a marked file, for whoever finds one: by its id or its path, and only with its size.
    const find = (file: { id: number; path: string; size: number }) => qualityBeforeMark({ db: t.db, seriesId: SERIES, file });
    expect(await find({ id: 30, path: '/tv/renamed.mkv', size: 1000 })).toEqual({ runId, original: own1 });
    expect(await find({ id: 31, path: '/tv/Some Show/S01E03.mkv', size: 1000 })).toEqual({ runId, original: own1 });
    expect(await find({ id: 30, path: '/tv/Some Show/S01E03.mkv', size: 1001 })).toBeNull();
    expect(await find({ id: 31, path: '/tv/other.mkv', size: 1000 })).toBeNull();
  });

  it('knows what other runs sent for the same file, also under another episode', async () => {
    const { runId } = await grabbing();
    await finishEpisodeFixRun({ ...own(runId), state: 'stopped', reason: 'x', report: null });
    const { run } = await readEpisodeFixRun({ db: t.db, runId });
    const found = async (o: Partial<typeof run>) => (await attemptsOnSameFile({ db: t.db, run: { ...run, id: '00000000-0000-4000-8000-000000000000', episodeIds: [999], oldFileId: 999, oldPath: '/tv/other.mkv', ...o } })).length;
    expect([await found({}), await found({ episodeIds: run.episodeIds }), await found({ oldFileId: run.oldFileId }), await found({ oldPath: run.oldPath })]).toEqual([0, 1, 1, 1]);
    expect(await found({ seriesId: run.seriesId + 1, oldFileId: run.oldFileId })).toBe(0);
  });

  it('leaves neither the change nor the audit entry when one of them fails', async () => {
    const { runId, fixRequestId } = await grabbing();
    const before = (await audit(fixRequestId)).actionsTaken.length;
    // downloadSize takes a whole number: the row update fails after the lock.
    await expect(patchEpisodeFixAttempt({ ...own(runId), set: { downloadSize: 1.5 } })).rejects.toThrow();
    expect((await audit(fixRequestId)).actionsTaken).toHaveLength(before);
  });

  it('refuses a state that does not follow', async () => {
    const { runId } = await grabbing();
    await expect(moveEpisodeFixRun({ ...own(runId), to: 'exchanging' })).rejects.toThrow("cannot go 'grabbing' → 'exchanging'");
    await expect(finishEpisodeFixRun({ ...own(runId), state: 'completed', reason: 'x', report: null })).rejects.toThrow('completed');
  });

  it('remembers what was tried for 30 days, across runs, and counts only what was downloaded', async () => {
    const { runId } = await grabbing();
    await patchEpisodeFixAttempt({ ...own(runId), set: { grabbed: true } });
    await closeEpisodeFixAttempt({ ...own(runId), outcome: 'rejected', reason: 'same file' });
    await openEpisodeFixAttempt({ ...own(runId), stagingEpisodeIds: [5], stagingSeasonNumber: 0, release: { ...RELEASE, guid: 'g2', title: 'Other' } });
    await finishEpisodeFixRun({ ...own(runId), state: 'stopped', reason: 'x', report: null });
    const seen = (now: Date) => recentEpisodeFixAttempts({ db: t.db, seriesId: SERIES, episodeIds: [2, 3], now });
    expect(await seen(NOW)).toEqual({ titles: [RELEASE.title, 'Other'], guids: ['g1', 'g2'], downloads: 1, tooLong: 0 });
    expect((await seen(later(31 * 86_400_000))).downloads).toBe(0);
  });
});

describe('ending', () => {
  const report = { title: 'Fix failed: Some Show S01E03', body: 'What was tried.', ticket: 'In plain words.', season: 1, episode: 3 };

  it("saves a viewer's ticket with the end of the run, and adds a second failure to the open one", async () => {
    const one = await start({ requesterId: viewer });
    await claim();
    await finishEpisodeFixRun({ ...own(one.runId), state: 'not_fixed', reason: 'No copy passed.', report });
    const { run, fix } = await readEpisodeFixRun({ db: t.db, runId: one.runId });
    const [row] = await t.db.select().from(tickets);
    expect(run).toMatchObject({ state: 'not_fixed', ticketId: row!.id, outcomeReason: 'No copy passed.', report: 'What was tried.', finishedAt: NOW, leaseOwner: null });
    expect(row).toMatchObject({ authorUserId: viewer, targetChildId: 3, targetLabel: 'S01E03 · Three', status: 'open', body: 'In plain words.' });
    expect(fix.status).toBe('failed');

    const two = await start({ requesterId: viewer, now: later(1000) });
    await claim();
    await finishEpisodeFixRun({ ...own(two.runId, later(1000)), state: 'needs_staff', reason: 'Again.', report: { ...report, body: 'Second.', ticket: 'Plain again.' } });
    expect(await t.db.select().from(tickets)).toHaveLength(1);
    expect((await t.db.select().from(ticketReplies)).map((r) => [r.body, r.authorUserId])).toEqual([['Plain again.', viewer]]);
  });

  it('names an open run to staff once, and its end lands in the same ticket', async () => {
    const { runId } = await start({ requesterId: viewer });
    await claim();
    await tellStaffOfOpenEpisodeFixRun({ ...own(runId), report });
    await tellStaffOfOpenEpisodeFixRun({ ...own(runId), report: { ...report, body: 'Again.' } });
    const [row] = await t.db.select().from(tickets);
    expect((await readEpisodeFixRun({ db: t.db, runId })).run).toMatchObject({ finishedAt: null, state: 'diagnosing', report: 'What was tried.', ticketId: row!.id });
    expect(await t.db.select().from(ticketReplies)).toHaveLength(0);
    await finishEpisodeFixRun({ ...own(runId), state: 'not_fixed', reason: 'x', report: { ...report, body: 'The end.', ticket: 'Plain end.' } });
    expect(await t.db.select().from(tickets)).toHaveLength(1);
    expect((await t.db.select().from(ticketReplies)).map((r) => r.body)).toEqual(['Plain end.']);
  });

  it('ends a run that no worker has begun, and no other one', async () => {
    const end = (runId: string) => endUntouchedEpisodeFixRun({ db: t.db, runId, now: NOW, state: 'not_fixed', reason: 'Never began.', report, hasFile: true });
    const one = await start({ requesterId: viewer });
    await claim();
    // A worker has it.
    expect(await end(one.runId)).toBe(false);
    expect(await requestEpisodeFixStop({ db: t.db, runId: one.runId, actorId: null, now: NOW })).toEqual({ state: 'diagnosing', alreadyAsked: false });
    expect((await readEpisodeFixRun({ db: t.db, runId: one.runId })).run.finishedAt).toBeNull();
    // It has let go of it, and nothing was tried or marked.
    await releaseEpisodeFixLease(own(one.runId));
    expect(await end(one.runId)).toBe(true);
    expect((await readEpisodeFixRun({ db: t.db, runId: one.runId })).run).toMatchObject({ state: 'not_fixed', finishedAt: NOW, leaseOwner: null, ending: { state: 'not_fixed', hasFile: true } });
    expect(await end(one.runId)).toBe(false);

    const two = await start({ now: later(1000) });
    expect(await requestEpisodeFixStop({ db: t.db, runId: two.runId, actorId: null, now: later(1000) })).toEqual({ state: 'stopped', alreadyAsked: false });
    const { run, fix } = await readEpisodeFixRun({ db: t.db, runId: two.runId });
    expect(run).toMatchObject({ state: 'stopped', report: null, ticketId: null });
    expect(fix.status).toBe('closed_manually');
  });

  it('says when a worker last held any run: by its own note, and by the lease of an older image that writes none', async () => {
    expect(await episodeFixWorkerSeenAt(t.db)).toBeNull();
    const { runId } = await start();
    expect(await episodeFixWorkerSeenAt(t.db)).toBeNull();
    const at = later(3_600_000 * 24 * 365);
    await claimEpisodeFixRun({ db: t.db, owner: 'w', now: at });
    expect(await episodeFixWorkerSeenAt(t.db)).toEqual(at);
    await t.db.update(episodeFixRuns).set({ seenAt: null }).where(eq(episodeFixRuns.id, runId));
    expect(Math.abs((await episodeFixWorkerSeenAt(t.db))!.getTime() - Date.now())).toBeLessThan(60_000);
  });

  it('files no ticket for a run staff started, and keeps the report on the run', async () => {
    const { runId } = await start();
    await claim();
    await finishEpisodeFixRun({ ...own(runId), state: 'needs_staff', reason: 'x', report });
    expect((await readEpisodeFixRun({ db: t.db, runId })).run).toMatchObject({ report: 'What was tried.', ticketId: null });
    expect(await t.db.select().from(tickets)).toHaveLength(0);
    expect(await t.db.select().from(notificationOutbox)).toHaveLength(0);
  });

  it("does not end a viewer's run whose ticket cannot be saved", async () => {
    const { runId } = await start({ requesterId: viewer });
    await claim();
    await expect(finishEpisodeFixRun({ ...own(runId), state: 'not_fixed', reason: 'x', report: { ...report, title: null as never } })).rejects.toThrow();
    expect((await readEpisodeFixRun({ db: t.db, runId })).run.finishedAt).toBeNull();
  });

  it('is never closed by the 48-hour sweep while its run is open', async () => {
    const { runId, fixRequestId } = await start();
    const asOf = new Date(Date.now() + 49 * 3_600_000);
    expect(await expireStaleFixRequests({ db: t.db, asOf })).toEqual({ timedOut: [] });
    expect((await readEpisodeFixRun({ db: t.db, runId })).fix.status).toBe('actioned');
    // The sweep still closes every other old Fix, this one's too if it ever outlived its run.
    await t.db.update(episodeFixRuns).set({ state: 'not_fixed', finishedAt: NOW });
    expect((await expireStaleFixRequests({ db: t.db, asOf })).timedOut.map((f) => f.fixRequestId)).toEqual([fixRequestId]);
  });

  it('keeps the first decision, and a Fix Request someone closed keeps its state', async () => {
    const { runId, fixRequestId } = await start();
    await claim();
    await closeFixManually({ db: t.db, fixRequestId, actorId: viewer, actorIsAdmin: true });
    await setEpisodeFixEnding({ ...own(runId), ending: { state: 'stopped', reason: 'Closed.', tellStaff: false } });
    expect((await setEpisodeFixEnding({ ...own(runId), ending: { state: 'not_fixed', reason: 'y', tellStaff: true } })).state).toBe('stopped');
    await finishEpisodeFixRun({ ...own(runId), state: 'stopped', reason: 'Closed.', report: null });
    expect((await audit(fixRequestId)).status).toBe('closed_manually');
    await expect(requestEpisodeFixStop({ db: t.db, runId, actorId: null })).rejects.toThrow('already ended');
  });
});
