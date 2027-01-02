// DESIGN-055 D-16 step 3 (OpenProject #1615) — one press of Fix as a viewer meets it, on the real engine against the
// stand-in Sonarr (stub-sonarr.ts): the press, two people, every refusal, the words of every state, Stop, the end and its
// ticket, and the Feed.
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { appSettings, episodeFixAttempts, episodeFixRuns, fixRequests, ledgerEvents, notificationOutbox, notifications, permissionAudit, seerrIssues, ticketReplies, tickets } from '@hnet/db';
import {
  advanceEpisodeFixRuns,
  buildArrClientBundle,
  computeFixProgress,
  createFixRequest,
  fixSettings,
  ingestWebhookNotification,
  listEpisodeFixRunsLeftForAPerson,
  listTryLater,
  ONE_PRESS_PHASES,
  onePressFixLabels,
  onePressFixOn,
  openOnePressRunOf,
  pressOnePressFix,
  readEpisodeFixRun,
  readOnePressStatus,
  reportEpisodeProblem,
  setEpisodeFixEngine,
  setOnePressFix,
  startEpisodeFix,
  stopOnePressFix,
  transitionTicket,
  upsertMediaItemsBatch,
  type EpisodeFixEngineDeps,
  type FixDownloadClient,
  type OnePressRun,
  type PressOnePressFixInput,
  type SeerrRequestReader,
} from '../src/index';
import { FIX_LATER_CAUSES, fixEndTicket } from '../src/episode-fix-ticket';
import { bootMigratedDb, createUser, type TestDb } from './helpers';
import { FIX_NOTICE_TITLE } from '../src/episode-fix-ticket';
import { StubSonarr, TWO_CLIENTS, type Content, type Release } from './stub-sonarr';

const E = 103;
const P = 105;
const MIN = 60_000;

let t: TestDb;
let mediaItemId: string;
let viewer: string;
let other: string;
let s: StubSonarr;
/** The download clients this app has a key for. */
let clients: FixDownloadClient[];
let clock: number;
/** Sonarr's own entry of the client that this show's downloads go to: with FIX_TEST_CLIENTS=second, the one with the show's tag. */
const ours = () => s.clients[TWO_CLIENTS === 'second' ? 1 : 0]!;

const content = (what: string, size: number, runTime: string | null, o: Partial<Content> = {}): Content => ({ what, size, runTime, ...o });
const release = (n: number, o: Partial<Release> = {}): Release => ({
  guid: `g${n}`,
  title: `Some.Show.S01E03.The.Third.Story.1080p.WEB-DL-NEW${n}`,
  group: `NEW${n}`,
  content: content(`NEW${n}`, 2_000_000 + n, '25:00'),
  ...o,
});
/** A copy whose picture and sound are another episode's: the check turns it away. */
const wrong = (n: number) => release(n, { content: content('ONE', 1_100_000, '21:01') });
/** No Seerr request waits for anything. */
const seerr: SeerrRequestReader = { getRequests: async () => ({ pageInfo: { pages: 1, pageSize: 100, results: 0, page: 1 }, results: [] }) as never };

function show(spares: number[]) {
  s = new StubSonarr({
    1: [
      { n: 1, title: 'The First Story', content: content('ONE', 1_100_000, '21:01') },
      { n: 2, title: 'The Second Story', content: content('TWO', 1_200_000, '22:02') },
      { n: 3, title: 'The Third Story', content: content('OLD', 1_300_000, '23:03') },
      { n: 4, title: 'The Fourth Story', content: content('FOUR', 1_400_000, '24:04') },
      ...spares.map((n) => ({ n, title: `Story ${n}` })),
    ],
  });
  s.now = () => new Date(clock);
  s.releases = [release(1), release(2), release(3)];
  clients = [s.client];
}

beforeAll(async () => {
  t = await bootMigratedDb();
  await upsertMediaItemsBatch({
    db: t.db,
    arrKind: 'sonarr',
    items: [{ arrItemId: 77, tvdbId: 1, title: 'Some Show', sortTitle: 'some show', monitored: true, qualityProfileId: 1, qualityProfileName: 'Any', rootFolder: '/tv' }],
  });
  mediaItemId = (await t.db.query.mediaItems.findMany())[0]!.id;
  viewer = (await createUser(t.db)).id;
  other = (await createUser(t.db)).id;
}, 240_000);
afterAll(async () => {
  await t?.stop();
});
beforeEach(async () => {
  for (const table of [episodeFixAttempts, episodeFixRuns, ledgerEvents, fixRequests, notificationOutbox, tickets, notifications, appSettings, seerrIssues]) await t.db.delete(table);
  await t.db.delete(permissionAudit).where(eq(permissionAudit.action, 'one_press_fix_obstacle'));
  await setEpisodeFixEngine({ db: t.db, on: true, actorId: null });
  await setOnePressFix({ db: t.db, on: true, actorId: null });
  clock = Date.parse('2026-12-30T12:00:00Z');
  show([5, 6]);
});

const arr = () => {
  const opts = { apiKey: 'test', retryDelayMs: 0, getRetries: 0, fetchImpl: s.fetch } as const;
  return buildArrClientBundle({
    sonarr: { ...opts, baseUrl: 'http://sonarr' },
    radarr: { ...opts, baseUrl: 'http://radarr' },
    lidarr: { ...opts, baseUrl: 'http://lidarr' },
    bazarr: { ...opts, baseUrl: 'http://bazarr' },
  });
};
const deps = (o: Partial<EpisodeFixEngineDeps> = {}): EpisodeFixEngineDeps => ({
  db: t.db,
  arr: arr(),
  downloadClients: clients,
  seerr,
  owner: 'worker',
  lookAgainMs: 2 ** 31 - 1,
  now: () => new Date(clock),
  sleep: async (ms) => {
    clock += ms;
    s.work();
  },
  ...o,
});
const press = (o: Partial<PressOnePressFixInput> = {}) =>
  pressOnePressFix({ db: t.db, arr: arr(), seerr, clientAddresses: clients.map((c) => c.address), mediaItemId, episodeId: E, requesterId: viewer, now: new Date(clock), ...o });
const started = async (o: Partial<PressOnePressFixInput> = {}) => {
  const r = await press(o);
  expect(r.outcome).toBe('started');
  return r.runId!;
};
const status = (userId = viewer, userIsAdmin = false) => readOnePressStatus({ db: t.db, arr: arr(), mediaItemId, userId, userIsAdmin, now: new Date(clock) });
const shown = async (userId = viewer, episodeId = E): Promise<OnePressRun> => {
  const run = (await status(userId)).runs.find((r) => r.episodeIds.includes(episodeId));
  if (!run) throw new Error('no run is shown');
  return run;
};
async function pass(o: Partial<EpisodeFixEngineDeps> = {}) {
  expect((await advanceEpisodeFixRuns(deps(o))).failed).toEqual([]);
  clock += 2 * MIN;
  s.work();
  s.round();
}
const read = (runId: string) => readEpisodeFixRun({ db: t.db, runId });
async function until(runId: string, state: string) {
  for (let i = 0; i < 100; i += 1) {
    if ((await read(runId)).run.state === state) return;
    await pass({ maxSteps: 1 });
    if (state !== 'downloading') s.finish();
  }
  throw new Error(`never reached ${state}, still ${(await read(runId)).run.state}`);
}
async function toEnd(runId: string) {
  for (let i = 0; i < 1_500; i += 1) {
    s.finish();
    await pass();
    const rec = await read(runId);
    if (rec.run.finishedAt) return rec;
  }
  throw new Error('never ended');
}
const allRuns = () => t.db.select().from(episodeFixRuns);
const allTickets = () => t.db.select().from(tickets);
/** What nobody may read in a ticket: the Helpdesk is open to other members. */
const NOT_IN_A_TICKET = /sonarr|sabnzbd|spare|staging|release|queue|indexer|download client|quality profile|\/tv|\.mkv|bytes|Some\.Show|WEB-DL|S01E05|[0-9a-f]{8}-[0-9a-f]{4}/i;
const ticketWords = async () => [...(await allTickets()).flatMap((x) => [x.title, x.body]), ...(await t.db.select().from(ticketReplies)).map((x) => x.body)];
/** What no viewer may read. */
const FORBIDDEN = /sonarr|sabnzbd|spare|staging|release|queue|import|Some\.Show|WEB-DL|S01E05|indexer/i;

describe('the press', () => {
  it('starts one run, records who asked, and asks nothing', async () => {
    const runId = await started();
    expect((await read(runId)).fix).toMatchObject({ requesterId: viewer, status: 'actioned' });
    expect(await shown()).toMatchObject({ runId, open: true, phase: 'finding', text: "Finding out what's wrong.", canStop: true, percent: null });
    // Nothing is sent to Sonarr by a press.
    expect(s.sent).toEqual([]);
  });

  it('a second press, by the same person or another one, is the same run, also while the library is down', async () => {
    const runId = await started();
    s.down = true;
    expect(await press()).toEqual({ outcome: 'joined', runId });
    expect(await press({ requesterId: other })).toEqual({ outcome: 'joined', runId });
    expect(await allRuns()).toHaveLength(1);
    expect(await t.db.select().from(fixRequests)).toHaveLength(1);
  });

  it('two people at the same moment get one run', async () => {
    const both = await Promise.all([press(), press({ requesterId: other }), press()]);
    expect(new Set(both.map((r) => r.runId)).size).toBe(1);
    expect(both.map((r) => r.outcome).sort()).toEqual(['joined', 'joined', 'started']);
    expect(await allRuns()).toHaveLength(1);
  });

  it('shows the run to everyone, and lets only the person who asked and an admin stop it', async () => {
    const runId = await started();
    expect(await shown(other)).toMatchObject({ runId, canStop: false });
    expect((await status(other, true)).runs[0]).toMatchObject({ canStop: true });
    await expect(stopOnePressFix({ db: t.db, runId, userId: other })).rejects.toThrow('not found');
    expect((await read(runId)).run.stopRequestedAt).toBeNull();
  });

  it('covers both episodes of a file that holds two', async () => {
    s = new StubSonarr({ 1: [1, 3, 4, 5, 6].map((n) => ({ n, title: `Story ${n}`, ...(n === 1 ? { content: content('ONE', 1_100_000, '21:01') } : {}) })) });
    s.now = () => new Date(clock);
    s.put([103, 104], content('OLD', 1_300_000, '46:00'));
    const runId = await started();
    expect(await press({ episodeId: 104, requesterId: other })).toEqual({ outcome: 'joined', runId });
    expect((await shown(viewer, 104)).runId).toBe(runId);
  });
});

describe('refused at once, with nothing downloaded', () => {
  const nothing = async () => {
    expect(s.sent).toEqual([]);
    expect(await allRuns()).toEqual([]);
    expect(await allTickets()).toEqual([]);
  };

  it('the switch is off: no run, no matter who asks', async () => {
    await setOnePressFix({ db: t.db, on: false, actorId: null });
    expect(await press()).toMatchObject({ outcome: 'refused', why: 'off' });
    expect(await status()).toEqual({ on: false, blocked: null, forStaff: [], runs: [] });
    await nothing();
  });

  it('the engine is off: said before the press too, and no ticket', async () => {
    await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
    expect(await press()).toMatchObject({ outcome: 'refused', why: 'off', runId: null });
    expect((await status()).blocked).toMatchObject({ why: 'off' });
    await nothing();
  });

  it('the hourly budget is used', async () => {
    const values = Array.from({ length: 25 }, (_, i) => ({ mediaItemId, requesterId: viewer, targetScope: 'episode' as const, targetArrChildId: 900 + i, reason: 'other' as const, reasonText: 'x', status: 'completed' as const }));
    await t.db.insert(fixRequests).values(values);
    expect(await press()).toMatchObject({ outcome: 'refused', why: 'budget' });
    expect((await status()).blocked?.why).toBe('budget');
    expect((await status(other)).blocked).toBeNull();
    // It is the person's, so an admin and somebody else go on.
    expect(await press({ requesterId: other })).toMatchObject({ outcome: 'started' });
  });

  it('another repair is at work on the episode', async () => {
    await createFixRequest({ db: t.db, mediaItemId, requesterId: other, scope: 'episode', targetArrChildId: E, episodeSeasons: new Map([[E, 1]]), reason: 'wrong_content' });
    expect(await press()).toMatchObject({ outcome: 'refused', why: 'busy' });
    await nothing();
  });

  it('the episode has no file', async () => {
    expect(await press({ episodeId: P })).toMatchObject({ outcome: 'refused', why: 'no_file' });
    await nothing();
  });

  it('the library does not answer, or Seerr does not and that is all that stands in the way: try again later', async () => {
    s.down = true;
    expect(await press()).toMatchObject({ outcome: 'refused', why: 'not_answering' });
    s.down = false;
    show([5]);
    const broken: SeerrRequestReader = { getRequests: () => Promise.reject(new Error('down')) };
    expect(await press({ seerr: broken })).toMatchObject({ outcome: 'refused', why: 'not_answering' });
    await nothing();
    expect(await press()).toMatchObject({ outcome: 'started' });
  });

  it('Sonarr avoids one of two clients for a moment: no ticket for that', async () => {
    s.clients.push({ ...ours(), id: 3, name: 'Third', host: 'third.downloads', priority: 2 });
    s.avoidsAClient = true;
    expect(await press()).toMatchObject({ outcome: 'refused', why: 'not_answering' });
    await nothing();
  });

  it('a show with no spare episode: staff have the ticket before the person reads it, and Fix is not offered on the show', async () => {
    show([]);
    const r = await press();
    expect(r).toMatchObject({ outcome: 'refused', why: 'cannot' });
    const run = await shown();
    expect(run).toMatchObject({ runId: r.runId, open: false, phase: 'cannot_fix', canStop: false, text: "We can't fix episodes of this show by ourselves yet. Your current copy is still there. We've told the staff." });
    expect(s.sent).toEqual([]);
    const [ticket] = await allTickets();
    expect(ticket).toMatchObject({ authorUserId: viewer, status: 'open', targetKind: 'episode', targetChildId: E, title: 'Fix needs a person: Some Show S01E03 · The Third Story' });
    expect(ticket!.body).toBe(
      'Someone pressed Fix on this episode, and Fix cannot repair this show by itself. Fix checks a new copy before it replaces the old one, and this show has no room for that. Nothing was downloaded or changed.\n\nSomeone has to look for a better copy, or clear what is in the way. The details are on the Fixes page for admins.\n\nWhile this ticket is open, Fix is not offered on this show. Close it once the cause is gone.',
    );
    // The technical reason and what was read are the run's, for /admin/fixes.
    expect((await read(r.runId!)).run).toMatchObject({ report: expect.stringContaining('no spare episode') as string, outcomeReason: expect.stringContaining('no spare episode') as string });
    expect((await read(r.runId!)).fix.status).toBe('failed');
    // The ticket is all there is to do: no alert asks for a person as well (D-16 decision 15).
    expect(await listEpisodeFixRunsLeftForAPerson(t.db)).toEqual([]);

    // Every other episode of the show would get the same answer.
    expect((await status(other)).blocked).toMatchObject({ why: 'cannot' });
    expect(await press({ episodeId: 101, requesterId: other })).toMatchObject({ outcome: 'refused', why: 'cannot', runId: r.runId });
    expect(await allTickets()).toHaveLength(1);
    expect(await allRuns()).toHaveLength(1);

    // Staff have done something about it: the next press asks again.
    await t.db.update(tickets).set({ status: 'complete' });
    show([5, 6]);
    expect((await status()).blocked).toBeNull();
    expect(await press()).toMatchObject({ outcome: 'started' });
  });

  it('a show whose files are nearly all another show: told at once, for the whole show, and nobody is asked for another copy of one episode', async () => {
    for (const e of s.episodes.filter((x) => x.episodeFileId !== 0)) s.put([e.id], s.records.find((r) => r.id === e.episodeFileId)!.what, `/tv/Some Show/Season 01/Other Show (1999) - S01E0${e.episodeNumber} - Unrelated Words.mkv`);
    const r = await press();
    expect(r).toMatchObject({ outcome: 'refused', why: 'cannot' });
    expect(s.sent).toEqual([]);
    const [ticket] = await allTickets();
    expect(ticket!.body).toBe(
      'Someone pressed Fix on this episode, and Fix cannot repair this show by itself. Nearly all episodes of this show are another show, not only this one. Nothing was downloaded or changed.\n\nAnother copy of one episode would not help. An admin has to put the whole show right. The details are on the Fixes page for admins.\n\nWhile this ticket is open, Fix is not offered on this show. Close it once the cause is gone.',
    );
    expect(ticket!.body).not.toMatch(NOT_IN_A_TICKET);
    expect((await read(r.runId!)).run.report).toContain('Other Show (1999)');
    expect((await status(other)).blocked).toMatchObject({ why: 'cannot' });
    // With the files of this show in place the next press starts.
    await t.db.update(tickets).set({ status: 'complete' });
    show([5, 6]);
    expect(await press()).toMatchObject({ outcome: 'started' });
  });

  it('a refusal outlives its cause only until staff close the ticket in the Helpdesk: then the next press starts', async () => {
    // The show's downloads go to the second client, and this app has the first one's key only.
    s.showTags = [5];
    clients = [s.first];
    const refused = await press();
    expect(refused).toMatchObject({ outcome: 'refused', why: 'cannot' });
    const [ticket] = await allTickets();
    expect((await read(refused.runId!)).run.report).toContain('"SABnzbd-Fast"');
    expect(ticket!.body).toContain("The app cannot follow this show's downloads");
    expect(ticket!.body).not.toMatch(NOT_IN_A_TICKET);
    expect(ticket!.body).toContain('While this ticket is open, Fix is not offered on this show. Close it once the cause is gone.');

    // The key is there. Nobody has looked at the ticket yet, so the show stays as it is.
    clients = [s.first, s.second];
    expect((await status()).blocked).toMatchObject({ why: 'cannot' });
    expect(await press({ requesterId: other })).toMatchObject({ outcome: 'refused', why: 'cannot', runId: refused.runId });

    await transitionTicket({ db: t.db, ticketId: ticket!.id, actorId: other, toStatus: 'complete', now: new Date(clock) });
    expect((await status()).blocked).toBeNull();
    clock += MIN;
    const runId = await started();
    await until(runId, 'downloading');
    expect(s.jobs.map((j) => j.client)).toEqual([2]);
    expect((await toEnd(runId)).run.state).toBe('completed');
    expect(s.holds(E)).toBe('NEW1');
    expect(await allTickets()).toHaveLength(1);
  });

  it('closed while the cause is still there: the next press asks again, and makes one new ticket', async () => {
    s.showTags = [5];
    clients = [s.first];
    await press();
    await transitionTicket({ db: t.db, ticketId: (await allTickets())[0]!.id, actorId: other, toStatus: 'rejected', now: new Date(clock) });
    clock += MIN;
    expect(await press()).toMatchObject({ outcome: 'refused', why: 'cannot' });
    expect((await allTickets()).map((x) => x.status).sort()).toEqual(['open', 'rejected']);
    expect((await status()).blocked).toMatchObject({ why: 'cannot' });
    expect(s.sent).toEqual([]);
  });

  it('two people at once on such a show are one ticket', async () => {
    show([]);
    const both = await Promise.all([press(), press({ requesterId: other })]);
    expect(both.every((r) => r.outcome === 'refused' && r.why === 'cannot')).toBe(true);
    expect(new Set(both.map((r) => r.runId)).size).toBe(1);
    expect(await allTickets()).toHaveLength(1);
    expect(await t.db.select().from(ticketReplies)).toEqual([]);
  });

  it('a show whose downloads this app cannot look into', async () => {
    ours().implementation = 'NZBGet';
    expect(await press()).toMatchObject({ outcome: 'refused', why: 'cannot' });
  });
});

describe('a spare episode that is there, and not just now', () => {
  for (const state of ['diagnosing', 'downloading', 'checking', 'exchanging', 'cleaning']) {
    it(`another Fix of the show has the only one, ${state}: the second Fix starts, waits its turn, and is done after it`, async () => {
      show([5]);
      s.releases = [release(1), release(2), { ...release(3), guid: 'g101', title: 'Some.Show.S01E01.The.First.Story.1080p.WEB-DL-NEW', content: content('NEWONE', 2_500_000, '24:30') }];
      const first = await started();
      await until(first, state);
      clock += 1_000;
      const second = await started({ episodeId: 101, requesterId: other });
      expect(await shown(other, 101)).toMatchObject({ runId: second, phase: 'their_turn' });
      expect((await status()).blocked).toBeNull();
      expect((await toEnd(first)).run.state).toBe('completed');
      const { run } = await toEnd(second);
      expect(run.outcomeReason).not.toContain('spare');
      expect(run.state).toBe('completed');
      expect(s.holds(101)).toBe('NEWONE');
      expect(await allTickets()).toEqual([]);
    });
  }

  it('the last Fix has just ended and its download is still listed for it: the next one waits for that, and not for ever', async () => {
    show([5]);
    const first = await started();
    clock += 1_000;
    const second = await started({ episodeId: 101, requesterId: other });
    await stopOnePressFix({ db: t.db, runId: first, userId: viewer, now: new Date(clock) });
    s.grab('Some.Show.S01E05.1080p.WEB-DL-LEFT', content('LEFT', 5_000_000, '25:00'), [P], 'left');
    await pass({ maxSteps: 3 });
    expect((await read(second)).run).toMatchObject({ state: 'diagnosing', finishedAt: null, ending: null });
    clock += 31 * MIN;
    await pass({ maxSteps: 3 });
    expect((await read(second)).run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringContaining('no spare episode') as string });
  });

  it('someone else downloads the only one, or it airs about now: try again later, nothing saved and no ticket', async () => {
    const later = async () => {
      const r = await press();
      expect(r).toEqual({ outcome: 'refused', why: 'later', runId: null, text: "We can't fix this one right now. Your current copy is still there. Try again later." });
      expect(await allRuns()).toEqual([]);
      expect(await t.db.select().from(fixRequests)).toEqual([]);
      expect(await allTickets()).toEqual([]);
      expect((await status()).blocked).toBeNull();
    };
    show([5]);
    s.grab('Some.Show.S01E05.1080p.WEB-DL-X', content('X', 5_000_000, '25:00'), [P], 'x1');
    await later();
    show([5]);
    (s.ep(P) as { airDateUtc?: string }).airDateUtc = new Date(clock + 60 * MIN).toISOString();
    await later();
    // Someone waits for its season in Seerr.
    show([5]);
    const waiting = { getRequests: async () => ({ pageInfo: { pages: 1, pageSize: 100, results: 1, page: 1 }, results: [{ id: 1, type: 'tv', status: 2, media: { tvdbId: 1, mediaType: 'tv', status: 3 }, seasons: [{ seasonNumber: 1 }] }] }) as never };
    const r = await press({ seerr: waiting });
    expect(r).toMatchObject({ outcome: 'refused', why: 'later' });
    // A repair of the only one.
    show([5]);
    await createFixRequest({ db: t.db, mediaItemId, requesterId: other, scope: 'episode', targetArrChildId: P, episodeSeasons: new Map([[P, 1]]), reason: 'other', reasonText: 'x' });
    expect(await press()).toMatchObject({ outcome: 'refused', why: 'later' });
    expect(await allTickets()).toEqual([]);
  });

  it('a file of two episodes that the spare ones do not fit: about that file, and the rest of the show is not touched', async () => {
    s = new StubSonarr({ 1: [1, 3, 4, 5, 7].map((n) => ({ n, title: `Story ${n}`, ...(n === 1 ? { content: content('ONE', 1_100_000, '21:01') } : {}) })) });
    s.now = () => new Date(clock);
    s.releases = [release(1)];
    clients = [s.client];
    s.put([103, 104], content('OLD', 1_300_000, '46:00'));
    const r = await press();
    expect(r).toMatchObject({ outcome: 'refused', why: 'told_staff' });
    expect(await status()).toMatchObject({ blocked: null, forStaff: [103, 104], runs: [{ phase: 'not_fixed', text: "We couldn't fix this one. Your current copy is still there. We've told the staff." }] });
    const [ticket] = await allTickets();
    expect(ticket!.body).toContain('there is no room for that with this episode');
    expect(ticket!.body).toContain('Fix is not offered on this episode');
    // Pressed again it is with staff, and that is one ticket.
    expect(await press({ episodeId: 104 })).toMatchObject({ outcome: 'refused', why: 'for_staff' });
    expect(await allRuns()).toHaveLength(1);
    clock += MIN;
    expect(await press({ episodeId: 101, requesterId: other })).toMatchObject({ outcome: 'started' });
    await transitionTicket({ db: t.db, ticketId: ticket!.id, actorId: other, toStatus: 'complete', now: new Date(clock) });
    expect((await status()).forStaff).toEqual([]);
  });
});

/** An open request in Seerr. Without `seasons` it does not say for which. */
const asks = (o: { id?: number; tvdbId?: number | null; seasons?: number[] }): SeerrRequestReader => ({
  getRequests: async () =>
    ({ pageInfo: { pages: 1, pageSize: 100, results: 1, page: 1 }, results: [{ id: o.id ?? 41, type: 'tv', status: 2, media: { tvdbId: o.tvdbId === undefined ? 1 : o.tvdbId, tmdbId: null, mediaType: 'tv', status: 3 }, seasons: (o.seasons ?? []).map((seasonNumber) => ({ seasonNumber })) }] }) as never,
});
const HOUR = 60 * MIN;
const obstacles = async () => (await t.db.select().from(permissionAudit).where(eq(permissionAudit.action, 'one_press_fix_obstacle')).orderBy(permissionAudit.createdAt)).map((r) => r.detail as { cause: string; first: string; why: string; ticketId: string | null });

describe("staff's ticket", () => {
  it('says what was wrong where that helps to look for a better copy, and only about a file that is there', () => {
    const end = (cause: string, hasFile = true, state: 'not_fixed' | 'completed' = 'not_fixed') => fixEndTicket({ state, settled: false, copies: 1, downloaded: true, hasFile, unchecked: false, oldInDoubt: false, held: false, cause });
    expect(end('dolby_vision_only')).toBe('Fix tried another copy of this episode, and it could not be used. The current copy is still there. Its picture is in Dolby Vision only, so many screens show it in green and purple, or not at all. Someone has to look for a better copy, or clear what was in the way. The details are on the Fixes page for admins.');
    expect(end('much_longer_than_the_others')).toContain('It is far longer than usual for this show. It may hold another show of the same name or several episodes, or be fine and only long. Someone has to look for a better copy');
    for (const text of [end('dolby_vision_only', false), end('dolby_vision_only', true, 'completed'), end('nothing_found')]) expect(text).not.toContain('Dolby');
    expect(end('another_show_of_the_same_name')).toContain('as long as the same episode of another show with the same name. So it is very likely that show. Someone has to look for a better copy');
    const foreign = fixEndTicket({ state: 'not_fixed', settled: false, copies: 0, downloaded: false, hasFile: true, unchecked: false, oldInDoubt: false, held: false, cause: 'nothing_found', otherLanguage: true });
    expect(foreign).toBe('Fix could not repair this episode, and nothing was downloaded. The current copy is still there. At least one other copy was no use, because it does not have the language this episode needs. Someone has to look for a better copy, or clear what was in the way. The details are on the Fixes page for admins.');
    expect(foreign).not.toMatch(NOT_IN_A_TICKET);
    for (const cause of ['dolby_vision_only', 'much_longer_than_the_others', 'another_show_of_the_same_name']) expect(end(cause)).not.toMatch(NOT_IN_A_TICKET);
  });

  it('asks nobody for a better copy first when the file may be right and only long', () => {
    const end = (copies: number, hasFile: boolean) => fixEndTicket({ state: 'not_fixed', settled: false, copies, downloaded: copies > 0, hasFile, unchecked: false, oldInDoubt: false, held: false, cause: 'much_longer_than_the_others', longAfterAll: true });
    const fine = 'The current copy is still there. It is far longer than usual for this show, and so was another copy that Fix tried. So it may be fine and only long. Someone should play it first. If it is the right episode, leave it as it is. Only if it is not, look for a better copy. While this ticket is open, Fix is not offered on this episode. The details are on the Fixes page for admins.';
    expect(end(1, true)).toBe(`Fix tried another copy of this episode, and it could not be used. ${fine}`);
    // A second press knows of the copy that the first one tried.
    expect(end(0, true)).toBe(`Fix could not repair this episode, and nothing was downloaded. ${fine}`);
    expect(end(1, true)).not.toMatch(NOT_IN_A_TICKET);
    expect(end(1, false)).toBe('Fix tried another copy of this episode, and it could not be used. The episode has no copy right now. Someone has to look for a better copy, or clear what was in the way. The details are on the Fixes page for admins.');
  });
});

describe('"Try again later"', () => {
  beforeEach(() => show([5]));

  it('is what Seerr being unclear gives, never a Refused Show, and staff find the request in what is saved', async () => {
    s.seriesType = 'anime';
    for (const [reader, why] of [
      [asks({ seasons: [] }), /does not say which seasons \(Seerr request 41\)/],
      [asks({ tvdbId: null }), /may be for this show .*\(Seerr request 41\)/],
      [asks({ seasons: [2] }), /season 2, which Sonarr does not have/],
      [asks({ seasons: [1] }), /anime show with an open request.*\(Seerr request 41\)/],
      [null, /it was not read/],
    ] as const) {
      await t.db.delete(permissionAudit).where(eq(permissionAudit.action, 'one_press_fix_obstacle'));
      expect(await press({ seerr: reader })).toMatchObject({ outcome: 'refused', why: 'later', runId: null });
      expect(await obstacles()).toMatchObject([{ cause: 'asked_for', why: expect.stringMatching(why) as string, ticketId: null }]);
    }
    // Seerr itself does not answer: that can be over in a moment.
    expect(await press({ seerr: { getRequests: async () => Promise.reject(new Error('down')) } })).toMatchObject({ why: 'not_answering' });
    expect(await obstacles()).toHaveLength(1);
    expect(await allRuns()).toEqual([]);
    expect(await allTickets()).toEqual([]);
    expect(s.sent).toEqual([]);
  });

  it('becomes one plain ticket after 24 hours of the same, on the show, however many press', async () => {
    const seerr = asks({ seasons: [1] });
    await press({ seerr });
    clock += 23 * HOUR;
    await press({ seerr });
    expect(await allTickets()).toEqual([]);
    clock += 1 * HOUR;
    const three = await Promise.all([press({ seerr }), press({ seerr, requesterId: other }), press({ seerr, episodeId: 101 })]);
    expect(three.every((r) => r.outcome === 'refused' && r.why === 'later')).toBe(true);
    const [ticket, ...more] = await allTickets();
    expect(more).toEqual([]);
    expect(ticket).toMatchObject({ mediaItemId, targetKind: null, status: 'open', title: 'Fix has had to wait for more than a day: Some Show' });
    expect(ticket!.body).toContain(FIX_LATER_CAUSES.asked_for);
    expect((await ticketWords()).join(' ')).not.toMatch(NOT_IN_A_TICKET);
    // Fix is still offered, and a person's own ticket on an episode is another one.
    expect(await status()).toMatchObject({ blocked: null, forStaff: [] });
    // An admin reads what is in the way.
    expect(await listTryLater(t.db)).toEqual([{ mediaItemId, title: 'Some Show', why: expect.stringContaining('Seerr request 41') as string, since: '2026-12-30T12:00:00.000Z', ticketId: ticket!.id }]);

    // Once per show and cause: not again after another day, nor once staff have closed it.
    clock += 25 * HOUR;
    await press({ seerr });
    await transitionTicket({ db: t.db, ticketId: ticket!.id, actorId: other, toStatus: 'complete', now: new Date(clock) });
    expect(await listTryLater(t.db)).toEqual([]);
    clock += 25 * HOUR;
    await press({ seerr });
    expect(await allTickets()).toHaveLength(1);
  });

  it('counts each cause by itself', async () => {
    await press({ seerr: asks({ seasons: [1] }) });
    clock += 25 * HOUR;
    s.grab('Some.Show.S01E05.1080p.WEB-DL-X', content('X', 5_000_000, '25:00'), [P], 'x1');
    expect(await press()).toMatchObject({ why: 'later' });
    expect(await allTickets()).toEqual([]);
    clock += 24 * HOUR;
    await press();
    expect((await allTickets()).map((x) => x.body)).toEqual([expect.stringContaining(FIX_LATER_CAUSES.busy)]);
    show([5]);
    (s.ep(P) as { airDateUtc?: string }).airDateUtc = new Date(clock).toISOString();
    await press();
    expect((await obstacles()).map((o) => o.cause)).toEqual(['asked_for', 'busy', 'busy', 'airs']);
  });

  it('starts to count anew once a press got past it, and when nobody met it for a week', async () => {
    const seerr = asks({ seasons: [1] });
    await press({ seerr });
    clock += 2 * HOUR;
    const runId = await started();
    await stopOnePressFix({ db: t.db, runId, userId: viewer, now: new Date(clock) });
    clock += 25 * HOUR;
    await press({ seerr });
    expect(await allTickets()).toEqual([]);
    clock += 8 * 24 * HOUR;
    await press({ seerr });
    expect(await allTickets()).toEqual([]);
    expect(new Set((await obstacles()).map((o) => o.first)).size).toBe(3);
    clock += 24 * HOUR;
    await press({ seerr });
    expect(await allTickets()).toHaveLength(1);
  });

  it('is saved at most twice a day, however often someone presses', async () => {
    const seerr = asks({ seasons: [1] });
    for (let i = 0; i < 12; i += 1) {
      await press({ seerr });
      clock += 1 * HOUR;
    }
    expect(await obstacles()).toHaveLength(1);
    await press({ seerr });
    expect(await obstacles()).toHaveLength(2);
  });
});

describe('the Seerr report that a press answers', () => {
  const report = (o: Partial<typeof seerrIssues.$inferInsert> = {}) =>
    t.db.insert(seerrIssues).values({ seerrIssueId: 9, issueType: 1, status: 'open', mediaType: 'tv', mediaItemId, problemSeason: 1, problemEpisode: 3, targetChildId: E, seerrCreatedAt: new Date(clock), seerrUpdatedAt: new Date(clock), readAt: new Date(clock), ...o } as typeof seerrIssues.$inferInsert);
  const linked = async () => (await t.db.select({ id: fixRequests.seerrIssueId }).from(fixRequests))[0]?.id ?? null;
  for (const [what, o, links] of [
    ['about this episode', {}, true],
    ['about this episode, by its number', { targetChildId: null }, true],
    ['about the whole show', { problemSeason: 0, problemEpisode: 0, targetChildId: null }, true],
    ['about another episode', { problemEpisode: 4, targetChildId: 104 }, false],
    ['about another episode, by its number', { problemEpisode: 4, targetChildId: null }, false],
    ['about the season', { problemEpisode: 0, targetChildId: null }, false],
  ] as const) {
    it(`${what}: ${links ? 'linked' : 'not linked, and the Fix starts'}`, async () => {
      await report(o);
      await started({ seerrIssueId: 9 });
      expect(await linked()).toBe(links ? 9 : null);
    });
  }

  it('a named action answers its own kind only while one-press Fix is on, and every other Fix what it always did', async () => {
    await report({ issueType: 2, problemEpisode: 4, targetChildId: 104 });
    const link = async (o: Partial<Parameters<typeof createFixRequest>[0]>) => {
      await t.db.delete(ledgerEvents);
      await t.db.delete(fixRequests);
      await createFixRequest({ db: t.db, mediaItemId, requesterId: viewer, scope: 'episode', targetArrChildId: E, episodeSeasons: new Map([[E, 1], [104, 1]]), targetLabel: 'S01E03 · The Third Story', reason: 'wrong_language', seerrIssueId: 9, ...o });
      return linked();
    };
    expect(await link({})).toBeNull();
    expect(await link({ targetArrChildId: 104 })).toBe(9);
    expect(await link({ targetArrChildId: 104, reason: 'missing_subtitles' })).toBeNull();
    expect(await link({ reason: 'wrong_content' })).toBe(9);
    await setOnePressFix({ db: t.db, on: false, actorId: null });
    expect(await link({})).toBe(9);
    expect(await link({ reason: 'missing_subtitles' })).toBe(9);
  });
});

describe("a setting of Sonarr's that keeps Fix from working", () => {
  it('is "not available right now" for everybody on every show, with one notice to staff, and ends by itself', async () => {
    s.redownloadFailed = true;
    const off = { outcome: 'refused', why: 'off', runId: null, text: "Fix isn't available right now. Try again later." };
    const answers = await Promise.all([press(), press({ episodeId: 101, requesterId: other }), press({ episodeId: 102 })]);
    expect(answers).toEqual([off, off, off]);
    expect(await press({ requesterId: other })).toEqual(off);
    expect(await allRuns()).toEqual([]);
    expect(await t.db.select().from(fixRequests)).toEqual([]);
    const [notice, ...more] = await allTickets();
    expect(more).toEqual([]);
    expect(notice).toMatchObject({ title: FIX_NOTICE_TITLE, mediaItemId: null, status: 'open' });
    expect((await ticketWords()).join(' ')).not.toMatch(NOT_IN_A_TICKET);
    expect(await obstacles()).toMatchObject([{ cause: 'setting', ticketId: notice!.id, why: expect.stringContaining('Redownload Failed') as string }]);
    // It is known by that record: a member's own ticket with the same title means nothing.
    await t.db.update(tickets).set({ title: 'Renamed' }).where(eq(tickets.id, notice!.id));
    expect((await status(other)).blocked).toMatchObject({ why: 'off' });
    expect(await fixSettings(arr())).toMatchObject([{ why: expect.stringContaining('Redownload Failed') as string, everywhere: true }]);
    expect((await status(other)).blocked).toMatchObject({ why: 'off' });

    // Changed back: Fix is there again, whether anybody closed the notice or not.
    s.redownloadFailed = false;
    expect((await status(other)).blocked).toBeNull();
    expect(await fixSettings(arr())).toEqual([]);
    expect(await press()).toMatchObject({ outcome: 'started' });
    expect(await allTickets()).toHaveLength(1);
  });

  it('media info that is off, and a notice that staff closed too early', async () => {
    s.mediaInfoOn = false;
    expect(await press()).toMatchObject({ why: 'off' });
    await transitionTicket({ db: t.db, ticketId: (await allTickets())[0]!.id, actorId: other, toStatus: 'complete', now: new Date(clock) });
    // Nobody looks at the setting on every page, so Fix is there until the next press says it again.
    expect((await status()).blocked).toBeNull();
    expect(await press()).toMatchObject({ why: 'off' });
    expect((await allTickets()).map((x) => x.status).sort()).toEqual(['complete', 'open']);
  });
});

describe('while it works', () => {
  it('says each step in plain words, gives the percentage, and survives a reload', async () => {
    const runId = await started();
    const heard: string[] = [];
    const listen = async () => {
      const r = await shown(other);
      expect(`${r.chip} ${r.text}`).not.toMatch(FORBIDDEN);
      if (heard.at(-1) !== r.phase) heard.push(r.phase);
      return r;
    };
    await listen();
    await until(runId, 'downloading');
    const job = s.jobs[0]!;
    job.sizeLeft = Math.round(job.file.content.size * 0.565);
    // The spare episode is named by its id only, for Force Search on its row.
    expect((await shown()).alsoHeld).toEqual([expect.toBeOneOf([P, 106])]);
    expect(await listen()).toMatchObject({ phase: 'downloading', text: 'Downloading a new copy.', percent: 43, canStop: false });
    // Another tab, or the same one after a reload, has nothing but the server's answer.
    expect(await shown()).toMatchObject({ runId, phase: 'downloading', percent: 43, canStop: true });
    for (let i = 0; i < 60 && !(await read(runId)).run.finishedAt; i += 1) {
      s.finish();
      await pass({ maxSteps: 1 });
      await listen();
    }
    expect(heard).toEqual(['finding', 'downloading', 'checking', 'swapping', 'completed']);
    expect(await shown()).toMatchObject({ open: false, text: 'Replaced. Play it to make sure.', again: "If it still isn't right, press Fix again and we'll try a different copy." });
    // Where Fix is not offered, nobody is told to press it.
    await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
    expect(await shown()).toMatchObject({ open: false, text: 'Replaced. Play it to make sure.', again: null });
    await setEpisodeFixEngine({ db: t.db, on: true, actorId: null });
  });

  it('gives no percentage it does not know, and says so only after ten minutes when the library is silent', async () => {
    const runId = await started();
    await until(runId, 'downloading');
    s.down = true;
    expect(await shown()).toMatchObject({ phase: 'downloading', percent: null });
    clock += 11 * MIN;
    const silent = await shown();
    expect(silent).toMatchObject({ phase: 'not_answering', percent: null, text: "The library isn't answering right now. Your current copy is still there. We'll finish this when it's back." });
    s.down = false;
    expect((await shown()).phase).toBe('downloading');
  });

  it('no longer says that the current copy is there once the exchange was sent', async () => {
    const runId = await started();
    await until(runId, 'exchanging');
    expect(await shown()).toMatchObject({ phase: 'swapping', canStop: true });
    await pass({ maxSteps: 1 });
    expect((await read(runId)).current!.calls.some((c) => c.kind === 'exchange')).toBe(true);
    s.down = true;
    clock += 11 * MIN;
    const r = await shown();
    expect(r).toMatchObject({ phase: 'not_answering', canStop: false });
    expect(r.text).not.toContain('current copy');
  });

  it('says that another episode of the show is being fixed first', async () => {
    const first = await started({ episodeId: 101 });
    clock += 1_000;
    await started({ requesterId: other });
    expect(await shown()).toMatchObject({ phase: 'their_turn', text: 'Another episode of this show is being fixed first. Your current copy is still there. This one comes after it.' });
    await stopOnePressFix({ db: t.db, runId: first, userId: viewer });
    expect((await read(first)).run.state).toBe('stopped');
    expect((await shown()).phase).not.toBe('their_turn');
  });

  it('says that a copy is on its way by itself, once it has waited for it', async () => {
    const runId = await started();
    s.grab('Some.Show.S01E03.1080p.WEB-DL-OTHER', content('NEW9', 2_000_009, '25:00'), [E], 'theirs');
    expect((await shown()).phase).toBe('finding');
    clock += 3 * MIN;
    expect(await shown()).toMatchObject({ runId, phase: 'on_its_way', text: 'A new copy is already on its way. Your current copy is still there. We wait for that one first.' });
  });

  it('says so too while the engine looks at that copy every two minutes', async () => {
    const runId = await started();
    s.grab('Some.Show.S01E03.1080p.WEB-DL-OTHER', content('NEW9', 2_000_009, '25:00'), [E], 'theirs');
    for (let i = 0; i < 20; i += 1) await pass();
    expect((await read(runId)).run).toMatchObject({ state: 'diagnosing', finishedAt: null });
    expect((await shown()).phase).toBe('on_its_way');
  });

  it('says that it takes longer while it waits for another copy before the delete, however often it looks', async () => {
    const runId = await started();
    await until(runId, 'cleaning');
    s.grab('Some.Show.S01E03.1080p.WEB-DL-OTHER', content('NEW9', 2_000_009, '25:00'), [E], 'theirs');
    await pass();
    expect((await shown()).phase).toBe('swapping');
    for (let i = 0; i < 20; i += 1) await pass();
    expect((await read(runId)).run).toMatchObject({ state: 'cleaning', finishedAt: null });
    expect(await shown()).toMatchObject({ phase: 'slow', text: "This takes longer than usual. We're still on it." });
  });

  it('says that it is on hold while the engine is off', async () => {
    const runId = await started();
    await until(runId, 'downloading');
    await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
    expect(await shown()).toMatchObject({ phase: 'paused', canStop: true, still: true });
    const { fix } = await read(runId);
    expect(await computeFixProgress({ db: t.db, arr: arr(), fixRequestId: fix.id, requesterId: viewer, requesterIsAdmin: false, asOf: new Date(clock) })).toMatchObject({ label: 'On hold', still: true });
  });

  it('is the same story in My Fixes', async () => {
    const runId = await started();
    await until(runId, 'downloading');
    const { fix } = await read(runId);
    const progress = () => computeFixProgress({ db: t.db, arr: arr(), fixRequestId: fix.id, requesterId: viewer, requesterIsAdmin: false, asOf: new Date(clock) });
    expect(await progress()).toMatchObject({ phase: 'downloading', label: 'Downloading', message: 'Downloading a new copy.', retryAllowed: false });
    await toEnd(runId);
    expect(await progress()).toMatchObject({ phase: 'completed', label: 'Replaced', message: "Replaced. Play it to make sure. If it still isn't right, press Fix again and we'll try a different copy." });
    await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
    expect(await progress()).toMatchObject({ message: 'Replaced. Play it to make sure.' });
  });
});

describe('Stop', () => {
  for (const state of ['diagnosing', 'choosing', 'downloading', 'staging', 'checking', 'exchanging']) {
    it(`works from ${state}, and the old file is what is left`, async () => {
      const runId = await started();
      await until(runId, state);
      expect((await shown()).canStop).toBe(true);
      await stopOnePressFix({ db: t.db, runId, userId: viewer, now: new Date(clock) });
      if (state === 'diagnosing' || state === 'choosing') {
        // Nothing had begun, so it is over at once.
        expect((await read(runId)).run.finishedAt).not.toBeNull();
        expect(s.sent).toEqual([]);
      } else {
        expect(await shown()).toMatchObject({ phase: 'stopping', canStop: false });
        // Pressed twice, it is still one Stop.
        await stopOnePressFix({ db: t.db, runId, userId: viewer, now: new Date(clock) });
        await toEnd(runId);
      }
      expect((await read(runId)).run).toMatchObject({ state: 'stopped', ticketId: null });
      expect(s.holds(E)).toBe('OLD');
      expect(s.holds(P)).toBeNull();
      expect(await shown()).toMatchObject({ phase: 'stopped', text: 'Stopped. Nothing was changed.' });
      expect(await allTickets()).toEqual([]);
      expect((await status()).blocked).toBeNull();
    });
  }

  it('is gone and refused once the exchange was sent, and after the end', async () => {
    const runId = await started();
    await until(runId, 'exchanging');
    await pass({ maxSteps: 1 });
    expect((await shown()).canStop).toBe(false);
    await expect(stopOnePressFix({ db: t.db, runId, userId: viewer })).rejects.toThrow('cannot be stopped any more');
    expect((await read(runId)).run.stopRequestedAt).toBeNull();
    expect((await toEnd(runId)).run.state).toBe('completed');
    await expect(stopOnePressFix({ db: t.db, runId, userId: viewer })).rejects.toThrow('already ended');
  });

  it('is what closing its request means, also after the switch went off, until the run has ended', async () => {
    const runId = await started();
    const { fix } = await read(runId);
    expect(await openOnePressRunOf({ db: t.db, fixRequestId: fix.id })).toBe(runId);
    await setOnePressFix({ db: t.db, on: false, actorId: null });
    expect(await openOnePressRunOf({ db: t.db, fixRequestId: fix.id })).toBe(runId);
    await stopOnePressFix({ db: t.db, runId, userId: viewer, now: new Date(clock) });
    expect((await read(runId)).run.state).toBe('stopped');
    expect(await openOnePressRunOf({ db: t.db, fixRequestId: fix.id })).toBeNull();
  });
});

describe('a run that waits behind another one of its show', () => {
  /** The first one has exchanged its files, so with the engine off it stands still for as long as nobody turns it on. */
  const two = async () => {
    const first = await started();
    clock += 1_000;
    const second = await started({ episodeId: 101, requesterId: other });
    await until(first, 'cleaning');
    return { first, second };
  };

  for (const on of [true, false]) {
    it(`is over with its Stop, with the engine ${on ? 'on' : 'off'}`, async () => {
      const { first, second } = await two();
      await setEpisodeFixEngine({ db: t.db, on, actorId: null });
      await stopOnePressFix({ db: t.db, runId: second, userId: other, now: new Date(clock) });
      const { run, fix } = await read(second);
      expect(run).toMatchObject({ state: 'stopped', finishedAt: new Date(clock), ticketId: null });
      expect(fix.status).toBe('closed_manually');
      expect(await shown(other, 101)).toMatchObject({ phase: 'stopped', open: false });
      expect((await read(first)).run.finishedAt).toBeNull();
    });

    it(`ends after its 24 hours, with the engine ${on ? 'on' : 'off'}, and says what is known of the file`, async () => {
      const { first, second } = await two();
      // The first one cannot go on: Sonarr has an import that never ends, or nobody turns the engine on.
      if (on) await t.db.update(episodeFixRuns).set({ leaseOwner: 'elsewhere', leaseUntil: new Date(Date.now() + 48 * 60 * MIN) }).where(eq(episodeFixRuns.id, first));
      else await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
      clock += 23 * 60 * MIN;
      await advanceEpisodeFixRuns(deps());
      expect((await read(second)).run.finishedAt).toBeNull();
      clock += 2 * 60 * MIN;
      await advanceEpisodeFixRuns(deps());
      expect((await read(second)).run).toMatchObject({ state: 'not_fixed', ending: { hasFile: true }, outcomeReason: expect.stringContaining('never began') as string });
      expect((await read(first)).run.finishedAt).toBeNull();
      expect(await shown(other, 101)).toMatchObject({ phase: 'not_fixed', text: "We couldn't fix this one. Your current copy is still there. We've told the staff." });
      expect((await allTickets()).filter((x) => x.targetChildId === 101)).toMatchObject([{ body: expect.stringContaining('This Fix never began') as string }]);
      expect((await ticketWords()).join(' ')).not.toMatch(NOT_IN_A_TICKET);
    });
  }

  it('says that it stops, and not whose turn it is, when a worker has it', async () => {
    const first = await started();
    clock += 1_000;
    const second = await started({ episodeId: 101, requesterId: other });
    await t.db.update(episodeFixRuns).set({ leaseOwner: 'worker', leaseUntil: new Date(Date.now() + 5 * MIN) }).where(eq(episodeFixRuns.id, second));
    await stopOnePressFix({ db: t.db, runId: second, userId: other, now: new Date(clock) });
    expect(await shown(other, 101)).toMatchObject({ phase: 'stopping', canStop: false });
    // The worker is gone: the next start of the job ends it, whatever the first one does.
    await t.db.update(episodeFixRuns).set({ leaseOwner: null, leaseUntil: null }).where(eq(episodeFixRuns.id, second));
    await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
    expect((await read(second)).run.state).toBe('stopped');
    expect((await read(first)).run.finishedAt).toBeNull();
  });
});

describe('nobody works on it', () => {
  it('says so after half an hour without any worker, and not while one is at work on another show', async () => {
    const runId = await started();
    clock += 29 * MIN;
    expect((await shown()).phase).toBe('slow');
    clock += MIN;
    expect(await shown()).toMatchObject({ runId, phase: 'no_worker', canStop: true, text: 'This is not moving right now. Your current copy is still there. It goes on by itself once repairs run again.' });
    // A worker that has held any run just now is alive, however long this one waits for its first pass.
    await t.db.update(episodeFixRuns).set({ seenAt: new Date(clock - 4 * MIN) });
    expect((await shown()).phase).toBe('slow');
    await pass({ maxSteps: 1 });
    clock += 27 * MIN;
    expect((await shown()).phase).not.toBe('no_worker');
    clock += 3 * MIN;
    expect((await shown()).phase).toBe('no_worker');
  });

  it('says nothing about the copy once the exchange was sent, and a Stop that nobody carries out is not "Stopping" for ever', async () => {
    const runId = await started();
    await until(runId, 'exchanging');
    await stopOnePressFix({ db: t.db, runId, userId: viewer, now: new Date(clock) });
    expect((await shown()).phase).toBe('stopping');
    clock += 40 * MIN;
    expect((await shown()).phase).toBe('no_worker');
    show([5, 6]);
    for (const table of [episodeFixAttempts, episodeFixRuns, ledgerEvents, fixRequests]) await t.db.delete(table);
    const next = await started();
    await until(next, 'exchanging');
    await pass({ maxSteps: 1 });
    clock += 40 * MIN;
    expect(await shown()).toMatchObject({ phase: 'no_worker', text: 'This is not moving right now. It goes on by itself once repairs run again.' });
  });

  it('is on hold, and nothing else, while the engine is off', async () => {
    const runId = await started();
    await until(runId, 'downloading');
    await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
    clock += 5 * 60 * MIN;
    expect((await shown()).phase).toBe('paused');
  });
});

describe('the end', () => {
  it('a file that went away meanwhile: no newer copy is claimed, and none that is still there', async () => {
    const runId = await started();
    await until(runId, 'downloading');
    s.disk.delete(s.onDisk('OLD')[0]!);
    s.ep(E).episodeFileId = 0;
    const { run } = await toEnd(runId);
    expect(run).toMatchObject({ state: 'superseded', ending: { hasFile: false } });
    const r = await shown();
    expect(r).toMatchObject({ phase: 'changed', chip: 'File changed', look: 'nothing_found' });
    expect(r.text).toMatch(/^The file changed while we were working\.( We've told the staff\.)?$/);
    expect((await ticketWords()).join(' ')).not.toMatch(NOT_IN_A_TICKET);
  });

  it('a newer file: that one is named, and a run that an older image ended claims neither', async () => {
    const runId = await started();
    s.put([E], content('THEIRS', 3_000_000, '25:00'));
    expect((await toEnd(runId)).run).toMatchObject({ state: 'superseded', ending: { hasFile: true } });
    expect(await shown()).toMatchObject({ phase: 'superseded', text: 'A newer copy arrived while we were working. Play it to make sure.' });
    const ending = (await read(runId)).run.ending!;
    await t.db.update(episodeFixRuns).set({ ending: { state: ending.state, reason: ending.reason, tellStaff: ending.tellStaff, at: ending.at } });
    expect((await shown()).phase).toBe('changed');
    await t.db.update(episodeFixRuns).set({ state: 'not_fixed' });
    expect((await shown()).text).toBe("We couldn't fix this one.");
  });

  it('the ticket of three wrong copies has plain words, and the names are in the report', async () => {
    s.releases = [wrong(1), wrong(2), wrong(3)];
    const { run } = await toEnd(await started());
    const [ticket] = await allTickets();
    expect(ticket).toMatchObject({ title: 'Fix needs a person: Some Show S01E03 · The Third Story' });
    expect(ticket!.body).toBe('Fix tried 3 other copies of this episode, and none of them could be used. The current copy is still there. Someone has to look for a better copy, or clear what was in the way. The details are on the Fixes page for admins.');
    expect(run.report).toContain('Some.Show.S01E03');
    expect(run.report).toContain(run.id);
  });

  it('the ticket of a run that is past its end has plain words too', async () => {
    const runId = await started();
    await until(runId, 'cleaning');
    await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
    clock += 27 * 60 * MIN;
    await pass();
    expect((await read(runId)).run).toMatchObject({ finishedAt: null, report: expect.stringContaining('/tv') as string });
    const words = (await ticketWords()).join(' ');
    expect(words).toContain('Please change nothing about this episode until then.');
    expect(words).not.toMatch(NOT_IN_A_TICKET);
  });

  it('not fixed: the old copy is there, one ticket, and a second failure adds to it', async () => {
    s.releases = [];
    const { run } = await toEnd(await started());
    expect(run).toMatchObject({ state: 'not_fixed', ticketId: expect.any(String) as string });
    expect(await shown(other)).toMatchObject({ phase: 'not_fixed', text: "We couldn't fix this one. Your current copy is still there. We've told the staff." });
    expect((await status()).forStaff).toEqual([]);
    const again = await toEnd(await started({ requesterId: other }));
    expect(again.run.ticketId).toBe(run.ticketId);
    expect(await allTickets()).toHaveLength(1);
    expect(await t.db.select().from(ticketReplies)).toHaveLength(1);
  });

  it('does not say that staff know when no ticket was filed: a run that staff started', async () => {
    s.releases = [];
    const { runId } = await startEpisodeFix({ db: t.db, arr: arr(), mediaItemId, episodeId: E, requesterId: null, clientAddresses: clients.map((c) => c.address), now: new Date(clock) });
    expect(await shown()).toMatchObject({ runId, open: true, canStop: false });
    await toEnd(runId);
    expect(await allTickets()).toEqual([]);
    expect((await shown()).text).toBe("We couldn't fix this one. Your current copy is still there.");
  });

  it('after five wrong copies in 30 days only a person can help, and Fix is not offered on that episode', async () => {
    s.releases = [1, 2, 3, 4, 5, 6, 7, 8].map(wrong);
    await toEnd(await started());
    expect((await status()).forStaff).toEqual([]);
    await toEnd(await started());
    expect((await status()).forStaff).toEqual([E]);
    expect(await press()).toMatchObject({ outcome: 'refused', why: 'for_staff' });
    expect(await allTickets()).toHaveLength(1);
    // Another episode of the show is not touched by that.
    expect((await status()).blocked).toBeNull();
  });

  it('a run that needs a person keeps Fix away from its episode while staff have the ticket', async () => {
    const runId = await started();
    await toEnd(runId);
    const [ticket] = await t.db.insert(tickets).values({ authorUserId: viewer, title: 'x', body: 'x', category: 'other', mediaItemId }).returning();
    await t.db.update(episodeFixRuns).set({ state: 'needs_staff', ticketId: ticket!.id }).where(eq(episodeFixRuns.id, runId));
    expect(await status()).toMatchObject({ forStaff: [E], runs: [{ phase: 'needs_staff', text: "This one needs a person to finish it. We've told the staff." }] });
    expect(await press()).toMatchObject({ outcome: 'refused', why: 'for_staff' });
    await t.db.update(tickets).set({ status: 'complete' });
    expect((await status()).forStaff).toEqual([]);
  });

  it('a file that may be fine and only long keeps Fix away from its episode while staff have the ticket', async () => {
    s.minutes = 22;
    s.put([E], content('OLD', 1_300_000, '50:30'));
    s.releases = [release(1, { content: content('NEW1', 2_000_001, '50:29') }), release(2, { content: content('NEW2', 2_000_002, '21:30') })];
    const { run } = await toEnd(await started());
    expect(run).toMatchObject({ state: 'not_fixed', ending: { longAfterAll: true } });
    const [ticket] = await allTickets();
    expect(ticket!.body).toContain('So it may be fine and only long.');
    expect(await status()).toMatchObject({ blocked: null, forStaff: [E], runs: [{ phase: 'not_fixed', again: null }] });
    expect(await press()).toMatchObject({ outcome: 'refused', why: 'for_staff' });
    expect(await allRuns()).toHaveLength(1);
    expect(await t.db.select().from(ticketReplies)).toEqual([]);
    await t.db.update(tickets).set({ status: 'complete' });
    expect((await status()).forStaff).toEqual([]);
  });

  it('has the same words in the lists of Fixes, also after the switch went off; a run of staff has none', async () => {
    const mine = await started();
    const words = async () => [...(await onePressFixLabels({ db: t.db, fixRequestIds: (await t.db.select().from(fixRequests)).map((f) => f.id) })).values()];
    expect(await words()).toEqual(['Working on it']);
    await toEnd(mine);
    await setOnePressFix({ db: t.db, on: false, actorId: null });
    expect(await words()).toEqual(['Replaced']);
    expect(await onePressFixLabels({ db: t.db, fixRequestIds: [] })).toEqual(new Map());
    await t.db.update(fixRequests).set({ requesterId: null });
    expect(await words()).toEqual([]);
  });

  it('shows the answer for a day', async () => {
    await toEnd(await started());
    clock += 23 * 60 * MIN;
    expect((await status()).runs).toHaveLength(1);
    clock += 2 * 60 * MIN;
    expect((await status()).runs).toEqual([]);
  });
});

describe('Report a problem', () => {
  const report = (o: Partial<Parameters<typeof reportEpisodeProblem>[0]> = {}) =>
    reportEpisodeProblem({ db: t.db, arr: arr(), mediaItemId, episodeId: E, authorId: viewer, text: 'The end is cut off.', ...o });

  it("files the person's own words, and a second report is a reply on the same ticket", async () => {
    const first = await report();
    expect(first.added).toBe(false);
    expect(await allTickets()).toMatchObject([{ id: first.ticketId, authorUserId: viewer, title: 'Problem with Some Show S01E03 · The Third Story', body: 'The end is cut off.', targetKind: 'episode', targetChildId: E, targetSeason: 1, targetEpisode: 3 }]);
    expect(await report({ authorId: other, text: 'For me too.' })).toEqual({ ticketId: first.ticketId, added: true });
    expect(await t.db.select().from(ticketReplies)).toMatchObject([{ authorUserId: other, body: 'For me too.' }]);
    // A Fix that fails afterwards adds to it, too.
    s.releases = [];
    expect((await toEnd(await started())).run.ticketId).toBe(first.ticketId);
    expect(await allTickets()).toHaveLength(1);
  });

  it('takes as many posts of one person in an hour as they have presses of Fix', async () => {
    const { ticketId } = await report();
    await t.db.insert(ticketReplies).values(Array.from({ length: 23 }, () => ({ ticketId, authorUserId: viewer, body: 'And again.' })));
    expect(await report()).toMatchObject({ added: true });
    await expect(report()).rejects.toThrow('a lot in the last hour');
    expect(await report({ authorId: other })).toMatchObject({ added: true });
    expect(await report({ now: new Date(Date.now() + 61 * MIN) })).toMatchObject({ added: true });
  });

  it('is not there while the switch is off, nor for an episode of another show', async () => {
    await expect(report({ episodeId: 999 })).rejects.toThrow('not found');
    await setOnePressFix({ db: t.db, on: false, actorId: null });
    await expect(report()).rejects.toThrow('not available');
    expect(await allTickets()).toEqual([]);
  });
});

describe('the Feed', () => {
  const news = (o: Partial<Parameters<typeof ingestWebhookNotification>[0]> = {}) =>
    ingestWebhookNotification({ db: t.db, source: 'tautulli', type: 'created', title: 'Some Show - Story 5', tvdbId: 1, mediaType: 'tv', occurredAt: new Date(clock), ...o });
  const dropped = { dropped: true };

  it('drops "recently added" of the show from the first copy on the spare episode until an hour after the run', async () => {
    const runId = await started();
    await until(runId, 'downloading');
    // Nothing was put there yet, so this is somebody else's episode.
    expect(await news()).toMatchObject({ deduped: false });
    await until(runId, 'checking');
    expect(await news()).toEqual(dropped);
    expect(await news({ tvdbId: null })).toEqual(dropped);
    // Without an id the name has to be the show's whole name, and music is never it.
    expect(await news({ tvdbId: null, mediaType: null })).toMatchObject({ deduped: false });
    expect(await news({ tvdbId: null, title: 'Some Show (1963) - Pilot' })).toMatchObject({ deduped: false });
    expect(await news({ type: 'play' })).toMatchObject({ deduped: false });
    expect(await news({ tvdbId: null, title: 'Some Showdown - Pilot' })).toMatchObject({ deduped: false });
    expect(await news({ tvdbId: null, mediaType: 'movie', title: 'Some Show' })).toMatchObject({ deduped: false });
    expect(await news({ source: 'seerr' })).toMatchObject({ deduped: false });
    await toEnd(runId);
    clock += 50 * MIN;
    expect(await news()).toEqual(dropped);
    clock += 11 * MIN;
    expect(await news()).toMatchObject({ deduped: false });
  });
});

describe('the switch', () => {
  it('is off unless a row says true, and every change is audited', async () => {
    await t.db.delete(appSettings);
    expect(await onePressFixOn(t.db)).toBe(false);
    await t.db.delete(permissionAudit);
    await setOnePressFix({ db: t.db, on: true, actorId: viewer });
    expect(await onePressFixOn(t.db)).toBe(true);
    expect(await t.db.select().from(permissionAudit)).toMatchObject([{ actorId: viewer, action: 'update_app_setting', detail: { key: 'one_press_fix', before: false, after: true } }]);
  });

  it('has words for every phase', () => {
    expect(new Set(ONE_PRESS_PHASES).size).toBe(ONE_PRESS_PHASES.length);
  });
});
