// ADR-130 / DESIGN-055 D-16 step 3 (OpenProject #1615) — the one-press Fix over tRPC: who may see, press, stop and report,
// the audited switch, what "Close" means on an open run, and that all of it is absent while the switch is off. The rules of
// the run itself are proven in packages/domain/__tests__/one-press-fix.test.ts.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { desc, eq, sql } from 'drizzle-orm';
import * as schema from '@hnet/db/schema';
import {
  buildArrClientBundle,
  claimEpisodeFixRun,
  createFixRequest,
  finishEpisodeFixRun,
  setEpisodeFixEngine,
  ingestLedgerEvents,
  setOnePressFix,
  setRoleLibraries,
  syncPlexMatches,
  upsertPlexLibraries,
} from '@hnet/domain';
import { StubSonarr } from '../../domain/__tests__/stub-sonarr';
import { bootMigratedDb, caller, createUser, makeCtx, seedMediaItem, sessionUser, type TestDb } from './helpers';

const E = 103;
let t: TestDb;
let s: StubSonarr;
let show: string;
let movie: string;
let secret: string;
let viewer: typeof schema.users.$inferSelect;
let other: typeof schema.users.$inferSelect;
let admin: typeof schema.users.$inferSelect;
const env = { ...process.env };

beforeAll(async () => {
  t = await bootMigratedDb();
  show = (await seedMediaItem(t.db, 'sonarr', { title: 'Some Show', arrItemId: 77, tvdbId: 1 })).id;
  movie = (await seedMediaItem(t.db, 'radarr', { title: 'Some Movie' })).id;
  secret = (await seedMediaItem(t.db, 'sonarr', { title: 'Hidden Show', arrItemId: 78, tvdbId: 2 })).id;
  viewer = await createUser(t.db);
  other = await createUser(t.db);
  admin = await createUser(t.db, { admin: true });
  // Their role has the two libraries of the first show and the movie, and not the one of the hidden show.
  await upsertPlexLibraries({
    db: t.db,
    slug: 'haynesops',
    libraries: [
      { sectionKey: 'shows', name: 'Shows', mediaType: 'show' },
      { sectionKey: 'hidden', name: 'Hidden', mediaType: 'show' },
      { sectionKey: 'movies', name: 'Movies', mediaType: 'movie' },
    ],
  });
  const libraries = await t.db.select().from(schema.plexLibraries);
  const library = (key: string) => libraries.find((l) => l.sectionKey === key)!.id;
  await syncPlexMatches({
    db: t.db,
    scopedLibraryIds: libraries.map((l) => l.id),
    matches: [
      { mediaItemId: show, plexLibraryId: library('shows'), ratingKey: '1', matchedVia: 'tvdb' },
      { mediaItemId: secret, plexLibraryId: library('hidden'), ratingKey: '2', matchedVia: 'tvdb' },
      { mediaItemId: movie, plexLibraryId: library('movies'), ratingKey: '3', matchedVia: 'tmdb' },
    ],
  });
  await setRoleLibraries({ db: t.db, roleId: viewer.roleId, libraryIds: [library('shows'), library('movies')], actorId: null });
}, 240_000);
afterAll(async () => {
  process.env = env;
  await t?.stop();
});
beforeEach(async () => {
  // Every test starts without a run. Rows inside a test come from the domain's writers.
  await t.db.execute(sql`TRUNCATE episode_fix_attempts, episode_fix_runs, ledger_events, fix_requests, notification_outbox, tickets, app_settings CASCADE`);
  await setEpisodeFixEngine({ db: t.db, on: true, actorId: null });
  await setOnePressFix({ db: t.db, on: true, actorId: null });
  const file = (what: string, size: number) => ({ what, size, runTime: '21:00' });
  s = new StubSonarr({ 1: [
    { n: 1, title: 'One', content: file('ONE', 1_100_000) },
    { n: 3, title: 'Three', content: file('OLD', 1_300_000) },
    { n: 5, title: 'Five' },
    { n: 6, title: 'Six' },
  ] });
  process.env.SABNZBD_URL = `http://${s.client.address.host}:${s.client.address.port}`;
  delete process.env.SEERR_API_KEY;
  delete process.env.SABNZBD_FAST_API_KEY;
  delete process.env.SABNZBD_FAST_URL;
});

const as = (user: typeof schema.users.$inferSelect) => client(user).fix;
const ledgerAs = (user: typeof schema.users.$inferSelect) => client(user).ledger;
const client = (user: typeof schema.users.$inferSelect) => {
  const opts = { apiKey: 'test', retryDelayMs: 0, getRetries: 0, fetchImpl: s.fetch } as const;
  const arr = buildArrClientBundle({
    sonarr: { ...opts, baseUrl: 'http://sonarr' },
    radarr: { ...opts, baseUrl: 'http://radarr' },
    lidarr: { ...opts, baseUrl: 'http://lidarr' },
    bazarr: { ...opts, baseUrl: 'http://bazarr' },
  });
  return caller(makeCtx(t.db, sessionUser(user), arr));
};
const press = (user = viewer) => as(user).onePressStart({ mediaItemId: show, episodeId: E });
const runs = () => t.db.select().from(schema.episodeFixRuns);

describe('fix.onePress*', () => {
  it('one press starts it, a second person joins it, and both read the same', async () => {
    const mine = await press();
    expect(mine).toMatchObject({ outcome: 'started' });
    expect(await press(other)).toEqual({ outcome: 'joined', runId: mine.runId });
    const theirs = await as(other).onePressStatus({ mediaItemId: show });
    expect(theirs).toMatchObject({ on: true, blocked: null, runs: [{ runId: mine.runId, open: true, canStop: false, chip: 'Checking' }] });
    // Nothing in the answer says who pressed.
    expect(JSON.stringify(theirs)).not.toContain(viewer.displayName);
    expect((await as(viewer).onePressStatus({ mediaItemId: show })).runs[0]!.canStop).toBe(true);
  });

  it('stops for the person who pressed and for an admin, and for nobody else', async () => {
    const { runId } = await press();
    await expect(as(other).onePressStop({ runId: runId! })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await runs())[0]!.stopRequestedAt).toBeNull();
    await as(admin).onePressStop({ runId: runId! });
    expect((await runs())[0]!.stopRequestedAt).not.toBeNull();
  });

  it('closing its request asks it to stop, and leaves the request to the run', async () => {
    const { runId } = await press();
    expect(await claimEpisodeFixRun({ db: t.db, owner: 'test' })).toBe(runId);
    const [fix] = await t.db.select().from(schema.fixRequests);
    expect(await as(viewer).close({ fixRequestId: fix!.id })).toEqual({ status: 'actioned' });
    expect((await runs())[0]!.stopRequestedAt).not.toBeNull();
    expect((await t.db.select().from(schema.fixRequests))[0]!.status).toBe('actioned');
    await expect(as(other).close({ fixRequestId: fix!.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('closing one that no worker has begun ends both at once', async () => {
    await press();
    const [fix] = await t.db.select().from(schema.fixRequests);
    expect(await as(viewer).close({ fixRequestId: fix!.id })).toEqual({ status: 'closed_manually' });
    expect(await runs()).toMatchObject([{ state: 'stopped', finishedAt: expect.any(Date), ticketId: null }]);
    expect(await press()).toMatchObject({ outcome: 'started' });
  });

  it('closing it is the same Stop after the switch went off, for its person and for an admin', async () => {
    for (const who of [viewer, admin]) {
      const { runId } = await press();
      expect(await claimEpisodeFixRun({ db: t.db, owner: 'test' })).toBe(runId);
      await setOnePressFix({ db: t.db, on: false, actorId: null });
      const [fix] = await t.db.select().from(schema.fixRequests).orderBy(desc(schema.fixRequests.createdAt)).limit(1);
      expect(await as(who).close({ fixRequestId: fix!.id })).toEqual({ status: 'actioned' });
      expect((await runs()).find((r) => r.id === runId)!.stopRequestedAt).not.toBeNull();
      await finishEpisodeFixRun({ db: t.db, runId: runId!, owner: 'test', state: 'stopped', reason: 'Stopped by a person.', report: null });
      expect((await t.db.select().from(schema.fixRequests).where(eq(schema.fixRequests.id, fix!.id)))[0]!.status).toBe('closed_manually');
      await setOnePressFix({ db: t.db, on: true, actorId: null });
    }
  });

  it('is in My Fixes and on the title in the words of its dialog, and every other Fix is as it was', async () => {
    await createFixRequest({ db: t.db, mediaItemId: movie, requesterId: viewer.id, reason: 'wont_play_corrupt' });
    const { runId } = await press();
    expect((await as(viewer).myFixes()).map((f) => [f.status, f.runLabel])).toEqual([['actioned', 'Working on it'], ['pending', null]]);
    expect(await claimEpisodeFixRun({ db: t.db, owner: 'test' })).toBe(runId);
    await finishEpisodeFixRun({ db: t.db, runId: runId!, owner: 'test', state: 'not_fixed', reason: 'No copy could be used.', report: null });
    expect((await as(viewer).myFixes()).map((f) => f.runLabel)).toEqual(['Not fixed', null]);
    expect((await ledgerAs(viewer).detail({ id: show })).fixes.map((f) => f.runLabel)).toEqual(['Not fixed']);
  });

  it('a title the person cannot see is not there for them', async () => {
    const gone = { code: 'NOT_FOUND' };
    await expect(as(viewer).onePressStatus({ mediaItemId: secret })).rejects.toMatchObject(gone);
    await expect(as(viewer).onePressStart({ mediaItemId: secret, episodeId: E })).rejects.toMatchObject(gone);
    await expect(as(viewer).reportProblem({ mediaItemId: secret, episodeId: E, text: 'x' })).rejects.toMatchObject(gone);
    expect(await runs()).toEqual([]);
  });

  it('is for shows: a movie keeps the Fix it has', async () => {
    expect((await as(viewer).onePressStatus({ mediaItemId: movie })).on).toBe(false);
  });

  it('files a problem for a person without the Helpdesk\'s "post" grant', async () => {
    const r = await as(viewer).reportProblem({ mediaItemId: show, episodeId: E, text: '  The end is cut off.  ' });
    expect(r.added).toBe(false);
    expect(await t.db.select().from(schema.tickets)).toMatchObject([{ id: r.ticketId, authorUserId: viewer.id, body: 'The end is cut off.', targetChildId: E }]);
    await expect(as(viewer).reportProblem({ mediaItemId: show, episodeId: E, text: '   ' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('a show on the second SABnzbd is refused without its key; with the key, and its ticket closed in the Helpdesk, a press starts', async () => {
    s.showTags = [5];
    expect(await press()).toMatchObject({ outcome: 'refused', why: 'cannot' });
    process.env.SABNZBD_FAST_API_KEY = 'test';
    process.env.SABNZBD_FAST_URL = `http://${s.second.address.host}:${s.second.address.port}`;
    expect(await press(other)).toMatchObject({ outcome: 'refused', why: 'cannot' });
    const [ticket] = await t.db.select().from(schema.tickets);
    // The person whose press filed it cannot close it.
    await expect(client(viewer).communication.tickets.transition({ ticketId: ticket!.id, toStatus: 'complete' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await client(admin).communication.tickets.transition({ ticketId: ticket!.id, toStatus: 'complete' });
    expect((await as(viewer).onePressStatus({ mediaItemId: show })).blocked).toBeNull();
    expect(await press()).toMatchObject({ outcome: 'started' });
  });

  it('a member with the Helpdesk reads what happened and nothing technical, wherever they look; an admin reads it on the Fixes page', async () => {
    const technical = {
      reason: 'REASON-WHY: /data/tv/Some Show/S01E03.mkv scored 12.',
      report: { title: 'Not fixed', body: 'REPORT-BODY: Some.Show.S01E03-GRP on SABnzbd, checked on S01E05.', ticket: 'Fix tried another copy of this episode, and it could not be used.', season: 1, episode: 3 },
    };
    const { runId } = await press();
    expect(await claimEpisodeFixRun({ db: t.db, owner: 'test' })).toBe(runId);
    await finishEpisodeFixRun({ db: t.db, runId: runId!, owner: 'test', state: 'not_fixed', ...technical });
    const [ticket] = await t.db.select().from(schema.tickets);
    const api = client(other);
    await expect(api.fix.adminList({})).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(api.fix.onePressNeeds()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const mine = client(viewer);
    const read = JSON.stringify([
      await api.communication.tickets.list({}),
      await api.communication.tickets.detail({ ticketId: ticket!.id }),
      await api.communication.feed({}),
      await api.fix.onePressStatus({ mediaItemId: show }),
      await api.ledger.detail({ id: show }),
      await api.ledger.events({ mediaItemId: show }),
      await mine.communication.tickets.detail({ ticketId: ticket!.id }),
      await mine.fix.myFixes(),
      await mine.fix.onePressStatus({ mediaItemId: show }),
      await mine.ledger.detail({ id: show }),
    ]);
    expect(read).toContain('it could not be used');
    // Both ends are in a member's History without what the run wrote, the id that v0.136.0 left there included.
    await ingestLedgerEvents({ db: t.db, source: 'sonarr', events: [{ mediaItemId: show, eventType: 'fix_failed', source: 'app', occurredAt: new Date(), payload: { fixRequestId: 'f', runId, outcome: 'not_fixed' } }] });
    for (const { events } of [await api.ledger.detail({ id: show }), await api.ledger.events({ mediaItemId: show })])
      expect(events.filter((e) => e.eventType === 'fix_failed').map((e) => e.payload)).toEqual([{}, {}]);
    expect(read).not.toMatch(/REASON-WHY|REPORT-BODY|\/data\/tv|SABnzbd|S01E05/);
    if (runId) expect(JSON.stringify(await api.communication.tickets.detail({ ticketId: ticket!.id }))).not.toContain(runId);
    const seen = JSON.stringify((await as(admin).adminList({})).items);
    expect(seen).toContain('REASON-WHY');
    expect(seen).toContain('REPORT-BODY');
  });

  it("the cause of a refused press is on the Fixes page, and not in its ticket", async () => {
    s.showTags = [5];
    expect(await press()).toMatchObject({ outcome: 'refused', why: 'cannot' });
    const [ticket] = await t.db.select().from(schema.tickets);
    expect(JSON.stringify(await client(other).communication.tickets.detail({ ticketId: ticket!.id }))).not.toMatch(/SABnzbd|\/data|download client/i);
    expect(JSON.stringify((await as(admin).adminList({})).items)).toMatch(/SABnzbd|download client/i);
  });

  it('an admin reads what has to be on together, and the setting that a notice does not name', async () => {
    const needs = () => as(admin).onePressNeeds();
    process.env.SABNZBD_API_KEY = 'test';
    expect(await needs()).toEqual({ engineOn: true, workerSeenAt: null, keys: { sabnzbd: true, sabnzbdFast: false }, settings: [], waiting: [] });
    process.env.SABNZBD_FAST_API_KEY = 'test';
    s.redownloadFailed = true;
    await press();
    await claimEpisodeFixRun({ db: t.db, owner: 'test' });
    expect(await needs()).toMatchObject({ keys: { sabnzbd: true, sabnzbdFast: true }, settings: [{ everywhere: true, why: expect.stringMatching(/Redownload Failed/i) }] });
    const [notice] = await t.db.select().from(schema.tickets);
    expect(notice).toMatchObject({ title: 'Fix cannot work because of a setting', mediaItemId: null });
    expect(`${notice!.title} ${notice!.body}`).not.toMatch(/Redownload|Sonarr/);
    s.redownloadFailed = false;
    await press();
    await claimEpisodeFixRun({ db: t.db, owner: 'test' });
    expect((await needs()).workerSeenAt).not.toBeNull();
    s.down = true;
    expect((await needs()).settings).toBeNull();
    s.down = false;
  });

  it('with the switch off nothing of it is there, and nothing in Sonarr is read', async () => {
    await setOnePressFix({ db: t.db, on: false, actorId: null });
    s.down = true;
    expect(await as(viewer).onePressStatus({ mediaItemId: show })).toEqual({ on: false, blocked: null, forStaff: [], runs: [] });
    expect(await press()).toMatchObject({ outcome: 'refused', why: 'off' });
    await expect(as(viewer).reportProblem({ mediaItemId: show, episodeId: E, text: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await runs()).toEqual([]);
  });

  it('the switch is an admin\'s, saved with the guide\'s settings, and audited', async () => {
    await expect(as(viewer).setGuideSettings({ onePressFix: false })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await t.db.delete(schema.permissionAudit);
    expect(await as(admin).setGuideSettings({ onePressFix: false })).toMatchObject({ onePressFix: false });
    expect(await as(admin).guideSettings()).toMatchObject({ onePressFix: false, episodeFixEngineOn: true });
    expect(await t.db.select().from(schema.permissionAudit)).toMatchObject([{ actorId: admin.id, detail: { key: 'one_press_fix', before: true, after: false } }]);
    // The other settings do not touch it.
    await as(admin).setGuideSettings({ knownIssueServers: [] });
    expect((await as(admin).guideSettings()).onePressFix).toBe(false);
  });
});
