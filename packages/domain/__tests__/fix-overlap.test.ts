// OP1563 / DESIGN-005 D-09 — two open file Fixes never cover the same episode: a season's Fix against its episodes and the
// reverse, and a whole-title Fix against both. Checked in the row's own transaction, under a lock per title, so two people
// at once cannot both get one (embedded Postgres 16). A subtitle request takes no part.
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fixRequests } from '@hnet/db/schema';
import { FixAlreadyOpenError, createFixRequest, recordFixAction, upsertMediaItemsBatch, type CreateFixRequestInput } from '../src/index';
import { bootMigratedDb, createUser, type TestDb } from './helpers';

/** The live episode list: episodes 101 and 102 are in Season 1, 201 in Season 2. */
const SEASONS = new Map([
  [101, 1],
  [102, 1],
  [201, 2],
]);

describe('open file Fixes that overlap', () => {
  let t: TestDb;
  let ana: string;
  let ben: string;
  let showId: string;
  let otherShowId: string;

  type Extra = Partial<CreateFixRequestInput>;
  const episodeFix = (id: number, o: Extra = {}) =>
    createFixRequest({
      db: t.db, requesterId: ana, requesterIsAdmin: true, mediaItemId: showId, scope: 'episode', targetArrChildId: id,
      reason: 'wont_play_corrupt', episodeSeasons: SEASONS, ...o,
    });
  const seasonFix = (n: number, o: Extra = {}) =>
    createFixRequest({
      db: t.db, requesterId: ana, requesterIsAdmin: true, mediaItemId: showId, scope: 'season', seasonNumber: n,
      reason: 'wont_play_corrupt', episodeSeasons: SEASONS, ...o,
    });
  const refused = (p: Promise<unknown>, message: string) =>
    expect(p).rejects.toSatisfy((e) => e instanceof FixAlreadyOpenError && e.message === message);
  const COVERED = 'A fix that covers this episode is already open.';
  const PART = 'A fix for part of this season is already open.';

  beforeAll(async () => {
    t = await bootMigratedDb();
    ana = (await createUser(t.db)).id;
    ben = (await createUser(t.db)).id;
    await upsertMediaItemsBatch({
      db: t.db,
      arrKind: 'sonarr',
      items: [1, 2].map((n) => ({
        arrItemId: n, tvdbId: n, title: `Show ${n}`, sortTitle: `show ${n}`, monitored: true, qualityProfileId: 1,
        qualityProfileName: 'Any', rootFolder: '/tv',
      })),
    });
    const items = await t.db.query.mediaItems.findMany();
    showId = items.find((i) => i.arrItemId === 1)!.id;
    otherShowId = items.find((i) => i.arrItemId === 2)!.id;
  }, 240_000);
  afterAll(async () => {
    await t.stop();
  });
  beforeEach(async () => {
    await t.db.update(fixRequests).set({ status: 'closed_manually' });
  });

  it('refuses an episode while its season has an open Fix, for anyone, and allows it once that Fix is closed', async () => {
    const { fixRequestId } = await seasonFix(1);
    await refused(episodeFix(101), COVERED);
    await refused(episodeFix(101, { requesterId: ben }), COVERED);
    await t.db.update(fixRequests).set({ status: 'completed' }).where(eq(fixRequests.id, fixRequestId));
    await episodeFix(101);
  });

  it('refuses a season while one of its episodes has an open Fix', async () => {
    await episodeFix(102);
    await refused(seasonFix(1, { requesterId: ben }), PART);
  });

  it('keeps two seasons, two episodes, and two titles independent', async () => {
    await seasonFix(1);
    await seasonFix(2, { mediaItemId: otherShowId });
    await episodeFix(201);
    await refused(seasonFix(2), PART);
    await t.db.update(fixRequests).set({ status: 'closed_manually' });
    await episodeFix(101);
    await episodeFix(102);
    await seasonFix(2);
  });

  it('holds both back while a Fix of the whole title is open', async () => {
    await t.db.insert(fixRequests).values({ requesterId: ana, mediaItemId: showId, targetScope: 'item', reason: 'other', reasonText: 'x' });
    await refused(episodeFix(101), COVERED);
    await refused(seasonFix(2), PART.replace('for part of', 'that covers'));
  });

  it('lets a subtitle request and a file Fix pass each other, both ways', async () => {
    await seasonFix(1, { reason: 'missing_subtitles' });
    await episodeFix(101);
    await episodeFix(102, { reason: 'missing_subtitles' });
    await t.db.update(fixRequests).set({ status: 'closed_manually' });
    await episodeFix(101, { reason: 'missing_subtitles' });
    await seasonFix(1);
  });

  it('stops holding the episodes a season Fix left out once it has recorded them, and holds all of them until then', async () => {
    const { fixRequestId } = await seasonFix(1);
    await refused(episodeFix(101), COVERED);
    const leftOut = [{ episodeId: 101, label: 'S01E01', state: 'on_its_way' }];
    await recordFixAction({
      db: t.db, fixRequestId, transition: 'actioned', pathTaken: 'blocklist_search',
      actions: [{ step: 'left_out', at: new Date().toISOString(), ok: true, episodes: leftOut }],
    });
    await refused(episodeFix(102), COVERED);
    await episodeFix(101);
  });

  it('lets a season Fix that leaves an episode out start beside that episode’s own Fix', async () => {
    await episodeFix(101);
    await refused(seasonFix(1, { leftOutEpisodeIds: [102] }), PART);
    await seasonFix(1, { leftOutEpisodeIds: [101] });
  });

  it("refuses when it was not told the episode's season, and never guesses", async () => {
    await seasonFix(2);
    await refused(episodeFix(101, { episodeSeasons: undefined }), COVERED);
    await refused(episodeFix(999), COVERED);
    await episodeFix(101);
    await refused(seasonFix(1, { episodeSeasons: undefined }), PART);
    // Nothing of another kind is open on this title, so there is nothing to compare.
    await episodeFix(101, { mediaItemId: otherShowId, episodeSeasons: undefined });
  });

  it('two people at once: the second waits for the first to finish, then is refused', async () => {
    let second: Promise<unknown> = Promise.resolve();
    const settled: string[] = [];
    await t.db.transaction(async (tx) => {
      await seasonFix(1, { db: tx });
      second = episodeFix(101, { requesterId: ben }).then(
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
    await second;
    expect(settled).toEqual(['refused']);
  });

  it('two people on the same two titles, in opposite order: every call ends, with one open Fix per title', async () => {
    for (let round = 0; round < 5; round += 1) {
      await t.db.update(fixRequests).set({ status: 'closed_manually' });
      const results = await Promise.allSettled([
        seasonFix(1),
        episodeFix(101, { requesterId: ben, mediaItemId: otherShowId }),
        seasonFix(1, { mediaItemId: otherShowId }),
        episodeFix(101, { requesterId: ben }),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
      for (const r of results) if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(FixAlreadyOpenError);
      const open = await t.db.select({ id: fixRequests.mediaItemId }).from(fixRequests).where(eq(fixRequests.status, 'pending'));
      expect(open.map((o) => o.id).sort()).toEqual([showId, otherShowId].sort());
    }
  });
});
