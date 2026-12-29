// ADR-109 C-04 / DESIGN-055 D-02 (PLAN-077 P2) — the Repair Request single writer on embedded Postgres: the pending row
// and its ledger event commit together; the hourly budget is shared with Fix and Force Search; one open repair or fix per
// grain, checked both ways; transitions; completion read from the ingested import; the 48-hour timeout.
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fixRequests, ledgerEvents, repairRequests } from '@hnet/db/schema';
import {
  FixAlreadyOpenError,
  FixRateLimitError,
  InvalidFixTransitionError,
  assertFixAllowed,
  completeFixRequests,
  completeRepairRequests,
  createFixRequest,
  createRepairRequest,
  expireStaleRepairRequests,
  recordFixAction,
  recordRepairTransition,
  recordSearchRequest,
  buildArrClientBundle,
  upsertMediaItemsBatch,
  MEDIA_ACTION_BUDGET_FALLBACK,
} from '../src/index';
import { bootMigratedDb, createUser, type TestDb } from './helpers';

describe('Repair Requests (DESIGN-055 D-02)', () => {
  let t: TestDb;
  let memberId: string;
  let showId: string;
  let movieId: string;

  const importRepair = (o: Partial<Parameters<typeof createRepairRequest>[0]> = {}) =>
    createRepairRequest({
      db: t.db,
      requesterId: memberId,
      mediaItemId: showId,
      kind: 'import_download',
      scope: 'episode',
      seasonNumber: 2,
      targetChildIds: [85215],
      targetLabel: 'S02E06 · 125 Years Young',
      preview: { state: 'import' },
      ...o,
    });

  beforeAll(async () => {
    t = await bootMigratedDb();
    memberId = (await createUser(t.db, { email: 'repairer@example.com', displayName: 'Repairer' })).id;
    await upsertMediaItemsBatch({
      db: t.db,
      arrKind: 'sonarr',
      items: [{ arrItemId: 864, tvdbId: 425007, title: 'The Paper (2025)', sortTitle: 'paper', monitored: true, qualityProfileId: 1, qualityProfileName: 'Any', rootFolder: '/tv' }],
    });
    await upsertMediaItemsBatch({
      db: t.db,
      arrKind: 'radarr',
      items: [{ arrItemId: 9428, tmdbId: 969681, title: 'Spider-Man: Brand New Day', sortTitle: 'spider', monitored: true, qualityProfileId: 1, qualityProfileName: 'Any', rootFolder: '/m' }],
    });
    const items = await t.db.query.mediaItems.findMany();
    showId = items.find((i) => i.arrItemId === 864)!.id;
    movieId = items.find((i) => i.arrItemId === 9428)!.id;
  }, 240_000);

  afterAll(async () => {
    await t.stop();
  });

  beforeEach(async () => {
    await t.db.delete(repairRequests);
    await t.db.update(fixRequests).set({ status: 'closed_manually' });
  });

  it('opens the pending row and its repair_requested event together, with the requester snapshot', async () => {
    const { repairRequestId } = await importRepair();
    const [row] = await t.db.select().from(repairRequests).where(eq(repairRequests.id, repairRequestId));
    expect(row).toMatchObject({ status: 'pending', kind: 'import_download', scope: 'episode', seasonNumber: 2, targetChildIds: [85215] });
    expect(row!.actionsTaken[0]).toMatchObject({ step: 'created', requester: { email: 'repairer@example.com' } });
    const [event] = await t.db
      .select()
      .from(ledgerEvents)
      .where(and(eq(ledgerEvents.eventType, 'repair_requested'), eq(ledgerEvents.mediaItemId, showId)));
    expect(event).toMatchObject({ requestedByUserId: memberId, payload: { repairRequestId, kind: 'import_download' } });
  });

  it('one open repair per episode for an episode remedy, per season for a season-wide one, and per movie', async () => {
    await importRepair();
    // DESIGN-055 P5 decision 6: an import onto another episode of the season touches a different file, so it is free;
    // the same episode is not.
    const other = await importRepair({ targetChildIds: [85216] });
    await expect(importRepair()).rejects.toBeInstanceOf(FixAlreadyOpenError);
    await t.db.delete(repairRequests).where(eq(repairRequests.id, other.repairRequestId));
    // A season-wide repair (a re-map) meets every open repair on its season, and holds up every episode remedy there.
    const remap = () =>
      createRepairRequest({ db: t.db, requesterId: memberId, mediaItemId: showId, kind: 'remap', scope: 'season', seasonNumber: 2, targetChildIds: [85210, 85211], preview: {} });
    await expect(remap()).rejects.toBeInstanceOf(FixAlreadyOpenError);
    await t.db.delete(repairRequests);
    await remap();
    await expect(importRepair({ targetChildIds: [85216] })).rejects.toBeInstanceOf(FixAlreadyOpenError);
    await t.db.delete(repairRequests);
    // An import onto an episode follows through that episode's open Release Pick (its grab landing); a second pick is held up.
    const pick = () =>
      createRepairRequest({ db: t.db, requesterId: memberId, mediaItemId: showId, kind: 'release_pick', scope: 'episode', seasonNumber: 2, targetChildIds: [85215], preview: {} });
    await pick();
    await expect(pick()).rejects.toBeInstanceOf(FixAlreadyOpenError);
    await importRepair();
    await t.db.delete(repairRequests);
    // Another season of the same show is its own grain.
    await importRepair();
    await importRepair({ seasonNumber: 1, targetChildIds: [85200] });
    await createRepairRequest({ db: t.db, requesterId: memberId, mediaItemId: movieId, kind: 'import_download', scope: 'item', seasonNumber: null, targetChildIds: [], preview: {} });
    await expect(
      createRepairRequest({ db: t.db, requesterId: memberId, mediaItemId: movieId, kind: 'import_download', scope: 'item', seasonNumber: null, targetChildIds: [], preview: {} }),
    ).rejects.toBeInstanceOf(FixAlreadyOpenError);
  });

  it('the open check is shared both ways with Fix', async () => {
    // An open episode Fix in the season blocks an import there (the caller names the season's episodes).
    await createFixRequest({ db: t.db, requesterId: memberId, mediaItemId: showId, scope: 'episode', targetArrChildId: 85216, reason: 'wont_play_corrupt' });
    await expect(importRepair({ seasonEpisodeIds: [85210, 85215, 85216] })).rejects.toBeInstanceOf(FixAlreadyOpenError);
    // Without the season's episodes (an import onto one episode), a Fix on another episode does not block it.
    const free = await importRepair();
    await t.db.delete(repairRequests).where(eq(repairRequests.id, free.repairRequestId));
    await t.db.update(fixRequests).set({ status: 'closed_manually' });

    // An open import blocks a Fix on its episode, and a season Fix on its season.
    await importRepair();
    await expect(
      createFixRequest({ db: t.db, requesterId: memberId, mediaItemId: showId, scope: 'episode', targetArrChildId: 85215, reason: 'wont_play_corrupt' }),
    ).rejects.toBeInstanceOf(FixAlreadyOpenError);
    await expect(
      assertFixAllowed({ db: t.db, requesterId: memberId, mediaItemId: showId, scope: 'season', targetArrChildId: null, seasonNumber: 2 }),
    ).rejects.toBeInstanceOf(FixAlreadyOpenError);
    // Another season is free.
    await assertFixAllowed({ db: t.db, requesterId: memberId, mediaItemId: showId, scope: 'season', targetArrChildId: null, seasonNumber: 1 });
  });

  it('draws on the one hourly budget with Fix and Force Search (admins bypass)', async () => {
    const user = (await createUser(t.db, { email: 'budget@example.com', displayName: 'Budget' })).id;
    // One repair plus (fallback − 1) searches spends the shared allowance.
    await importRepair({ requesterId: user });
    for (let i = 0; i < MEDIA_ACTION_BUDGET_FALLBACK - 1; i++) {
      await recordSearchRequest({ db: t.db, requesterId: user, mediaItemId: movieId });
    }
    await expect(recordSearchRequest({ db: t.db, requesterId: user, mediaItemId: movieId })).rejects.toBeInstanceOf(
      FixRateLimitError,
    );
    await expect(
      createRepairRequest({ db: t.db, requesterId: user, mediaItemId: movieId, kind: 'import_download', scope: 'item', seasonNumber: null, targetChildIds: [], preview: {} }),
    ).rejects.toBeInstanceOf(FixRateLimitError);
    // Admins bypass the budget (not the one-open rule).
    await createRepairRequest({
      db: t.db, requesterId: user, requesterIsAdmin: true, mediaItemId: movieId, kind: 'import_download', scope: 'item', seasonNumber: null, targetChildIds: [], preview: {},
    });
  });

  it('moves through actioned to completed or failed, with the events; terminal rows do not move', async () => {
    const { repairRequestId } = await importRepair();
    await recordRepairTransition({ db: t.db, repairRequestId, transition: 'actioned', actions: [{ step: 'manual_import', at: 'x', commandId: 77 }] });
    await recordRepairTransition({ db: t.db, repairRequestId, transition: 'completed' });
    const [row] = await t.db.select().from(repairRequests).where(eq(repairRequests.id, repairRequestId));
    expect(row!.status).toBe('completed');
    expect(row!.completedAt).not.toBeNull();
    await expect(recordRepairTransition({ db: t.db, repairRequestId, transition: 'failed' })).rejects.toBeInstanceOf(
      InvalidFixTransitionError,
    );
    const failing = await importRepair({ seasonNumber: 3, targetChildIds: [99] });
    await recordRepairTransition({ db: t.db, repairRequestId: failing.repairRequestId, transition: 'failed' });
    const types = (await t.db.select({ type: ledgerEvents.eventType }).from(ledgerEvents).where(eq(ledgerEvents.mediaItemId, showId))).map((e) => e.type);
    expect(types).toEqual(expect.arrayContaining(['repair_completed', 'repair_failed']));
  });

  it('an actioned import completes from the ingested import of every target; a stale open one times out', async () => {
    const { repairRequestId } = await importRepair({ targetChildIds: [85215] });
    await recordRepairTransition({ db: t.db, repairRequestId, transition: 'actioned' });
    expect((await completeRepairRequests({ db: t.db })).completed).toEqual([]);
    await t.db.insert(ledgerEvents).values({
      mediaItemId: showId,
      eventType: 'imported',
      source: 'sonarr',
      occurredAt: new Date(Date.now() + 1000),
      payload: { episodeId: 85215 },
    });
    expect((await completeRepairRequests({ db: t.db })).completed).toEqual([repairRequestId]);
    const [row] = await t.db.select().from(repairRequests).where(eq(repairRequests.id, repairRequestId));
    expect(row!.status).toBe('completed');

    const stale = await importRepair({ seasonNumber: 4, targetChildIds: [400] });
    expect((await expireStaleRepairRequests({ db: t.db, horizonMs: 60_000 })).timedOut).toEqual([]);
    const later = new Date(Date.now() + 2 * 60_000);
    expect((await expireStaleRepairRequests({ db: t.db, horizonMs: 60_000, asOf: later })).timedOut).toEqual([stale.repairRequestId]);
    // The grain is free again.
    await importRepair({ seasonNumber: 4, targetChildIds: [400] });
  });

  // OP1571: a season Fix does not hold an episode it left out, so a repair of that episode and the Fix pass each other.
  describe('a season Fix and a repair on an episode it leaves out', () => {
    let ben: string;
    beforeAll(async () => {
      ben = (await createUser(t.db)).id;
    });
    const seasonFix = (o: Partial<Parameters<typeof createFixRequest>[0]> = {}) =>
      createFixRequest({
        db: t.db, requesterId: ben, requesterIsAdmin: true, mediaItemId: showId, scope: 'season', seasonNumber: 2, reason: 'wont_play_corrupt',
        episodeSeasons: new Map([[85214, 2], [85215, 2], [85216, 2]]), ...o,
      });
    const LEFT_OUT = [{ episodeId: 85215, label: 'S02E06', state: 'on_its_way' }, { episodeId: 85216, label: 'S02E07', state: 'on_its_way' }];
    const act = (fixRequestId: string) =>
      recordFixAction({
        db: t.db, fixRequestId, transition: 'actioned', pathTaken: 'blocklist_search',
        actions: [{ step: 'left_out', at: new Date().toISOString(), ok: true, episodes: LEFT_OUT }],
      });
    const remap = () => importRepair({ kind: 'remap', scope: 'season', targetChildIds: [85215], seasonEpisodeIds: [85214, 85215, 85216] });

    it('lets the repair open once the Fix has recorded what it left out, and holds everything else', async () => {
      const { fixRequestId } = await seasonFix({ leftOutEpisodeIds: [85215, 85216] });
      // Until it acts, the Fix holds the whole season.
      await expect(importRepair()).rejects.toBeInstanceOf(FixAlreadyOpenError);
      await act(fixRequestId);
      for (const kind of ['import_download', 'release_pick'] as const) {
        await importRepair({ kind, targetChildIds: [85215, 85216] });
        await t.db.delete(repairRequests);
        await expect(importRepair({ kind, targetChildIds: [85214] })).rejects.toBeInstanceOf(FixAlreadyOpenError);
        // One file for an episode it left out and one it did not.
        await expect(importRepair({ kind, targetChildIds: [85214, 85215] })).rejects.toBeInstanceOf(FixAlreadyOpenError);
      }
      // A re-map moves files across the season, so it still waits.
      await expect(remap()).rejects.toBeInstanceOf(FixAlreadyOpenError);
      // The episode's own Fix still holds it.
      await createFixRequest({ db: t.db, requesterId: ben, requesterIsAdmin: true, mediaItemId: showId, scope: 'episode', targetArrChildId: 85215, reason: 'wont_play_corrupt', episodeSeasons: new Map([[85215, 2]]) });
      await expect(importRepair()).rejects.toBeInstanceOf(FixAlreadyOpenError);
    });

    it('lets the Fix open beside a repair of episodes it leaves out, and of no other', async () => {
      await importRepair({ targetChildIds: [85215, 85216] });
      await expect(seasonFix()).rejects.toThrow('A repair for this season is already open.');
      await expect(seasonFix({ leftOutEpisodeIds: [85215] })).rejects.toBeInstanceOf(FixAlreadyOpenError);
      await seasonFix({ leftOutEpisodeIds: [85214, 85215, 85216] });
      await t.db.update(fixRequests).set({ status: 'closed_manually' });
      await importRepair({ kind: 'release_pick', targetChildIds: [85214] });
      await expect(seasonFix({ leftOutEpisodeIds: [85215, 85216] })).rejects.toBeInstanceOf(FixAlreadyOpenError);
      await t.db.delete(repairRequests);
      await remap();
      await expect(seasonFix({ leftOutEpisodeIds: [85214, 85215, 85216] })).rejects.toBeInstanceOf(FixAlreadyOpenError);
    });

    it('says the same early, from the live queue, and reads nothing when a re-map is open', async () => {
      const calls: string[] = [];
      let queued = [85215];
      const fetchImpl = (async (input: unknown) => {
        const { pathname } = new URL(String(input));
        calls.push(pathname);
        const body = pathname.endsWith('/queue')
          ? { page: 1, pageSize: 200, totalRecords: queued.length, records: queued.map((episodeId, i) => ({ id: i + 1, seriesId: 864, episodeId, seasonNumber: 2, downloadId: `d-${episodeId}`, title: 'New', status: 'downloading', trackedDownloadStatus: 'ok', trackedDownloadState: 'downloading', size: 100, sizeleft: 40 })) }
          : [85214, 85215, 85216].map((id, i) => ({ id, seriesId: 864, seasonNumber: 2, episodeNumber: i + 5, title: `E${id}`, hasFile: false, monitored: true }));
        return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
      }) as typeof fetch;
      const at = (name: string) => ({ baseUrl: `http://${name}.test`, apiKey: 'k', retryDelayMs: 0, fetchImpl });
      const arr = buildArrClientBundle({ sonarr: at('sonarr'), radarr: at('radarr'), lidarr: at('lidarr'), bazarr: at('bazarr') });
      const early = () =>
        assertFixAllowed({ db: t.db, requesterId: ben, requesterIsAdmin: true, mediaItemId: showId, scope: 'season', targetArrChildId: null, seasonNumber: 2, arr, arrItemId: 864 });
      await importRepair();
      await early();
      queued = [85216];
      await expect(early()).rejects.toThrow('A repair for this season is already open.');
      await t.db.delete(repairRequests);
      await remap();
      calls.length = 0;
      await expect(early()).rejects.toThrow('A repair for this season is already open.');
      expect(calls).toEqual([]);
    });

    it("the left-out episode's import neither completes nor fails the Fix; another episode's import completes it", async () => {
      const { fixRequestId } = await seasonFix({ leftOutEpisodeIds: [85215, 85216] });
      await act(fixRequestId);
      await recordFixAction({ db: t.db, fixRequestId, transition: 'search_triggered' });
      const { repairRequestId } = await importRepair();
      await recordRepairTransition({ db: t.db, repairRequestId, transition: 'actioned' });
      const imported = (episodeId: number) =>
        t.db.insert(ledgerEvents).values({ mediaItemId: showId, eventType: 'imported', source: 'sonarr', occurredAt: new Date(Date.now() + 1000), payload: { episodeId } });
      const status = async () => (await t.db.select().from(fixRequests).where(eq(fixRequests.id, fixRequestId)))[0]!.status;
      await imported(85215);
      expect((await completeRepairRequests({ db: t.db })).completed).toEqual([repairRequestId]);
      expect((await completeFixRequests({ db: t.db })).completed).toEqual([]);
      expect(await status()).toBe('search_triggered');
      await imported(85214);
      expect((await completeFixRequests({ db: t.db })).completed).toMatchObject([{ fixRequestId }]);
    });
  });

  // OP1571: the requester lock does not order two people, so both writers also take the title's lock.
  describe('a Fix and a Repair Request by two people at once', () => {
    let ben: string;
    beforeAll(async () => {
      ben = (await createUser(t.db)).id;
    });
    type Db = { db?: typeof t.db };
    const fix = (o: Partial<Parameters<typeof createFixRequest>[0]>) =>
      createFixRequest({ db: t.db, requesterId: ben, requesterIsAdmin: true, mediaItemId: showId, reason: 'wont_play_corrupt', ...o });
    const EPISODE_FIX = { scope: 'episode', targetArrChildId: 85215, episodeSeasons: new Map([[85215, 2]]) } as const;
    const movieRepair = { scope: 'item' as const, seasonNumber: null, targetChildIds: [] as number[] };
    const targets = [
      ['an episode', (o: Db) => fix({ ...EPISODE_FIX, ...o }), (o: Db) => importRepair(o)],
      ['a season', (o: Db) => fix({ scope: 'season', seasonNumber: 2, ...o }), (o: Db) => importRepair({ kind: 'remap', scope: 'season', targetChildIds: [85210, 85211], ...o })],
      ['a movie', (o: Db) => fix({ mediaItemId: movieId, scope: 'item', ...o }), (o: Db) => importRepair({ ...movieRepair, mediaItemId: movieId, ...o })],
    ] as const;

    /** Opens `first` and keeps its transaction open until `second` waits for a lock; what became of `second`. */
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
          const { rows } = await t.db.execute<{ n: number }>(
            sql`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`,
          );
          if (rows[0]!.n > 0) break;
          await new Promise((r) => setTimeout(r, 20));
        }
        expect(settled).toEqual([]);
      });
      await other;
      return settled;
    };

    it.each(targets)('on %s: whichever comes second waits, then is refused', async (_name, openFix, openRepair) => {
      expect(await during(openFix, openRepair)).toEqual(['refused']);
      await t.db.update(fixRequests).set({ status: 'closed_manually' });
      expect(await during(openRepair, openFix)).toEqual(['refused']);
    });

    it('two repairs on one target too', async () => {
      expect(await during((o) => importRepair(o), (o) => importRepair({ requesterId: ben, ...o }))).toEqual(['refused']);
    });

    it('on two titles in opposite order: every call ends, with one thing open per title', async () => {
      for (let round = 0; round < 5; round += 1) {
        await t.db.delete(repairRequests);
        await t.db.update(fixRequests).set({ status: 'closed_manually' });
        const movie = { ...movieRepair, mediaItemId: movieId };
        const results = await Promise.allSettled([
          fix(EPISODE_FIX), importRepair({ ...movie }),
          fix({ mediaItemId: movieId, scope: 'item' }), importRepair(),
          importRepair({ ...movie, requesterId: null }), importRepair({ requesterId: null }),
        ]);
        for (const r of results) if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(FixAlreadyOpenError);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
      }
    });
  });
});
