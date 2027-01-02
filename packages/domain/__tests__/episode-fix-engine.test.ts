// DESIGN-055 D-16 (OpenProject #1562) — the Checked Swap against a stand-in Sonarr that behaves as the disposable one did
// (stub-sonarr.ts). The tests named in D-16's failure table are here under those names. Two promises are checked in
// every test: the old file's bytes exist until the new file is in place, and nothing is deleted that the run did not record.
import { readFileSync } from 'node:fs';
import { SabnzbdWriteClient } from '@hnet/downloads/write';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, isNotNull, sql } from 'drizzle-orm';
import { appSettings, episodeFixAttempts, episodeFixRuns, fixRequests, ledgerEvents, mediaItems, notificationOutbox, repairRequests, ticketReplies, tickets, watchCarries } from '@hnet/db';
import {
  advanceEpisodeFixRuns,
  buildArrClientBundle,
  closeEpisodeFixRun,
  createFixRequest,
  createRepairRequest,
  episodeFixErrorText,
  episodeFixNextStep,
  FIX_CLEANING_MS,
  FIX_HOLD_MS,
  FIX_NO_PROGRESS_MS,
  listPausedEpisodeFixRuns,
  planForceSearch,
  readEpisodeFixRun,
  recentEpisodeFixAttempts,
  requestEpisodeFixStop,
  runFixRequest,
  sabnzbdFixClient,
  setEpisodeFixEngine,
  setRepairGuideRemedies,
  leftFolders,
  startEpisodeFix,
  startEpisodeFixRun,
  upsertMediaItemsBatch,
  type EpisodeFixEngineDeps,
  type EpisodeFixRunForAPerson,
  type FixDownloadClient,
  listEpisodeFixRuns,
  listEpisodeFixRunsForAPerson,
  compareReleases,
  EPISODE_FIX_LAST_IMAGE_BEFORE,
  ONE_PRESS_LAST_IMAGE_BEFORE,
  episodeFixDepsFromEnv,
  fixClientAddressesFromEnv,
  fixClientAnswers,
  listKeepMarks,
  fileOfRun,
  runsThatKeptTheirMark,
  takeKeepMarkOff,
  readOnePressStatus,
  setOnePressFix,
} from '../src/index';
import { whatMayLand } from '../src/episode-fix-waiting';
import { bootMigratedDb, createUser, type TestDb } from './helpers';
import { nzo, Q, StubSonarr, TWO_CLIENTS, type Content, type Release } from './stub-sonarr';

const E = 103;
const P = 105;
const OLD_PATH = '/tv/Some Show/Season 01/Some Show - S01E03.mkv';
const P_PATH = '/tv/Some Show/Season 01/Some Show - S01E05.mkv';
const MIN = 60_000;

let t: TestDb;
let mediaItemId: string;
let viewer: string;
let s: StubSonarr;
let clock: number;

const content = (what: string, size: number, runTime: string | null, o: Partial<Content> = {}): Content => ({ what, size, runTime, ...o });
const release = (n: number, o: Partial<Release> = {}): Release => ({
  guid: `g${n}`,
  title: `Some.Show.S01E03.The.Third.Story.1080p.WEB-DL-NEW${n}`,
  group: `NEW${n}`,
  content: content(`NEW${n}`, 2_000_000 + n, '25:00'),
  ...o,
});

beforeAll(async () => {
  t = await bootMigratedDb();
  await upsertMediaItemsBatch({
    db: t.db,
    arrKind: 'sonarr',
    items: [{ arrItemId: 77, tvdbId: 1, title: 'Some Show', sortTitle: 'some show', monitored: true, qualityProfileId: 1, qualityProfileName: 'Any', rootFolder: '/tv' }],
  });
  mediaItemId = (await t.db.query.mediaItems.findMany())[0]!.id;
  viewer = (await createUser(t.db)).id;
}, 240_000);
afterAll(async () => {
  await t?.stop();
});

/** The show as every test finds it. */
function fresh() {
  s = new StubSonarr({
    1: [
      { n: 1, title: 'The First Story', content: content('ONE', 1_100_000, '21:01') },
      { n: 2, title: 'The Second Story', content: content('TWO', 1_200_000, '22:02') },
      { n: 3, title: 'The Third Story', content: content('OLD', 1_300_000, '23:03') },
      { n: 4, title: 'The Fourth Story', content: content('FOUR', 1_400_000, '24:04') },
      { n: 5, title: 'The Fifth Story' },
      { n: 6, title: 'The Sixth Story' },
    ],
  });
  s.now = () => new Date(clock);
  s.releases = [release(1), release(2), release(3)];
}

beforeEach(async () => {
  for (const table of [episodeFixAttempts, episodeFixRuns, ledgerEvents, fixRequests, notificationOutbox, tickets]) await t.db.delete(table);
  await setEpisodeFixEngine({ db: t.db, on: true, actorId: null });
  clock = Date.parse('2026-12-29T12:00:00Z');
  fresh();
  promise = true;
});

afterEach(async () => {
  // Every delete that reached Sonarr names a file the run had recorded, by id.
  const recorded = new Set(
    (await t.db.select().from(episodeFixAttempts)).flatMap((a) => a.calls.filter((c) => c.kind.startsWith('delete_')).map((c) => `DELETE /episodefile/${String(c.intent.fileId)}`)),
  );
  const unrecorded = s.sent.filter((x) => x.what.startsWith('DELETE /episodefile/') && !recorded.has(x.what)).map((x) => x.what);
  expect(unrecorded).toEqual([]);
  // Decision 14: the old file is marked at every grab, and no mark comes off while a job of a release that was sent for is there.
  for (const marked of s.markedAtGrab) expect(marked).toContain(E);
  const asked = new Set((await t.db.select().from(episodeFixAttempts)).filter((a) => a.calls.some((c) => c.kind === 'grab')).map((a) => a.releaseTitle));
  for (const w of s.qualityWrites) if (!w.to.endsWith('v99 r99')) expect(w.jobs.filter((j) => asked.has(j))).toEqual([]);
  // Decision 15: a run that ended is told of exactly when it needs a person.
  const told = new Map((await listEpisodeFixRunsForAPerson(t.db, new Date(clock))).map((r) => [r.runId, r.why]));
  for (const r of await t.db.select().from(episodeFixRuns).where(isNotNull(episodeFixRuns.finishedAt))) {
    if (r.ending?.closedAt) continue;
    if (r.state === 'needs_staff') expect(told.get(r.id)).toContain('needs_staff');
    else if (r.state === 'completed' || (r.state !== 'superseded' && !s.showGone)) expect(told.get(r.id) ?? []).toEqual(runsThatKeptTheirMark([r]).length > 0 ? ['mark_left'] : []);
  }
  // No run ends and leaves a mark behind without saying so.
  const runs = await t.db.select().from(episodeFixRuns);
  if (!s.showGone && runs.every((r) => r.finishedAt && !/keeps its mark|is the mark of a Fix|has the mark in Sonarr|of unknown origin/.test(r.outcomeReason ?? ''))) expect(s.records.filter((r) => r.quality.revision.version === 99)).toEqual([]);
});

/** `downloadClient`: instead of the client that the show's downloads go to. */
type Deps = Partial<EpisodeFixEngineDeps> & { downloadClient?: FixDownloadClient };
/**
 * The clients of this app, and with FIX_TEST_CLIENTS the other one, which has a job with each of our names and may not be asked to remove one. Those
 * are failed ones: a good one with our name would be another download for the episode, which a run looks for in both.
 */
function clientsWith(ours: FixDownloadClient): FixDownloadClient[] {
  if (!TWO_CLIENTS) return [ours];
  const other: FixDownloadClient = {
    address: (TWO_CLIENTS === 'second' ? s.first : s.second).address,
    jobs: async () => (await s.client.jobs()).map((j) => ({ ...j, id: `other-${j.id}`, failed: true as const })),
    remove: async (id) => {
      throw new TypeError(`${id} was to be removed in the other client`);
    },
  };
  return TWO_CLIENTS === 'second' ? [other, ours] : [ours, other];
}
function deps({ downloadClient = s.client, ...o }: Deps = {}): EpisodeFixEngineDeps {
  const opts = { apiKey: 'test', retryDelayMs: 0, getRetries: 0, fetchImpl: s.fetch } as const;
  return {
    db: t.db,
    arr: buildArrClientBundle({
      sonarr: { ...opts, baseUrl: 'http://sonarr' },
      radarr: { ...opts, baseUrl: 'http://radarr' },
      lidarr: { ...opts, baseUrl: 'http://lidarr' },
      bazarr: { ...opts, baseUrl: 'http://bazarr' },
    }),
    downloadClients: clientsWith(downloadClient),
    owner: 'worker',
    // A worker that a test lets hang for good stands for a dead one: it must not take up the run of a later test.
    lookAgainMs: 2 ** 31 - 1,
    now: () => new Date(clock),
    sleep: async (ms) => {
      clock += ms;
      s.work();
    },
    ...o,
  };
}
const press = async (o: { requesterId?: string | null; episodeId?: number } = {}) =>
  (await startEpisodeFix({ db: t.db, arr: deps().arr, mediaItemId, episodeId: E, requesterId: null, clientAddresses: clientsWith(s.client).map((c) => c.address), now: new Date(clock), ...o })).runId;
/** One pass of the worker, then two minutes in which Sonarr does its own work. */
/** One pass of the worker. A pass that ends with an error of the app fails the test, unless that says it expects one. */
async function pass(o: Deps = {}, mayFail = false) {
  const { passes, failed } = await advanceEpisodeFixRuns(deps(o));
  if (!mayFail) expect(failed).toEqual([]);
  clock += 2 * MIN;
  if (promise) expect(safe()).toBe(true);
  s.work();
  s.round();
  return passes[0] ?? null;
}
/** The dead worker's lease runs out, on the database's clock. */
const lapse = () => t.db.update(episodeFixRuns).set({ leaseUntil: sql`clock_timestamp()` });
const read = (runId: string) => readEpisodeFixRun({ db: t.db, runId });
async function until(runId: string, state: string, each: () => void = () => {}, max = 400) {
  for (let i = 0; i < max; i += 1) {
    each();
    await pass();
    const { run } = await read(runId);
    if (run.state === state) return run;
    if (run.finishedAt) throw new Error(`ended ${run.state}: ${run.outcomeReason}`);
  }
  throw new Error(`still ${(await read(runId)).run.state}`);
}
/** To the end, with every download finishing at once. */
async function toEnd(runId: string, max = 1_500, mayFail = false) {
  for (let i = 0; i < max; i += 1) {
    s.finish();
    await pass({}, mayFail);
    const rec = await read(runId);
    if (rec.run.finishedAt) return rec;
  }
  throw new Error(`still ${(await read(runId)).run.state}`);
}
/** The old file's bytes, or a whole copy of a new one on E. Checked after every pass; a test that breaks E itself opts out. */
let promise = true;
const safe = () => s.onDisk('OLD').length > 0 || (/^NEW/.test(s.holds(E) ?? '') && s.onDisk(s.holds(E)!).length > 0);
const sent = (what: string) => s.sent.filter((x) => x.what.includes(what));
/** Everything but the Keep Mark, which goes on before the grab and comes off at the end. */
const besidesTheMark = () => s.sent.filter((x) => x.what !== 'PUT /episodefile/bulk');
/** Releases whose files read as the best quality of the profile: with an equal score, the one kind that Sonarr imports over a marked file. */
const readAsBest = () => (s.releases = [1, 2, 3].map((n) => release(n, { content: content(`NEW${n}`, 2_000_000 + n, '25:00', { reads: 'Bluray-2160p Remux' }) })));
/** The commands of the exchange: each gives one file of the show's folder other episodes. */
const swaps = () => sent('ManualImport').map((x) => (x.body as { files: Array<{ path: string; episodeIds: number[]; downloadId?: string }> }).files).filter((f) => f[0]!.path.startsWith('/tv/'));
const swapped = () => swaps().map((files) => files.map((f) => [f.path, f.episodeIds]));
/** Something happens once, right after the n-th read of this kind. */
const afterRead = (path: string, n: number, happens: () => void) => {
  const real = s.fetch;
  let seen = 0;
  s.fetch = (async (input: unknown, init: RequestInit = {}) => {
    const answer = await real(input as never, init);
    if ((init.method ?? 'GET') === 'GET' && new URL(String(input)).pathname.endsWith(path) && ++seen === n) happens();
    return answer;
  }) as typeof fetch;
  return () => void (s.fetch = real);
};
/** Run until the download is held: finished, with P recorded, and nothing staged yet. */
async function held(o?: Parameters<typeof press>[0]) {
  const runId = await press(o);
  await until(runId, 'downloading');
  s.finish();
  s.round();
  expect(s.holds(E)).toBe('OLD');
  return runId;
}
/** A held download, until the scan that comes before its import has ended. */
async function looked(runId: string) {
  for (let i = 0; i < 5; i += 1) {
    if ((await read(runId)).attempts[0]!.calls.at(-1)?.kind === 'look') return;
    await pass({ maxSteps: 1 });
  }
  throw new Error('never looked');
}
/** One step at a time until the run is about to do what `state` does. */
async function before(runId: string, state: string) {
  for (let i = 0; i < 100; i += 1) {
    if ((await read(runId)).run.state === state) return;
    s.finish();
    await pass({ maxSteps: 1 });
  }
  throw new Error(`never reached ${state}`);
}
/** Nothing of the run is left: no download, no copy on P, and E as it was. */
function untouched() {
  expect(s.holds(E)).toBe('OLD');
  expect(s.disk.get(OLD_PATH)?.what).toBe('OLD');
  expect(s.holds(P)).toBeNull();
}

/** A show whose S01E03 and S01E04 are one file. */
function pair() {
  s = new StubSonarr({
    1: [
      { n: 1, title: 'The First Story', content: content('ONE', 1_100_000, '21:01') },
      { n: 3, title: 'The Third Story' },
      { n: 4, title: 'The Fourth Story' },
      { n: 5, title: 'The Fifth Story' },
      { n: 6, title: 'The Sixth Story' },
      { n: 7, title: 'The Seventh Story' },
    ],
  });
  s.now = () => new Date(clock);
  s.put([103, 104], content('OLD', 1_300_000, '46:00'));
  s.releases = [release(1), release(2, { title: 'Some.Show.S01E03E04.1080p.WEB-DL-PAIR' })];
}

describe('the normal path', () => {
  it('replaces the file, deletes the old one last, and leaves nothing behind', async () => {
    const runId = await press();
    const { run, attempts, fix } = await toEnd(runId);
    expect(run).toMatchObject({ state: 'completed', ticketId: null, report: null });
    expect(fix.status).toBe('completed');
    expect(s.holds(E)).toBe('NEW1');
    expect(s.onDisk('NEW1')).toEqual([OLD_PATH]);
    expect(s.onDisk('OLD')).toEqual([]);
    expect(s.holds(P)).toBeNull();
    expect(s.jobs).toEqual([]);
    expect(s.bazarr).toBe(1);
    expect(attempts.map((a) => [a.outcome, a.calls.map((c) => c.kind)])).toEqual([
      ['used', ['grab', 'look', 'stage', 'exchange', 'park', 'rescan', 'delete_old', 'rename', 'title_check', 'subtitles']],
    ]);
    expect(attempts[0]!.calls.every((c) => c.result !== undefined)).toBe(true);
    // The grab names the spare episode, and never the one being fixed.
    expect(sent('POST /release')[0]!.body).toMatchObject({ episodeIds: [P], shouldOverride: true });
  });

  it('stages, checks, exchanges, deletes and renames in one pass, so the spare episode is filled only for that long', async () => {
    const runId = await held();
    const result = await pass();
    expect(result).toMatchObject({ state: 'completed', ended: true });
    expect((await read(runId)).run.state).toBe('completed');
  });

  it('blocks the old release when its grab was for this one episode, and never a pack', async () => {
    const old = s.records.find((r) => r.path === OLD_PATH)!;
    s.event('grabbed', 'Some.Show.S01E03.720p-OLD', 'dl-old', E);
    s.event('downloadFolderImported', 'Some.Show.S01E03.720p-OLD', 'dl-old', E, { fileId: String(old.id) });
    await toEnd(await press());
    expect(s.blocked).toEqual(['Some.Show.S01E03.720p-OLD']);
  });

  it('does not start while Sonarr searches after a failure by itself, takes no new copy once that is on, and blocks nothing', async () => {
    s.redownloadFailed = true;
    await expect(press()).rejects.toThrow('Redownload Failed');
    s.redownloadFailed = false;
    const early = await press();
    s.redownloadFailed = true;
    expect(await toEnd(early)).toMatchObject({ run: { state: 'not_fixed', outcomeReason: expect.stringContaining('Redownload Failed') as string }, attempts: [] });
    s.redownloadFailed = false;
    s.event('grabbed', 'Some.Show.S01E03.720p-OLD', 'dl-old', E);
    s.event('downloadFolderImported', 'Some.Show.S01E03.720p-OLD', 'dl-old', E, { fileId: String(s.records.find((r) => r.path === OLD_PATH)!.id) });
    const runId = await held();
    s.redownloadFailed = true;
    expect((await toEnd(runId)).run.state).toBe('completed');
    expect(s.blocked).toEqual([]);
  });
});

describe('a Twin File', () => {
  /** E01 looks like E03: the same length and nearly the same size. */
  const twin = () => void s.put([101], content('ONE', 1_300_100, '23:03'));
  const name = (title: string) => {
    s.event('grabbed', title, 'dl-old', E);
    s.event('downloadFolderImported', title, 'dl-old', E, { fileId: String(s.records.find((r) => r.path === OLD_PATH)!.id) });
  };
  const asLong = (n: number) => release(n, { content: content(`NEW${n}`, 2_000_000 + n, '23:03') });

  it('starts a replacement, and alone never turns a copy away for its length', async () => {
    twin();
    s.releases = [asLong(1)];
    const { run, attempts } = await toEnd(await press());
    expect(run).toMatchObject({ state: 'completed', diagnosis: { cause: 'same_as_another_episode', nameDisagrees: false } });
    expect(attempts.map((a) => a.outcome)).toEqual(['used']);
  });

  it('still turns away the very same file, without blocking its release in Sonarr', async () => {
    twin();
    s.releases = [release(1, { content: content('ONE', 1_300_100, '23:03') }), release(2)];
    const { attempts } = await toEnd(await press());
    expect(attempts.map((a) => a.outcome)).toEqual(['rejected', 'used']);
    expect(attempts[0]!.checks).toMatchObject({ failed: [{ check: 'same_file' }] });
    expect(s.blocked).toEqual([]);
  });

  it("turns away and blocks a copy as long as the old file when the old file's own name is wrong too", async () => {
    twin();
    name('Some.Show.S01E03.The.First.Story.720p-BAD');
    s.releases = [asLong(1), release(2)];
    const { run, attempts } = await toEnd(await press());
    expect(run.diagnosis).toMatchObject({ nameDisagrees: true });
    expect(attempts.map((a) => a.outcome)).toEqual(['rejected', 'used']);
    expect(attempts[0]!.checks).toMatchObject({ failed: [{ check: 'runtime' }] });
    expect(s.blocked).toContain(s.releases[0]!.title);
  });
});

describe('found on the disposable Sonarr', () => {
  it('ends without touching E when the same release appears under another download id', async () => {
    const runId = await held();
    // A Retry in the download client: the job comes back under a new id, which Sonarr never grabbed.
    s.jobs.push({ ...s.jobs[0]!, queueId: 5, downloadId: nzo('retry'), state: 'downloading', sizeLeft: 9 });
    await pass();
    const { run } = await read(runId);
    expect(run).toMatchObject({ state: 'not_fixed' });
    expect(run.report).toContain(nzo('retry'));
    expect(s.jobs.map((j) => j.downloadId)).toEqual([nzo('retry')]); // Only ours was removed.
    untouched();
  });

  it('sees that second copy in the download client before Sonarr lists it', async () => {
    const runId = await held();
    const jobs: FixDownloadClient = { ...s.client, jobs: async () => [...(await s.client.jobs()), { id: nzo('retry'), name: s.releases[0]!.title }] };
    await pass({ downloadClient: jobs });
    expect((await read(runId)).run).toMatchObject({ state: 'not_fixed' });
    untouched();
  });

  it('does not ask for a release while a job of that name lies in the download client, and goes on when that is gone', async () => {
    s.noDupes = false;
    const runId = await press();
    await before(runId, 'grabbing');
    oldJob();
    // Nobody knows whose it is, and a copy that is loaded beside it could not take its place.
    for (let i = 0; i < 4; i += 1) expect((await pass())?.waiting).toContain(nzo('old'));
    expect([s.holds(E), s.holds(P), s.jobs.map((j) => j.downloadId)]).toEqual(['OLD', null, [nzo('old')]]);
    s.jobs = [];
    const rec = await toEnd(runId);
    expect(rec.run.state).toBe('completed');
    expect(rec.attempts).toHaveLength(1);
  });

  it('ends without touching E when anything is grabbed for E while a download is held', async () => {
    const runId = await held();
    s.grab('Some.Show.S01E03.720p-OTHER', content('OTHER', 9, '1:00'), [E], nzo('other'));
    s.jobs.at(-1)!.state = 'failed'; // It may already have left the queue; the history still says so.
    s.jobs.pop();
    await pass();
    expect((await read(runId)).run).toMatchObject({ state: 'not_fixed' });
    expect(s.jobs).toEqual([]);
    untouched();
  });

  it('removes the held download when P is no longer in the series', async () => {
    const runId = await held();
    s.episodes = s.episodes.filter((e) => e.id !== P);
    await pass();
    expect((await read(runId)).run).toMatchObject({ state: 'not_fixed' });
    expect(s.jobs).toEqual([]);
    // Sonarr's clean-up then forgets P's history. With the download gone there is nothing left to import onto E.
    s.history = s.history.filter((h) => h.episodeId !== P);
    s.round();
    expect(s.holds(E)).toBe('OLD');
  });

  it('ends superseded, with a ticket, when E changed while a download was held', async () => {
    const runId = await held({ requesterId: viewer });
    promise = false;
    s.disk.delete(OLD_PATH);
    s.put([E], content('STRANGER', 5, '1:00'));
    await pass();
    const { run } = await read(runId);
    expect(run.state).toBe('superseded');
    expect((await t.db.select().from(tickets)).map((x) => [x.id, x.authorUserId])).toEqual([[run.ticketId, viewer]]);
    expect(s.holds(E)).toBe('STRANGER');
    expect(s.jobs).toEqual([]);
  });

  it('deletes a staged file that is smaller than the download and stages again', async () => {
    const runId = await held();
    s.crash = 'cut';
    await pass();
    s.restart();
    s.rescan(); // Sonarr finds the partial file at P's name, and reports the full length and sound.
    expect(s.records.find((r) => r.path === P_PATH)!.what.runTime).toBe('25:00');
    const { run, attempts } = await toEnd(runId);
    expect(run.state).toBe('completed');
    expect(attempts[0]!.calls.map((c) => c.kind).slice(0, 6)).toEqual(['grab', 'look', 'stage', 'delete_staged', 'look', 'stage']);
    expect(s.onDisk('NEW1')).toEqual([OLD_PATH]);
  });

  it('does not trust a completed import: a partial file already at the target name is caught', async () => {
    const runId = await held();
    await looked(runId);
    s.disk.set(P_PATH, content('NEW1', 7, '25:00', { partOf: 2_000_001 }));
    await pass();
    const { run, attempts } = await toEnd(runId);
    // The import reported success and a scan linked the partial file; it was deleted, never exchanged.
    expect(attempts[0]!.calls.find((c) => c.kind === 'delete_staged')!.intent.size).toBe(7);
    expect(run.state).toBe('completed');
    expect(s.holds(E)).not.toBe(null);
    expect(s.disk.get(OLD_PATH)!.size).toBeGreaterThan(7);
  });

  it('never stages onto an episode that has gained a file', async () => {
    const runId = await held();
    s.put([P], content('REAL FIVE', 6, '1:00'));
    await pass();
    expect((await read(runId)).run.state).toBe('not_fixed');
    expect(sent('ManualImport')).toEqual([]);
    expect(s.holds(P)).toBe('REAL FIVE');
    expect(s.holds(E)).toBe('OLD');
    expect(s.jobs).toEqual([]);
  });

  it('does not exchange when P holds another file than the staged one', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    expect(s.holds(P)).toBe('NEW1');
    s.disk.delete(P_PATH);
    s.put([P], content('REAL FIVE', 2_000_001, '24:00'), '/tv/Some Show/Season 01/Five.mkv');
    expect((await toEnd(runId)).run.state).toBe('not_fixed');
    expect(swaps()).toEqual([]);
    expect(s.holds(P)).toBe('REAL FIVE');
    expect(s.holds(E)).toBe('OLD');
  });

  it("does not delete when E's new file has another size than the staged one", async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    s.disk.set(P_PATH, content('STRANGER', 11, '1:00')); // The new file still has P's name.
    await pass();
    const { run } = await read(runId);
    expect(run.state).toBe('needs_staff');
    expect(s.onDisk('OLD')).toEqual([OLD_PATH]);
    expect(sent('DELETE')).toEqual([]);
  });

  it('never sends a download id in the exchange', async () => {
    await toEnd(await press());
    expect(swaps().map((files) => files.map((f) => [f.path, f.episodeIds, 'downloadId' in f]))).toEqual([[[P_PATH, [E], false]], [[OLD_PATH, [P], false]]]); // The new file first.
  });

  it.each([
    ['a scan of this show', { name: 'RescanSeries', body: { seriesId: 77 } }],
    ['a refresh of every show', { name: 'RefreshSeries', body: {} }],
    ['an import', { name: 'ManualImport', body: { files: [] } }],
  ])('waits while a scan, refresh or import of the series is queued or running: %s', async (_what, command) => {
    const runId = await press();
    await before(runId, 'exchanging');
    s.frozen = true;
    s.commands.push({ id: 1, status: 'started', ...command });
    await pass({ passMs: 10_000 });
    expect((await read(runId)).run.state).toBe('exchanging');
    expect(swaps()).toEqual([]);
    s.frozen = false;
    s.commands = [];
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  it("does not wait for another show's scan", async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    s.commands.push({ id: 1, status: 'started', name: 'RescanSeries', body: { seriesId: 78 } });
    await pass();
    expect((await read(runId)).run.state).toBe('completed');
  });

  it.each([
    ['Sonarr died inside the first command', (): void => void (s.crash = 'inside'), ['OLD', null], ['OLD', null], 3],
    ['Sonarr died inside the first command, and a scan put the new file back', (): void => void (s.crash = 'inside'), ['OLD', null], ['OLD', 'NEW1'], 3],
    ['Sonarr died before the second command', (): void => void (s.crash = 'between'), ['NEW1', null], ['NEW1', null], 2],
    ['Sonarr died before the second command, and a scan changed nothing', (): void => void (s.crash = 'between'), ['NEW1', null], ['NEW1', null], 2],
    ['the first command did nothing', (): void => void s.refuse.add(`link:${E}`), ['OLD', 'NEW1'], ['OLD', 'NEW1'], 3],
  ] as const)('goes on from what it finds when the exchange was half done: %s', async (what, breaks, half, found, commands) => {
    const runId = await press();
    await before(runId, 'exchanging');
    breaks();
    await pass({ maxSteps: 1 });
    s.refuse.delete(`link:${E}`);
    s.restart();
    expect([s.holds(E), s.holds(P)]).toEqual(half);
    if (what.includes('a scan')) s.rescan();
    expect([s.holds(E), s.holds(P)]).toEqual(found);
    const { run } = await toEnd(runId);
    expect(run.state).toBe('completed');
    expect(swaps()).toHaveLength(commands);
    expect(s.onDisk('NEW1')).toEqual([OLD_PATH]);
    expect(s.onDisk('OLD')).toEqual([]);
  });

  it('gives the old file its place back when it has lost it before the delete', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    s.ep(P).episodeFileId = 0;
    s.rescan(); // It has the name of the episode, and is not put there: the new file has the mark.
    expect([s.holds(E), s.holds(P)]).toEqual(['NEW1', null]);
    expect((await toEnd(runId)).run.state).toBe('completed');
    expect(swapped()).toEqual([[[P_PATH, [E]]], [[OLD_PATH, [P]]], [[OLD_PATH, [P]]]]);
    expect(s.holds(E)).toBe('NEW1');
  });

  it('gives it back also while a search of Sonarr holds the delete up', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    s.ep(P).episodeFileId = 0;
    s.commands.push({ id: 9_001, name: 'EpisodeSearch', status: 'started', body: { episodeIds: [E] } });
    await pass();
    expect([s.holds(E), s.holds(P)]).toEqual(['NEW1', 'OLD']);
    expect((await read(runId)).run.finishedAt).toBeNull();
  });

  it('rescans before the delete and keeps an old file whose size changed', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    s.disk.set(OLD_PATH, content('BY HAND', 4_321, '20:00')); // Sonarr still reports the old size.
    expect(s.records.find((r) => r.path === OLD_PATH)!.size).toBe(1_300_000);
    await pass();
    const { run } = await read(runId);
    expect(run.state).toBe('needs_staff');
    expect(run.report).toContain(`Marked in Sonarr as Bluray-2160p Remux, version 99, real 99: ${OLD_PATH}`);
    expect(run.keepMark!.kept).toBe(true);
    expect(s.onDisk('BY HAND')).toEqual([OLD_PATH]);
    expect(sent('DELETE')).toEqual([]);
  });

  it('sends no repeat or undo while an import is queued or running', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    s.frozen = true;
    await pass({ passMs: 10_000 }); // Sent, and still queued when the pass runs out of time.
    await pass({ passMs: 10_000 });
    await pass({ passMs: 10_000 });
    expect(swaps()).toHaveLength(1);
    expect((await read(runId)).run.state).toBe('exchanging');
    s.frozen = false;
    expect((await toEnd(runId)).run.state).toBe('completed');
    expect(swaps()).toHaveLength(2);
  });

  it('waits for an import left over from before a restart', async () => {
    const runId = await held();
    await looked(runId);
    s.frozen = true;
    await pass({ passMs: 10_000 });
    s.restart(); // The queued staging import survives.
    await pass({ passMs: 10_000, owner: 'another' });
    expect(sent('ManualImport')).toHaveLength(1);
    s.frozen = false;
    const { run, attempts } = await toEnd(runId);
    expect(run.state).toBe('completed');
    expect(attempts[0]!.calls.filter((c) => c.kind === 'stage')).toHaveLength(1);
  });

  it('names every episode of a two-episode file in the exchange', async () => {
    pair();
    const { run } = await toEnd(await press({ episodeId: 104 }));
    expect(run).toMatchObject({ state: 'completed', episodeIds: [103, 104], stagingEpisodeIds: [105, 106] });
    expect(swaps().map((files) => files.map((f) => f.episodeIds))).toEqual([[[103, 104]], [[105, 106]]]);
    expect([103, 104, 105, 106].map((id) => s.holds(id))).toEqual(['NEW2', 'NEW2', null, null]);
  });

  it('takes another spare episode when someone asks for the chosen one while the releases are looked up', async () => {
    const runId = await press();
    const real = s.fetch;
    let asked = false;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      const answer = await real(input as never, init);
      if (!asked && (init.method ?? 'GET') === 'GET' && new URL(String(input)).pathname.endsWith('/release')) {
        asked = true;
        await createRepairRequest({ db: t.db, requesterId: viewer, mediaItemId, kind: 'release_pick', scope: 'episode', seasonNumber: 1, targetChildIds: [P], preview: {} });
      }
      return answer;
    }) as typeof fetch;
    expect((await pass())?.waiting).toContain('another spare episode');
    expect([(await read(runId)).run.state, besidesTheMark()]).toEqual(['choosing', []]);
    expect((await until(runId, 'downloading')).stagingEpisodeIds).toEqual([106]);
    s.finish();
    expect((await toEnd(runId)).run.state).toBe('completed');
    await t.db.delete(repairRequests);
  });

  it('downloads nothing when the show has no usable spare episode', async () => {
    s.put([105], content('FIVE', 1, '20:00'));
    s.put([106], content('SIX', 2, '20:01'));
    const runId = await press();
    await pass();
    const { run, attempts } = await read(runId);
    expect(run.state).toBe('not_fixed');
    expect(run.outcomeReason).toContain('no spare episode');
    expect(attempts).toEqual([]);
    expect(s.sent).toEqual([]);
  });
});

describe('the general failure table', () => {
  it('waits while Sonarr is down, and ends not_fixed after 24 hours', async () => {
    const runId = await press();
    s.down = true;
    const waiting = await pass();
    expect(waiting).toMatchObject({ state: 'diagnosing', ended: false });
    clock += 24 * 60 * MIN;
    await pass();
    // It says that the current file is still there, so it does not end before that was read.
    expect((await read(runId)).run).toMatchObject({ finishedAt: null, ending: { state: 'not_fixed' } });
    s.down = false;
    await pass();
    expect((await read(runId)).run.state).toBe('not_fixed');
  });

  it('does not end while its own download cannot be removed, however long that takes', async () => {
    const runId = await held();
    s.down = true;
    clock += 25 * 60 * MIN;
    for (let i = 0; i < 5; i += 1) await pass();
    expect((await read(runId)).run).toMatchObject({ finishedAt: null, ending: { state: 'not_fixed' } });
    s.down = false;
    await pass();
    expect((await read(runId)).run.state).toBe('not_fixed');
    expect(s.jobs).toEqual([]);
    untouched();
  });

  it('lets only one of two workers act', async () => {
    const runId = await press();
    await Promise.all([advanceEpisodeFixRuns(deps({ owner: 'a' })), advanceEpisodeFixRuns(deps({ owner: 'b' }))]);
    expect(sent('POST /release')).toHaveLength(1);
    expect((await read(runId)).attempts).toHaveLength(1);
  });

  it('joins a second press to the open run', async () => {
    expect(await press()).toBe(await press());
  });

  it('removes a download that Sonarr recorded on the wrong episode, and takes the next release', async () => {
    const runId = await press();
    s.recordGrabOn = [106];
    await pass({ maxSteps: 3 });
    await pass({ maxSteps: 1 }); // Sonarr lists it now.
    expect(s.jobs).toEqual([]);
    s.recordGrabOn = null;
    const { attempts, run } = await toEnd(runId);
    expect(attempts.map((a) => a.outcome)).toEqual(['failed', 'used']);
    expect(run.state).toBe('completed');
  });

  it('takes the next release when Sonarr refuses one, without a wait', async () => {
    const runId = await press();
    s.refuse.add('grab');
    await pass({ maxSteps: 3 });
    s.refuse.clear();
    expect((await toEnd(runId)).attempts.map((a) => a.outcome)).toEqual(['failed', 'used']);
  });

  it('tries the staging import once more, then the next release', async () => {
    const runId = await held();
    s.refuse.add('copy'); // Sonarr says completed, successful; nothing is on P.
    await pass();
    const { attempts } = await read(runId);
    expect(attempts[0]!.calls.filter((c) => c.kind === 'stage')).toHaveLength(2);
    expect(attempts[0]).toMatchObject({ outcome: 'failed' });
    expect(s.jobs.map((j) => j.downloadId)).toEqual([nzo('g2')]);
    expect(s.blocked).toEqual([]);
    s.refuse.clear();
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  it('ends superseded when someone repaired E by hand before the exchange, and removes only its own copy', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    promise = false;
    s.disk.delete(OLD_PATH);
    s.put([E], content('BY HAND', 3_333, '23:00'));
    expect((await toEnd(runId)).run.state).toBe('superseded');
    expect(s.holds(E)).toBe('BY HAND');
    expect(s.holds(P)).toBeNull();
    expect(swaps()).toEqual([]);
  });

  it('ends needs_staff, with nothing deleted, when a third file appears during the exchange', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    s.between = () => {
      s.put([E], content('THIRD', 3_333, '23:00'), '/tv/Some Show/Season 01/Third.mkv');
    };
    await pass();
    const { run } = await read(runId);
    expect(run.state).toBe('needs_staff');
    expect(['OLD', 'NEW1', 'THIRD'].map((w) => s.onDisk(w).length)).toEqual([1, 1, 1]);
    expect(run.outcomeReason).toContain('The episode has another file, and the spare episode has no file.');
    expect(run.report).toContain('needs a person');
  });

  it.each([['does nothing', true], ['does nothing', false], ['stops inside', true], ['stops inside', false]])('keeps the old file on the episode when the first command never works, and takes the next release (it %s, a scan finds anything: %s)', async (how, scans) => {
    const runId = await press();
    await before(runId, 'exchanging');
    if (!scans) s.refuse.add('scan');
    if (how === 'does nothing') s.refuse.add(`link:${E}`);
    for (let i = 0; i < 2; i += 1) {
      if (how === 'stops inside') s.crash = 'inside';
      while (swaps().length <= i) await pass({ maxSteps: 1 });
      s.restart();
      expect([s.holds(E), s.qualityOf(E)]).toEqual(['OLD', 'Bluray-2160p Remux v99 r99']);
    }
    s.refuse.delete(`link:${E}`);
    s.refuse.delete('scan');
    const { run, attempts } = await toEnd(runId);
    expect(attempts.map((a) => a.outcome)).toEqual(['failed', 'used']);
    expect(run.state).toBe('completed');
    expect(s.onDisk('NEW1')).toEqual([]);
  });

  it('keeps the old file on the episode when the new one is gone from the disk, and does not block the release', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    // The new file's bytes are gone from the disk; Sonarr's record of it is not.
    s.disk.delete(P_PATH);
    await pass();
    expect(s.holds(E)).toBe('OLD');
    expect(s.onDisk('OLD')).toEqual([OLD_PATH]);
    const { attempts } = await read(runId);
    expect(attempts[0]!.calls.map((c) => c.kind).filter((k) => k === 'exchange' || k === 'undo')).toEqual(['exchange', 'exchange']);
    const end = await toEnd(runId);
    expect(end.attempts.map((a) => a.outcome)).toEqual(['failed', 'used']);
    expect(end.run.state).toBe('completed');
    expect(s.blocked).not.toContain(s.releases[0]!.title);
  });

  it('ends needs_staff when the second command never works, and keeps both files', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    s.refuse.add(`link:${P}`);
    const { run, attempts } = await toEnd(runId);
    expect(attempts[0]!.calls.map((c) => c.kind).filter((k) => /exchange|park|undo/.test(k))).toEqual(['exchange', 'park', 'park']);
    expect(run).toMatchObject({ state: 'needs_staff', outcomeReason: expect.stringContaining('The old file is on the disk without a place in Sonarr. Nothing was deleted.') as string });
    expect(s.holds(E)).toBe('NEW1');
    expect(s.onDisk('OLD')).toEqual([OLD_PATH]);
  });

  it('ends needs_staff, with nothing deleted, when the old file cannot be put back either', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    s.refuse.add('scan'); // It would find the old file.
    for (let i = 0; i < 2; i += 1) {
      // Sonarr's housekeeping runs right after the new file's record is written, and drops it. The episode then has the id of nothing.
      s.beforeWrite = (write) => void (write === 'link' && s.housekeeping());
      await pass({ maxSteps: 1 });
    }
    s.beforeWrite = null;
    s.refuse.add(`link:${E}`);
    const { run, attempts } = await toEnd(runId);
    expect(run).toMatchObject({ state: 'needs_staff', outcomeReason: expect.stringContaining('could not be put back') as string });
    expect(attempts[0]!.calls.map((c) => c.kind).filter((k) => /exchange|undo|delete/.test(k))).toEqual(['exchange', 'exchange', 'undo', 'undo']);
    expect([s.holds(E), s.holds(P)]).toEqual(['DANGLING', null]);
    expect(s.onDisk('OLD')).toEqual([OLD_PATH]);
    expect(s.onDisk('NEW1')).toHaveLength(1);
  });

  it.each([['12 seconds', 0.2], ['3 minutes', 3], ['an hour', 60], ['three days', 3 * 24 * 60]])('never leaves the episode without a file when the disk goes away at the exchange for %s: both files lie in the folder of the show, and nothing is moved', async (_, minutes) => {
    const runId = await press();
    await before(runId, 'exchanging');
    const real = s.fetch;
    let from: number | null = null;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      if (from === null && init.method === 'POST' && String(init.body ?? '').includes('ManualImport')) {
        from = clock;
        s.folderGone = true;
        s.refuse.add(`link:${E}`).add(`link:${P}`).add('scan');
      } else if (from !== null && clock - from >= minutes * MIN) {
        s.folderGone = false;
        s.refuse.clear();
        s.fetch = real;
      }
      return real(input as never, init);
    }) as typeof fetch;
    for (let i = 0; i < 2500 && !(await read(runId)).run.finishedAt; i += 1) {
      s.finish();
      await pass({}, true);
      expect(['OLD', 'NEW1', 'NEW2', 'NEW3']).toContain(s.holds(E));
      // Every two minutes at first. After an hour away, every hour.
      if (from !== null && clock - from > 62 * MIN) clock += 58 * MIN;
    }
    s.fetch = real;
    const { run } = await read(runId);
    // Back soon: the next release does it. Away for longer: the old file stays.
    expect([run.state, s.holds(E)]).toEqual(minutes < 30 ? ['completed', 'NEW2'] : ['not_fixed', 'OLD']);
  });

  it('retries the delete of the old file after a fresh read, and tells staff after 24 hours', async () => {
    const runId = await press();
    s.refuse.add('delete');
    const { run, attempts } = await toEnd(runId);
    expect(run.state).toBe('needs_staff');
    expect(s.holds(E)).toBe('NEW1');
    expect(s.onDisk('OLD')).toEqual([OLD_PATH]);
    const kinds = attempts[0]!.calls.map((c) => c.kind);
    expect(kinds.filter((k) => k === 'delete_old').length).toBeGreaterThan(5);
    expect(kinds.filter((k) => k === 'rescan')).toHaveLength(kinds.filter((k) => k === 'delete_old').length);
    expect(clock - run.createdAt.getTime()).toBeGreaterThan(FIX_CLEANING_MS);
  });

  it('retries the rename hourly, and completes with a word to staff after 24 hours', async () => {
    const runId = await press();
    s.refuse.add('rename');
    const { run, attempts } = await toEnd(runId);
    expect(run.state).toBe('completed');
    expect(run.report).toContain('could not be renamed');
    const renames = attempts[0]!.calls.filter((c) => c.kind === 'rename').length;
    expect(renames).toBeGreaterThan(20);
    expect(renames).toBeLessThan(27);
    expect(s.holds(E)).toBe('NEW1');
  });

  it('excludes the first replacement and compares lengths when Fix is pressed again', async () => {
    s.releases = [release(1)];
    await toEnd(await press());
    s.releases = [release(1), release(2), release(3, { content: content('NEW3', 5_000_000, '31:00') })]; // 2 is as long as 1.
    const { run, attempts } = await toEnd(await press());
    expect(attempts.map((a) => [a.releaseTitle.slice(-4), a.outcome])).toEqual([['NEW2', 'rejected'], ['NEW3', 'used']]);
    expect(attempts[0]!.checks).toMatchObject({ failed: [{ check: 'runtime' }] });
    expect(run.state).toBe('completed');
  });

  it('replaces a file with a Dolby Vision picture only by one with a fallback, and asks for none that says it has none', async () => {
    s = new StubSonarr({ 1: [1, 2, 3, 4, 5, 6].map((n) => ({ n, title: `The Story ${n}`, ...(n < 5 ? { content: content(n === 3 ? 'OLD' : `F${n}`, 1_000_000 + n * 100_000, `2${n}:01`, n === 3 ? { range: 'DV' } : {}) } : {}) })) });
    s.now = () => new Date(clock);
    const named = (n: number, tags: string, range: string | null) => release(n, { title: `Some.Show.S01E03.1080p.WEB-DL.${tags}.H.265-NEW${n}`, content: content(`NEW${n}`, 2_000_000 + n, '25:00', { range }) });
    s.releases = [named(1, 'DV', 'DV'), named(2, 'DV.HDR', 'DV'), named(3, 'DV.HDR', null), named(4, 'DV.HDR', 'DV HDR10')];
    const { run, attempts } = await toEnd(await press());
    expect(run).toMatchObject({ state: 'completed', diagnosis: { cause: 'dolby_vision_only' } });
    expect(attempts.map((a) => [a.releaseTitle.slice(-4), a.outcome])).toEqual([['NEW2', 'rejected'], ['NEW3', 'rejected'], ['NEW4', 'used']]);
    // Sonarr could not read the picture of the second: for this cause that is not good enough.
    for (const a of attempts.slice(0, 2)) expect(a.checks).toMatchObject({ failed: [{ check: 'picture' }] });
    expect(s.blocked).toEqual([1, 2].map((i) => s.releases[i]!.title));
  });

  it('takes a release of the same group first when Sonarr lists it first and only the Dolby Vision picture is wrong, and last otherwise', async () => {
    for (const [range, first] of [['DV', 'NEW1'], ['', 'NEW2']] as const) {
      for (const table of [episodeFixAttempts, episodeFixRuns, ledgerEvents, fixRequests, notificationOutbox, tickets]) await t.db.delete(table);
      fresh();
      Object.assign(s.disk.get(OLD_PATH)!, { range });
      s.releases = [release(1, { group: 'GRP', quality: 'WEBDL-720p' }), release(2)];
      const { run, attempts } = await toEnd(await press());
      expect(attempts.map((a) => [a.releaseTitle.slice(-4), a.outcome])).toEqual([[first, 'used']]);
      expect(run.state).toBe('completed');
    }
  });

  it('keeps the old file and says why when every release has a Dolby Vision picture only', async () => {
    s.releases = [1, 2].map((n) => release(n, { title: `Some.Show.S01E03.1080p.WEB-DL.DV.H.265-NEW${n}` }));
    const { run, attempts } = await toEnd(await press());
    expect(attempts).toEqual([]);
    expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: 'No other release can be used (2 were found, of which 2 say Dolby Vision and no HDR, which many screens cannot show).' });
    untouched();
  });

  it('turns a copy away that is far too long for the show, keeps the old file, and does not block the release for it', async () => {
    s.minutes = 23;
    s.releases = [release(1, { content: content('NEW1', 9_000_000, '59:26') })];
    const { run, attempts } = await toEnd(await press());
    expect(attempts.map((a) => a.outcome)).toEqual(['rejected']);
    expect(attempts[0]!.checks).toMatchObject({ failed: [{ check: 'length', text: expect.stringContaining('Another show may be in it') as string }] });
    expect(run).toMatchObject({ state: 'not_fixed', report: expect.stringContaining('It is far too long: 3566 seconds') as string });
    expect(s.blocked).toEqual([]);
    untouched();
  });

  const SEASON = ['Alpha Rising', 'Bravo Falls', 'Search Committee', 'Delta Waters', 'Echo Chamber', 'Foxtrot Dance', 'Golf Trip', 'Hotel Lobby'];
  /** Six files of 20 to 22 minutes, S01E03's of `runTime`, in a show that has 22 minutes in Sonarr. `others`: other lengths, by number. */
  const long = (runTime: string, others: Record<number, string> = {}, files = 6) => {
    s = new StubSonarr({ 1: [...SEASON, ...(files > 6 ? ['India Ink', 'Juliet Moon'] : [])].map((title, i) => ({ n: i + 1, title, ...(i < files ? { content: content(i === 2 ? 'OLD' : `F${i + 1}`, 1_000_000 + i * 100_000, i === 2 ? runTime : (others[i + 1] ?? `2${i % 3}:01`)) } : {}) })) });
    s.now = () => new Date(clock);
    s.minutes = 22;
  };
  const named = (n: number, runTime: string) => release(n, { title: `Some.Show.S01E03.Search.Committee.1080p.WEB-DL-NEW${n}`, content: content(`NEW${n}`, 2_000_000 + n, runTime) });

  const stillThere = () => {
    expect(s.holds(E)).toBe('OLD');
    expect([107, 108].map((id) => s.holds(id))).toEqual([null, null]);
  };

  it('puts no half of a long episode in its place: when a copy is far too long as well, the old file stays and a person looks', async () => {
    long('50:30');
    s.releases = [named(1, '50:29'), named(2, '21:30')];
    const { run, attempts } = await toEnd(await press({ requesterId: viewer }));
    expect(attempts.map((a) => [a.releaseTitle.slice(-4), a.outcome])).toEqual([['NEW1', 'rejected']]);
    expect(run).toMatchObject({ state: 'not_fixed', diagnosis: { cause: 'much_longer_than_the_others' }, outcomeReason: expect.stringContaining('may really be that long') as string });
    expect(s.blocked).toEqual([]);
    stillThere();
    expect((await t.db.select().from(tickets)).map((x) => x.body)).toEqual([expect.stringContaining('So it may be fine and only long.')]);
    // A second press within 30 days knows of that copy, and downloads nothing.
    const again = await toEnd(await press());
    expect(again).toMatchObject({ attempts: [], run: { state: 'not_fixed', outcomeReason: expect.stringContaining('may really be that long') as string } });
    stillThere();
  });

  describe('the language of the new copy', () => {
    /** `languages`: what Sonarr reads from the name. `audio`: the tracks in the file. */
    const spoken = (n: number, languages: string[], audio: string, tag = '') => release(n, { title: `Some.Show.S01E03.The.Third.Story.${tag}1080p.WEB-DL-NEW${n}`, languages, content: content(`NEW${n}`, 2_000_000 + n, '25:00', { audio }) });
    const heard = (audio: string) => {
      for (const f of s.disk.values()) f.audio = audio;
    };
    const ends = (attempts: Array<{ releaseTitle: string; outcome: string | null }>) => attempts.map((a) => [a.releaseTitle.slice(-4), a.outcome]);

    it('is never Swedish for an English show: the run ends with the old file and says why', async () => {
      s.releases = [spoken(1, ['Swedish'], 'swe', 'SWEDiSH.')];
      const { run, attempts } = await toEnd(await press({ requesterId: viewer }));
      expect(attempts).toEqual([]);
      expect(run).toMatchObject({ state: 'not_fixed', diagnosis: { cause: 'nothing_found', needsLanguages: ['eng'] }, outcomeReason: 'No other release can be used (1 were found, of which 1 is only in a language that people here could not follow).' });
      expect((await t.db.select().from(tickets)).map((x) => x.body)).toEqual([expect.stringContaining('At least one other copy was no use, because it does not have the language this episode needs.')]);
      untouched();
    });

    it('is read from the tracks of the copy, whatever the name says, and a track without a label is only noted', async () => {
      s.releases = [spoken(1, ['English'], 'swe'), spoken(2, ['English'], 'swe/und'), spoken(3, ['English'], 'eng')];
      const { run, attempts } = await toEnd(await press());
      expect(ends(attempts)).toEqual([['NEW1', 'rejected'], ['NEW2', 'used']]);
      expect(attempts[0]!.checks).toMatchObject({ failed: [{ check: 'language', text: 'Its sound is in Swedish, not in English.' }] });
      expect(attempts[1]!.checks).toMatchObject({ failed: [], notes: [expect.stringContaining('no language label')] });
      expect(run.state).toBe('completed');
      expect(s.blocked).toEqual([s.releases[0]!.title]);
    });

    it('stays English for a dubbed show: DUAL before a name that says nothing, which Sonarr calls Japanese as well', async () => {
      s.originalLanguage = 'Japanese';
      heard('eng/jpn');
      s.releases = [spoken(1, ['Japanese'], 'jpn'), spoken(2, ['Swedish'], 'swe'), spoken(3, ['Japanese'], 'jpn/eng', 'DUAL.')];
      const { run, attempts } = await toEnd(await press());
      expect(ends(attempts)).toEqual([['NEW3', 'used']]);
      expect(run).toMatchObject({ state: 'completed', diagnosis: { needsLanguages: ['eng'] } });
    });

    it('keeps the English file when only the Japanese is left, and tells staff', async () => {
      s.originalLanguage = 'Japanese';
      heard('eng/jpn');
      s.releases = [spoken(1, ['Japanese'], 'jpn')];
      const { run, attempts } = await toEnd(await press({ requesterId: viewer }));
      expect(ends(attempts)).toEqual([['NEW1', 'rejected']]);
      expect(run).toMatchObject({ state: 'not_fixed', report: expect.stringContaining('Its sound is in Japanese, not in English.') as string });
      expect((await t.db.select().from(tickets)).map((x) => x.body)).toEqual([expect.stringContaining('At least one other copy was no use, because it does not have the language this episode needs.')]);
      untouched();
    });

    it('takes copies whose English is labelled in two letters or with a region', async () => {
      for (const audio of ['en', 'en-US']) {
        for (const table of [episodeFixAttempts, episodeFixRuns, ledgerEvents, fixRequests, notificationOutbox, tickets]) await t.db.delete(table);
        fresh();
        s.releases = [spoken(1, ['English'], audio)];
        const { run, attempts } = await toEnd(await press());
        expect([audio, run.state, ends(attempts), s.blocked]).toEqual([audio, 'completed', [['NEW1', 'used']], []]);
      }
    });

    it('does not spend its three downloads on names that say nothing while one says English, an upscale included', async () => {
      s.originalLanguage = 'Japanese';
      heard('jpn/eng');
      s.releases = [...[1, 2, 3].map((n) => spoken(n, ['Japanese'], 'jpn')), spoken(4, ['English'], 'eng', 'UPSCALED.')];
      const { run, attempts } = await toEnd(await press());
      expect(ends(attempts)).toEqual([['NEW4', 'used']]);
      expect(run.state).toBe('completed');
    });

    it("takes the show's own language where the file has that", async () => {
      s.originalLanguage = 'Japanese';
      heard('jpn');
      for (const f of s.disk.values()) f.range = 'DV';
      s.releases = [spoken(1, ['Japanese'], 'jpn')];
      const { run, attempts } = await toEnd(await press());
      expect(ends(attempts)).toEqual([['NEW1', 'used']]);
      expect(run).toMatchObject({ state: 'completed', diagnosis: { cause: 'dolby_vision_only', needsLanguages: ['eng', 'jpn'] } });
    });

    it('is English in place of another show, when that is what the other files have, whatever language Sonarr gives the show', async () => {
      long('50:30');
      s.originalLanguage = 'German';
      s.disk.get(OLD_PATH)!.audio = 'ger';
      s.releases = [1, 2].map((n) => ({ ...named(n, '21:30'), languages: ['German'] }));
      s.releases[0]!.content.audio = 'ger';
      const { run, attempts } = await toEnd(await press());
      expect(ends(attempts)).toEqual([['NEW1', 'rejected'], ['NEW2', 'used']]);
      expect(run).toMatchObject({ state: 'completed', diagnosis: { cause: 'much_longer_than_the_others', needsLanguages: ['eng'] } });
    });
  });

  describe('another show of the same name', () => {
    const NAMESAKE = { arrItemId: 78, tvdbId: 2, title: 'Some Show (2024)', sortTitle: 'some show 2024', year: 2024, monitored: true, qualityProfileId: 1, qualityProfileName: 'Any', rootFolder: '/tv', onDiskFileCount: 3 };
    beforeEach(async () => {
      await upsertMediaItemsBatch({ db: t.db, arrKind: 'sonarr', items: [NAMESAKE] });
      // 1.8 times this show's length: not far too long by itself. S01E01 is the other show too.
      long('39:36', { 1: '40:10' });
      s.namesake = { id: 78, files: [[1, 1, '40:10'], [1, 2, '38:47'], [1, 3, '39:36']] };
    });
    afterEach(async () => {
      await t.db.delete(mediaItems).where(eq(mediaItems.arrItemId, 78));
    });

    it('is replaced by a copy that is named for the episode and as long as this show', async () => {
      s.releases = [release(1, { title: 'Some.Show.S01E03.1080p.WEB-DL-NEW1', content: content('NEW1', 2_000_001, '39:35') }), named(2, '21:30')];
      const { run, attempts } = await toEnd(await press());
      expect(run).toMatchObject({ state: 'completed', diagnosis: { cause: 'another_show_of_the_same_name', wrongContent: true } });
      expect(attempts.map((a) => [a.releaseTitle.slice(-4), a.outcome])).toEqual([['NEW2', 'used']]);
      expect(s.holds(E)).toBe('NEW2');
    });

    it('ends for a person, with the old file, when a named copy is that long as well', async () => {
      s.releases = [named(1, '39:50'), named(2, '21:30')];
      const { run, attempts } = await toEnd(await press({ requesterId: viewer }));
      expect(attempts.map((a) => (a.checks as { failed: Array<{ check: string }> }).failed.map((f) => f.check))).toEqual([['length']]);
      expect(run).toMatchObject({ state: 'not_fixed', ending: { longAfterAll: true } });
      expect(s.blocked).toEqual([]);
      stillThere();
    });

    it('is that show again where most files of the show are: four of seven', async () => {
      long('39:36', { 1: '40:10', 2: '38:47', 4: '39:01' }, 7);
      s.namesake = { id: 78, files: [[1, 1, '40:10'], [1, 2, '38:47'], [1, 3, '39:36'], [1, 4, '39:01']] };
      s.releases = [named(1, '39:50')];
      const { run, attempts } = await toEnd(await press());
      expect(attempts.map((a) => (a.checks as { failed: Array<{ check: string }> }).failed.map((f) => f.check))).toEqual([['length']]);
      expect(run).toMatchObject({ state: 'not_fixed', diagnosis: { cause: 'another_show_of_the_same_name' }, ending: { longAfterAll: true } });
      expect([E, 107, 108, 109, 110].map((id) => s.holds(id))).toEqual(['OLD', 'F7', null, null, null]);
    });

    it('is not taken from one file: it is this show\'s own long episode as well as the other\'s', async () => {
      long('39:36');
      s.releases = [named(1, '39:50')];
      expect((await toEnd(await press())).run).toMatchObject({ state: 'completed', diagnosis: { cause: 'nothing_found', couldNotTell: expect.arrayContaining([expect.stringContaining('Play it.')]) as string[] } });
    });

    it('is checked for in the copy of a run that began without this cause, and the run keeps what it had noted', async () => {
      s.releases = [named(1, '39:50'), named(2, '21:30')];
      const runId = await press({ requesterId: viewer });
      await before(runId, 'choosing');
      const noted = { oldGrabId: 4711, searchAgainAt: '2026-12-29T10:00:00.000Z' };
      await t.db.update(episodeFixRuns).set({ diagnosis: { ...(await read(runId)).run.diagnosis, ...noted, cause: 'nothing_found', wrongContent: false } }).where(eq(episodeFixRuns.id, runId));
      const { run, attempts } = await toEnd(runId);
      expect(attempts.map((a) => (a.checks as { failed: Array<{ check: string }> }).failed.map((f) => f.check))).toEqual([['length']]);
      expect(run).toMatchObject({ state: 'not_fixed', diagnosis: { ...noted, cause: 'another_show_of_the_same_name', wrongContent: true }, ending: { longAfterAll: true } });
      stillThere();
    });

    it('does not let the files of the other show say which language this one needs', async () => {
      for (const others of [[[1, 1, '40:10'], [1, 2, '38:47'], [1, 3, '39:36'], [1, 4, '39:01'], [1, 5, '41:17']], [[1, 1, '40:10'], [1, 2, '38:47'], [1, 4, '39:01'], [1, 5, '41:17']]] as Array<Array<[number, number, string]>>) {
        for (const table of [episodeFixAttempts, episodeFixRuns, ledgerEvents, fixRequests, notificationOutbox, tickets]) await t.db.delete(table);
        // Five of eight files are the English show; the three right ones are Japanese.
        long('39:36', { 1: '40:10', 2: '38:47', 4: '39:01', 5: '41:17' }, 8);
        s.originalLanguage = 'Japanese';
        for (const f of s.disk.values()) if (['F6', 'F7', 'F8'].includes(f.what)) f.audio = 'jpn';
        s.namesake = { id: 78, files: [[1, 1, '40:10'], [1, 2, '38:47'], [1, 3, '39:36'], [1, 4, '39:01'], [1, 5, '41:17']] };
        s.releases = [{ ...named(1, '21:30'), languages: ['Japanese'] }];
        s.releases[0]!.content.audio = 'jpn';
        const runId = await press();
        await before(runId, 'choosing');
        expect((await read(runId)).run.diagnosis).toMatchObject({ cause: 'another_show_of_the_same_name', needsLanguages: ['eng', 'jpn'] });
        // The second time this file has lost its counterpart, so the cause is only known from the run.
        s.namesake.files = others;
        const { run, attempts } = await toEnd(runId);
        expect(run).toMatchObject({ state: 'completed', diagnosis: { cause: 'another_show_of_the_same_name', needsLanguages: ['eng', 'jpn'] } });
        expect(attempts.map((x) => x.outcome)).toEqual(['used']);
      }
    });

    it('gets the language check in a run that an older image began, which saved none', async () => {
      s.releases = [named(1, '21:30'), named(2, '21:31')];
      s.releases[0]!.content.audio = 'swe';
      const runId = await press();
      await before(runId, 'choosing');
      await t.db.update(episodeFixRuns).set({ diagnosis: { ...(await read(runId)).run.diagnosis, needsLanguages: [] } }).where(eq(episodeFixRuns.id, runId));
      const { run, attempts } = await toEnd(runId);
      expect(attempts.map((a) => (a.checks as { failed: Array<{ check: string }> }).failed.map((f) => f.check))).toEqual([['language'], []]);
      expect(run).toMatchObject({ state: 'completed', diagnosis: { cause: 'another_show_of_the_same_name', needsLanguages: ['eng'] } });
    });

    it('stays known for the file when the other files that showed it are repaired meanwhile', async () => {
      s.releases = [named(1, '39:50')];
      const runId = await press();
      await before(runId, 'choosing');
      s.namesake = { id: 78, files: [[1, 2, '38:47'], [1, 3, '39:36'], [1, 4, '39:01']] };
      const { run, attempts } = await toEnd(runId);
      expect(attempts.map((a) => (a.checks as { failed: Array<{ check: string }> }).failed.map((f) => f.check))).toEqual([['length']]);
      // The plan did not find the other show by itself any more, and still says which language the copy needs.
      expect(run).toMatchObject({ state: 'not_fixed', diagnosis: { cause: 'another_show_of_the_same_name', needsLanguages: ['eng'] } });
      stillThere();
    });

    it('stays known for the choice of the release too, when the other show has left Sonarr', async () => {
      s.releases = [release(1, { title: 'Some.Show.S01E03.1080p.WEB-DL-NEW1', content: content('NEW1', 2_000_001, '21:30') })];
      const runId = await press();
      await before(runId, 'choosing');
      s.namesake!.gone = true;
      const { run, attempts } = await toEnd(runId);
      // Its name does not say this episode's title.
      expect(attempts).toEqual([]);
      expect(run).toMatchObject({ state: 'not_fixed', diagnosis: { cause: 'another_show_of_the_same_name', wrongContent: true }, outcomeReason: expect.stringContaining('No other release can be used') as string });
      stillThere();
    });

    it('stays known when the file would otherwise need something else than a new copy', async () => {
      s.put([E], content('OLD', 1_200_000, '39:36', { audio: 'fre/eng' }));
      s.releases = [named(1, '21:30')];
      const runId = await press();
      await before(runId, 'choosing');
      expect((await read(runId)).run.diagnosis.cause).toBe('another_show_of_the_same_name');
      s.namesake!.gone = true;
      const { run, attempts } = await toEnd(runId);
      expect(attempts.map((a) => a.outcome)).toEqual(['used']);
      expect(run).toMatchObject({ state: 'completed', diagnosis: { cause: 'another_show_of_the_same_name' } });
    });

    it('gives way when the whole show turns out to be filed wrong before the next copy is chosen', async () => {
      s.releases = [named(1, '21:30')];
      const runId = await press();
      await before(runId, 'choosing');
      expect((await read(runId)).run.diagnosis.cause).toBe('another_show_of_the_same_name');
      for (const e of s.episodes.filter((x) => x.episodeFileId !== 0 && x.id !== E)) s.put([e.id], s.records.find((r) => r.id === e.episodeFileId)!.what, `/tv/Some Show/Season 01/Other Show (1999) - S01E0${e.episodeNumber} - Unrelated Words.mkv`);
      const { run, attempts } = await toEnd(runId);
      expect(attempts).toEqual([]);
      expect(run).toMatchObject({ state: 'not_fixed', diagnosis: { cause: 'show_filed_wrong' } });
    });

    it('is not known when Sonarr no longer has the other show, and that stops nothing', async () => {
      s.namesake!.gone = true;
      s.releases = [named(2, '21:30')];
      expect((await toEnd(await press())).run).toMatchObject({ state: 'completed', diagnosis: { cause: 'nothing_found' } });
    });
  });

  it.each(['at once', 'while the next copy is chosen'])('downloads nothing for a show whose files are nearly all another show, seen %s', async (when) => {
    long('21:01');
    s.releases = [named(1, '21:30')];
    // The file of the run itself keeps its name in the second case, or the run would end for that.
    const later = when !== 'at once';
    const misfiled = () => {
      for (const e of s.episodes.filter((x) => x.episodeFileId !== 0 && (!later || x.id !== E))) s.put([e.id], s.records.find((r) => r.id === e.episodeFileId)!.what, `/tv/Some Show/Season 01/Other Show (1999) - S01E0${e.episodeNumber} - Unrelated Words.mkv`);
    };
    if (!later) misfiled();
    const runId = await press({ requesterId: viewer });
    if (later) {
      await before(runId, 'choosing');
      expect((await read(runId)).run.diagnosis.cause).toBe('nothing_found');
      misfiled();
    }
    const { run, attempts } = await toEnd(runId);
    expect(attempts).toEqual([]);
    expect(run).toMatchObject({ state: 'not_fixed', diagnosis: { cause: 'show_filed_wrong' }, outcomeReason: expect.stringContaining('put the whole show right') as string, report: expect.stringContaining('Other Show (1999)') as string });
    expect(s.sent).toEqual([]);
    expect((await t.db.select().from(tickets)).map((x) => x.body)).toEqual([
      'Fix could not repair this episode, and nothing was downloaded. The current copy is still there. Nearly all episodes of this show are another show, not only this one. Another copy of one episode would not help. An admin has to put the whole show right. The details are on the Fixes page for admins.',
    ]);
  });

  it('counts a copy that is far too long and has a Dolby Vision picture only', async () => {
    long('50:30');
    // Its picture is Dolby Vision only, and its name does not say so.
    s.releases = [{ ...named(1, '50:29'), content: content('NEW1', 2_000_001, '50:29', { range: 'DV' }) }, named(2, '21:30')];
    const { run, attempts } = await toEnd(await press());
    expect(attempts.map((a) => (a.checks as { failed: Array<{ check: string }> }).failed.map((f) => f.check))).toEqual([['length', 'picture']]);
    expect(run).toMatchObject({ state: 'not_fixed', keepMark: { kept: false }, outcomeReason: expect.stringContaining('may really be that long') as string });
    // Its picture is why Sonarr blocks it. The old file has no mark left, and the spare episodes hold nothing.
    expect(s.blocked).toEqual([s.releases[0]!.title]);
    expect(s.records.filter((r) => r.quality.revision.version === 99)).toEqual([]);
    stillThere();
  });

  it('goes on after a copy that is far too long and names another episode as well: that one holds two', async () => {
    long('50:30');
    s.releases = [{ ...named(1, '50:29'), inner: 'Some.Show.S01E03E04.1080p.WEB-DL-NEW1' }, named(2, '21:30')];
    const { run, attempts } = await toEnd(await press());
    expect((attempts[0]!.checks as { failed: Array<{ check: string }> }).failed.map((f) => f.check)).toEqual(['length', 'name']);
    expect(attempts.map((a) => [a.releaseTitle.slice(-4), a.outcome])).toEqual([['NEW1', 'rejected'], ['NEW2', 'used']]);
    expect(run.state).toBe('completed');
  });

  it('counts it on a repeat press too, where it is also as long as the copy of the last press', async () => {
    long('50:30');
    s.minutes = undefined; // Sonarr has no minutes for the show yet, so nothing is too long.
    s.releases = [named(1, '50:29')];
    expect((await toEnd(await press())).run.state).toBe('completed');
    s.minutes = 22;
    s.releases = [named(1, '50:29'), named(2, '50:28'), named(3, '21:30')];
    const { run, attempts } = await toEnd(await press());
    expect(attempts.map((a) => (a.checks as { failed: Array<{ check: string }> }).failed.map((f) => f.check))).toEqual([['runtime', 'length']]);
    expect(run).toMatchObject({ state: 'not_fixed', diagnosis: { cause: 'much_longer_than_the_others', repeat: true }, outcomeReason: expect.stringContaining('may really be that long') as string });
    expect(s.holds(E)).toBe('NEW1');
  });

  it('does not count the current file again, and says that the episode may be that long after the last copy too', async () => {
    const again = (n: number) => ({ ...named(n, '50:30'), content: content('OLD', 1_200_000, '50:30') });
    for (const [third, end] of [['21:30', 'completed'], ['50:29', 'not_fixed']] as const) {
      for (const table of [episodeFixAttempts, episodeFixRuns, ledgerEvents, fixRequests, notificationOutbox, tickets]) await t.db.delete(table);
      long('50:30');
      s.releases = [again(1), again(2), named(3, third)];
      const { run, attempts } = await toEnd(await press());
      expect(attempts.map((a) => (a.checks as { sameAsCurrent: boolean }).sameAsCurrent)).toEqual([true, true, false]);
      expect(run.state).toBe(end);
      if (end === 'not_fixed') {
        expect(run.outcomeReason).toContain('may really be that long');
        stillThere();
      }
    }
  });

  it('replaces a file that is far too long when the first copy has the usual length', async () => {
    long('59:26');
    s.releases = [named(1, '21:30'), named(2, '59:27')];
    const { run, attempts } = await toEnd(await press());
    expect(attempts.map((a) => [a.releaseTitle.slice(-4), a.outcome])).toEqual([['NEW1', 'used']]);
    expect(run.state).toBe('completed');
  });

  it("goes by the episode's own minutes and by Sonarr's word for a finale, for the file and for a copy", async () => {
    for (const own of [{ runtime: 50 }, { finaleType: 'midseason' }]) {
      for (const table of [episodeFixAttempts, episodeFixRuns, ledgerEvents, fixRequests, notificationOutbox, tickets]) await t.db.delete(table);
      long('50:30');
      Object.assign(s.ep(E), own);
      s.releases = [named(1, '50:29')];
      const { run, attempts } = await toEnd(await press());
      expect(attempts.map((a) => a.outcome)).toEqual(['used']);
      expect(run).toMatchObject({ state: 'completed', diagnosis: { cause: 'nothing_found' } });
    }
  });

  it('asks for no release that is too big for the length, and says so', async () => {
    long('22:01');
    s.releases = [{ ...named(1, '22:00'), content: content('NEW1', 6_000_000_000, '22:00') }];
    const { run, attempts } = await toEnd(await press());
    expect(attempts).toEqual([]);
    expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: 'No other release can be used (1 were found, of which 1 is too big for an episode of this length).' });
    stillThere();
  });

  it('says that the episode may be right already when every copy is the current file again', async () => {
    s.releases = [1, 2, 3, 4].map((n) => release(n, { content: content('OLD', 1_300_000, '23:03') }));
    const { run, attempts } = await toEnd(await press());
    expect(run.state).toBe('not_fixed');
    expect(attempts).toHaveLength(3); // Three downloads per press.
    expect(run.outcomeReason).toContain('may be right already');
    expect(s.blocked).toEqual([]); // The releases may be right too.
    untouched();
  });

  it('downloads at most 5 copies for an episode in 30 days, whoever presses and however often', async () => {
    s.releases = [1, 2, 3, 4, 5, 6, 7].map((n) => release(n, { content: content('OLD', 1_300_000, '23:03') }));
    expect((await toEnd(await press())).attempts).toHaveLength(3);
    const second = await toEnd(await press({ requesterId: viewer }));
    expect(second.attempts).toHaveLength(2);
    expect(second.run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringContaining('5 copies were already downloaded') as string });
    expect((await toEnd(await press())).attempts).toHaveLength(0);
    clock += 31 * 24 * 60 * MIN;
    expect((await toEnd(await press())).attempts.length).toBeGreaterThan(0);
    untouched();
  });

  it('gives up after 8 releases that Sonarr refuses, without a download', async () => {
    s.releases = Array.from({ length: 12 }, (_, i) => release(i + 1));
    s.refuse.add('grab');
    const { run, attempts } = await toEnd(await press());
    expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: '8 releases were tried and none could be used.' });
    expect(attempts).toHaveLength(8);
    untouched();
  });

  it('says that watch marks were left as they are when the old file was another episode', async () => {
    s.event('grabbed', 'Some.Show.S01E03.The.First.Story.720p-BAD', 'dl-old', E);
    s.event('downloadFolderImported', 'Some.Show.S01E03.The.First.Story.720p-BAD', 'dl-old', E, { fileId: String(s.records.find((r) => r.path === OLD_PATH)!.id) });
    const { run } = await toEnd(await press());
    expect(run).toMatchObject({ state: 'completed', diagnosis: { wrongContent: true } });
    expect(run.outcomeReason).toContain('Watch marks were left as they are');
  });
});

describe('downloads', () => {
  it('removes a failed download without blocking it, and takes the next release', async () => {
    const runId = await press();
    await until(runId, 'downloading');
    s.jobs[0]!.state = 'failed';
    await pass();
    const { run, attempts } = await toEnd(runId);
    expect(attempts.map((a) => a.outcome)).toEqual(['failed', 'used']);
    expect(run.state).toBe('completed');
    expect(s.blocked).toEqual([]);
  });

  it('gives up on a download that does not move for 6 hours, and not on one that does', async () => {
    const runId = await press();
    await until(runId, 'downloading');
    for (let i = 0; i < 2; i += 1) {
      s.jobs[0]!.sizeLeft -= 1;
      clock += FIX_NO_PROGRESS_MS - 10 * MIN;
      await pass();
    }
    expect((await read(runId)).attempts).toHaveLength(1);
    clock += FIX_NO_PROGRESS_MS;
    await pass();
    expect((await read(runId)).attempts[0]).toMatchObject({ outcome: 'failed' });
  });

  it('treats its own paused download as one that does not move: 6 hours, then the next release', async () => {
    const runId = await press();
    await until(runId, 'downloading');
    s.jobs[0]!.state = 'paused';
    await pass();
    clock += FIX_NO_PROGRESS_MS - 30 * MIN;
    await pass();
    expect((await read(runId)).attempts).toHaveLength(1);
    expect(s.jobs.map((j) => j.downloadId)).toEqual([nzo('g1')]);
    clock += 30 * MIN;
    await pass();
    expect((await read(runId)).attempts[0]).toMatchObject({ outcome: 'failed' });
    expect(s.jobs.some((j) => j.downloadId === nzo('g1'))).toBe(false);
    expect(s.blocked).toEqual([]);
  });

  it('does not take an empty queue right after a restart for a lost download', async () => {
    const runId = await held();
    const jobs = s.jobs;
    s.jobs = [];
    await pass();
    await pass();
    s.jobs = jobs;
    expect((await toEnd(runId)).attempts.map((a) => a.outcome)).toEqual(['used']);
  });

  it('takes the next release when the download is really gone', async () => {
    const runId = await held();
    s.jobs = [];
    expect((await toEnd(runId)).attempts.map((a) => a.outcome)).toEqual(['failed', 'used']);
  });

  it('removes a finished download it could not stage within 30 minutes', async () => {
    const runId = await press();
    await until(runId, 'downloading');
    await before(runId, 'staging');
    s.frozen = true;
    s.commands.push({ id: 1, status: 'started', name: 'ManualImport', body: { files: [] } });
    for (let i = 0; i < 3; i += 1) await pass({ passMs: 1_000 });
    clock += FIX_HOLD_MS;
    s.frozen = false;
    s.commands = [];
    await pass();
    expect((await read(runId)).run.state).toBe('not_fixed');
    expect(s.jobs).toEqual([]);
    untouched();
  });

  it('removes a stuck earlier download of the episode first, without blocking it', async () => {
    s.grab('Some.Show.S01E03.480p-STUCK', content('STUCK', 9, '1:00'), [104], nzo('stuck')); // Held for another reason.
    s.finish();
    const { run } = await toEnd(await press());
    expect(run.state).toBe('completed');
    expect(sent('DELETE /queue')[0]!.body).toEqual({ removeFromClient: 'true', blocklist: 'false', skipRedownload: 'true' });
    expect(s.blocked).toEqual([]);
  });

  it('does not choose a stuck download again that it has just removed, however old its grab is', async () => {
    const stuck = release(1);
    s.grab(stuck.title, stuck.content, [104], nzo('stuck'));
    for (const h of s.history) h.date = '2026-01-01T00:00:00Z';
    s.finish();
    s.releases = [stuck, release(2, { content: content('OLD', 1_300_000, '23:03') }), release(3)];
    const { attempts } = await toEnd(await press());
    expect(attempts.map((a) => a.releaseTitle.slice(-4))).toEqual(['NEW2', 'NEW3']);
  });

  it.each([
    ['holds another episode of the show too', { episodeId: 104 }],
    ['holds an episode of another show too', { episodeId: 9001, seriesId: 78 }],
    ['has a part that Sonarr matched to no episode', { episodeId: undefined, seasonNumber: undefined }],
  ])('never removes a stuck download that %s', async (_, other) => {
    s.grab('Some.Show.S01E03.480p-STUCK', content('STUCK', 9, '1:00'), [104], nzo('stuck'));
    s.finish();
    s.alsoQueued = [{ downloadId: nzo('stuck'), ...other }];
    const { run, attempts } = await toEnd(await press());
    expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringContaining('may also hold other episodes') as string });
    expect(attempts).toEqual([]);
    expect(s.jobs).toHaveLength(1);
    untouched();
  });

  it('never removes a download that was in the client before its own grab', async () => {
    const [r] = s.releases;
    s.event('downloadFolderImported', r!.title, nzo(r!.guid), 104); // A torrent keeps its id: this one is still seeding.
    const { run } = await toEnd(await press());
    expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringContaining('already had this release') as string });
    expect(s.jobs).toHaveLength(1);
    expect(sent('DELETE /queue')).toEqual([]);
    untouched();
  });

  it('starts nothing while a copy is already coming', async () => {
    s.grab('Some.Show.S01E03.480p-COMING', content('COMING', 9, '1:00'), [E], nzo('coming'));
    const runId = await press();
    for (let i = 0; i < 5; i += 1) await pass();
    expect((await read(runId)).run.state).toBe('diagnosing');
    expect(s.sent).toEqual([]);
  });

  it.each(['before the release is chosen', 'right before the grab'])('downloads and removes nothing beside a copy whose download was paused: %s', async (when) => {
    const runId = await press();
    if (when === 'right before the grab') await before(runId, 'grabbing');
    s.grab('Some.Show.S01E03.480p-PAUSED', content('PAUSED', 9, '1:00'), [E], nzo('paused'));
    s.jobs[0]!.state = 'paused';
    await pass();
    const { run } = await read(runId);
    expect(run.state).toBe('not_fixed');
    expect(run.outcomeReason).toContain('its download has stopped');
    expect(besidesTheMark()).toEqual([]);
    expect(s.jobs).toHaveLength(1);
  });

  it('deletes a copy that Sonarr put on P by itself, because nothing says that it is whole', async () => {
    s.releases = [release(1, { title: 'Some.Show.S01E03.The.Third.Story.1080p.WEB-DL-NEW1', inner: 'abc123' }), release(2)];
    const runId = await press();
    await until(runId, 'downloading');
    const job = s.jobs[0]!;
    job.title = 'abc123'; // The client shows another name, so Sonarr falls back to the episode of the grab.
    s.finish();
    s.round();
    expect(s.holds(P)).toBe('NEW1');
    const { attempts, run } = await toEnd(runId);
    expect(attempts.map((a) => a.outcome)).toEqual(['failed', 'used']);
    expect(run.state).toBe('completed');
  });
});

describe('endings (review of #1562)', () => {
  const stop = (runId: string) => requestEpisodeFixStop({ db: t.db, runId, actorId: null, now: new Date(clock) });
  /** Sonarr has started again: until its next round it lists nothing. `quiet` keeps it like that over the passes. */
  const starting = async (o: Deps = {}, passes = 3) => {
    const round = s.round.bind(s);
    s.restart();
    s.round = () => {};
    for (let i = 0; i < passes; i += 1) await pass(o);
    s.round = round;
  };

  it('does not end while the download is only out of the queue of a Sonarr that has just started', async () => {
    const runId = await held();
    await stop(runId);
    await starting({}, 4); // Less than 10 minutes, and the download client still has it.
    expect((await read(runId)).run.finishedAt).toBeNull();
    s.round();
    const { run } = await toEnd(runId);
    expect(run.state).toBe('stopped');
    expect(s.jobs).toEqual([]);
    untouched();
  });

  it('nor when its deadline passed while Sonarr was down', async () => {
    const runId = await held();
    s.down = true;
    clock += 25 * 60 * MIN;
    await pass();
    await starting();
    expect((await read(runId)).run).toMatchObject({ finishedAt: null });
    s.round();
    expect((await toEnd(runId)).run.state).toBe('not_fixed');
    expect(s.jobs).toEqual([]);
    untouched();
  });

  it('counts the 10 minutes again after a time in which it could not read', async () => {
    const runId = await held();
    s.jobs = [];
    await pass();
    s.down = true;
    clock += 60 * MIN;
    await pass();
    s.down = false;
    await pass();
    expect((await read(runId)).attempts).toHaveLength(1);
    expect((await read(runId)).attempts[0]!.outcome).toBeNull();
    expect((await toEnd(runId)).attempts[0]!.outcome).toBe('failed');
  });

  it('keeps a finished download for staging while a Sonarr that has just started does not list it', async () => {
    const runId = await press();
    await before(runId, 'staging');
    await starting({}, 8);
    const { run, attempts } = await toEnd(runId);
    expect(run.state).toBe('completed');
    expect(attempts).toHaveLength(1);
  });

  it('does not end while its download is there and cannot be removed', async () => {
    const runId = await held();
    s.refuse.add('remove');
    await stop(runId);
    for (let i = 0; i < 20; i += 1) await pass();
    expect((await read(runId)).run).toMatchObject({ finishedAt: null, ending: { state: 'stopped' } });
    expect(sent('DELETE /queue').length).toBeGreaterThan(1);
    s.refuse.clear();
    expect((await toEnd(runId)).run.state).toBe('stopped');
    expect(s.jobs).toEqual([]);
  });

  it.each(['Sonarr never answered', 'Sonarr stopped before it wrote the grab down'])('a stop during a grab waits until the grab is found, and removes it: %s', async (how) => {
    const runId = await press();
    await before(runId, 'grabbing');
    if (how === 'Sonarr never answered') {
      const real = s.fetch;
      s.fetch = (async (input: unknown, init: RequestInit = {}) => {
        const answer = await real(input as never, init);
        if (init.method === 'POST' && String(input).endsWith('/release')) throw new TypeError('fetch failed');
        return answer;
      }) as typeof fetch;
      await pass({ maxSteps: 1 });
      s.fetch = real;
    } else {
      s.crash = 'unwritten';
      await pass({ maxSteps: 1, passMs: 1_000 });
      s.restart();
    }
    expect(s.jobs).toHaveLength(1);
    await stop(runId);
    for (let i = 0; i < 4; i += 1) await pass(); // It is still downloading.
    expect((await read(runId)).run.state).toBe('stopped');
    expect(s.jobs).toEqual([]);
    untouched();
  });

  it('does not end on an unknown grab before 10 minutes in which nothing showed it', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    const real = s.fetch;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      if (init.method === 'POST' && String(input).endsWith('/release')) throw new TypeError('fetch failed'); // It never arrived.
      return real(input as never, init);
    }) as typeof fetch;
    const from = clock;
    await pass({ maxSteps: 1 });
    s.fetch = real;
    await stop(runId);
    const { run } = await follow(runId, 7);
    expect(run.state).toBe('stopped');
    expect(run.finishedAt!.getTime() - from).toBeGreaterThanOrEqual(10 * MIN);
  });

  it('removes a download at once that Sonarr took but never wrote down, and takes the next release', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    await pass({ maxSteps: 1, passMs: 1_000 });
    s.restart();
    await pass({ maxSteps: 1 }); // Not finished yet, so Sonarr has nothing to import.
    expect(s.jobs).toEqual([]);
    const { run, attempts } = await toEnd(runId);
    expect(attempts.map((a) => a.outcome)).toEqual(['failed', 'used']);
    expect(run.state).toBe('completed');
  });

  it('removes a grab at once that timed out and was recorded on E', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.recordGrabOn = [E];
    const real = s.fetch;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      const answer = await real(input as never, init);
      if (init.method === 'POST' && String(input).endsWith('/release')) throw new TypeError('fetch failed');
      return answer;
    }) as typeof fetch;
    await pass({ maxSteps: 1 });
    s.fetch = real;
    s.recordGrabOn = null;
    await pass({ maxSteps: 1 });
    expect(s.jobs).toEqual([]);
    expect((await toEnd(runId)).attempts.map((a) => a.outcome)).toEqual(['failed', 'used']);
  });

  it('leaves two downloads of the release alone when Sonarr wrote neither down, and names both', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    await pass({ maxSteps: 1, passMs: 1_000 });
    s.restart();
    s.jobs.push({ ...s.jobs[0]!, queueId: 5, downloadId: nzo('twice') });
    await pass();
    const { run } = await read(runId);
    expect(run.state).toBe('not_fixed');
    expect(run.report).toContain(`${nzo('g1')}, ${nzo('twice')}`);
    expect(s.jobs).toHaveLength(2);
  });

  it('tells staff so too when a person stopped the run before the two were seen', async () => {
    const runId = await press({ requesterId: viewer });
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    await pass({ maxSteps: 1, passMs: 1_000 });
    s.restart();
    s.jobs.push({ ...s.jobs[0]!, queueId: 5, downloadId: nzo('twice') });
    await stopNow(runId);
    const { run } = await follow(runId);
    expect(run).toMatchObject({ state: 'stopped', ticketId: expect.any(String) as string });
    expect(run.report).toContain(`${nzo('g1')}, ${nzo('twice')}`);
    expect(run.report).toContain('Either may still replace the current file when it finishes.');
    expect(s.asked).toEqual([]);
  });

  it.each(['a stop', 'its deadline'])('reads E before it ends by %s: another file there is superseded, and staff are told', async (by) => {
    const runId = await held({ requesterId: viewer });
    promise = false;
    s.disk.delete(OLD_PATH);
    s.put([E], content('STRANGER', 5, '1:00'));
    if (by === 'a stop') await stop(runId);
    else clock += 25 * 60 * MIN;
    await pass();
    const { run } = await read(runId);
    expect(run).toMatchObject({ state: 'superseded', ticketId: expect.any(String) as string });
    expect(run.report).not.toContain('not touched');
    expect(run.report).toContain('The episode now: /tv/Some Show/Season 01/Some Show - S01E03.mkv (5 bytes');
  });

  it.each([
    ['nothing', (): void => void s.disk.delete(P_PATH)],
    ['another file', (): void => void s.disk.set(P_PATH, content('STRANGER', 11, '1:00'))],
  ])('says completed only when E holds the new file: %s there after the delete', async (_, happens) => {
    const runId = await press();
    await before(runId, 'cleaning');
    await pass({ maxSteps: 1 });
    promise = false;
    happens();
    s.rescan();
    await pass();
    const { run } = await read(runId);
    expect(run.state).toBe('needs_staff');
    expect(run.report).not.toContain('Nothing was deleted');
  });

  it('takes a download out that Sonarr left in the client after the import', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    s.grab('Some.Show.S01E03.The.Third.Story.1080p.WEB-DL-NEW1', content('NEW1', 2_000_001, '25:00'), [P], nzo('g1'));
    s.finish();
    expect((await toEnd(runId)).run.state).toBe('completed');
    expect(s.jobs).toEqual([]);
    expect(s.holds(E)).toBe('NEW1');
  });
});

describe('an empty spare episode after an import of ours', () => {
  const stop = (runId: string) => requestEpisodeFixStop({ db: t.db, runId, actorId: null, now: new Date(clock) });
  const kinds = async (runId: string) => (await read(runId)).attempts[0]!.calls.map((c) => c.kind);

  it('is looked at with a scan before the next step, because a partial file there has no record yet', async () => {
    const runId = await held();
    s.crash = 'cut';
    await pass();
    s.restart();
    await pass({ maxSteps: 1 });
    expect((await kinds(runId)).at(-1)).toBe('look');
    expect((await read(runId)).attempts[0]!.calls.at(-1)!.result).toEqual({ status: 'completed', e: { path: OLD_PATH, size: 1_300_000 }, p: { path: P_PATH, size: 666_667 } });
  });

  it('is looked at before the run ends', async () => {
    const runId = await held();
    s.crash = 'cut';
    await pass();
    s.restart();
    await stop(runId);
    expect((await toEnd(runId)).run.state).toBe('stopped');
    s.rescan();
    untouched();
    expect(s.disk.has(P_PATH)).toBe(false);
  });

  it('is looked at before a copy whose exchange was undone by scans is given up', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    for (let i = 0; i < 2; i += 1) {
      await pass({ maxSteps: 1 });
      // A scan put the old file back on E, and the new file lost its record.
      const old = s.records.find((r) => r.path === OLD_PATH)!;
      s.records = s.records.filter((r) => r.path !== P_PATH);
      s.ep(P).episodeFileId = 0;
      s.ep(E).episodeFileId = old.id;
    }
    s.releases = [];
    const { run } = await toEnd(runId);
    expect(run.state).toBe('not_fixed');
    expect(s.onDisk('NEW1')).toEqual([]);
    s.rescan();
    untouched();
  });
});

describe('the low points of the review', () => {
  const stop = (runId: string) => requestEpisodeFixStop({ db: t.db, runId, actorId: null, now: new Date(clock) });
  const partial = (): Content => ({ ...content('SOMEBODY', 5_000, '21:00'), partOf: 9_000 });

  it.each([
    ['downloading', 'not_fixed'],
    ['exchanging', 'not_fixed'],
    ['cleaning', 'needs_staff'],
  ])('ends when the show has left Sonarr at %s: its download goes first, and staff are told', async (state, end) => {
    const runId = await press();
    await before(runId, state);
    s.showGone = true;
    s.refuse.add('remove');
    if (state === 'downloading') {
      for (let i = 0; i < 8; i += 1) await pass();
      expect((await read(runId)).run.finishedAt).toBeNull();
    }
    s.refuse.delete('remove');
    const { run } = await toEnd(runId);
    expect(run.state).toBe(end);
    expect(run.outcomeReason).toContain('no longer in Sonarr');
    expect(run.report).toContain('could not be read');
    expect(run.report).not.toContain('still there');
    expect(s.jobs).toEqual([]);
  });

  it('gives the delete of the old file a full 24 hours from its first try, also when the run was paused before it', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
    clock += 3 * FIX_CLEANING_MS;
    await setEpisodeFixEngine({ db: t.db, on: true, actorId: null });
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  it("deletes the old file only while nothing works on the show's files, a scan of the whole library included", async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    s.frozen = true;
    s.commands.push({ id: 1, name: 'RefreshSeries', status: 'started', body: {} });
    for (let i = 0; i < 3; i += 1) await pass({ passMs: 0 });
    expect(sent('DELETE /episodefile')).toEqual([]);
    expect((await read(runId)).attempts[0]!.calls.filter((c) => c.kind === 'rescan')).toEqual([]);
    s.frozen = false;
    s.commands = [];
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  it("leaves a partial file alone that lay at the spare episode's name before our copy, and tells staff", async () => {
    const runId = await held();
    s.disk.set(P_PATH, partial());
    const { run } = await toEnd(runId);
    expect(run.state).toBe('not_fixed');
    expect(run.report).toContain('left alone');
    expect(run.report).toContain(`- ${s.releases[0]!.title}: not used`);
    expect(s.disk.get(P_PATH)?.what).toBe('SOMEBODY');
    expect((await read(runId)).attempts[0]!.calls.some((c) => c.kind === 'stage')).toBe(false);
    expect(s.holds(E)).toBe('OLD');
    expect(s.jobs).toEqual([]);
  });

  it.each(['staging', 'its end'])('leaves a smaller file alone that someone put there while our import ran: seen at %s', async (when) => {
    const runId = await held();
    s.refuse.add('copy');
    await pass({ maxSteps: 3 });
    expect((await read(runId)).attempts[0]!.calls.at(-1)!.kind).toBe('stage');
    s.put([P], { ...partial(), partOf: undefined });
    s.event('downloadFolderImported', 'Other', nzo('theirs'), P, { fileId: String(s.ep(P).episodeFileId) });
    if (when === 'its end') await stop(runId);
    const { run } = await toEnd(runId);
    expect(run.state).toBe(when === 'its end' ? 'stopped' : 'not_fixed');
    expect(run.report).toContain('left alone');
    expect(s.holds(P)).toBe('SOMEBODY');
    expect(s.holds(E)).toBe('OLD');
    expect(s.jobs).toEqual([]);
  });
});

describe('rules that nothing tested before the review', () => {
  /** Run `happens` once, right after the engine's `n`th read whose address ends in `path`. */
  const byHand = (id: number) => {
    const at = s.records.find((r) => r.id === s.ep(id).episodeFileId)!;
    s.disk.delete(at.path);
    s.put([id], content('BY HAND', 3_333, '23:00'));
  };

  it.each([
    ['the episode', E, 'superseded'],
    ['the spare episode', P, 'not_fixed'],
  ] as const)('reads both sides again right before the exchange: %s changed since the first read', async (_, id, end) => {
    promise = false;
    const runId = await press();
    await before(runId, 'exchanging');
    const back = afterRead('/command', 2, () => byHand(id)); // The second wait for quiet, after both sides were judged.
    const { run } = await toEnd(runId);
    back();
    expect(swaps()).toEqual([]);
    expect(run.state).toBe(end);
    expect(s.holds(id)).toBe('BY HAND');
  });

  it.each(['first', 'second'])('reads both sides again right before the %s command of the exchange is sent once more', async (which) => {
    const runId = await press();
    await before(runId, 'exchanging');
    const id = which === 'first' ? E : P;
    s.refuse.add(`link:${id}`);
    for (let i = 0; i < (which === 'first' ? 1 : 2); i += 1) await pass({ maxSteps: 1 });
    s.refuse.delete(`link:${id}`);
    const n = swaps().length;
    // Somebody completes it in the meantime.
    const back = afterRead('/command', 2, () => {
      s.ep(E).episodeFileId = s.records.find((r) => r.path === P_PATH)!.id;
      s.ep(P).episodeFileId = s.records.find((r) => r.path === OLD_PATH)!.id;
    });
    await pass({ maxSteps: 1 });
    expect(swaps()).toHaveLength(n); // Judged again before anything more is sent.
    back();
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  it('reads the spare episode right before the staging import, which would delete what it holds', async () => {
    const runId = await held();
    await looked(runId);
    const back = afterRead('/manualimport', 1, () => s.put([P], content('REAL FIVE', 6, '1:00')));
    const { run } = await toEnd(runId);
    back();
    expect(sent('ManualImport')).toEqual([]);
    expect(s.holds(P)).toBe('REAL FIVE');
    expect(run.state).toBe('not_fixed');
    expect(s.holds(E)).toBe('OLD');
  });

  it.each(['a rejected copy', 'a stalled download', 'a failed download'])('asks for no other release while the download of %s is still there', async (what) => {
    const runId = await press();
    if (what === 'a rejected copy') s.releases[0]!.content = content('OLD', 1_300_000, '23:03');
    await until(runId, 'downloading');
    s.refuse.add('remove');
    if (what === 'a rejected copy') {
      s.finish();
      s.keepsImported = true;
    } else if (what === 'a failed download') {
      s.jobs[0]!.state = 'failed';
      s.removesFailed = false;
    }
    else {
      await pass();
      clock += FIX_NO_PROGRESS_MS;
    }
    for (let i = 0; i < 12; i += 1) await pass();
    expect(sent('POST /release')).toHaveLength(1);
    expect(sent('DELETE /queue').length).toBeGreaterThan(1);
    expect((await read(runId)).run.finishedAt).toBeNull();
    s.refuse.delete('remove');
    expect((await toEnd(runId)).run.state).toBe('completed');
    expect(s.jobs).toEqual([]);
  });
});

describe('what a stop and the switch hold back (M2)', () => {
  /** Do something right before the engine saves the intent of a write: at its last read of the commands. */
  const atLastLook = (runId: string, happens: () => Promise<unknown>, commandsRead: number) => {
    const real = s.fetch;
    let n = 0;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      const answer = await real(input as never, init);
      if ((init.method ?? 'GET') === 'GET' && String(input).endsWith('/command') && ++n === commandsRead) await happens();
      return answer;
    }) as typeof fetch;
    return () => void (s.fetch = real);
  };
  const stop = (runId: string) => requestEpisodeFixStop({ db: t.db, runId, actorId: null, now: new Date(clock) });
  const off = () => setEpisodeFixEngine({ db: t.db, on: false, actorId: null });

  it.each([
    ['staging', 'a stop', 2],
    ['staging', 'the switch', 2],
    ['exchanging', 'a stop', 3],
    ['exchanging', 'the switch', 3],
    ['cleaning', 'the switch', 2],
  ] as const)('%s is not sent when %s came after the step had begun', async (state, what, commandsRead) => {
    const runId = await press();
    await before(runId, state);
    if (state === 'staging') {
      s.round();
      await looked(runId);
    }
    const writes = s.sent.filter((x) => /ManualImport|episodefile/.test(x.what)).length;
    const back = atLastLook(runId, () => (what === 'a stop' ? stop(runId) : off()), commandsRead);
    await pass({ maxSteps: 1 });
    back();
    expect(s.sent.filter((x) => /ManualImport|episodefile/.test(x.what))).toHaveLength(writes);
    expect(s.onDisk('OLD')).toHaveLength(1);
    await setEpisodeFixEngine({ db: t.db, on: true, actorId: null });
    expect((await toEnd(runId)).run.state).toBe(what === 'a stop' ? 'stopped' : 'completed');
  });

  it('a grab is not sent either', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    const real = s.fetch;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      const answer = await real(input as never, init);
      if (String(input).includes('/history/series')) await stop(runId);
      return answer;
    }) as typeof fetch;
    await pass();
    expect(s.jobs).toEqual([]);
    expect((await read(runId)).run.state).toBe('stopped');
  });
});

describe('refusals', () => {
  it('refuses an episode with no file at the start', async () => {
    await expect(press({ episodeId: P })).rejects.toThrow('This episode has no file');
    expect(await t.db.select().from(fixRequests)).toEqual([]);
  });

  it.each([
    ['audio', { audio: 'fre/eng' }, 'starts in another language'],
    ['subtitles', { audio: 'jpn' }, 'subtitles'],
  ])('sends a file whose problem is %s to staff, before anything is downloaded', async (what, media, says) => {
    if (what === 'subtitles') s.originalLanguage = 'Japanese';
    Object.assign(s.disk.get(OLD_PATH)!, media);
    const runId = await press();
    await pass();
    const { run } = await read(runId);
    expect(run.state).toBe('not_fixed');
    expect(run.outcomeReason).toContain(says);
    expect(s.sent).toEqual([]);
  });

  it('refuses when Sonarr reads no media info', async () => {
    s.mediaInfoOn = false;
    const runId = await press();
    await pass();
    expect((await read(runId)).run.outcomeReason).toContain('media info');
  });
});

describe('a stop after each state', () => {
  const states = ['diagnosing', 'choosing', 'grabbing', 'downloading', 'staging', 'checking', 'exchanging', 'cleaning'];

  it('reaches the same end when every step is its own pass', async () => {
    const runId = await press();
    const seen: string[] = [];
    for (let i = 0; i < 60; i += 1) {
      const { run } = await read(runId);
      if (run.finishedAt) break;
      if (seen.at(-1) !== run.state) seen.push(run.state);
      s.finish();
      await pass({ maxSteps: 1, owner: `worker-${i}` });
    }
    expect(seen).toEqual(states);
    expect((await read(runId)).run.state).toBe('completed');
    expect(s.holds(E)).toBe('NEW1');
  });

  it.each(states.slice(0, -1))('stops from %s with the current file in place and nothing left behind', async (state) => {
    const runId = await press();
    await before(runId, state);
    await requestEpisodeFixStop({ db: t.db, runId, actorId: null, now: new Date(clock) });
    await pass();
    expect(s.holds(P)).toBeNull(); // The spare episode is free at once, also while the download is still counted out.
    const { run, fix } = await toEnd(runId);
    expect(run).toMatchObject({ state: 'stopped', report: null });
    expect(fix.status).toBe('closed_manually');
    expect(s.jobs).toEqual([]);
    expect(s.blocked).toEqual([]);
    untouched();
  });

  it('finishes instead of stopping once the exchange was sent', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    await requestEpisodeFixStop({ db: t.db, runId, actorId: null });
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  // The worker dies right before or right after each write. The next one knows only the database and Sonarr.
  const writes = ['PUT /episodefile/bulk', 'POST /release', 'POST /command ManualImport', 'POST /command RescanSeries', 'DELETE /episodefile', 'POST /command RenameFiles', 'PATCH'];
  it.each(writes.flatMap((w) => [[w, false], [w, true]] as const))('recovers from a worker killed at %s (after it: %s)', async (write, after) => {
    const runId = await press();
    if (!/^(PUT|POST \/release)/.test(write)) await until(runId, 'downloading');
    s.finish();
    const killed = s.kill(write, after);
    await Promise.race([pass(), killed]);
    await lapse();
    s.work();
    s.round();
    const { run } = await toEnd(runId);
    expect(run.state).toBe('completed');
    expect(s.onDisk('OLD')).toEqual([]);
    expect(s.holds(E)).toMatch(/^NEW/);
    expect([...s.disk.values()].filter((c) => c.what.startsWith('NEW'))).toHaveLength(1);
    expect(s.holds(P)).toBeNull();
    expect(s.jobs).toEqual([]);
  });

  it('recovers from a worker killed at the exchange itself', async () => {
    for (const after of [false, true]) {
      const runId = await press();
      await before(runId, 'exchanging');
      const killed = s.kill('ManualImport', after);
      await Promise.race([pass(), killed]);
      await lapse();
      s.work();
      const { run } = await toEnd(runId);
      expect(run.state).toBe('completed');
      s.releases = [release(5, { content: content('NEW5', 7_000_000, '33:00') }), release(6, { content: content('NEW6', 8_000_000, '44:00') })];
    }
    expect(s.onDisk('OLD')).toEqual([]);
  });

  it('recovers from a Sonarr killed in the staging copy, with the job still in the client', async () => {
    const runId = await held();
    s.crash = 'cut';
    await pass();
    expect(s.down).toBe(true);
    s.restart();
    const { run, attempts } = await toEnd(runId);
    expect(run.state).toBe('completed');
    // A scan shows the partial file, the run deletes it, waits until Sonarr lists the download again, and stages it again.
    expect(attempts.map((a) => a.outcome)).toEqual(['used']);
    expect(attempts[0]!.calls.map((c) => c.kind).slice(0, 7)).toEqual(['grab', 'look', 'stage', 'look', 'delete_staged', 'look', 'stage']);
    expect(s.onDisk('NEW1')).toEqual([OLD_PATH]);
    expect([...s.disk.keys()]).toHaveLength(4);
  });

  it('uses a copy that was whole on the disk before Sonarr was killed, and had no record', async () => {
    const runId = await held();
    s.crash = 'unrecorded';
    await pass();
    s.restart();
    const { run, attempts } = await toEnd(runId);
    expect(run.state).toBe('completed');
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.calls.filter((c) => c.kind === 'stage')).toHaveLength(1);
    expect(s.onDisk('NEW1')).toEqual([OLD_PATH]);
  });

  it('leaves no partial file behind when it is stopped after a Sonarr killed in the staging copy', async () => {
    const runId = await held();
    s.crash = 'cut';
    await pass();
    s.restart();
    await requestEpisodeFixStop({ db: t.db, runId, actorId: null });
    expect((await toEnd(runId)).run.state).toBe('stopped');
    untouched();
    expect(s.disk.has(P_PATH)).toBe(false);
    expect(s.jobs).toEqual([]);
  });
});

describe('a Force Search while a download is held (D-07)', () => {
  const plan = (episodeId: number, requesterId: string) =>
    planForceSearch({ db: t.db, arr: deps().arr, mediaItemId, scope: 'episode', targetChildId: episodeId, importCheckOn: true, requesterId, requesterIsAdmin: false });

  it('never offers to import our held download onto the episode being fixed', async () => {
    await held({ requesterId: viewer });
    const other = (await createUser(t.db)).id;
    for (const who of [viewer, other]) {
      const { state, activeRequest } = await plan(E, who);
      expect([state, activeRequest]).toEqual(['staff', true]);
    }
    expect(sent('ManualImport')).toEqual([]);
  });

  it('nor onto the other episode of the same file', async () => {
    pair();
    s.releases = [release(2, { title: 'Some.Show.S01E03E04.1080p.WEB-DL-PAIR' })];
    const runId = await press({ episodeId: 104 });
    await until(runId, 'downloading');
    s.finish();
    for (const id of [103, 104]) expect((await plan(id, viewer)).state).toBe('staff');
  });

  // OP1571, OP1572: one download can hold several episodes.
  it.each([
    ['the episode being fixed', 103],
    ['the other episode of its file', 104],
    ['its spare episode', 106],
    ['an episode of the season that Sonarr does not name', undefined],
  ])('leaves a stuck download of another episode alone that also holds %s', async (_, episodeId) => {
    pair();
    s.releases = [release(2, { title: 'Some.Show.S01E03E04.1080p.WEB-DL-PAIR' })];
    s.ep(105).monitored = false;
    s.grab('Some.Show.S01E07.1080p.WEB-DL-PACK', content('PACK', 9_000_000, '25:00'), [107], nzo('pack'));
    s.jobs[0]!.state = 'failed';
    s.removesFailed = false;
    expect((await plan(107, viewer)).state).toBe('remove_and_search');
    const runId = await press();
    await until(runId, 'downloading');
    expect((await read(runId)).run.stagingEpisodeIds).toEqual([105, 106]);
    s.alsoQueued = [{ downloadId: nzo('pack'), episodeId, seasonNumber: 1 }];
    expect(await plan(107, viewer)).toMatchObject({ state: 'staff', otherRepair: true });
  });
});

describe('a Fix of another episode while a download is held (OP1572)', () => {
  /** Season 1 as always, with sound in Japanese on episode 1, and a season 2. Every file came from a download. */
  const show = () => {
    const seasons = {
      1: [
        { n: 1, title: 'The First Story', content: content('ONE', 1_100_000, '21:01', { audio: 'jpn' }) },
        { n: 3, title: 'The Third Story', content: content('OLD', 1_300_000, '23:03') },
        { n: 5, title: 'The Fifth Story' },
        { n: 6, title: 'The Sixth Story' },
      ],
      2: [
        { n: 1, title: 'Another First', content: content('TWO1', 1_100_000, '21:01') },
        { n: 2, title: 'Another Second', content: content('TWO2', 1_200_000, '22:02') },
      ],
    };
    const { now } = s;
    s = new StubSonarr(seasons);
    s.now = now;
    s.releases = [release(1), { guid: 'eng1', title: 'Some.Show.S01E01.The.First.Story.1080p.WEB-DL-ENG', group: 'ENG', content: content('ENG', 2_000_000, '21:01') }];
    const from = (id: number, downloadId: string) => {
      s.event('grabbed', `Release of ${downloadId}`, downloadId, id);
      s.event('downloadFolderImported', `Release of ${downloadId}`, downloadId, id, { fileId: String(s.ep(id).episodeFileId) });
    };
    from(101, nzo('one'));
    from(201, nzo('two'));
    from(202, nzo('two'));
  };
  const run = (o: Partial<Parameters<typeof runFixRequest>[0]>) =>
    runFixRequest({ db: t.db, arr: deps().arr, mediaItemId, requesterId: viewer, requesterIsAdmin: true, reason: 'wrong_language', ...o });
  const fixes = [
    ['a Fix', nzo('one'), { scope: 'episode', targetChildId: 101 }, []],
    ['a guarded Fix', nzo('one'), { scope: 'episode', targetChildId: 101 }, ['season_guard']],
    ['a season Fix', nzo('two'), { scope: 'season', seasonNumber: 2 }, []],
    ['a guarded season Fix', nzo('two'), { scope: 'season', seasonNumber: 2 }, ['season_guard']],
    ['a Language Replace', nzo('one'), { scope: 'episode', targetChildId: 101, wantedLanguage: 'eng' }, ['language_search', 'language_check']],
  ] as const;
  const remedies = (names: readonly string[], on: boolean) => setRepairGuideRemedies({ db: t.db, actorId: null, remedies: Object.fromEntries(names.map((n) => [n, on])) } as never);
  const failedIds = () => sent('POST /history/failed/').map((x) => s.history.find((h) => h.id === Number(x.what.split('/').at(-1)))!.downloadId);

  it.each(fixes)('%s never takes the download of the run for a stuck copy of its own', async (_name, own, target, on) => {
    show();
    const theirs = s.ep(101).episodeFileId;
    const runId = await held();
    await remedies(on, true);
    try {
      const { id } = await run(target);
      const [fix] = await t.db.select().from(fixRequests).where(sql`${fixRequests.id} = ${id}`);
      expect(new Set(failedIds())).toEqual(new Set([own]));
      expect(fix!.actionsTaken.filter((a) => ['search_others', 'left_out'].includes(a.step))).toEqual([]);
      expect(JSON.stringify(fix!.actionsTaken)).not.toContain(nzo('g1'));
      const searched = sent('Search').flatMap((x) => (x.body as { episodeIds?: number[] }).episodeIds ?? []);
      expect(searched.filter((e) => e === E || e === P)).toEqual([]);
      expect(sent('DELETE /queue')).toEqual([]);
      expect(s.jobs.map((j) => j.downloadId)).toContain(nzo('g1'));
      s.sent = s.sent.filter((x) => x.what !== `DELETE /episodefile/${theirs}`);
    } finally {
      await remedies(on, false);
    }
    expect((await toEnd(runId)).run.state).toBe('completed');
    expect(s.holds(E)).toBe('NEW1');
  });

  it.each(fixes)('%s whose own download also holds the spare episode is refused before it writes anything', async (_name, own, target, on) => {
    show();
    await held();
    s.jobs.push({ queueId: 9, downloadId: own, title: 'A pack', file: { path: '/dl/pack/x.mkv', content: content('PACK', 9, '1:00') }, sizeLeft: 0, state: 'done' });
    s.alsoQueued = [{ downloadId: own, episodeId: P, seasonNumber: 1 }];
    const before = s.sent.length;
    await remedies(on, true);
    try {
      await expect(run(target)).rejects.toThrow('being repaired');
    } finally {
      await remedies(on, false);
    }
    expect(s.sent).toHaveLength(before);
    expect(await t.db.select().from(fixRequests)).toHaveLength(1);
  });
});

describe('the spare episode and the other episodes of an open Fix', () => {
  const other = (o: Partial<Parameters<typeof createFixRequest>[0]> = {}) =>
    createFixRequest({ db: t.db, requesterId: viewer, mediaItemId, scope: 'episode', targetArrChildId: 104, reason: 'wrong_content', ...o });
  const spare = async () => (await until(await press(), 'downloading')).stagingEpisodeIds;

  it('is the first missing one without such a Fix', async () => {
    expect(await spare()).toEqual([P]);
  });

  it.each(['alsoReplaces', 'alsoSearches'])('is another one than those a Fix has in %s', async (key) => {
    await other({ [key]: [P] });
    expect(await spare()).toEqual([106]);
  });

  it('is none of those a Wrong-Content Replace emptied before that was on its record: its Watch Carry names them', async () => {
    const { fixRequestId } = await other();
    const [carry] = await t.db
      .insert(watchCarries)
      .values({ kind: 'wrong_content', mediaItemId, seriesId: 77, seriesTitle: 'Some Show', status: 'waiting', takenAt: new Date(clock), detail: { fixRequestId, wrongContentDeletion: { files: [{ episodeIds: [104, P] }] } } } as never)
      .returning();
    expect(await spare()).toEqual([106]);
    await t.db.delete(watchCarries).where(sql`${watchCarries.id} = ${carry!.id}`);
  });
});

describe('the switch', () => {
  it('is off until someone turns it on: no run starts, and the worker does nothing', async () => {
    await t.db.delete(appSettings);
    await expect(press()).rejects.toThrow('switched off');
    expect(await t.db.select().from(fixRequests)).toEqual([]);
    expect(await advanceEpisodeFixRuns(deps())).toEqual({ off: true, passes: [], failed: [], tellError: null, paused: [] });
  });

  it.each(['downloading', 'staging', 'exchanging', 'cleaning'])('turned off during a run at %s, sends nothing more, and goes on when it is on again', async (state) => {
    const runId = await press();
    await before(runId, state);
    const before_ = s.sent.length;
    await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
    for (let i = 0; i < 3; i += 1) await pass();
    expect(s.sent).toHaveLength(before_);
    // Its hidden download is named on every pass of the worker.
    const { off, paused, passes } = await advanceEpisodeFixRuns(deps());
    expect({ off, paused, waiting: passes.map((p) => p.waiting) }).toEqual({
      off: true,
      paused: [{ runId, state, episode: 'S01E03 · The Third Story', release: s.releases[0]!.title, downloadId: nzo('g1') }],
      waiting: ['the engine is off'],
    });
    expect((await read(runId)).run.state).toBe(state);
    expect(s.onDisk('OLD')).toHaveLength(1);
    await setEpisodeFixEngine({ db: t.db, on: true, actorId: null });
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  it.each(['downloading', 'staging', 'checking', 'exchanging'])('off, a run stopped at %s still takes its own things out and ends', async (state) => {
    const runId = await press();
    await before(runId, state);
    await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
    await requestEpisodeFixStop({ db: t.db, runId, actorId: null, now: new Date(clock) });
    expect((await toEnd(runId)).run.state).toBe('stopped');
    untouched();
    expect(s.jobs).toEqual([]);
    expect(s.sent.filter((x) => /ManualImport/.test(x.what)).length).toBeLessThanOrEqual(1);
  });

  it('off, a grab that was sent is still found, because one on the wrong episode would be imported', async () => {
    const runId = await press();
    s.recordGrabOn = [E];
    const real = s.fetch;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      const answer = await real(input as never, init);
      if (init.method === 'POST' && String(input).endsWith('/release')) {
        await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
        throw new TypeError('fetch failed');
      }
      return answer;
    }) as typeof fetch;
    for (let i = 0; i < 12; i += 1) await pass();
    expect((await read(runId)).run.state).toBe('choosing');
    expect(s.jobs).toEqual([]);
    untouched();
  });

  it('off, a half done exchange is finished, and the old file is kept until the switch is on again', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    s.crash = 'between';
    await pass();
    s.restart();
    await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
    for (let i = 0; i < 4; i += 1) await pass();
    expect((await read(runId)).run.state).toBe('cleaning');
    expect(s.holds(E)).toBe('NEW1');
    expect(s.holds(P)).toBe('OLD');
    expect(sent('DELETE /episodefile')).toEqual([]);
    await setEpisodeFixEngine({ db: t.db, on: true, actorId: null });
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  it('off, a run whose old file is deleted already is brought to its end', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    await pass({ maxSteps: 1 });
    expect(s.onDisk('OLD')).toEqual([]);
    await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
    expect((await toEnd(runId)).run.state).toBe('completed');
    expect(s.onDisk('NEW1')).toEqual([OLD_PATH]);
  });

  it('turned off in the middle of a pass, stops at the next step', async () => {
    const runId = await held();
    await looked(runId);
    const off = deps();
    await advanceEpisodeFixRuns({ ...off, sleep: async (ms) => {
      await off.sleep!(ms);
      await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
    } });
    expect(sent('ManualImport')).toHaveLength(1); // The staging import was on its way already.
    expect((await read(runId)).run.finishedAt).toBeNull();
    expect(s.holds(E)).toBe('OLD');
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The second review of #1562 (c8395854). The names in brackets are the reviewer's.
// ---------------------------------------------------------------------------------------------------------------------

/** An older job of the first release, which Sonarr no longer lists. */
const oldJob = (id = nzo('old')) => void s.jobs.push({ queueId: 7, downloadId: id, title: s.releases[0]!.title, file: { path: `/dl/${id}/x.mkv`, content: content('OLDER', 5, '1:00') }, sizeLeft: 0, state: 'done', agedOut: true, doneAt: new Date(clock - 60 * MIN) });
/** Every pass until the run ends, or `max` of them. Downloads stay as they are. */
async function follow(runId: string, max = 40, o: Deps = {}) {
  let passes = 0;
  for (; passes < max && !(await read(runId)).run.finishedAt; passes += 1) await pass(o);
  return { passes, ...(await read(runId)) };
}
const kinds = (rec: Awaited<ReturnType<typeof read>>, no = 0) => rec.attempts[no]!.calls.map((c) => c.kind);
const stopNow = (runId: string) => requestEpisodeFixStop({ db: t.db, runId, actorId: null, now: new Date(clock) });
/** The grab's request reaches Sonarr, and then nothing is heard of it. */
async function unheard(run: () => Promise<unknown>, meanwhile: () => void = () => {}) {
  const real = s.fetch;
  s.fetch = (async (input: unknown, init: RequestInit = {}) => {
    const answer = await real(input as never, init);
    if (init.method === 'POST' && String(input).endsWith('/release')) {
      meanwhile();
      throw new TypeError('fetch failed');
    }
    return answer;
  }) as typeof fetch;
  await run();
  s.fetch = real;
}
/** Deps whose waits also call `each` with the seconds waited so far. */
function waiting(each: (seconds: number) => void, o: Deps = {}): Deps {
  const { sleep } = deps();
  let ms = 0;
  return { ...o, sleep: async (n) => {
    await sleep!(n);
    each((ms += n) / 1000);
  } };
}

/** OpenProject #1623: this app reads both of Sonarr's SABnzbds. The tests above run for each with FIX_TEST_CLIENTS (stub-sonarr.ts). */
describe.skipIf(TWO_CLIENTS)('a show whose downloads go to the second SABnzbd', () => {
  const both = () => ({ downloadClients: [s.first, s.second] });
  const start = async () =>
    (await startEpisodeFix({ db: t.db, arr: deps().arr, mediaItemId, episodeId: E, requesterId: null, clientAddresses: both().downloadClients.map((c) => c.address), now: new Date(clock) })).runId;
  const end = async (runId: string, max = 1_000) => {
    for (let i = 0; i < max && !(await read(runId)).run.finishedAt; i += 1) {
      s.finish();
      await pass(both());
    }
    return read(runId);
  };
  /** The client that is away comes back when the run is about to exchange the two files: before that nobody knows what it has. */
  const endWhenItIsBack = async (runId: string) => {
    for (let i = 0; i < 1_000 && (await read(runId)).run.state !== 'exchanging'; i += 1) {
      s.finish();
      await pass({ ...both(), maxSteps: 1 });
    }
    expect((await pass(both()))?.waiting).toContain('an answer of SABnzbd');
    expect(s.holds(E)).toBe('OLD');
    s.appHears.clear();
    return end(runId);
  };
  const to = async (runId: string, state: string) => {
    for (let i = 0; i < 100 && (await read(runId)).run.state !== state; i += 1) await pass({ ...both(), maxSteps: 1 });
    expect((await read(runId)).run.state).toBe(state);
  };
  const named = async (runId: string) => (await read(runId)).attempts.map((x) => (x.calls.find((c) => c.kind === 'grab')!.intent.client as { id: number; at: string }));
  const FAST = { id: 2, name: 'SABnzbd-Fast', at: 'sab-fast.downloads:8080' };
  const marked = () => s.records.find((r) => r.path === OLD_PATH)?.quality.revision.version === 99;

  it.each([
    ['the second one, while the first one is down', [5], 1, FAST],
    ['the first one, while the second one is down', [9], 2, { id: 1, name: 'SABnzbd', at: 'sab.downloads:8080' }],
  ] as const)('repairs it with %s', async (_, tags, down, client) => {
    s.showTags = [...tags];
    s.appHears.set(down, 'nothing');
    const runId = await start();
    expect((await endWhenItIsBack(runId)).run.state).toBe('completed');
    expect(sent('POST /release').map((x) => (x.body as { downloadClientId: unknown }).downloadClientId)).toEqual([client.id]);
    expect(await named(runId)).toEqual([client]);
  });

  it('goes on looking there when the tag is gone and Sonarr has another address for that client', async () => {
    s.showTags = [5];
    const runId = await start();
    await to(runId, 'downloading');
    s.appHears.set(1, 'nothing');
    s.showTags = [];
    s.clients[1]!.host = 'elsewhere.downloads';
    expect((await endWhenItIsBack(runId)).run.state).toBe('completed');
    expect(await named(runId)).toEqual([FAST]);
  });

  it('looks in the first one for a grab that an older image sent, because that one saved no address', async () => {
    const runId = await start();
    await to(runId, 'downloading');
    const { current } = await read(runId);
    await t.db.update(episodeFixAttempts).set({ calls: current!.calls.map((c) => (c.kind === 'grab' ? { ...c, intent: { ...c.intent, client: { id: 1, name: 'SABnzbd' } } } : c)) }).where(eq(episodeFixAttempts.id, current!.id));
    s.appHears.set(2, 'nothing');
    expect((await endWhenItIsBack(runId)).run.state).toBe('completed');
  });

  it('takes a download back through Sonarr when Sonarr sent it to the first one all the same', async () => {
    s.showTags = [5];
    s.ignoresClient = true;
    const runId = await start();
    await to(runId, 'grabbing');
    const { run } = await end(runId);
    expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringContaining('another download client') as string });
    expect(s.jobs).toEqual([]);
    // By Sonarr, which knows it. The app asks neither client itself for that.
    expect(s.asked).toEqual([]);
  });

  it.each(['nothing', 'wrong key'] as const)('asks for no download while that client answers with: %s', async (hears) => {
    s.showTags = [5];
    s.appHears.set(2, hears);
    const runId = await start();
    for (let i = 0; i < 5; i += 1) await pass(both());
    expect((await read(runId)).run).toMatchObject({ state: 'grabbing', finishedAt: null });
    expect(besidesTheMark()).toEqual([]);
    // It ends by itself when its time is over, and needs no answer for that, nor to take the mark off.
    clock += 24 * 60 * MIN;
    expect((await end(runId, 5)).run.state).toBe('not_fixed');
    expect(besidesTheMark()).toEqual([]);
    expect(marked()).toBe(false);
    untouched();
  });

  it.each([
    ['downloading', 'nothing'],
    ['downloading', 'wrong key'],
    ['staging', 'nothing'],
    ['cleaning', 'wrong key'],
  ] as const)('keeps both files and the mark while %s and that client answers with: %s', async (state, hears) => {
    s.showTags = [5];
    const runId = await start();
    for (let i = 0; i < 100 && (await read(runId)).run.state !== state; i += 1) {
      s.finish();
      await pass({ ...both(), maxSteps: 1 });
    }
    s.appHears.set(2, hears);
    const deletes = () => s.sent.filter((x) => x.what.startsWith('DELETE /episodefile/')).length;
    const before = deletes();
    for (let i = 0; i < 4; i += 1) {
      s.finish();
      await pass(both());
    }
    expect((await read(runId)).run.finishedAt).toBeNull();
    expect([deletes(), marked()]).toEqual([before, true]);
    s.appHears.clear();
    expect((await end(runId)).run.state).toBe('completed');
  });

  it('waits and says why when this app has lost its key for that client', async () => {
    s.showTags = [5];
    const runId = await start();
    await to(runId, 'downloading');
    s.finish();
    const last = await pass({ downloadClients: [s.first] });
    expect(last!.waiting).toContain('this app has no key for "SABnzbd-Fast", or its address has changed');
    clock += 25 * 60 * MIN;
    await pass({ downloadClients: [s.first] });
    expect((await read(runId)).run.finishedAt).toBeNull();
    expect(marked()).toBe(true);
    expect((await end(runId)).run.state).toBe('not_fixed');
    expect(marked()).toBe(false);
    untouched();
  });

  it('finds and removes its own job there when Sonarr did not write it down, and leaves one of the same name in the first one alone', async () => {
    s.showTags = [5];
    const runId = await start();
    await to(runId, 'grabbing');
    const theirs = nzo('theirs');
    s.jobs.push({ queueId: 7, downloadId: theirs, title: s.releases[0]!.title, file: { path: `/dl/${theirs}/x.mkv`, content: content('OLDER', 5, '1:00') }, sizeLeft: 5, state: 'failed', client: 1, agedOut: true });
    s.crash = 'unwritten';
    await pass(both());
    await pass(both());
    expect(s.removed).toEqual([nzo('g1')]);
    expect(s.jobs.map((j) => j.downloadId)).toContain(theirs);
  });

  it('keeps a mark while the client that an earlier copy was sent to does not answer', async () => {
    s.showTags = [5];
    const runId = await start();
    await to(runId, 'downloading');
    // The first copy fails there. The tag is taken off, so the next one goes to the first client.
    Object.assign(s.jobs[0]!, { state: 'failed' });
    s.showTags = [];
    for (let i = 0; i < 20 && (await read(runId)).attempts.filter((x) => x.calls.some((c) => c.kind === 'grab')).length < 2; i += 1) await pass({ ...both(), maxSteps: 1 });
    expect((await named(runId)).map((c) => c.id)).toEqual([2, 1]);
    await stopNow(runId);
    s.appHears.set(2, 'nothing');
    for (let i = 0; i < 6; i += 1) await pass(both());
    expect((await read(runId)).run.finishedAt).toBeNull();
    expect(marked()).toBe(true);
    s.appHears.clear();
    expect((await end(runId)).run.state).toBe('stopped');
    expect(marked()).toBe(false);
  });

  it('holds the delete for a copy that somebody sent to the other client, also when Sonarr does not list it', async () => {
    const runId = await start();
    for (let i = 0; i < 100 && (await read(runId)).run.state !== 'cleaning'; i += 1) {
      s.finish();
      await pass({ ...both(), maxSteps: 1 });
    }
    const theirs = nzo('theirs');
    s.jobs.push({ queueId: 7, downloadId: theirs, title: 'Some.Show.S01E03.Theirs', file: { path: `/dl/${theirs}/x.mkv`, content: content('THEIRS', 5, '1:00') }, sizeLeft: 5, state: 'downloading', client: 2, agedOut: true });
    s.event('grabbed', 'Some.Show.S01E03.Theirs', theirs, E, { downloadClientName: 'SABnzbd-Fast' }, clock - 30 * MIN);
    for (let i = 0; i < 4; i += 1) await pass(both());
    expect((await read(runId)).run).toMatchObject({ state: 'cleaning', finishedAt: null });
    expect(s.disk.has(OLD_PATH) || s.records.some((r) => r.what.what === 'OLD')).toBe(true);
    s.jobs = s.jobs.filter((j) => j.downloadId !== theirs);
    expect((await end(runId)).run.state).toBe('completed');
  });

  it("reads one client for two of Sonarr's entries with the same address", async () => {
    s.clients.push({ ...s.clients[1]!, id: 3, name: 'SABnzbd-Fast 4K', priority: 2 });
    s.showTags = [5];
    const runId = await start();
    expect((await end(runId)).run.state).toBe('completed');
    expect(await named(runId)).toEqual([FAST]);
  });

  it('tells staff whether the client answers', async () => {
    const asks = (at: string) => fixClientAnswers(at, () => both().downloadClients);
    expect(await asks(FAST.at)).toBe('it answers and lists 0 job(s)');
    s.appHears.set(2, 'wrong key');
    expect(await asks(FAST.at)).toMatch(/^it could not be asked: .*403/);
    expect(await asks('other:1')).toBe('this app has no key for it');
  });
});

it('reads the second SABnzbd only when it has a key', () => {
  expect(fixClientAddressesFromEnv({})).toHaveLength(1);
  expect(fixClientAddressesFromEnv({ SABNZBD_FAST_URL: 'http://x:1', SABNZBD_FAST_API_KEY: ' ' })).toHaveLength(1);
  expect(fixClientAddressesFromEnv({ SABNZBD_FAST_API_KEY: 'k' })[1]).toEqual({ host: 'sabnzbd-fast.downloads.svc.cluster.local', port: 8080 });
  const keys = Object.fromEntries(['SONARR', 'RADARR', 'LIDARR', 'BAZARR', 'SABNZBD'].map((n) => [`${n}_API_KEY`, 'k']));
  expect(episodeFixDepsFromEnv(keys).downloadClients).toHaveLength(1);
  expect(episodeFixDepsFromEnv({ ...keys, SABNZBD_FAST_API_KEY: 'k', SABNZBD_FAST_URL: 'http://fast.x:81' }).downloadClients.map((c) => c.address)).toEqual([expect.anything(), { host: 'fast.x', port: 81 }]);
});

// Written for a show of the first client.
describe.skipIf(TWO_CLIENTS === 'second')('two download clients (N1)', () => {
  it("names the client Sonarr would choose itself, for a show without the other one's tag", async () => {
    expect((await toEnd(await press())).run.state).toBe('completed');
    expect(sent('POST /release').map((x) => (x.body as { downloadClientId: unknown }).downloadClientId)).toEqual([1]);
  });

  const third = (o: Partial<(typeof s.clients)[number]>) => void s.clients.push({ ...s.clients[0]!, id: 3, name: 'Third', host: 'third.downloads', ...o });
  const refused: Array<[string, () => void, RegExp]> = [
    ["the show has the other one's tag", () => void (s.showTags = [9, 5]), /sends this show's downloads to "SABnzbd-Fast"/],
    ['ours is switched off in Sonarr', () => void (s.clients[0]!.enable = false), /no download client/],
    ['ours has another host there', () => void (s.clients[0]!.host = 'sab.other'), /sends this show's downloads to "SABnzbd"/],
    ['ours has another port there', () => void (s.clients[0]!.port = 9090), /sends this show's downloads to "SABnzbd"/],
    ['ours is another kind of program', () => void (s.clients[0]!.implementation = 'NzbVortex'), /sends this show's downloads to "SABnzbd"/],
    ['another one comes first', () => (s.clients[0]!.priority = 2, third({ priority: 1 })), /sends this show's downloads to "Third"/],
    ['two are equal', () => third({}), /more than one client \(SABnzbd, Third\)/],
    ['Sonarr avoids one and there is a second choice', () => (third({ priority: 2 }), void (s.avoidsAClient = true)), /avoiding a download client/],
  ];
  // With both clients that first one goes on.
  it.each(refused.slice(TWO_CLIENTS ? 1 : 0))('downloads nothing when %s: at the press, at the start and right before the grab', async (_, change, why) => {
    const late = await press({ requesterId: viewer });
    await before(late, 'grabbing');
    change();
    await pass();
    const rec = await read(late);
    expect(rec.run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringMatching(why) as string, ticketId: expect.any(String) as string });
    expect(rec.run.outcomeReason).toMatch(/^Nothing was downloaded\. /);
    expect(rec.run.report).not.toContain('downloads.svc');
    await expect(press()).rejects.toThrow(why);

    const changed = { showTags: s.showTags, clients: s.clients, avoidsAClient: s.avoidsAClient };
    Object.assign(s, { showTags: [], clients: new StubSonarr({}).clients, avoidsAClient: false });
    const early = await press();
    Object.assign(s, changed);
    await pass();
    expect((await read(early)).run.state).toBe('not_fixed');
    expect((await read(early)).attempts).toEqual([]);
    expect(besidesTheMark()).toEqual([]);
    untouched();
  });

  it.each([
    ['another client is for torrents', () => third({ protocol: 'torrent', implementation: 'QBittorrent' })],
    ['another one is switched off', () => third({ enable: false, priority: 0 })],
    ['another one comes later', () => third({ priority: 2 })],
    ['Sonarr avoids one, and ours is the only choice', () => void (s.avoidsAClient = true)],
    ['the indexer names ours', () => void (s.indexerClient = 1)],
    ['the show has a tag no client has', () => void (s.showTags = [9])],
  ])('goes on when %s', async (_, change) => {
    change();
    const rec = await toEnd(await press());
    expect(rec.run.state).toBe('completed');
    expect((sent('POST /release')[0]!.body as { downloadClientId: unknown }).downloadClientId).toBe(1);
  });

  it('downloads nothing when the indexer of the release is set to another client', async () => {
    s.indexerClient = 2;
    const { run, attempts } = await toEnd(await press());
    expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringContaining('indexer') as string });
    expect(attempts).toEqual([]);
    expect(s.sent).toEqual([]);
  });

  it.each([
    ['the clients', '/downloadclient', () => {}],
    ['the indexer', '/indexer/1', () => {}],
    ['what Sonarr avoids, with a second choice there', '/health', () => third({ priority: 2 })],
  ])('downloads nothing when %s cannot be read', async (_, path, change) => {
    const runId = await press();
    await before(runId, 'grabbing');
    change();
    const real = s.fetch;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => (new URL(String(input)).pathname.endsWith(`v3${path}`) ? new Response('{}', { status: 500 }) : real(input as never, init))) as typeof fetch;
    await pass();
    expect((await read(runId)).run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringContaining('could not be read') as string });
    expect(besidesTheMark()).toEqual([]);
    s.fetch = real;
  });

  it('knows its client by the short and the long name of one address', async () => {
    s.clients[0]!.host = 'SAB.downloads.svc.cluster.local.';
    expect((await toEnd(await press())).run.state).toBe('completed');
  });

  it('takes a download back that Sonarr sent to the other client all the same, and never calls it gone while that client is down', async () => {
    const runId = await press({ requesterId: viewer });
    await before(runId, 'grabbing');
    s.ignoresClient = true;
    s.clientsDown.add(2);
    for (let i = 0; i < 12; i += 1) await pass();
    expect((await read(runId)).run).toMatchObject({ finishedAt: null, ending: { state: 'not_fixed' } });
    expect((await read(runId)).attempts).toHaveLength(1);
    s.clientsDown.clear();
    const { run } = await follow(runId);
    expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringContaining('another download client') as string });
    expect(s.jobs).toEqual([]);
    untouched();
  });

  it('takes a download back that its own client does not list', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    const empty = { ...s.client, jobs: async () => [] };
    await pass({ downloadClient: empty });
    await pass({ downloadClient: empty });
    const rec = await read(runId);
    expect(rec.attempts[0]).toMatchObject({ outcome: 'failed', downloadId: nzo('g1') });
    expect(rec.attempts[0]!.calls[0]!.result).toMatchObject({ ok: false, listed: false, client: 'SABnzbd' });
    expect(s.jobs.some((j) => j.downloadId === nzo('g1'))).toBe(false);
  });
});

describe('a download client that answers late', () => {
  it('finishes when every list of jobs is the one before the last', async () => {
    let last: Awaited<ReturnType<typeof s.client.jobs>> = [];
    const late = { ...s.client, jobs: async () => [last, (last = await s.client.jobs())][0]! };
    const runId = await press();
    for (let i = 0; i < 60 && !(await read(runId)).run.finishedAt; i += 1) {
      s.finish();
      await pass({ downloadClient: late });
    }
    expect((await read(runId)).run.state).toBe('completed');
    expect(s.jobs).toEqual([]);
  });

  it.each([1, 2, 3, 4])('and when each answer takes up to a minute, while Sonarr goes on: %s', async (seed) => {
    let n = seed * 7919;
    const slow = { ...s.client, jobs: async () => {
      const jobs = await s.client.jobs();
      n = (n * 48271) % 2147483647;
      clock += n % 60_000;
      s.work();
      s.round();
      return jobs;
    } };
    const runId = await press();
    for (let i = 0; i < 60 && !(await read(runId)).run.finishedAt; i += 1) {
      s.finish();
      await pass({ downloadClient: slow });
    }
    expect((await read(runId)).run.state).toBe('completed');
    expect(s.jobs).toEqual([]);
  });

  it('takes a download back that is listed too late, and never calls it gone on an older list', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.recordGrabOn = [E];
    const lists: Array<Awaited<ReturnType<typeof s.client.jobs>>> = [];
    const late = { ...s.client, jobs: async () => (lists.push(await s.client.jobs()), lists[Math.max(0, lists.length - 4)]!) };
    for (let i = 0; i < 3; i += 1) await pass({ downloadClient: late, maxSteps: 1 });
    expect(s.jobs.some((j) => j.downloadId === nzo('g1'))).toBe(false);
    untouched();
  });
});

describe('a download that nothing holds (N3)', () => {
  it('waits within the pass until Sonarr lists it, and removes it then', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.recordGrabOn = [E];
    await pass({ maxSteps: 1, ...waiting((sec) => sec >= 9 && s.jobs.forEach((j) => (j.unlisted = false))) });
    expect(s.jobs).toEqual([]);
    expect(s.removed).toEqual([]);
    expect(sent('DELETE /queue')).toHaveLength(1);
  });

  it('removes it in the client itself when Sonarr does not list it, in the same pass, with the proof written down', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.recordGrabOn = [E];
    await pass({ maxSteps: 1 });
    expect(s.removed).toEqual([nzo('g1')]);
    expect(sent('DELETE /queue')).toEqual([]);
    const call = (await read(runId)).attempts[0]!.calls.at(-1)!;
    expect(call).toMatchObject({ kind: 'remove_job', intent: { downloadId: nzo('g1'), proof: 'grab' }, result: { gone: true } });
    s.recordGrabOn = null;
    expect((await toEnd(runId)).attempts.map((a) => a.outcome)).toEqual(['failed', 'used']);
  });

  it('tries again within the pass when a removal did not work (F3b)', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.recordGrabOn = [E];
    s.refuse.add('remove');
    await pass({ maxSteps: 1, ...waiting((sec) => {
      s.jobs.forEach((j) => (j.unlisted = false));
      if (sec >= 30) s.refuse.clear();
    }) });
    expect(s.jobs).toEqual([]);
    expect((await read(runId)).attempts[0]!.calls.filter((c) => c.kind === 'remove_download')).toHaveLength(1);
  });

  it('turns to the client itself at once when Sonarr has let go of a job that the client still has', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.recordGrabOn = [E];
    const from = clock;
    // Sonarr lists it, and has no round after that. The client is busy with it for a minute.
    await pass({ maxSteps: 1, ...waiting(() => {
      for (const j of s.jobs) if (!j.busyUntil) Object.assign(j, { unlisted: false, busyUntil: new Date(from + MIN) });
    }) });
    expect(sent('DELETE /queue')).toHaveLength(1);
    expect(s.removed).toEqual([nzo('g1')]);
    expect(clock - from).toBeLessThan(5 * MIN);
  });

  it('and also after minutes in which Sonarr did not carry the removal out', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.recordGrabOn = [E];
    s.refuse.add('remove');
    const from = clock;
    await pass({ maxSteps: 1, ...waiting((sec) => {
      if (sec <= 200) s.jobs.forEach((j) => (j.unlisted = false));
      // It tries now, the client is still busy, and Sonarr lets go of it.
      if (sec > 200 && s.refuse.delete('remove')) s.jobs.forEach((j) => (j.busyUntil = new Date(from + 5 * MIN)));
    }) });
    expect(s.removed).toEqual([nzo('g1')]);
    expect((await read(runId)).attempts[0]!.calls.at(-1)).toMatchObject({ kind: 'remove_job', result: { gone: true } });
  });

  it('goes on as long as the client lists a job that it is unpacking, also when each request takes 100 seconds', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.recordGrabOn = [E];
    const from = clock;
    // Sonarr passes each delete on, takes 100 seconds over it, lets go of the job, and lists it again on its next round.
    const slow = deps();
    const remove = slow.arr.write.sonarr.deleteQueueItem.bind(slow.arr.write.sonarr);
    slow.arr.write.sonarr.deleteQueueItem = async (...a) => {
      clock += 100_000;
      return remove(...a);
    };
    await pass({ arr: slow.arr, maxSteps: 1, ...waiting(() => s.jobs.forEach((j) => Object.assign(j, { unlisted: false, busyUntil: new Date(from + 5.5 * MIN) }))) });
    expect(s.jobs).toEqual([]);
    expect((await read(runId)).attempts[0]!.calls.at(-1)).toMatchObject({ kind: 'remove_download', result: { gone: true } });
  });

  it('and on the next pass, without the wait of 10 minutes, as long as the run is not overdue', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.recordGrabOn = [E];
    s.refuse.add('remove').add('job');
    await pass({ maxSteps: 1 });
    await pass({ maxSteps: 1 });
    s.refuse.clear();
    await pass({ maxSteps: 1 });
    expect(s.jobs).toEqual([]);
  });

  it('finds a grab that Sonarr never wrote down as soon as Sonarr is up again, within the pass, and removes the download', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    await pass({ maxSteps: 1, ...waiting((sec) => sec === 30 && s.restart()) });
    expect(s.jobs).toEqual([]);
    expect((await read(runId)).attempts[0]!.calls.at(-1)).toMatchObject({ kind: 'remove_job', intent: { proof: 'name' }, result: { gone: true } });
    s.finish();
    s.round();
    untouched();
  });

  it('removes a job with an id from before SABnzbd 5 as well', async () => {
    s.idOf = (guid) => `SABnzbd_nzo_${guid}x7_k`;
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    await pass();
    expect([s.jobs, s.removed]).toEqual([[], ['SABnzbd_nzo_g1x7_k']]);
    s.restart();
    s.round();
    untouched();
  });

  it('removes it when Sonarr stays away, because it would be imported when Sonarr comes back (N8)', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    await pass();
    expect(s.jobs).toEqual([]);
    expect(s.removed).toEqual([nzo('g1')]);
    s.restart();
    s.round();
    untouched();
    expect((await toEnd(runId)).attempts.map((a) => a.outcome)).toEqual(['failed', 'used']);
  });

  /** Sonarr goes away the moment it has taken the grab and written it down. */
  const awayAfterGrab = () => {
    const real = s.fetch;
    let once = true;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      const answer = await real(input as never, init);
      if (once && init.method === 'POST' && String(input).endsWith('/release')) {
        once = false;
        s.down = true;
      }
      return answer;
    }) as typeof fetch;
  };

  it('keeps a download that is still coming in when Sonarr is away for 5 minutes after the grab', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    awayAfterGrab();
    await pass({ maxSteps: 1, ...waiting((sec) => sec === 300 && s.restart()) });
    expect([s.asked, s.jobs.length]).toEqual([[], 1]);
    const { run, attempts } = await toEnd(runId);
    expect(run.state).toBe('completed');
    expect(attempts.map((a) => a.outcome)).toEqual(['used']);
  });

  /** The grab is lost on Sonarr, which stays away. Returns the seconds after which the job was taken out of the client, or null. */
  const takenOutAfter = async (each: (sec: number) => void = () => {}, o: Deps = {}) => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    let last = 0;
    await pass({ maxSteps: 1, ...waiting((sec) => {
      if (s.jobs.length > 0) last = sec;
      each(sec);
    }, o) });
    return s.jobs.length === 0 ? last : null;
  };

  it('takes it out as soon as it has finished with Sonarr still away', async () => {
    const at = await takenOutAfter((sec) => sec === 300 && s.finish());
    expect(s.removed).toEqual([nzo('g1')]);
    expect(at).toBeGreaterThanOrEqual(297);
    expect(at).toBeLessThan(310);
    s.restart();
    s.round();
    untouched();
  });

  it('waits for Sonarr for 10 minutes at most, however much is left of the download', async () => {
    const at = await takenOutAfter();
    expect(at).toBeGreaterThanOrEqual(590);
    expect(at).toBeLessThan(610);
  });

  it.each<[string, () => void]>([
    ['with a minute left at the speed it has', () => (s.fetching = () => ({ mb: 20_000, left: 8_000, speed: 100 }))],
    ['with little left, slow as it is now, because a client can speed up', () => (s.fetching = () => ({ mb: 3_000, left: 1_500, speed: 1 }))],
    ['with little left but repair blocks that it may never fetch', () => (s.fetching = () => ({ mb: 20_000, left: 5_000, speed: 1 }))],
    ['when its size is not known', () => (s.fetching = () => ({ mb: NaN, left: NaN, speed: 1 }))],
    ['when it is paused', () => s.jobs.forEach((j) => (j.state = 'paused'))],
  ])('takes it out at once %s', async (_, how) => {
    let once = true;
    const at = await takenOutAfter(() => once && (once = false, how()));
    expect(at).not.toBeNull();
    expect(at).toBeLessThan(20);
  });

  it('does not throw a small download away for one answer of Sonarr that failed', async () => {
    s.fetching = () => ({ mb: 900, left: 700, speed: 1 });
    const runId = await press();
    await before(runId, 'grabbing');
    awayAfterGrab();
    await pass({ maxSteps: 1, ...waiting((sec) => sec === 3 && s.restart()) });
    expect([s.asked, s.jobs.length]).toEqual([[], 1]);
  });

  it('counts the time that Sonarr takes to fail: the next look may be as late', async () => {
    s.fetching = () => ({ mb: 10_000, left: 5_000, speed: 25 });
    const real = s.fetch;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      if (s.down) clock += 90_000;
      return real(input as never, init);
    }) as typeof fetch;
    const at = await takenOutAfter();
    expect(at).toBeLessThan(10);
  });

  it('asks both on while the client is silent too, and takes the job out as soon as the client is back', async () => {
    let silent = true;
    const client: FixDownloadClient = { ...s.client, jobs: () => (silent && s.down ? Promise.reject(new Error('timed out')) : s.client.jobs()) };
    const at = await takenOutAfter((sec) => {
      if (sec === 900) silent = false;
    }, { downloadClient: client });
    expect(at).toBeGreaterThanOrEqual(890);
    expect(at).toBeLessThan(910);
  });

  it('hears a stop while it waits', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    awayAfterGrab();
    let last = 0;
    await pass({ maxSteps: 1, sleep: async (ms) => {
      clock += ms;
      last += ms / 1000;
      if (last === 180) await stopNow(runId);
    } });
    expect(s.jobs).toEqual([]);
    expect(last).toBeGreaterThanOrEqual(180);
    expect(last).toBeLessThan(190);
    s.restart();
    expect((await follow(runId)).run.state).toBe('stopped');
    untouched();
  });

  /**
   * The review's moments: Sonarr never wrote the grab down and is away until `back`. The client has fetched the job at
   * `fetched` and unpacks it until `ready`, all in seconds after the grab. Sonarr has a round the moment it is back. From
   * `hangs` on it does not refuse a request but leaves it open until the asker gives up, by the client's real limits.
   * `whole`: how long the job would take with its repair blocks, which are counted as left and not fetched. With `queueOnly`
   * Sonarr is up again at `hangs`, and until `back` only its queue hangs. `openGrab`: the grab itself gets no answer before Sonarr is back.
   */
  async function moment(mb: number, fetched: number, ready: number, back: number, hangs = Infinity, whole = fetched, queueOnly = false, openGrab = false) {
    for (const table of [episodeFixAttempts, episodeFixRuns, ledgerEvents, fixRequests, notificationOutbox, tickets]) await t.db.delete(table);
    fresh();
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    const t0 = clock;
    const at = () => (clock - t0) / 1000;
    s.fetching = () => ({ mb, left: Math.max(0, mb * (1 - at() / whole)), speed: mb / whole });
    let nextRound = back;
    const work = (ms: number) => {
      clock += ms;
      for (const j of s.jobs) {
        if (at() >= fetched && j.state === 'downloading') Object.assign(j, { state: 'done', sizeLeft: 0, busyUntil: new Date(t0 + ready * 1000) });
      }
      if (at() >= (queueOnly ? Math.min(hangs, back) : back) && s.down) s.restart();
      for (; !s.down && at() >= nextRound; nextRound += 60) if (s.jobs.every((j) => !j.busyUntil || j.busyUntil <= new Date(clock))) s.round();
      s.work();
    };
    const real = s.fetch;
    const hanging = (async (input: unknown, init: RequestInit = {}) => {
      const open = openGrab && init.method === 'POST' && String(input).endsWith('/release');
      if (open) {
        await real(input as never, init);
        for (; s.down && !init.signal!.aborted; vi.advanceTimersByTime(1000)) work(1000);
        throw init.signal!.reason ?? new TypeError('fetch failed');
      }
      if (queueOnly ? !(at() >= hangs && at() < back && new URL(String(input)).pathname.endsWith('/queue')) : !s.down || at() < hangs) return real(input as never, init);
      for (; !init.signal!.aborted; vi.advanceTimersByTime(1000)) work(1000);
      throw init.signal!.reason;
    }) as typeof fetch;
    const opts = { apiKey: 'test', retryDelayMs: 0, fetchImpl: hanging } as const;
    const arr = buildArrClientBundle({ sonarr: { ...opts, baseUrl: 'http://sonarr' }, radarr: { ...opts, baseUrl: 'http://radarr' }, lidarr: { ...opts, baseUrl: 'http://lidarr' }, bazarr: { ...opts, baseUrl: 'http://bazarr' } });
    const slow = openGrab || hangs < Infinity;
    if (slow) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await advanceEpisodeFixRuns(deps({ maxSteps: 2, sleep: async (ms) => work(ms), ...(slow ? { arr } : {}) }));
    } finally {
      vi.useRealTimers();
    }
    if (s.down) s.restart();
    clock = Math.max(clock, t0 + ready * 1000);
    s.finish();
    s.round();
    return s.holds(E);
  }
  it.each<[string, number, number, number, number, number, number]>([
    ['3 GB in 5 minutes', 3_000, 300, 480, 200, 500, 7],
    ['20 GB in 5 minutes', 20_000, 300, 480, 200, 500, 7],
    ['40 GB in 10 minutes', 40_000, 600, 780, 500, 800, 14],
    ['700 MB in 20 seconds', 700, 20, 30, 2, 60, 4],
  ])('never loses the old file, whenever Sonarr comes back: %s', async (_, mb, fetched, ready, from, to, step) => {
    promise = false;
    const lost: number[] = [];
    for (let back = from; back <= to; back += step) if ((await moment(mb, fetched, ready, back)) !== 'OLD') lost.push(back);
    expect(lost).toEqual([]);
  }, 180_000);

  it.each([false, true].flatMap((queueOnly) => (<Array<[string, number, number, number, number, number[], number[]]>>[
    ['6 GB at 25 MB a second, a fifth of it repair blocks', 6_000, 192, 205, 240, [60, 90, 105, 115, 125, 132], Array.from({ length: 16 }, (_, i) => 140 + i * 6)],
    ['700 MB in 28 seconds', 700, 28, 40, 28, [0, 3], Array.from({ length: 6 }, (_, i) => 20 + i * 15)],
  ]).map(([name, ...o]) => [`${queueOnly ? 'only the queue, ' : ''}${name}`, queueOnly, ...o] as const)))('nor when Sonarr leaves requests open instead of refusing them: %s', async (_, queueOnly, mb, fetched, ready, whole, hangs, backs) => {
    promise = false;
    const lost: string[] = [];
    for (const from of hangs) for (const back of backs) if ((await moment(mb, fetched, ready, back, from, whole, queueOnly)) !== 'OLD') lost.push(`${from}/${back}`);
    expect(lost).toEqual([]);
  }, 140_000);

  it.each([['700 MB', 700, 28, 40], ['2 GB', 2_000, 80, 92]])('nor when Sonarr never answers the grab itself: %s', async (_, mb, fetched, ready) => {
    promise = false;
    const lost: number[] = [];
    for (let i = 0; i < 11; i += 1) if ((await moment(mb, fetched, ready, 20 + i * 15, Infinity, fetched, false, true)) !== 'OLD') lost.push(20 + i * 15);
    expect(lost).toEqual([]);
  }, 60_000);

  it.each([3, 5])('keeps a good grab of a small release when every read of Sonarr takes %i seconds', async (seconds) => {
    s.fetching = () => ({ mb: 700, left: 600, speed: 25 });
    const real = s.fetch;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      for (let i = 0; i < seconds; i += 1) {
        clock += 1000;
        vi.advanceTimersByTime(1000);
      }
      init.signal?.throwIfAborted();
      return real(input as never, init);
    }) as typeof fetch;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const runId = await press();
      await before(runId, 'grabbing');
      await until(runId, 'downloading');
      expect([s.asked, sent('DELETE /queue'), s.jobs.length]).toEqual([[], [], 1]);
      const { run, attempts } = await toEnd(runId);
      expect([run.state, attempts.map((a) => a.outcome)]).toEqual(['completed', ['used']]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes the job out of a client that needs 12 seconds to list it, with Sonarr away', async () => {
    s.fetching = () => ({ mb: 700, left: 600, speed: 1 });
    const client: FixDownloadClient = { ...s.client, jobs: async (signal) => {
      for (let i = 0; i < 12; i += 1) {
        clock += 1000;
        vi.advanceTimersByTime(1000);
        signal?.throwIfAborted();
      }
      return s.client.jobs();
    } };
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    const from = clock;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await advanceEpisodeFixRuns(deps({ downloadClient: client, maxSteps: 1 }));
    } finally {
      vi.useRealTimers();
    }
    expect([s.jobs, s.removed]).toEqual([[], [nzo('g1')]]);
    expect(clock - from).toBeLessThan(2 * MIN);
    s.restart();
    s.round();
    untouched();
  });

  it('finds and removes a job that Sonarr never wrote down when the show is gone from Sonarr by then', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    promise = false;
    const real = s.fetch;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      if (s.showGone && /\/series\/77$|history\/series/.test(new URL(String(input)).pathname)) return new Response('{}', { status: 404 });
      return real(input as never, init);
    }) as typeof fetch;
    await pass({ maxSteps: 1, ...waiting((sec) => {
      if (sec !== 3) return;
      s.showGone = true;
      s.restart();
    }) });
    const { run } = await follow(runId);
    expect(run.state).toBe('not_fixed');
    expect(s.jobs).toEqual([]);
  });

  it('does not call a grab never taken after minutes in which neither could be read', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    // The client lists the job late, and Sonarr never wrote it down.
    let hidden = true;
    let silent = false;
    const client: FixDownloadClient = { ...s.client, jobs: async () => {
      if (silent) throw new Error('timed out');
      return hidden ? [] : s.client.jobs();
    } };
    s.jobs.forEach((j) => (j.agedOut = true));
    await pass({ downloadClient: client, maxSteps: 1, ...waiting((sec) => sec === 3 && s.restart(), {}) });
    s.jobs.forEach((j) => (j.agedOut = true));
    await pass({ downloadClient: client, maxSteps: 1 });
    expect((await read(runId)).attempts[0]!.missingSince).not.toBeNull();
    silent = true;
    s.down = true;
    await pass({ downloadClient: client, maxSteps: 1, ...waiting((sec) => {
      if (sec !== 720) return;
      silent = false;
      s.restart();
    }) });
    expect((await read(runId)).attempts[0]).toMatchObject({ outcome: null });
    hidden = false;
    await pass({ downloadClient: client, maxSteps: 1 });
    expect(s.jobs).toEqual([]);
    untouched();
  });

  it('gives two jobs of that name the two minutes, not the ten: nobody can say which one is still coming', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    let waited = 0;
    await pass({ maxSteps: 1, ...waiting((sec) => {
      waited = sec;
      if (sec === 3) oldJob(nzo('second'));
    }) });
    expect(s.jobs).toHaveLength(2);
    expect(waited).toBeGreaterThanOrEqual(115);
    expect(waited).toBeLessThan(135);
  });

  it('does not count a download that it took out only because Sonarr did not answer, and may take that release again', async () => {
    const runId = await press();
    for (let i = 0; i < 4; i += 1) {
      for (let n = 0; n < 20 && (await read(runId)).attempts.length <= i; n += 1) await pass({ maxSteps: 1 });
      s.crash = 'unwritten';
      await pass();
      expect(s.jobs).toEqual([]);
      s.restart();
    }
    const { run, attempts } = await toEnd(runId);
    expect(run.state).toBe('completed');
    expect(attempts.map((a) => [a.releaseTitle.slice(-4), a.outcome])).toEqual([...Array.from({ length: 4 }, () => ['NEW1', 'failed']), ['NEW1', 'used']]);
    expect(await recentEpisodeFixAttempts({ db: t.db, seriesId: 77, episodeIds: [E], now: new Date(clock) })).toEqual({ titles: [s.releases[0]!.title], guids: ['g1'], downloads: 1, tooLong: 0 });
  });

  it.each([
    ['while Sonarr stays away', false, false],
    ['when Sonarr is back at once', true, false],
    ['also when Sonarr lists the old one again', true, true],
  ])('takes back only the job that was not there before the grab, %s (L4)', async (_, back, listed) => {
    const runId = await press();
    await before(runId, 'grabbing');
    oldJob();
    s.crash = 'unwritten';
    await pass({ maxSteps: 1, ...waiting((sec) => {
      if (back && sec === 3) s.restart();
      // Its page of 60 has moved, so it shows the old job again.
      if (listed && sec === 3) s.jobs.forEach((j) => Object.assign(j, { agedOut: false, unlisted: false, state: 'downloading' }));
      if (listed && sec === 3) s.round();
    }) });
    expect(s.jobs.map((j) => j.downloadId)).toEqual([nzo('old')]);
    if (!back) s.restart();
    s.round();
    untouched();
  });

  it('leaves every job of that name alone when there are two new ones, and tells staff (L1)', async () => {
    const runId = await press({ requesterId: viewer });
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    await pass({ ...waiting((sec) => sec === 3 && oldJob(nzo('second'))) });
    expect((await read(runId)).run.finishedAt).toBeNull();
    s.restart();
    const { run } = await follow(runId);
    expect(run).toMatchObject({ state: 'not_fixed', ticketId: expect.any(String) as string });
    expect(run.outcomeReason).toContain(nzo('second'));
    expect(run.outcomeReason).toContain('Either may still replace the current file');
    expect(run.report).toContain('The current file is still there for now, but a download that was left alone may still replace it.');
    expect(s.asked).toEqual([]);
    expect(s.jobs.map((j) => j.downloadId).sort()).toEqual([nzo('g1'), nzo('second')].sort());
  });

  it('reads the grab again when the worker stopped between its two notes about it', async () => {
    const runId = await press();
    await until(runId, 'downloading');
    const a = (await read(runId)).attempts[0]!;
    await t.db.update(episodeFixRuns).set({ state: 'grabbing' });
    await t.db.update(episodeFixAttempts).set({ calls: a.calls.map(({ result: _, resultAt: __, ...c }) => c) });
    const { run, attempts } = await toEnd(runId);
    expect(run.state).toBe('completed');
    expect(attempts).toHaveLength(1);
  });

  it('keeps to its own download when another copy of the release lands on the episode', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    await unheard(() => pass({ maxSteps: 1 }), () => s.event('downloadFolderImported', s.releases[0]!.title, nzo('other'), E));
    expect((await read(runId)).attempts[0]).toMatchObject({ downloadId: nzo('g1'), grabbed: true });
  });

  it('says that Sonarr put it on the episode when the worker was gone for too long (N8)', async () => {
    const runId = await press({ requesterId: viewer });
    await before(runId, 'grabbing');
    promise = false;
    readAsBest();
    s.crash = 'unwritten';
    const dead = s.kill('POST /release', true);
    void advanceEpisodeFixRuns(deps({ owner: 'dead' })).catch(() => {});
    await dead;
    await lapse();
    s.restart();
    s.finish();
    s.round();
    expect(s.holds(E)).toBe('NEW1');
    const { run } = await follow(runId);
    expect(run).toMatchObject({ state: 'superseded', ticketId: expect.any(String) as string });
    expect(run.outcomeReason).toContain('Sonarr put the download on the episode by itself');
    expect(run.report).not.toContain('never took');
  });
});

describe('requests that take their time around a grab', () => {
  /** The request takes so long, with the limits of the one who asks running. */
  const takes = (seconds: number, signal?: AbortSignal | null) => {
    for (let i = 0; i < seconds; i += 1) {
      signal?.throwIfAborted();
      clock += 1000;
      vi.advanceTimersByTime(1000);
    }
    signal?.throwIfAborted();
  };
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => void vi.useRealTimers());
  /** Every request to Sonarr goes through `how` first, which can take its time or answer itself. */
  const via = (how: (path: string, init: RequestInit, pass: () => Promise<Response>) => Promise<Response>) => {
    const real = s.fetch;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => how(new URL(String(input)).pathname.replace('/api/v3', ''), init, () => real(input as never, init))) as typeof fetch;
    return () => void (s.fetch = real);
  };
  /** Passes until the run has ended, for 40 hours at most. */
  const within40Hours = async (runId: string) => {
    const from = clock;
    while (clock - from < 40 * 60 * MIN) {
      await pass();
      const rec = await read(runId);
      if (rec.run.finishedAt) return rec.run.state;
    }
    return 'still open';
  };

  it.each<[string, () => void]>([
    ['it took the grab', () => (s.fetching = () => ({ mb: 700, left: 600, speed: 1 }))],
    ['it refused the grab', () => void s.refuse.add('grab')],
    ['the grab never reached it', () => void via((path, init, go) => (path === '/release' && init.method === 'POST' ? Promise.reject(new TypeError('fetch failed')) : go()))],
  ])('a Sonarr that needs 9 seconds for every read does not keep a run open: %s', async (_, how) => {
    const runId = await press();
    await before(runId, 'grabbing');
    how();
    via((_path, init, go) => {
      if ((init.method ?? 'GET') === 'GET') takes(9, init.signal);
      return go();
    });
    expect(await within40Hours(runId)).toBe('not_fixed');
    expect(s.jobs).toEqual([]);
    untouched();
  });

  it('gives the history no more than 8 seconds when it asks once more whether the grab was written down', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    let from = 0;
    let removed = 0;
    let reads = 0;
    via(async (path, init, go) => {
      // The two reads that look for the grab are answered. The ones after them take longer than any limit.
      if (from > 0 && path === '/history/series' && (reads += 1) > 2) takes(100, init.signal);
      return go();
    });
    const downloadClient: FixDownloadClient = { ...s.client, remove: async (id) => {
      removed ||= clock;
      return s.client.remove(id);
    } };
    await pass({ maxSteps: 1, downloadClient, ...waiting(() => {
      if (from > 0) return;
      s.finish();
      s.restart();
      from = clock;
    }) });
    expect(reads).toBeGreaterThan(2);
    // The first round of Sonarr comes after 30.
    expect(removed - from).toBeGreaterThanOrEqual(20_000);
    expect(removed - from).toBeLessThan(28_000);
  });

  it('starts the 10 minutes in which nothing showed the grab again when a slow read failed too', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    let seconds = 9;
    via((path, init, go) => {
      if (path === '/release' && init.method === 'POST') return Promise.reject(new TypeError('fetch failed'));
      if ((init.method ?? 'GET') === 'GET') takes(seconds, init.signal);
      return go();
    });
    const ofGrab = async () => (await read(runId)).attempts[0]!;
    for (let i = 0; i < 5 && (await ofGrab()).missingSince === null; i += 1) await pass({ maxSteps: 1 });
    expect((await ofGrab()).missingSince).not.toBeNull();
    seconds = 40;
    await pass({ maxSteps: 1 });
    expect((await ofGrab()).missingSince).toBeNull();
    seconds = 9;
    const from = clock;
    for (let i = 0; i < 20 && (await ofGrab()).outcome === null; i += 1) await pass({ maxSteps: 1 });
    expect((await ofGrab()).outcome).toBe('failed');
    expect(clock - from).toBeGreaterThanOrEqual(10 * MIN);
  });

  it('finds, holds and uses a grab that Sonarr passes on only after 45 seconds, and never sends it twice', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    const from = clock;
    let late: (() => Promise<Response>) | null = null;
    const passOn = async () => {
      if (late && clock - from >= 45_000) await late();
      if (clock - from >= 45_000) late = null;
    };
    via(async (path, init, go) => {
      if (path !== '/release' || init.method !== 'POST') return go();
      late = go;
      for (;;) {
        takes(1, init.signal);
        await passOn();
      }
    });
    await pass({ maxSteps: 1, sleep: async (ms) => {
      clock += ms;
      await passOn();
    } });
    expect((await read(runId)).run.state).toBe('downloading');
    // Two of these minutes are the pause after every pass.
    expect(clock - from).toBeLessThan(4 * MIN);
    expect([s.asked, sent('POST /release').length, s.jobs.length]).toEqual([[], 1, 1]);
    const { run, attempts } = await toEnd(runId);
    expect([run.state, attempts.map((a) => a.outcome), sent('POST /release').length]).toEqual(['completed', ['used'], 1]);
  });

  it('goes on with a stop after such a grab instead of looking for two minutes', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    via((path, init, go) => (path === '/release' && init.method === 'POST' ? Promise.reject(new TypeError('fetch failed')) : go()));
    const from = clock;
    await pass({ maxSteps: 1, sleep: async (ms) => {
      clock += ms;
      if (clock - from === 12_000) await stopNow(runId);
    } });
    expect(clock - from - 2 * MIN).toBeLessThan(20_000);
  });

  /** A grab that Sonarr wrote down on the wrong episode, with its queue not answering from the moment `when` says so. */
  const queueHangs = async (when: (path: string, init: RequestInit) => boolean, busyFor = 0) => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.recordGrabOn = [E];
    let since: number | null = null;
    const from = clock;
    const arr = { apiKey: 'test', retryDelayMs: 0, fetchImpl: ((...a: Parameters<typeof fetch>) => s.fetch(...a)) as typeof fetch } as const;
    via(async (path, init, go) => {
      if (since !== null && path === '/queue') for (;;) takes(1, init.signal);
      const answer = await go();
      if (since === null && when(path, init)) since = clock;
      return answer;
    });
    await pass({ maxSteps: 1, arr: buildArrClientBundle({ sonarr: { ...arr, baseUrl: 'http://sonarr' }, radarr: { ...arr, baseUrl: 'http://radarr' }, lidarr: { ...arr, baseUrl: 'http://lidarr' }, bazarr: { ...arr, baseUrl: 'http://bazarr' } }), sleep: async (ms) => {
      clock += ms;
      for (const j of s.jobs) Object.assign(j, { unlisted: false }, busyFor ? { busyUntil: new Date(from + busyFor * 1000) } : {});
    } });
    expect(s.jobs).toEqual([]);
    return (clock - 2 * MIN - (since ?? NaN)) / 1000;
  };
  it('takes a download that nothing holds out of the client when the queue of Sonarr does not answer, without its three tries of 30 seconds', async () => {
    expect(await queueHangs((path, init) => path === '/release' && init.method === 'POST')).toBeLessThan(40);
  });
  it('and asks for it again as soon when that starts right after the first delete, which the client ignored', async () => {
    expect(await queueHangs((path, init) => path.startsWith('/queue/') && init.method === 'DELETE', 30)).toBeLessThan(60);
  });

  it.each([1, 2, 3])('lets go of request %i of the three that list the jobs of SABnzbd when the asker gives up', async (n) => {
    let asked = 0;
    const answers = (async (input: unknown, init: RequestInit = {}) => {
      asked += 1;
      if (asked === n) return new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason as Error)));
      return new Response(JSON.stringify(String(input).includes('mode=queue') ? { queue: { slots: [] } } : { history: { slots: [] } }), { status: 200 });
    }) as typeof fetch;
    const client = sabnzbdFixClient(new SabnzbdWriteClient({ baseUrl: 'http://sab', apiKey: 'test', fetchImpl: answers }), 'http://sab');
    const limit = new AbortController();
    const jobs = client.jobs(limit.signal).then(() => 'listed', () => 'given up');
    vi.useRealTimers();
    await vi.waitFor(() => expect(asked).toBe(n));
    limit.abort(new Error('late'));
    expect(await Promise.race([jobs, new Promise((r) => setTimeout(r, 500, 'still waiting'))])).toBe('given up');
  });

  it('does not let one look for the grab take longer than 20 seconds', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    const cut: number[] = [];
    let first: number | null = null;
    via(async (path, init, go) => {
      if (path === '/release') {
        const answer = await go();
        s.restart();
        first = clock;
        return answer;
      }
      if (first === null) return go();
      try {
        takes(7, init.signal);
      } catch (err) {
        cut.push((clock - first) / 1000);
        throw err;
      }
      return go();
    });
    s.fetching = () => ({ mb: 700, left: 600, speed: 1 });
    await pass({ maxSteps: 1 });
    expect(cut[0]).toBe(20);
    expect(s.jobs).toEqual([]);
  });
});

describe('a delete that the download client ignores while it unpacks (M4)', () => {
  /** The job is unpacked for some minutes from now and then finished. Sonarr has its round every minute. */
  const unpack = (minutes: number, o: { away?: boolean } = {}) => {
    const until = clock + minutes * MIN;
    for (const j of s.jobs) j.busyUntil = new Date(until);
    return waiting((sec) => {
      for (const j of s.jobs) j.busyUntil ??= new Date(until);
      if (clock >= until) s.finish();
      if (sec % 60 === 0 && !o.away) s.round();
    });
  };

  it('goes on asking, within the pass, until a download that nothing holds is gone', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.recordGrabOn = [E];
    await pass({ maxSteps: 1, ...unpack(9.5) });
    expect(s.jobs).toEqual([]);
    untouched();
    const removals = (await read(runId)).attempts[0]!.calls.filter((c) => c.kind === 'remove_download' || c.kind === 'remove_job');
    expect(removals.at(-1)!.result).toMatchObject({ gone: true });
    expect(removals.length).toBeLessThan(5);
  });

  it('waits for the round of Sonarr that drops the job, however long the unpacking took', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.recordGrabOn = [E];
    const until = clock + 9.2 * MIN;
    await pass({ maxSteps: 1, ...waiting((sec) => {
      for (const j of s.jobs) j.busyUntil ??= new Date(until);
      if (sec % 60 === 0) s.round();
    }) });
    expect(s.jobs).toEqual([]);
    expect((await read(runId)).attempts[0]!.calls.at(-1)).toMatchObject({ kind: 'remove_job', result: { gone: true } });
    expect((await read(runId)).run.state).toBe('choosing');
  });

  it('and also when Sonarr is away all the time', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    const each = unpack(40, { away: true });
    await pass(each);
    expect(s.jobs).toHaveLength(1);
    await pass(each);
    expect(s.jobs).toEqual([]);
    s.restart();
    s.round();
    untouched();
  });

  it('and when Sonarr goes away right after the first delete', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.recordGrabOn = [E];
    const { sleep } = unpack(1.5, { away: true });
    const real = s.fetch;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      const answer = await real(input as never, init);
      if (init.method === 'DELETE') s.down = true;
      return answer;
    }) as typeof fetch;
    const from = clock;
    await pass({ maxSteps: 1, sleep: async (ms) => {
      s.jobs.forEach((j) => (j.unlisted = false));
      await sleep!(ms);
    } });
    expect(sent('DELETE /queue')).toHaveLength(1);
    expect(s.jobs).toEqual([]);
    // The same removal went on: it is one entry, and the client was asked again within seconds of its being ready.
    expect((await read(runId)).attempts[0]!.calls.filter((c) => c.kind.startsWith('remove_')).length).toBeLessThan(3);
    expect(clock - from - 2 * MIN).toBeLessThan(2 * MIN);
    s.restart();
    s.round();
    untouched();
  });

  it('removes one that nothing holds before it waits for an import that is still running', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    s.fetching = () => ({ mb: 700, left: 600, speed: 1 });
    const dead = s.kill('POST /release', true);
    void advanceEpisodeFixRuns(deps({ owner: 'dead' })).catch(() => {});
    await dead;
    await lapse();
    s.restart();
    await stopNow(runId);
    s.commands.push({ id: 900, name: 'ManualImport', status: 'started', body: { files: [] } } as never);
    await pass();
    expect((await read(runId)).run.finishedAt).toBeNull();
    expect(s.jobs).toEqual([]);
  });

  it('and when the run was stopped in the meantime, with Sonarr still away', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    const each = unpack(40, { away: true });
    await pass(each);
    await stopNow(runId);
    await pass(each);
    expect(s.jobs).toEqual([]);
    s.restart();
    expect((await follow(runId)).run.state).toBe('stopped');
    untouched();
  });

  it('goes on asking for a held one too, and the run ends in the same pass', async () => {
    const runId = await held();
    Object.assign(s.jobs[0]!, { state: 'downloading', sizeLeft: 5 });
    await stopNow(runId);
    await pass(unpack(7.5));
    expect(s.jobs).toEqual([]);
    expect((await read(runId)).run.state).toBe('stopped');
    untouched();
  });

  it('gives up at the end of the pass, and asks for a held one again 10 minutes later', async () => {
    const runId = await held();
    await stopNow(runId);
    s.jobs[0]!.busyUntil = new Date(clock + 24 * 60 * MIN);
    await pass(waiting((sec) => sec % 60 === 0 && s.round()));
    const n = sent('DELETE /queue').length;
    expect(n).toBeGreaterThan(20);
    await pass();
    expect(sent('DELETE /queue')).toHaveLength(n);
    s.jobs[0]!.busyUntil = undefined;
    clock += 10 * MIN;
    await pass();
    expect((await read(runId)).run.state).toBe('stopped');
  });

  it("says that it was the Fix's own download when Sonarr imported it after all", async () => {
    const runId = await press({ requesterId: viewer });
    await before(runId, 'grabbing');
    promise = false;
    readAsBest();
    s.recordGrabOn = [E];
    s.refuse.add('remove').add('job');
    await pass();
    s.finish();
    s.round();
    expect(s.holds(E)).toBe('NEW1');
    const { run } = await follow(runId);
    expect(run).toMatchObject({ state: 'superseded', ticketId: expect.any(String) as string });
    for (const text of [run.outcomeReason, run.report]) {
      expect(text).toContain(`this Fix's own download (${nzo('g1')})`);
      expect(text).not.toContain('another way');
    }
  });

  it('says so too when a person had stopped the run', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    promise = false;
    readAsBest();
    s.recordGrabOn = [E];
    s.refuse.add('remove').add('job');
    await pass();
    s.finish();
    s.round();
    await stopNow(runId);
    const { run } = await follow(runId);
    expect(run.state).toBe('superseded');
    expect(run.outcomeReason).toContain(`this Fix's own download (${nzo('g1')})`);
  });
});

describe('the folder of a finished job that was removed in the client itself (L5)', () => {
  it('is named in the report', async () => {
    const runId = await held({ requesterId: viewer });
    s.jobs[0]!.agedOut = true;
    // A second copy of the release: the run ends for staff.
    s.jobs.push({ ...s.jobs[0]!, queueId: 5, downloadId: nzo('retry'), state: 'downloading', sizeLeft: 9, agedOut: false });
    const { run } = await follow(runId, 10);
    expect(s.removed).toEqual([nzo('g1')]);
    expect(run.report).toContain(`/dl/${nzo('g1')}`);
    expect(run.report).not.toContain(`/dl/${nzo('retry')}`);
  });

  it('is named also when the job finished while it was being removed', async () => {
    const runId = await held({ requesterId: viewer });
    Object.assign(s.jobs[0]!, { state: 'downloading', sizeLeft: 5, agedOut: true, busyUntil: new Date(clock + 20 * MIN) });
    s.jobs.push({ ...s.jobs[0]!, queueId: 5, downloadId: nzo('retry'), agedOut: false, busyUntil: undefined });
    await follow(runId, 10, waiting(() => clock >= s.jobs[0]!.busyUntil!.getTime() && s.jobs[0]!.downloadId === nzo('g1') && s.finish(s.jobs[0]!.title)));
    const { run } = await read(runId);
    expect(s.removed).toEqual([nzo('g1')]);
    expect(run.report).toContain(`/dl/${nzo('g1')}`);
  });

  it('is not when the job had not finished', async () => {
    const runId = await press({ requesterId: viewer });
    await until(runId, 'downloading');
    s.jobs[0]!.agedOut = true;
    s.jobs.push({ ...s.jobs[0]!, queueId: 5, downloadId: nzo('retry'), agedOut: false });
    const { run } = await follow(runId, 10);
    expect(s.removed).toEqual([nzo('g1')]);
    expect(run.report).not.toContain('/dl/');
  });
});

it('names a folder as left over only once its job is gone, and only when the job had one', () => {
  const removal = (result: Record<string, unknown> | null) => ({ kind: 'remove_job', result });
  const attempt = (...calls: unknown[]) => ({ calls }) as Parameters<typeof leftFolders>[0][number];
  const still = removal({ gone: false, folder: '/dl/still-there' });
  expect(leftFolders([attempt(still), attempt(removal(null), removal({ gone: true }))])).toEqual([]);
  expect(leftFolders([attempt(still, removal({ gone: true, folder: '/dl/gone' }))])).toEqual([expect.stringMatching(/^Left on the download disk: \/dl\/gone\./)]);
});

describe('a held download that Sonarr does not list any more (N2)', () => {
  it('is removed in the client after 10 minutes, and the run ends', async () => {
    const runId = await held();
    s.jobs[0]!.agedOut = true;
    await stopNow(runId);
    for (let i = 0; i < 4; i += 1) await pass();
    expect(s.removed).toEqual([]);
    const { run } = await follow(runId, 5);
    expect(run.state).toBe('stopped');
    expect(s.removed).toEqual([nzo('g1')]);
    untouched();
  });

  it('is left to Sonarr again when Sonarr lists it after all, because Sonarr also removes its folder', async () => {
    const runId = await held();
    Object.assign(s.jobs[0]!, { agedOut: true, busyUntil: new Date(clock + 60 * MIN) });
    await stopNow(runId);
    // The client ignores the first request. Sonarr lists the job from then on, and two minutes later the client is free.
    const relist = waiting(() => {
      if (s.asked.length > 0 && s.jobs[0]?.agedOut) Object.assign(s.jobs[0], { agedOut: false, busyUntil: new Date(clock + 2 * MIN) });
    });
    for (let i = 0; i < 12 && s.asked.length === 0; i += 1) await pass(relist);
    expect(s.asked.length).toBeGreaterThan(0);
    const { run } = await follow(runId, 10);
    expect(run.state).toBe('stopped');
    expect([s.removed, s.jobs]).toEqual([[], []]);
    expect(sent('DELETE /queue').length).toBeGreaterThan(0);
  });

  it('is named to staff once when it cannot be removed, and the run stays open', async () => {
    const runId = await held({ requesterId: viewer });
    s.jobs[0]!.agedOut = true;
    s.refuse.add('job');
    await stopNow(runId);
    for (let i = 0; i < 10; i += 1) await pass();
    expect(await t.db.select().from(tickets)).toEqual([]);
    for (let i = 0; i < 20; i += 1) {
      clock += 12 * 60 * MIN;
      await pass();
    }
    const filed = await t.db.select().from(tickets);
    expect(filed).toHaveLength(1);
    const { run } = await read(runId);
    expect(run).toMatchObject({ finishedAt: null, ticketId: filed[0]!.id });
    expect(run.report).toContain(nzo('g1'));
    expect(run.report).toContain('SABnzbd');
    // The job is still there, so its folder is not left over yet.
    expect((await read(runId)).attempts[0]!.calls.some((c) => c.result?.gone === false && String(c.result.folder).startsWith(`/dl/${nzo('g1')}/`))).toBe(true);
    expect(run.report).not.toContain('Left on the download disk');
    expect(await t.db.select().from(ticketReplies)).toEqual([]);
    // Once it is gone the run ends, and says so on the same ticket.
    s.refuse.clear();
    expect((await follow(runId, 10)).run).toMatchObject({ state: 'stopped', ticketId: filed[0]!.id });
    expect(await t.db.select().from(ticketReplies)).toHaveLength(1);
  });
});

describe('a held download that is gone from Sonarr and the client when the run has to end', () => {
  /** Seconds until the run has ended, in one pass. */
  const ended = async (runId: string, each: (sec: number) => void = () => {}) => {
    const from = clock;
    await pass(waiting(each));
    return (await read(runId)).run.finishedAt === null ? null : (clock - from - 2 * MIN) / 1000;
  };

  it('ends a minute later, in the same pass, when Sonarr had recorded the grab', async () => {
    const runId = await held();
    s.jobs = [];
    await stopNow(runId);
    const after = await ended(runId);
    expect(after).toBeGreaterThanOrEqual(60);
    expect(after).toBeLessThan(75);
    expect((await read(runId)).run.state).toBe('stopped');
    expect(s.asked).toEqual([]);
    untouched();
  });

  it('starts that minute with the first look of this ending, however long it was missing before', async () => {
    const runId = await held();
    s.jobs = [];
    await pass();
    await pass();
    expect((await read(runId)).attempts[0]!.missingSince).not.toBeNull();
    await stopNow(runId);
    const after = await ended(runId);
    expect(after).toBeGreaterThanOrEqual(60);
    expect(after).toBeLessThan(75);
    untouched();
  });

  it('does not call it gone when the client lists it again in between', async () => {
    const runId = await held();
    const jobs = s.jobs.map((j) => ({ ...j, agedOut: true }));
    s.jobs = [];
    await stopNow(runId);
    expect(await ended(runId, (sec) => sec === 45 && (s.jobs = jobs))).toBeNull();
    expect((await read(runId)).attempts[0]!.missingSince).toBeNull();
    expect(s.jobs).toHaveLength(1);
  });

  it('waits a full minute again after the client listed it for a moment', async () => {
    const runId = await held();
    const jobs = s.jobs.map((j) => ({ ...j, agedOut: true }));
    s.jobs = [];
    await stopNow(runId);
    expect(await ended(runId, (sec) => sec === 45 && (s.jobs = jobs))).toBeNull();
    s.jobs = [];
    const after = await ended(runId);
    expect(after).toBeGreaterThanOrEqual(60);
    expect(after).toBeLessThan(75);
  });

  it('keeps to the 10 minutes when Sonarr never recorded the grab', async () => {
    const runId = await held();
    const [a] = (await read(runId)).attempts;
    await t.db.update(episodeFixAttempts).set({ calls: a!.calls.map((c) => (c.kind === 'grab' ? { ...c, result: { ...c.result, recordedOn: [] } } : c)) });
    s.jobs = [];
    await stopNow(runId);
    expect(await ended(runId)).toBeNull();
  });

  it('does not call it gone while the client does not answer, and removes it when it does', async () => {
    const runId = await held();
    s.jobs[0]!.agedOut = true;
    await stopNow(runId);
    // It answers a request only after a minute, with an error, like the client that the worker uses.
    const silent = { ...s.client, jobs: async () => ((clock += 60_000), Promise.reject(new Error('timed out'))) };
    for (let i = 0; i < 8; i += 1) await pass({ downloadClient: silent });
    const { run, attempts } = await read(runId);
    expect([run.finishedAt, attempts[0]!.outcome, attempts[0]!.missingSince, s.jobs.length]).toEqual([null, null, null, 1]);
    expect((await follow(runId, 12)).run.state).toBe('stopped');
    expect(s.jobs).toEqual([]);
    untouched();
  });

  it('counts from the start again when a list could not be read', async () => {
    const runId = await held();
    s.jobs = [];
    await stopNow(runId);
    expect(await ended(runId, (sec) => sec === 45 && (s.down = true))).toBeNull();
    expect((await read(runId)).attempts[0]!.missingSince).toBeNull();
  });
});

describe('a run past its end (N4)', () => {
  const off = () => setEpisodeFixEngine({ db: t.db, on: false, actorId: null });

  it.each(['downloading', 'staging', 'checking', 'exchanging'])('ends while the switch is off when nothing was exchanged: at %s', async (state) => {
    const runId = await press({ requesterId: viewer });
    await before(runId, state);
    const n = s.sent.length;
    await off();
    clock += 23 * 60 * MIN;
    await pass();
    expect(s.sent).toHaveLength(n);
    clock += 2 * 60 * MIN;
    const { run } = await follow(runId);
    expect(run).toMatchObject({ state: 'not_fixed', ticketId: expect.any(String) as string });
    expect(s.jobs).toEqual([]);
    untouched();
  });

  it('keeps waiting for the switch once it has exchanged, and staff are told once', async () => {
    const runId = await press({ requesterId: viewer });
    await before(runId, 'cleaning');
    await off();
    clock += 24 * 60 * MIN;
    await pass();
    expect(await t.db.select().from(tickets)).toEqual([]);
    for (let i = 0; i < 5; i += 1) {
      clock += 24 * 60 * MIN;
      const p = await pass();
      expect(p).toMatchObject({ ended: false, overdue: true });
    }
    expect(await t.db.select().from(tickets)).toHaveLength(1);
    const { run } = await read(runId);
    expect(run).toMatchObject({ state: 'cleaning', finishedAt: null });
    expect(run.report).toContain(OLD_PATH);
    expect(s.onDisk('OLD')).toHaveLength(1);
  });

  it('tells staff, once, of a run whose passes break off on an error of our own (M3)', async () => {
    const runId = await held({ requesterId: viewer });
    const broken = { ...s.client, jobs: async () => Promise.reject(new RangeError('a bug')) };
    const real = s.fetch;
    s.fetch = (async () => {
      throw new RangeError('a bug');
    }) as typeof fetch;
    const failed = async () => (await advanceEpisodeFixRuns(deps({ downloadClient: broken }))).failed;
    expect(await failed()).toEqual([{ runId, error: 'a bug' }]);
    expect(await t.db.select().from(tickets)).toEqual([]);
    clock += 26 * 60 * MIN;
    expect(await failed()).toEqual([{ runId, error: 'a bug' }]);
    expect(await failed()).toHaveLength(1);
    expect(await t.db.select().from(tickets)).toHaveLength(1);
    expect(await t.db.select().from(ticketReplies)).toEqual([]);
    const { run } = await read(runId);
    expect(run.finishedAt).toBeNull();
    expect(run.report).toContain('a bug');
    s.fetch = real;
    expect((await follow(runId, 20)).run.state).toBe('not_fixed');
  });

  it('tells nobody when this worker has lost the run in the middle of its pass', async () => {
    const runId = await held({ requesterId: viewer });
    clock += 26 * 60 * MIN;
    const real = s.fetch;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      await t.db.update(episodeFixRuns).set({ leaseOwner: 'another worker' });
      return real(input as never, init);
    }) as typeof fetch;
    expect((await advanceEpisodeFixRuns(deps())).failed).toMatchObject([{ runId }]);
    expect(await t.db.select().from(tickets)).toEqual([]);
    expect((await read(runId)).run.report).toBeNull();
  });

  it('keeps the word for staff on the run when staff started it, without a ticket', async () => {
    const runId = await held();
    await off();
    await stopNow(runId);
    s.refuse.add('remove').add('job');
    clock += 26 * 60 * MIN;
    await pass();
    const { run } = await read(runId);
    expect(run).toMatchObject({ finishedAt: null, ticketId: null, report: expect.stringContaining(nzo('g1')) as string });
    expect(await t.db.select().from(tickets)).toEqual([]);
  });
});

describe('a run that needs a person is told on every start, until staff close it (decision 15)', () => {
  /** One start of the job with nothing kept from the one before: what it says. */
  const start = async (o: Deps = {}) => {
    const said: Array<Pick<EpisodeFixRunForAPerson, 'runId' | 'state' | 'why'>> = [];
    await advanceEpisodeFixRuns(deps({ onNeedsPerson: ({ runId, state, why }) => said.push({ runId, state, why }), ...o }));
    clock += 2 * MIN;
    s.work();
    s.round();
    return said;
  };
  const off = () => setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
  const close = (runId: string, apply = true) => closeEpisodeFixRun({ db: t.db, runId, apply, now: new Date(clock) }).then((r) => r.closes);
  const unmark = (runId: string, apply = true) => takeKeepMarkOff({ db: t.db, arr: deps().arr, downloadClients: clientsWith(s.client), runId, apply, now: () => new Date(clock), sleep: deps().sleep! });
  const DAY = 24 * 60 * MIN;

  it('says nothing about a healthy run, from its start to its end', async () => {
    const runId = await press();
    const said = [];
    for (let i = 0; i < 40 && !(await read(runId)).run.finishedAt; i += 1) {
      s.finish();
      said.push(...(await start()));
    }
    expect((await read(runId)).run.state).toBe('completed');
    expect([...said, ...(await start())]).toEqual([]);
    expect(await close(runId)).toEqual([]);
    expect((await read(runId)).run.ending).toBeNull();
  });

  it('nor about one that waits for Sonarr within its 24 hours, or that ended with its file still there', async () => {
    const runId = await held();
    const real = s.fetch;
    s.fetch = (async () => new Response('starting', { status: 503 })) as typeof fetch;
    clock += 20 * 60 * MIN;
    expect(await start()).toEqual([]);
    s.fetch = real;
    await stopNow(runId);
    expect((await follow(runId)).run.state).toBe('stopped');
    expect(await start()).toEqual([]);
  });

  it('says that the switch holds one after its exchange, but only a day after its deadline, and that it is overdue once the switch is on', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    await off();
    const { deadlineAt } = (await read(runId)).run;
    clock = deadlineAt.getTime() + DAY - 1;
    expect(await start()).toEqual([]);
    expect(await start()).toEqual([{ runId, state: 'cleaning', why: ['held'] }]);
    await setEpisodeFixEngine({ db: t.db, on: true, actorId: null });
    // The first pass after that has the run go on, and only what is still open after it is told.
    s.fetch = ((real) => (async (input: unknown, init: RequestInit = {}) => (init.method === 'DELETE' && String(input).includes('/episodefile/') ? new Response('no', { status: 500 }) : real(input as never, init))) as typeof fetch)(s.fetch);
    expect(await start({ maxSteps: 1 })).toEqual([{ runId, state: 'cleaning', why: ['overdue'] }]);
  });

  it.each(['choosing', 'downloading', 'staging'])('says nothing about one that the switch holds at %s: it ends by itself at its deadline and takes back what it did', async (state) => {
    const runId = await press();
    await before(runId, state);
    await off();
    const said = [];
    for (let i = 0; i < 60; i += 1) {
      said.push(...(await start()));
      clock += 60 * MIN;
    }
    expect((await read(runId)).run.finishedAt).not.toBeNull();
    expect(said).toEqual([]);
    untouched();
  });

  it('says that a run is past its end from the hour after its deadline, once on each start, also when every pass breaks off', async () => {
    const runId = await held();
    const real = s.fetch;
    s.fetch = (async () => {
      throw new RangeError('a bug');
    }) as typeof fetch;
    const broken = { ...s.client, jobs: async () => Promise.reject(new RangeError('a bug')) };
    const { deadlineAt } = (await read(runId)).run;
    clock = deadlineAt.getTime() + 60 * MIN - 1;
    expect(await start({ downloadClient: broken })).toEqual([]);
    const overdue = [{ runId, state: 'downloading', why: ['overdue'] }];
    expect(await start({ downloadClient: broken })).toEqual(overdue);
    expect(await start({ downloadClient: broken })).toEqual(overdue);
    // The pass that ends it is not told of any more.
    s.fetch = real;
    expect((await follow(runId, 20)).run.state).toBe('not_fixed');
    expect(await start()).toEqual([]);
  });

  it('says it also of a run that no pass takes up, because another worker has it', async () => {
    const runId = await held();
    clock += 26 * 60 * MIN;
    await t.db.update(episodeFixRuns).set({ leaseOwner: 'another worker', leaseUntil: sql`clock_timestamp() + interval '5 minutes'` });
    expect(await start()).toEqual([{ runId, state: 'downloading', why: ['overdue'] }]);
  });

  it('says that a run needs staff and left a mark, whatever the switch says; each is closed by its own command', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    s.refuse.add(`link:${P}`);
    const said = [];
    for (let i = 0; i < 20 && said.length === 0; i += 1) said.push(...(await start()));
    const told = [{ runId, state: 'needs_staff', why: ['mark_left', 'needs_staff'] }];
    expect(said).toEqual(told);
    await off();
    clock += 7 * DAY;
    expect(await start()).toEqual(told);
    await expect(close(runId)).rejects.toThrow('Take the mark off first');
    // The person deletes the loose old file, as fix-unmark asks.
    promise = false;
    s.disk.delete(OLD_PATH);
    expect((await unmark(runId)).done).toBe(true);
    const stopped = [{ runId, state: 'needs_staff', why: ['needs_staff'] }];
    expect(await start()).toEqual(stopped);
    // Without apply it only says what it would close.
    expect(await close(runId, false)).toEqual(['needs_staff']);
    expect(await start()).toEqual(stopped);
    expect(await close(runId)).toEqual(['needs_staff']);
    expect(await start()).toEqual([]);
    expect(await close(runId)).toEqual([]);
    const [fix] = await t.db.select().from(fixRequests);
    expect((fix!.actionsTaken as Array<{ step: string }>).filter((x) => x.step === 'fix_run_closed_by_staff')).toHaveLength(1);
    // What the run decided stays as it was.
    expect((await read(runId)).run).toMatchObject({ state: 'needs_staff', ending: { state: 'needs_staff', reason: expect.stringContaining('Nothing was deleted') as string, closedAt: new Date(clock - 2 * MIN).toISOString() } });
  });

  it.each(['gone from Sonarr and the disk', 'gone from Sonarr, still on the disk', 'with every other file of the show, because the share was away'])(
    'still asks for a person after fix-unmark has closed the mark of a file that is %s',
    async (how) => {
      const runId = await press();
      await before(runId, 'exchanging');
      // A copy of the release that nobody can take out keeps the mark on past the end of the run.
      s.jobs.push({ queueId: 77, downloadId: nzo('retry9'), title: s.releases[0]!.title, file: { path: '/dl/x/x.mkv', content: content('COPY', 2_345_678, '23:03') }, sizeLeft: 0, state: 'done' });
      const said = [];
      for (let i = 0; i < 200 && said.length === 0; i += 1) {
        said.push(...(await start({ maxSteps: 1 })));
        clock += 20 * MIN;
      }
      expect(said).toEqual([{ runId, state: expect.any(String) as string, why: ['mark_left'] }]);
      s.jobs = [];
      promise = false;
      const old = s.records.find((r) => r.what.what === 'OLD')!;
      const lost = how.startsWith('with every') ? s.records : [old];
      for (const e of s.episodes) if (lost.some((r) => r.id === e.episodeFileId)) e.episodeFileId = 0;
      s.records = s.records.filter((r) => !lost.includes(r));
      if (how.endsWith('and the disk')) s.disk.delete(old.path);
      await unmark(runId, false);
      expect(await start()).toMatchObject([{ why: ['mark_left'] }]);
      const { done, lines } = await unmark(runId);
      expect([done, lines.at(-1)]).toEqual([true, expect.stringContaining(`fix-close --run ${runId}`)]);
      expect(await start()).toMatchObject([{ runId, why: ['old_file'] }]);
      expect(await close(runId)).toEqual(['old_file']);
      expect(await start()).toEqual([]);
    },
  );

  it('says that the old file is not certain when another way took it while a download was held', async () => {
    const runId = await held();
    promise = false;
    s.disk.delete(OLD_PATH);
    s.put([E], content('STRANGER', 5, '1:00'));
    expect(await start()).toEqual([{ runId, state: 'superseded', why: ['old_file'] }]);
    expect(await start()).toHaveLength(1);
    expect((await read(runId)).run.ending).toMatchObject({ state: 'superseded', oldFileInDoubt: true });
    expect(await close(runId)).toEqual(['old_file']);
    expect(await start()).toEqual([]);
  });

  it('nor certain when nobody can look, because the show has left Sonarr after the grab', async () => {
    const runId = await held();
    promise = false;
    s.showGone = true;
    const said = [];
    for (let i = 0; i < 20 && said.length === 0; i += 1) said.push(...(await start()));
    expect(said).toEqual([{ runId, state: 'not_fixed', why: expect.arrayContaining(['old_file']) as string[] }]);
  });

  it('but not when it was replaced before the run had asked for anything', async () => {
    const runId = await press();
    await before(runId, 'choosing');
    promise = false;
    s.disk.delete(OLD_PATH);
    s.put([E], content('STRANGER', 5, '1:00'));
    expect((await follow(runId)).run.state).toBe('superseded');
    expect(await start()).toEqual([]);
  });

  it('goes on with every repair when the alert itself cannot be read, and says so', async () => {
    const runId = await press();
    const broken = { onNeedsPerson: () => {}, db: new Proxy(t.db, { get: (target, key) => {
      const value = Reflect.get(target, key) as unknown;
      if (key === 'select' && new Error().stack?.includes('listEpisodeFixRunsLeftForAPerson')) throw new Error('a bad row');
      return typeof value === 'function' ? (value.bind(target) as unknown) : value;
    } }) };
    let result = await advanceEpisodeFixRuns(deps(broken));
    expect(result).toMatchObject({ failed: [], tellError: 'a bad row', passes: [{ runId }] });
    for (let i = 0; i < 40 && !(await read(runId)).run.finishedAt; i += 1) {
      s.finish();
      result = await advanceEpisodeFixRuns(deps(broken));
      clock += 2 * MIN;
      s.work();
      s.round();
    }
    expect((await read(runId)).run.state).toBe('completed');
    expect(result.failed).toEqual([]);
    expect((await advanceEpisodeFixRuns(deps({ onNeedsPerson: () => {} }))).tellError).toBeNull();
  });

  it('cannot be closed while it is open', async () => {
    await expect(close(await press())).rejects.toThrow('is still open');
  });
});

describe('the low points of the second review', () => {
  it('says that the old file is gone when it is (N4)', async () => {
    const runId = await press({ requesterId: viewer });
    await before(runId, 'exchanging');
    promise = false;
    s.crash = 'between';
    await pass({ maxSteps: 1 });
    s.disk.delete(OLD_PATH);
    s.restart();
    const { run } = await follow(runId);
    expect(run.state).toBe('needs_staff');
    expect(run.outcomeReason).toContain('The new copy is in place. The old file is not on the disk any more, and this run did not delete it.');
    expect(run.outcomeReason).not.toContain('is on the disk without');
  });

  it('lists a run as paused whose first command stopped inside (N5)', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    s.crash = 'inside';
    await pass({ maxSteps: 1 });
    s.restart();
    s.rescan();
    expect([s.holds(E), s.holds(P)]).toEqual(['OLD', 'NEW1']);
    await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
    const n = swaps().length;
    const { paused } = await advanceEpisodeFixRuns(deps());
    expect(paused.map((p) => p.runId)).toEqual([runId]);
    expect((await listPausedEpisodeFixRuns(t.db)).map((p) => p.runId)).toEqual([runId]);
    expect(swaps()).toHaveLength(n);
  });

  it('uses the result of a scan that takes 6 minutes, and does not start another', async () => {
    const runId = await held();
    const d = deps();
    let since: number | null = null;
    const sleep = async (ms: number) => {
      clock += ms;
      const scan = s.commands.find((c) => c.name === 'RescanSeries' && c.status === 'queued');
      if (scan) since ??= clock;
      if (scan && clock - since! < 6 * MIN) return;
      since = null;
      s.work();
    };
    for (let i = 0; i < 10 && !(await read(runId)).run.finishedAt; i += 1) await advanceEpisodeFixRuns({ ...d, sleep });
    const rec = await read(runId);
    expect(rec.run.state).toBe('completed');
    expect(kinds(rec).filter((k) => k === 'look')).toHaveLength(1);
  });

  it.each(['look', 'rescan'])('waits for a scan that outlasts the pass instead of sending a second one: %s', async (kind) => {
    const runId = await press();
    await before(runId, kind === 'look' ? 'staging' : 'cleaning');
    s.frozen = true;
    for (let i = 0; i < 3; i += 1) await pass({ passMs: 60_000 });
    expect(sent('RescanSeries').length - (kind === 'look' ? 0 : 1)).toBe(1);
    s.frozen = false;
    const rec = await toEnd(runId);
    expect(rec.run.state).toBe('completed');
    expect(kinds(rec).filter((k) => k === kind)).toHaveLength(1);
  });

  it('sends a new scan when Sonarr has forgotten the one it was asked for', async () => {
    const runId = await press();
    await before(runId, 'staging');
    s.frozen = true;
    await pass({ passMs: 60_000 });
    s.commands = [];
    s.frozen = false;
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  it('counts the import of finished downloads as work on the files, and scans only while nothing else does', async () => {
    const runId = await press();
    await before(runId, 'staging');
    s.commands.push({ id: 1, status: 'started', name: 'ProcessMonitoredDownloads', body: {} });
    await pass({ passMs: 10_000 });
    expect(sent('RescanSeries')).toEqual([]);
    s.commands = [];
    await before(runId, 'exchanging');
    s.commands.push({ id: 1, status: 'started', name: 'ProcessMonitoredDownloads', body: {} });
    await pass({ passMs: 10_000 });
    expect(swaps()).toEqual([]);
    s.commands = [];
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  it.each(['staging', 'cleaning'])('never scans while the folder of the show is not there: at %s', async (state) => {
    const runId = await press();
    await before(runId, state);
    s.folderGone = true;
    const n = sent('RescanSeries').length;
    for (let i = 0; i < 3; i += 1) await pass();
    expect((await advanceEpisodeFixRuns(deps())).passes[0]!.waiting).toContain("the show's folder");
    expect(sent('RescanSeries')).toHaveLength(n);
    expect(s.records.length).toBeGreaterThan(3);
    s.folderGone = false;
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  it('says what became of a failed release in Sonarr only when it was read', async () => {
    const runId = await press();
    await until(runId, 'downloading');
    s.jobs[0]!.state = 'failed';
    await pass({ maxSteps: 1 });
    await until(runId, 'downloading');
    s.jobs[0]!.state = 'failed';
    s.event('downloadFailed', s.jobs[0]!.title, s.jobs[0]!.downloadId, P);
    await pass({ maxSteps: 1 });
    const [first, second] = (await read(runId)).attempts;
    expect(first!.outcomeReason).toBe('The download failed or could not be unpacked.');
    expect(second!.outcomeReason).toBe('The download failed or could not be unpacked. Sonarr recorded it as failed, and blocks the release when it does that.');
  });
});

describe('another download that may land on the episode or the spare one (edge cases of #1562)', () => {
  /** Somebody sends one; its name says the episodes. */
  const send = (episodes: number[], id = nzo('theirs')) =>
    s.grab(`Some.Show.S01${episodes.map((n) => `E0${n - 100}`).join('')}.720p-THEIRS`, content('THEIRS', 9_000, '1:00'), episodes, id);
  const kinds = async (runId: string) => (await read(runId)).attempts.flatMap((a) => a.calls.map((c) => c.kind));
  /** Passes until the run has ended, with every download as it is. */
  const ends = async (runId: string, max = 20) => {
    for (let n = 0; n < max && !(await read(runId)).run.finishedAt; n += 1) await pass();
    return (await read(runId)).run;
  };
  const onlyTheirs = () => expect(s.jobs.map((j) => j.downloadId)).toEqual([nzo('theirs')]);
  /** The next time the run asks for `what`, this happens right after Sonarr's answer. */
  const after = (what: string, then: () => void) => {
    const real = s.fetch;
    let done = false;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      const answer = await real(input as never, init);
      if (!done && `${init.method ?? 'GET'} ${String(input)}`.includes(what)) {
        done = true;
        then();
      }
      return answer;
    }) as typeof fetch;
  };

  it('on the spare one, right before the grab: takes another spare episode', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    send([104, P]);
    expect((await until(runId, 'downloading')).stagingEpisodeIds).toEqual([106]);
    expect((await read(runId)).attempts.map((a) => a.outcome)).toEqual(['abandoned', null]);
    expect(sent('POST /release')).toHaveLength(1);
  });

  it.each([['the episode', E], ['the spare one', P]])('on %s, taken a moment before the grab and not in the queue yet: waits until the queue shows it', async (_, on) => {
    const runId = await press();
    await before(runId, 'grabbing');
    send([on]);
    s.jobs.at(-1)!.unlisted = true;
    expect((await pass({ maxSteps: 1 }))?.waiting).toContain('has just taken');
    expect(besidesTheMark()).toEqual([]);
    await pass({ maxSteps: 1 });
    expect((await read(runId)).attempts[0]!.outcome).toBe('abandoned');
  });

  it.each([['the spare one', [P]], ['a neighbour and the spare one', [104, P]], ['a neighbour and the episode', [E, 104]]])(
    'on %s, while the download is held: ends with the old file in place, and staff are told',
    async (_, on) => {
      const runId = await held();
      send(on);
      await pass();
      const { run } = await read(runId);
      expect(run).toMatchObject({ state: 'not_fixed', report: expect.stringContaining(nzo('theirs')) as string });
      onlyTheirs();
      untouched();
    },
  );

  it('is seen by its grab too, when the queue does not list it', async () => {
    const runId = await held();
    send([104, P]);
    s.jobs.pop();
    await pass();
    expect((await read(runId)).run.state).toBe('not_fixed');
    untouched();
  });

  it('is seen when Sonarr matched it to no episode of the season of the spare one', async () => {
    const runId = await held();
    s.grab('Some Show pack', content('THEIRS', 9_000, '1:00'), [], nzo('theirs'));
    await pass();
    expect((await read(runId)).run.state).toBe('not_fixed');
    untouched();
  });

  it.each([['the episode', [E]], ['the spare one', [P]], ['both', [E, P]]])('on %s, before the exchange: no exchange, and only the own copy goes', async (_, on) => {
    const runId = await press();
    await before(runId, 'exchanging');
    send(on);
    expect(await ends(runId)).toMatchObject({ state: 'not_fixed', report: expect.stringContaining(nzo('theirs')) as string });
    expect(swaps()).toEqual([]);
    onlyTheirs();
    untouched();
  });

  it('is seen by the last read, right before the exchange is sent', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    after('/manualimport?', () => send([104, P]));
    expect((await ends(runId)).state).toBe('not_fixed');
    expect(swaps()).toEqual([]);
    untouched();
  });

  it.each([['the episode', [E]], ['the spare one', [P]]])('on %s, when the first command has not worked: the old file stays, and nothing is sent again', async (_, on) => {
    const runId = await press();
    await before(runId, 'exchanging');
    s.crash = 'inside';
    await pass({ maxSteps: 1 });
    s.restart();
    expect([s.holds(E), s.holds(P)]).toEqual(['OLD', null]);
    send(on);
    const run = await ends(runId);
    expect((await kinds(runId)).filter((k) => /exchange|park|undo/.test(k))).toEqual(['exchange']);
    expect(run).toMatchObject({ state: 'not_fixed', report: expect.stringContaining(nzo('theirs')) as string });
    onlyTheirs();
    untouched();
  });

  it('on the episode, between the two commands: the old file gets its place all the same, and stays until that download is gone', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    s.crash = 'between';
    await pass({ maxSteps: 1 });
    s.restart();
    send([E]);
    for (let i = 0; i < 8; i += 1) await pass();
    expect([s.holds(E), s.holds(P)]).toEqual(['NEW1', 'OLD']);
    s.jobs = s.jobs.filter((j) => j.downloadId !== nzo('theirs'));
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  it('on the episode, before the delete: the old file stays until that download is gone', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    send([E]);
    for (let i = 0; i < 8; i += 1) expect((await pass())?.waiting).toContain(nzo('theirs'));
    expect([s.holds(E), s.holds(P)]).toEqual(['NEW1', 'OLD']);
    // The folder is not scanned again on every pass for that.
    expect((await kinds(runId)).filter((k) => k === 'rescan')).toHaveLength(1);
    s.jobs = s.jobs.filter((j) => j.downloadId !== nzo('theirs'));
    clock += 10 * MIN;
    expect((await toEnd(runId)).run.state).toBe('completed');
    expect(s.onDisk('OLD')).toEqual([]);
  });

  it('and staff get both files after 24 hours, with the name of the download', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    send([E]);
    for (let i = 0; i < 1_000 && !(await read(runId)).run.finishedAt; i += 1) await pass();
    const { run } = await read(runId);
    expect(run).toMatchObject({ state: 'needs_staff', outcomeReason: expect.stringContaining(nzo('theirs')) as string });
    expect(clock - run.createdAt.getTime()).toBeGreaterThan(FIX_CLEANING_MS);
    expect([s.holds(E), s.holds(P)]).toEqual(['NEW1', 'OLD']);
  });

  it('on both, before the delete: a person at once, because its import would take both files', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    send([E, P]);
    await pass();
    expect((await read(runId)).run).toMatchObject({ state: 'needs_staff', outcomeReason: expect.stringContaining(nzo('theirs')) as string });
    expect([s.holds(E), s.holds(P)]).toEqual(['NEW1', 'OLD']);
  });

  it.each(['on the spare one only', 'one that has failed'])('does not hold the delete up: %s', async (what) => {
    const runId = await press();
    await before(runId, 'cleaning');
    send(what === 'one that has failed' ? [E] : [P]);
    if (what === 'one that has failed') {
      // Sonarr writes that down in the same pass in which its queue says so.
      s.jobs.at(-1)!.state = 'failed';
      s.event('downloadFailed', s.jobs.at(-1)!.title, nzo('theirs'), E);
      s.removesFailed = false;
    }
    clock += 10 * MIN;
    await pass();
    expect((await read(runId)).run.state).toBe('completed');
    onlyTheirs();
  });

  it('is held up by one that Sonarr has imported onto the other episode it names only, for as long as it can still come', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    send([E, 104]);
    s.event('downloadFolderImported', 'THEIRS', nzo('theirs'), 104);
    s.jobs.pop();
    for (let i = 0; i < 4; i += 1) expect((await pass())?.waiting).toContain(nzo('theirs'));
    for (let i = 0; i < 3; i += 1) await pass();
    expect((await read(runId)).run.state).toBe('completed');
  });
  it('is not held up by one that Sonarr has imported onto the episode', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    send([E, 104]);
    s.event('downloadFolderImported', 'THEIRS', nzo('theirs'), E);
    await pass();
    expect((await read(runId)).run.state).toBe('completed');
  });

  it('is held up by one that only its grab shows for 10 minutes, and for as long as the client lists it', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    send([E]);
    s.jobs.at(-1)!.agedOut = true;
    for (let i = 0; i < 8; i += 1) expect((await pass())?.waiting).toContain(nzo('theirs'));
    s.jobs.pop();
    expect((await pass())?.ended).toBe(true);
    // Now one that the client does not list at all.
    fresh();
    await t.db.delete(episodeFixAttempts);
    await t.db.delete(episodeFixRuns);
    await t.db.delete(fixRequests);
    const second = await press();
    await before(second, 'cleaning');
    send([E]);
    s.jobs.pop();
    const from = clock;
    while (!(await read(second)).run.finishedAt) await pass();
    expect(clock - from).toBeGreaterThanOrEqual(10 * MIN);
    expect(clock - from).toBeLessThan(16 * MIN);
  });

  it('is not our own grab, also when Sonarr wrote that down once more without an id', async () => {
    const runId = await held();
    s.event('grabbed', s.releases[0]!.title, null, P);
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  const searches = [
    ['EpisodeSearch', { episodeIds: [104, P] }],
    ['SeasonSearch', { seriesId: 77, seasonNumber: 1 }],
    ['SeriesSearch', { seriesId: 77 }],
    ['MissingEpisodeSearch', {}],
  ] as const;
  const search = (name: string, body: Record<string, unknown>) => {
    s.commands.push({ id: 990, name, status: 'started', body });
    return () => Object.assign(s.commands.find((c) => c.id === 990)!, { status: 'completed', ended: new Date(clock).toISOString() });
  };
  it.each(['grabbing', 'exchanging', 'cleaning'].flatMap((state) => searches.map(([name, body]) => [state, name, body] as const)))(
    'waits at %s for a %s that can reach the episode or the spare one, and goes on when it found nothing',
    async (state, name, body) => {
      const runId = await press();
      await before(runId, state);
      const [kind, holds] = [{ grabbing: 'grab', exchanging: 'exchange', cleaning: 'delete_old' }[state]!, [s.holds(E), s.holds(P)]];
      const ended = search(name, body);
      expect((await pass())?.waiting).toContain('a search');
      expect(await kinds(runId)).not.toContain(kind);
      expect([s.holds(E), s.holds(P)]).toEqual(holds);
      ended();
      expect((await toEnd(runId)).run.state).toBe('completed');
    },
  );

  it('gives the old file to staff after 24 hours of a search that never ends, also when that began before the first scan', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    search('MissingEpisodeSearch', {});
    const from = clock;
    for (let i = 0; i < 80 && !(await read(runId)).run.finishedAt; i += 1) await pass({ pollMs: 10 * MIN });
    expect((await read(runId)).run.state).toBe('needs_staff');
    expect(clock - from).toBeGreaterThanOrEqual(FIX_CLEANING_MS - 30 * MIN);
    expect(clock - from).toBeLessThan(FIX_CLEANING_MS + 60 * MIN);
    expect([s.holds(E), s.holds(P)]).toEqual(['NEW1', 'OLD']);
  });

  it('does not wait for a search of another show or of other episodes', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    search('SeriesSearch', { seriesId: 78 });
    search('EpisodeSearch', { episodeIds: [104] });
    search('SeasonSearch', { seriesId: 77, seasonNumber: 2 });
    await pass();
    expect((await read(runId)).run.state).toBe('completed');
  });

  it('ends without an exchange when a search that ran in between brought a copy', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    const ended = search('EpisodeSearch', { episodeIds: [E] });
    await pass();
    send([E]);
    ended();
    expect((await ends(runId)).state).toBe('not_fixed');
    expect(swaps()).toEqual([]);
    onlyTheirs();
    untouched();
  });
});

/** OpenProject #1646: on the rig Sonarr imported such a download over the old file, before the run had its mark on it and after the run had taken the mark off. */
describe('another download that only a download client knows', () => {
  const TITLE = 'Some.Show.S01E03.720p-THEIRS';
  /** Somebody put it into the client, and Sonarr has neither sent for it nor listed it yet. */
  const theirs = (o: Partial<(typeof s.jobs)[number]> = {}) =>
    void s.jobs.push({ queueId: 70, downloadId: nzo('theirs'), title: TITLE, file: { path: `/dl/theirs/${TITLE}.mkv`, content: content('THEIRS', 9_000, '1:00') }, sizeLeft: 0, state: 'done', agedOut: true, ...o });
  const gone = () => void (s.jobs = s.jobs.filter((j) => j.downloadId !== nzo('theirs')));
  /** How often something is read from now on. */
  const count = (path: string) => {
    const real = s.fetch;
    const c = { n: 0 };
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      if ((init.method ?? 'GET') === 'GET' && new URL(String(input)).pathname.endsWith(path)) c.n += 1;
      return real(input as never, init);
    }) as typeof fetch;
    return c;
  };
  const ticket = async () => (await t.db.select().from(tickets))[0]!.body;
  const said = async (fixRequestId: string) => {
    await setOnePressFix({ db: t.db, on: true, actorId: null });
    const status = await readOnePressStatus({ db: t.db, arr: deps().arr, userId: viewer, mediaItemId, now: new Date(clock) });
    await setOnePressFix({ db: t.db, on: false, actorId: null });
    return status.runs.find((r) => r.fixRequestId === fixRequestId)?.text;
  };

  it('before anything is done: the run waits, writes nothing, and goes on when it is gone', async () => {
    const runId = await press();
    theirs();
    for (let i = 0; i < 4; i += 1) expect((await pass())?.waiting).toBe(`a download that may be for this episode and that Sonarr does not list yet: "${TITLE}" (${nzo('theirs')})`);
    expect((await read(runId)).run.state).toBe('diagnosing');
    expect(s.sent).toEqual([]);
    gone();
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  it('that came during the search: no mark and no download before it is gone', async () => {
    const runId = await press();
    await before(runId, 'choosing');
    afterRead('/release', 1, () => theirs());
    expect((await pass())?.waiting).toContain(nzo('theirs'));
    expect((await read(runId)).run.state).toBe('choosing');
    expect(s.sent).toEqual([]);
  });

  it.each([['only a client knows it', true], ['it is in the queue', false]])('that loads for a long time while the next copy is chosen: no indexer is asked before it is gone: %s', async (_, agedOut) => {
    const runId = await press();
    await before(runId, 'choosing');
    theirs({ state: 'downloading', sizeLeft: 9, agedOut });
    const searches = count('/release');
    for (let i = 0; i < 20; i += 1) await pass();
    expect([searches.n, (await read(runId)).run.state]).toEqual([0, 'choosing']);
    gone();
    expect((await toEnd(runId)).run.state).toBe('completed');
    expect(searches.n).toBe(1);
  });

  it('that came right before the grab: nothing is asked for', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    theirs();
    expect((await pass())?.waiting).toContain(nzo('theirs'));
    expect(besidesTheMark()).toEqual([]);
    gone();
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  it('that was done long ago holds the diagnosis up for 10 minutes only, and then the search: no copy is loaded that could not take its place', async () => {
    const runId = await press({ requesterId: viewer });
    theirs({ doneAt: new Date(clock - 60 * MIN) });
    const [from, searches] = [clock, count('/release')];
    expect((await pass())?.waiting).toContain(nzo('theirs'));
    await before(runId, 'choosing');
    expect(clock - from).toBeGreaterThanOrEqual(10 * MIN);
    for (let i = 0; i < 4; i += 1) expect((await pass())?.waiting).toContain(nzo('theirs'));
    expect([searches.n, s.sent, (await read(runId)).run.state]).toEqual([0, [], 'choosing']);
    clock += 24 * 60 * MIN;
    for (let i = 0; i < 4 && !(await read(runId)).run.finishedAt; i += 1) await pass();
    const { run } = await read(runId);
    expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringContaining('It waited for a download that may be for this episode') as string });
    expect([searches.n, s.sent, s.holds(E)]).toEqual([0, [], 'OLD']);
    expect(await said(run.fixRequestId)).toBe("We couldn't fix this one. We've told the staff.");
  });
  it('that was done long ago and comes right before the grab: nothing is loaded, and the run goes on when it is gone', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    clock += 30 * MIN;
    theirs({ doneAt: new Date(clock - 60 * MIN) });
    for (let i = 0; i < 4; i += 1) expect((await pass())?.waiting).toContain(nzo('theirs'));
    expect(besidesTheMark()).toEqual([]);
    gone();
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  it('that was done while Sonarr was away: the 10 minutes begin when Sonarr is back', async () => {
    const runId = await press();
    clock += 60 * MIN;
    s.startedAt = new Date(clock - MIN).toISOString();
    theirs({ doneAt: new Date(clock - 30 * MIN) });
    for (let i = 0; i < 4; i += 1) expect((await pass())?.waiting).toContain(nzo('theirs'));
    expect(s.sent).toEqual([]);
    await pass();
    await pass();
    expect((await read(runId)).run.state).not.toBe('diagnosing');
  });

  it('that was done long ago, and Sonarr does not say since when it has been up: the 10 minutes begin with the run', async () => {
    const runId = await press();
    s.startedAt = undefined;
    theirs({ doneAt: new Date(clock - 60 * MIN) });
    for (let i = 0; i < 5; i += 1) expect((await pass())?.waiting).toContain(nzo('theirs'));
    await pass({ maxSteps: 1 });
    expect((await read(runId)).run.state).toBe('choosing');
  });

  it('an old grab of Sonarr with an unfinished job: one of 11 hours is waited for, one of 20 days stands still', async () => {
    const grabbed = (hours: number) => {
      s.grab(TITLE, content('THEIRS', 9_000, '1:00'), [E], nzo('theirs'));
      Object.assign(s.jobs[0]!, { state: 'downloading', sizeLeft: 9, agedOut: true });
      for (const h of s.history) h.date = new Date(clock - hours * 60 * MIN).toISOString();
    };
    grabbed(11);
    const first = await press();
    for (let i = 0; i < 8; i += 1) expect((await pass())?.waiting).toContain(nzo('theirs'));
    await requestEpisodeFixStop({ db: t.db, runId: first, actorId: null });
    await pass();
    fresh();
    grabbed(20 * 24);
    const second = await press();
    for (let i = 0; i < 9; i += 1) await pass({ maxSteps: 1 });
    expect((await read(second)).run.state).not.toBe('diagnosing');
  });

  it('that is no job of Sonarr, by its category: it does not hold the run up', async () => {
    const runId = await press();
    theirs({ category: 'movies' });
    await pass({ maxSteps: 1 });
    expect((await read(runId)).run.state).toBe('choosing');
  });

  it('that failed, is for another episode, or is in the queue for another show does not hold it up', async () => {
    theirs({ state: 'failed' });
    theirs({ downloadId: nzo('b'), title: 'Some.Show.S01E04.720p-THEIRS' });
    const runId = await press();
    s.jobs.push({ queueId: 71, downloadId: nzo('c'), title: 'Some.Show.2019.S01E03.720p-X', file: { path: '/dl/c/c.mkv', content: content('C', 9, '1:00') }, sizeLeft: 9, state: 'downloading', agedOut: true });
    const real = s.fetch;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      const u = new URL(String(input));
      if (!u.pathname.endsWith('/queue') || u.searchParams.get('seriesIds')) return real(input as never, init);
      return new Response(JSON.stringify({ page: 1, pageSize: 1000, totalRecords: 1, records: [{ id: 1, seriesId: 78, episodeId: 9, seasonNumber: 1, downloadId: nzo('c'), title: 'x', status: 'downloading' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    await pass({ maxSteps: 1 });
    s.fetch = real;
    expect((await read(runId)).run.state).toBe('choosing');
  });

  it('that never goes: the run ends after its 24 hours and names it', async () => {
    const runId = await press();
    theirs({ state: 'downloading', sizeLeft: 9 });
    await pass();
    clock += 24 * 60 * MIN;
    for (let i = 0; i < 4 && !(await read(runId)).run.finishedAt; i += 1) await pass();
    const { run } = await read(runId);
    expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringContaining(`It waited for a download that may be for this episode and that Sonarr does not list yet: "${TITLE}"`) as string });
    expect(s.sent).toEqual([]);
  });

  it('the run ends after its 24 hours without having waited for one that came later: that one is not what it waited for', async () => {
    const runId = await press();
    s.down = true;
    await pass();
    clock += 24 * 60 * MIN;
    s.down = false;
    theirs({ state: 'downloading', sizeLeft: 9 });
    for (let i = 0; i < 4 && !(await read(runId)).run.finishedAt; i += 1) await pass();
    const { run } = await read(runId);
    expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringContaining('It did not finish in its 24 hours.') as string });
    expect(run.outcomeReason).not.toContain('It waited for');
  });

  it('what the run waits for is written down once, and goes when the wait is over', async () => {
    const runId = await press();
    theirs();
    for (let i = 0; i < 4; i += 1) await pass();
    const facts = async () => (await t.db.select().from(ledgerEvents)).filter((e) => JSON.stringify(e).includes('waitsFor')).length;
    expect((await read(runId)).run.diagnosis).toMatchObject({ waitsFor: expect.stringContaining(nzo('theirs')) as string });
    expect(await facts()).toBeLessThanOrEqual(1);
    gone();
    await pass({ maxSteps: 1 });
    expect((await read(runId)).run.diagnosis).not.toHaveProperty('waitsFor');
  });

  it('the download of this run is not another one, when it is in the queue again under the name of this episode', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    const { attempts } = await read(runId);
    s.jobs.push({ queueId: 72, downloadId: attempts[0]!.downloadId!, title: release(1).title, file: { path: '/dl/again/x.mkv', content: content('AGAIN', 2_000_001, '25:00') }, sizeLeft: 0, state: 'done' });
    let waiting: string | null | undefined;
    for (let i = 0; i < 3; i += 1) waiting = (await pass())?.waiting;
    expect(waiting ?? '').not.toContain('another download');
    s.jobs = [];
    expect((await toEnd(runId)).run.state).toBe('completed');
  });
  describe('a pack of which Sonarr has imported the other episodes, and not this one', () => {
    const PACK = 'Some.Show.S01E02-E03.720p.WEB-DL-PACK';
    /** Sent for by hand while the mark is on, and done. In the client the file of this episode is still there. */
    const pack = () => {
      const at = clock - 30 * MIN;
      for (const id of [102, E]) s.event('grabbed', PACK, nzo('pack'), id, { downloadClientName: TWO_CLIENTS === 'second' ? 'SABnzbd-Fast' : 'SABnzbd' }, at);
      s.event('downloadFolderImported', PACK, nzo('pack'), 102, {}, at + 5 * MIN);
      theirs({ queueId: 71, downloadId: nzo('pack'), title: PACK, file: { path: '/dl/pack/Some.Show.S01E03.mkv', content: content('THEIRS', 9_000, '1:00', { reads: 'Bluray-1080p' }) }, agedOut: false });
      s.alsoQueued.push({ downloadId: nzo('pack'), episodeId: E, seasonNumber: 1 } as never);
    };
    it.each([
      ['Sonarr has just started', () => s.restart()],
      ['Sonarr could not read its client', () => void s.clientsDown.add(TWO_CLIENTS === 'second' ? 2 : 1)],
    ])('its queue does not list the pack for a minute: the old file stays: %s', async (_, happens) => {
      const runId = await press();
      await before(runId, 'cleaning');
      pack();
      let waiting: string | null | undefined;
      for (let i = 0; i < 4; i += 1) waiting = (await pass())?.waiting;
      expect(waiting).toContain(nzo('pack'));
      happens();
      const { passes } = await advanceEpisodeFixRuns(deps());
      expect(passes[0]?.waiting).toContain(nzo('pack'));
      expect([s.holds(E), s.holds(P)]).toEqual(['NEW1', 'OLD']);
      expect(sent('DELETE /episodefile')).toEqual([]);
    });
    describe('it went to a client that only Sonarr can read', () => {
      const HASH = 'A'.repeat(40);
      /** `as`: what the grab calls the client. `days`: how long ago it was sent for. */
      const torrent = (o: { as?: string; days?: number } = {}) => {
        s.clients.push({ id: 3, name: 'qBittorrent', implementation: 'QBittorrent', enable: true, protocol: 'torrent', priority: 1, host: 'qb.downloads', port: 8080, tags: [], category: 'tv' });
        const at = clock - (o.days ? o.days * 24 * 60 : 30) * MIN;
        for (const id of [102, E]) s.event('grabbed', PACK, HASH, id, { downloadClientName: o.as ?? 'qBittorrent' }, at);
        s.event('downloadFolderImported', PACK, HASH, 102, {}, at + 5 * MIN);
        theirs({ queueId: 71, downloadId: HASH, title: PACK, client: 3, file: { path: '/dl/pack/Some.Show.S01E03.mkv', content: content('THEIRS', 9_000, '1:00', { reads: 'Bluray-1080p' }) }, agedOut: false });
        s.alsoQueued.push({ downloadId: HASH, episodeId: E, seasonNumber: 1 });
      };
      const waits = async (passes: number) => {
        let waiting: string | null | undefined;
        for (let i = 0; i < passes; i += 1) waiting = (await pass())?.waiting;
        return waiting;
      };
      const both = () => [s.holds(E), s.holds(P), sent('DELETE /episodefile').length];

      it.each([
        ['sent for half an hour ago', {}],
        ['sent for five days ago, so only this run has seen that it waits', { days: 5 }],
        ['under a name that no client of Sonarr has now', { as: 'qbit before' }],
      ] as Array<[string, { as?: string; days?: number }]>)('Sonarr fails to read that client once, and its health page is clean: both files stay, and then it lists the pack again: %s', async (_, o) => {
        const runId = await press();
        await before(runId, 'cleaning');
        s.startedAt = new Date(clock - 600 * MIN).toISOString();
        torrent(o);
        expect(await waits(3)).toContain(HASH);
        s.clientsDown.add(3);
        // No round of Sonarr in between: it has just lost the list.
        for (let i = 0; i < 3; i += 1) expect((await advanceEpisodeFixRuns(deps())).passes[0]?.waiting).toContain(`(${HASH}) in ${o.as ?? 'qBittorrent'}. Nothing lists it any more, and nothing says that it is over`);
        expect(both()).toEqual(['NEW1', 'OLD', 0]);
        s.clientsDown.clear();
        expect(await waits(2)).not.toContain('Nothing lists it');
        expect(both()).toEqual(['NEW1', 'OLD', 0]);
      });
      it('somebody takes it out of Sonarr with its blocklist: Sonarr writes down that it failed, and the run goes on', async () => {
        const runId = await press();
        await before(runId, 'cleaning');
        torrent();
        expect(await waits(3)).toContain(HASH);
        s.jobs = s.jobs.filter((j) => j.downloadId !== HASH);
        for (const id of [102, E]) s.event('downloadFailed', PACK, HASH, id);
        expect((await toEnd(runId)).run.state).toBe('completed');
      });
      it('somebody takes it out by hand, and nothing says so: after 24 hours staff have both files, and the report names it', async () => {
        const runId = await press();
        await before(runId, 'cleaning');
        torrent();
        await waits(3);
        s.jobs = s.jobs.filter((j) => j.downloadId !== HASH);
        expect(await waits(3)).toContain(HASH);
        clock += 24 * 60 * MIN;
        for (let i = 0; i < 4 && !(await read(runId)).run.finishedAt; i += 1) await pass();
        const { run } = await read(runId);
        expect(run).toMatchObject({ state: 'needs_staff', outcomeReason: expect.stringContaining(`There was another download for this episode: "${PACK}" (${HASH}). Sonarr does not list it now, its history has no end for it, and this app cannot see in its download client whether it is still there. Look there.`) as string });
        expect(both()).toEqual(['NEW1', 'OLD', 0]);
      });
      it('sent for five days ago, never seen by this run, and not listed: an old grab does not hold every Fix for good', async () => {
        const runId = await press();
        torrent({ days: 5 });
        s.jobs = [];
        expect((await toEnd(runId)).run.state).toBe('completed');
      });
      it('seen before the run had looked at the episode, and lost since: it still counts before the search', async () => {
        const runId = await press();
        torrent({ days: 5 });
        Object.assign(s.jobs.at(-1)!, { state: 'downloading', sizeLeft: 9 });
        expect(await waits(3)).toContain('downloading now: Some.Show.S01E02-E03');
        s.clientsDown.add(3);
        s.startedAt = new Date(clock - 600 * MIN).toISOString();
        await before(runId, 'choosing');
        for (let i = 0; i < 3; i += 1) expect((await pass())?.waiting).toContain(`"${PACK}" (${HASH})`);
        expect([s.sent, s.holds(E)]).toEqual([[], 'OLD']);
      });
      it('the run ends without a new copy: it says that nobody can tell, and not that the file will be replaced', async () => {
        const runId = await press({ requesterId: viewer });
        await until(runId, 'downloading');
        torrent();
        s.clientsDown.add(3);
        for (let i = 0; i < 30 && !(await read(runId)).run.finishedAt; i += 1) await pass();
        const { run } = await read(runId);
        expect(run.outcomeReason).toContain(`There was another download for this episode, and nobody can tell whether it is still there: "${PACK}" (${HASH}). Sonarr does not list it now, and this app cannot see in its download client (qBittorrent).`);
        expect(run.outcomeReason).not.toContain('probably');
      });
    });
    describe('somebody presses "Mark as failed" on Sonarr\'s history page: Sonarr writes that it failed, and goes on with it', () => {
      const markFailed = () => [102, E].forEach((id) => s.event('downloadFailed', PACK, nzo('pack'), id, { message: 'Manually marked as failed' }));
      it.each([
        ['Sonarr starts again', () => s.restart()],
        ['Sonarr misses its client once', () => void s.clientsDown.add(TWO_CLIENTS === 'second' ? 2 : 1)],
      ])('and then %s: nothing is lost, and the run goes on when it is out of the queue and the client', async (_, happens) => {
        const runId = await press();
        await before(runId, 'cleaning');
        pack();
        for (let i = 0; i < 2; i += 1) expect((await pass())?.waiting).toContain(nzo('pack'));
        markFailed();
        for (let i = 0; i < 8; i += 1) await pass();
        happens();
        for (let i = 0; i < 2; i += 1) expect((await advanceEpisodeFixRuns(deps())).passes[0]?.waiting).toContain(`(${nzo('pack')}) in SABnzbd${TWO_CLIENTS === 'second' ? '-Fast' : ''}. Sonarr's history says failed, and that alone does not stop its import`);
        expect([s.onDisk('OLD').length, sent('DELETE /episodefile')]).toEqual([1, []]);
        s.clientsDown.clear();
        s.jobs = s.jobs.filter((j) => j.downloadId !== nzo('pack'));
        expect((await toEnd(runId)).run.state).toBe('completed');
      });
      it('the run ends without a new copy a minute later: the report does not say that nothing waits', async () => {
        const runId = await press();
        await until(runId, 'downloading');
        pack();
        markFailed();
        // Sonarr's list does not have it just now.
        s.jobs.at(-1)!.agedOut = true;
        await t.db.update(episodeFixRuns).set({ deadlineAt: new Date(clock) }).where(eq(episodeFixRuns.id, runId));
        for (let i = 0; i < 8 && !(await read(runId)).run.finishedAt; i += 1) await advanceEpisodeFixRuns(deps());
        const { run } = await read(runId);
        expect(run.outcomeReason).toContain(`has a download that may be for this episode, and Sonarr does not list it for this show: "${PACK}"`);
        expect(run.report).toContain('The current file is still there for now.');
      });
    });
    it.each([['exchanging', 'DownloadClientStatusCheck'], ['cleaning', 'DownloadClientCheck']])('sent for five days ago, never seen, and Sonarr does not reach its client: nothing is done for as long as its health page says so: %s', async (state, source) => {
      s.clients.push({ id: 3, name: 'qBittorrent', implementation: 'QBittorrent', enable: true, protocol: 'torrent', priority: 1, host: 'qb.downloads', port: 8080, tags: [], category: 'tv' });
      for (const id of [102, E]) s.event('grabbed', PACK, 'A'.repeat(40), id, { downloadClientName: 'qBittorrent' }, clock - 5 * 24 * 60 * MIN);
      const runId = await press();
      await before(runId, state);
      const real = s.fetch;
      s.fetch = (async (input: unknown, init: RequestInit = {}) =>
        new URL(String(input)).pathname.endsWith('/health') ? new Response(JSON.stringify([{ source, type: 'error', message: 'qBittorrent' }]), { status: 200, headers: { 'content-type': 'application/json' } }) : real(input as never, init)) as typeof fetch;
      for (let i = 0; i < 3; i += 1) expect((await pass())?.waiting).toContain(`(${'A'.repeat(40)}) in qBittorrent. Nothing lists it any more`);
      expect([s.onDisk('OLD').length, sent('DELETE /episodefile'), (await read(runId)).run.state]).toEqual([1, [], state]);
      s.fetch = real;
      expect((await toEnd(runId)).run.state).toBe('completed');
    });
    it('failed once and sent for again under the same id: the older end does not count', async () => {
      const runId = await press();
      await before(runId, 'cleaning');
      s.event('grabbed', PACK, nzo('pack'), E, {}, clock - 90 * MIN);
      s.event('downloadFailed', PACK, nzo('pack'), E, {}, clock - 80 * MIN);
      pack();
      s.restart();
      expect((await advanceEpisodeFixRuns(deps())).passes[0]?.waiting).toContain(nzo('pack'));
      expect(sent('DELETE /episodefile')).toEqual([]);
    });
    it.each([['silent', true], ['silent, and switched off in Sonarr', false]])('its client is %s, and Sonarr does not list it: the run names it and keeps both files', async (_, enable) => {
      const OURS = TWO_CLIENTS === 'second' ? 2 : 1;
      const runId = await press();
      await before(runId, 'cleaning');
      pack();
      for (let i = 0; i < 2; i += 1) await pass();
      s.appHears.set(OURS, 'nothing');
      s.clients.find((c) => c.id === OURS)!.enable = enable;
      s.clientsDown.add(OURS);
      expect((await advanceEpisodeFixRuns(deps())).passes[0]?.waiting).toContain(`(${nzo('pack')}) in ${s.clients.find((c) => c.id === OURS)!.name}. Nothing lists it any more`);
      expect([s.holds(E), s.holds(P), sent('DELETE /episodefile')]).toEqual(['NEW1', 'OLD', []]);
    });
    it('a file of two episodes: imported onto one of them long ago and refused for the other, it still waits', async () => {
      pair();
      s.releases = [release(2, { title: 'Some.Show.S01E03E04.1080p.WEB-DL-PAIR' })];
      const TWO = 'Some.Show.S01E03-E04.720p.WEB-DL-PACK';
      const at = clock - 5 * 24 * 60 * MIN;
      for (const id of [103, 104]) s.event('grabbed', TWO, nzo('pack'), id, {}, at);
      s.event('downloadFolderImported', TWO, nzo('pack'), 103, {}, at + 5 * MIN);
      const runId = await press();
      await before(runId, 'cleaning');
      theirs({ queueId: 71, downloadId: nzo('pack'), title: TWO, file: { path: '/dl/pack/Some.Show.S01E04.mkv', content: content('THEIRS', 9_000, '1:00', { reads: 'Bluray-1080p' }) }, agedOut: false });
      s.alsoQueued.push({ downloadId: nzo('pack'), episodeId: 104, seasonNumber: 1 });
      expect((await advanceEpisodeFixRuns(deps())).passes[0]?.waiting).toContain(nzo('pack'));
      s.restart();
      expect((await advanceEpisodeFixRuns(deps())).passes[0]?.waiting).toContain(nzo('pack'));
      expect([s.onDisk('OLD').length, sent('DELETE /episodefile').length]).toEqual([1, 0]);
    });
  });

  describe('right before the exchange', () => {
    it('only a client knows one: nothing is exchanged before it is gone', async () => {
      const runId = await press();
      await before(runId, 'exchanging');
      theirs();
      for (let i = 0; i < 4; i += 1) expect((await pass())?.waiting).toBe(`another download that may be for the episode to go: "${TITLE}" (${nzo('theirs')}) in ${s.clients[TWO_CLIENTS === 'second' ? 1 : 0]!.name}`);
      expect([swaps(), s.holds(E), (await read(runId)).run.state]).toEqual([[], 'OLD', 'exchanging']);
      gone();
      expect((await toEnd(runId)).run.state).toBe('completed');
    });
    it('a client does not answer: nothing is exchanged before it does', async () => {
      const runId = await press();
      await before(runId, 'exchanging');
      const other = TWO_CLIENTS === 'second' ? s.first : s.second;
      const silent = { downloadClients: [s.client, { address: other.address, remove: async () => undefined, jobs: async () => Promise.reject(new TypeError('fetch failed')) }] as FixDownloadClient[] };
      for (let i = 0; i < 3; i += 1) expect((await pass(silent))?.waiting).toContain('an answer of ');
      expect([swaps(), s.holds(E)]).toEqual([[], 'OLD']);
      expect((await toEnd(runId)).run.state).toBe('completed');
    });
    it('one that never goes: the run ends after its 24 hours with the old file, and names it', async () => {
      const runId = await press();
      await before(runId, 'exchanging');
      theirs({ state: 'downloading', sizeLeft: 9 });
      await pass();
      clock += 24 * 60 * MIN;
      for (let i = 0; i < 30 && !(await read(runId)).run.finishedAt; i += 1) await pass();
      const { run } = await read(runId);
      expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringContaining(`It waited for another download that may be for the episode to go: "${TITLE}"`) as string });
      expect([swaps(), s.holds(E)]).toEqual([[], 'OLD']);
    });
  });

  it.each([
    ['for the spare episode, right before the grab', 'grabbing', P, 'the queue to show a download that Sonarr has just taken'],
    ['for two other episodes, right before the exchange', 'exchanging', 101, "a download of this show to leave Sonarr's queue"],
  ])('one that Sonarr sent for a minute ago and has imported onto one of its two episodes only still counts: %s', async (_, state, open, waits) => {
    const runId = await press();
    await before(runId, state);
    theirs({ title: 'Some.Show.S01.720p-TWO' });
    for (const id of [102, open]) s.event('grabbed', 'Some.Show.S01.720p-TWO', nzo('theirs'), id, {}, clock - MIN);
    s.event('downloadFolderImported', 'Some.Show.S01.720p-TWO', nzo('theirs'), 102);
    expect((await advanceEpisodeFixRuns(deps())).passes[0]?.waiting).toContain(waits);
    s.event('downloadFolderImported', 'Some.Show.S01.720p-TWO', nzo('theirs'), open);
    gone();
    expect((await advanceEpisodeFixRuns(deps())).passes[0]?.waiting ?? '').not.toContain(waits);
  });
  it("the run's own removal ends one only when Sonarr said that it was done", async () => {
    const id = 'B'.repeat(40);
    s.event('grabbed', TITLE, id, E, { downloadClientName: 'qBittorrent' }, clock - 60 * MIN);
    const runId = await press();
    const { run } = await read(runId);
    const asked = (result?: Record<string, unknown>) =>
      whatMayLand({ sonarr: deps().arr.read.sonarr, downloadClients: [s.client], run, last: true, now: new Date(clock), attempts: [{ downloadId: null, calls: [{ id: 'x', kind: 'clear_queue', at: new Date(clock - 5 * MIN).toISOString(), intent: { downloadId: id }, ...(result ? { result } : {}) }] }] as never }).then((m) => m.found.map((w) => w.id));
    expect([await asked(), await asked({ gone: false }), await asked({ gone: true, error: 'timeout' }), await asked({ gone: true })]).toEqual([[id], [id], [id], []]);
  });
  it('a stuck torrent that the run itself took out of the queue does not hold it up: Sonarr writes nothing down for that', async () => {
    s.clients.push({ id: 3, name: 'qBittorrent', implementation: 'QBittorrent', enable: true, protocol: 'torrent', priority: 1, host: 'qb.downloads', port: 8080, tags: [], category: 'tv' });
    s.event('grabbed', TITLE, 'B'.repeat(40), E, { downloadClientName: 'qBittorrent' }, clock - 60 * MIN);
    theirs({ downloadId: 'B'.repeat(40), client: 3, agedOut: false, file: { path: '/dl/theirs/Some.Show.S01E03.mkv', content: content('THEIRS', 9_000, '1:00', { reads: 'HDTV-720p' }) } });
    const runId = await press();
    const { run, attempts } = await toEnd(runId, 60);
    expect([run.state, attempts[0]!.calls.filter((c) => c.kind === 'clear_queue').map((c) => c.intent.downloadId)]).toEqual(['completed', ['B'.repeat(40)]]);
    expect(run.diagnosis.seen).toMatchObject([{ id: 'B'.repeat(40), client: 'qBittorrent' }]);
  });

  it('one that Sonarr imports while the lists are read before the delete: the old file stays', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    promise = false;
    // The last list before the delete. By then the download is on none of them, and on the episode.
    const real = s.fetch;
    let scanned = false;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      const answer = await real(input as never, init);
      const at = new URL(String(input)).pathname;
      if (s.commands.some((c) => c.name === 'RescanSeries')) scanned = true;
      if (scanned && at.endsWith('/downloadclient') && s.holds(E) === 'NEW1') {
        s.disk.delete(s.onDisk('NEW1')[0]!);
        s.put([E], content('THEIRS', 9_000, '1:00'), '/tv/Some Show/Season 1/theirs.mkv');
      }
      return answer;
    }) as typeof fetch;
    for (let i = 0; i < 4 && !(await read(runId)).run.finishedAt; i += 1) await pass();
    expect((await read(runId)).run.state).toBe('needs_staff');
    expect(sent('DELETE /episodefile')).toEqual([]);
    expect(s.onDisk('OLD')).toHaveLength(1);
  });
  it('the new file is in Sonarr and not on the disk before the delete: the old file stays', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    promise = false;
    const real = s.fetch;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      const answer = await real(input as never, init);
      if (!new URL(String(input)).pathname.endsWith('/filesystem')) return answer;
      const body = (await answer.json()) as { directories: unknown[]; files: Array<{ size: number }> };
      return new Response(JSON.stringify({ ...body, files: body.files.filter((f) => f.size !== 2_000_001) }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    expect((await pass())?.waiting).toBe('Sonarr to see the new file on the disk');
    expect(sent('DELETE /episodefile')).toEqual([]);
    s.fetch = real;
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  describe('a client that does not answer', () => {
    const OTHER = TWO_CLIENTS === 'second' ? 1 : 2;
    /** Both clients of this app. The one that this show does not download with does not answer. */
    const both = () => ({
      downloadClients: [s.client, { address: (OTHER === 1 ? s.first : s.second).address, remove: async () => false, jobs: async () => Promise.reject(new TypeError('fetch failed')) }] as FixDownloadClient[],
    });
    it('before the delete: the run waits, and after 24 hours staff have both files', async () => {
      const runId = await press();
      await before(runId, 'cleaning');
      expect((await pass(both()))?.waiting).toContain(`an answer of ${s.clients[OTHER - 1]!.name}`);
      clock += 24 * 60 * MIN;
      for (let i = 0; i < 4 && !(await read(runId)).run.finishedAt; i += 1) await pass(both());
      const { run } = await read(runId);
      expect(run).toMatchObject({ state: 'needs_staff', outcomeReason: expect.stringContaining(`${s.clients[OTHER - 1]!.name} did not answer, so nobody knows whether another download for this episode is there.`) as string });
      expect([s.holds(E), s.holds(P)]).toEqual(['NEW1', 'OLD']);
      expect(sent('DELETE /episodefile')).toEqual([]);
    });
    it('before the delete, and Sonarr has switched it off: it does not hold the run up', async () => {
      const runId = await press();
      await before(runId, 'cleaning');
      s.clients[OTHER - 1]!.enable = false;
      for (let i = 0; i < 4 && !(await read(runId)).run.finishedAt; i += 1) await pass(both());
      expect((await read(runId)).run.state).toBe('completed');
      expect(s.holds(P)).toBeNull();
    });
    it('before the exchange: it does not hold up a show that downloads with the other one', async () => {
      const runId = await press();
      for (let i = 0; i < 8 && (await read(runId)).run.state !== 'downloading'; i += 1) await pass(both());
      expect((await read(runId)).run.state).toBe('downloading');
    });
    it('at the end: it is named, and so is one that this app has no key for', async () => {
      const runId = await press();
      s.releases = [];
      s.clients.push({ id: 3, name: 'qBittorrent', implementation: 'QBittorrent', enable: true, protocol: 'torrent', priority: 1, host: 'qb.downloads', port: 8080, tags: [], category: 'tv' });
      s.clients.push({ id: 4, name: 'Switched off', implementation: 'QBittorrent', enable: false, protocol: 'torrent', priority: 1, host: 'old.downloads', port: 8080, tags: [], category: 'tv' });
      for (let i = 0; i < 400 && !(await read(runId)).run.finishedAt; i += 1) await pass(both());
      const { run } = await read(runId);
      expect(run.report).toContain(`- Not looked into for other downloads of this episode: ${s.clients[OTHER - 1]!.name} (it did not answer), qBittorrent (this app cannot read it).`);
      expect(run.report).not.toContain('Switched off');
    });
  });

  it('after the exchange: the old file stays until it is gone', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    theirs();
    for (let i = 0; i < 4; i += 1) expect((await pass())?.waiting).toContain(nzo('theirs'));
    expect([s.holds(E), s.holds(P)]).toEqual(['NEW1', 'OLD']);
    gone();
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  describe('what is said at the end about the file that is there', () => {
    it('another download waits: it will probably replace the file, and nobody is told that the file stays', async () => {
      const runId = await press({ requesterId: viewer });
      await until(runId, 'downloading');
      s.finish();
      s.grab(TITLE, content('THEIRS', 9_000, '1:00'), [E], nzo('theirs'));
      s.finish(TITLE);
      await advanceEpisodeFixRuns(deps());
      const { run } = await read(runId);
      expect(run.state).toBe('not_fixed');
      expect(run.report).toContain('The Fix found no copy it could use. The current file is still there for now.\n');
      expect(run.outcomeReason).toContain(`Another download for this episode is waiting, and Sonarr will probably replace the current file with it: "${TITLE}" (${nzo('theirs')}). Nobody has checked that one.`);
      expect(run.report).not.toContain('The current file is still there.');
      expect(await ticket()).toContain('The current copy is still there for now, but another download of this episode is waiting and will probably replace it.');
      expect(await ticket()).not.toContain('The current copy is still there.');
      expect(await said(run.fixRequestId)).toBe("We couldn't fix this one. We've told the staff.");
      // And that is what Sonarr does.
      promise = false;
      s.round();
      expect(s.holds(E)).toBe('THEIRS');
    });
    it('nothing waits: the file is still there, and that is said', async () => {
      const runId = await press({ requesterId: viewer });
      s.releases = [];
      const { run } = await toEnd(runId);
      expect(run.report).toContain('The Fix found no copy it could use. The current file is still there.\n');
      expect(run.report).not.toMatch(/for now|waiting/);
      expect(await ticket()).toContain('The current copy is still there.');
      expect(await said(run.fixRequestId)).toBe("We couldn't fix this one. Your current copy is still there. We've told the staff.");
    });
    it('a client does not answer: that it is not known is said', async () => {
      const runId = await press({ requesterId: viewer });
      s.releases = [];
      s.appHears.set(TWO_CLIENTS === 'second' ? 2 : 1, 'nothing');
      const { run } = await toEnd(runId);
      expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringContaining('Whether another download is waiting for this episode could not be read: ') as string });
      expect(run.report).toContain('The current file is still there for now.');
      expect(await ticket()).toContain('The current copy is still there. Whether another download may still replace it could not be told.');
      expect(await said(run.fixRequestId)).not.toContain('still there');
    });
    const worse = (path: string) => ({ path, content: content('THEIRS', 9_000, '1:00', { reads: 'HDTV-720p' }) });
    it.each([
      ['Sonarr has refused it', () => theirs({ agedOut: false, file: worse('/dl/theirs/Some.Show.S01E03.mkv') }), 'for', TITLE],
      ['it is paused', () => theirs({ agedOut: false, state: 'paused', sizeLeft: 5 }), 'for', TITLE],
      ['Sonarr knows no episode for it', () => theirs({ agedOut: false, title: 'whatever-THEIRS', file: worse('/dl/x/whatever.mkv') }), 'that may be for', 'whatever-THEIRS'],
    ])('one is in the queue and does not move: that is said, and that the file is still there: %s', async (_, comes, may, title) => {
      const runId = await press({ requesterId: viewer });
      s.releases = [];
      comes();
      for (let i = 0; i < 30 && !(await read(runId)).run.finishedAt; i += 1) await pass();
      if (!(await read(runId)).run.finishedAt) clock += 24 * 60 * MIN;
      for (let i = 0; i < 4 && !(await read(runId)).run.finishedAt; i += 1) await pass();
      const { run } = await read(runId);
      expect(run).toMatchObject({ state: 'not_fixed', keepMark: null });
      expect(run.outcomeReason).toContain(`Another download ${may} this episode is in Sonarr's queue and does not move: "${title}" (${nzo('theirs')}). As things are, Sonarr does not put it on the episode.`);
      expect(run.report).toContain('The current file is still there.');
      expect(run.report).not.toMatch(/for now|probably/);
      expect(await ticket()).toContain('The current copy is still there.');
      expect(await said(run.fixRequestId)).toContain('Your current copy is still there.');
      // And it is.
      for (let i = 0; i < 5; i += 1) s.round();
      expect(s.holds(E)).toBe('OLD');
    });
    it('only a client knows it, done half an hour ago while Sonarr was away: nothing is promised', async () => {
      const runId = await press({ requesterId: viewer });
      await until(runId, 'downloading');
      clock += 40 * MIN;
      theirs({ doneAt: new Date(clock - 30 * MIN) });
      await t.db.update(episodeFixRuns).set({ deadlineAt: new Date(clock) }).where(eq(episodeFixRuns.id, runId));
      for (let i = 0; i < 8 && !(await read(runId)).run.finishedAt; i += 1) await advanceEpisodeFixRuns(deps());
      const { run } = await read(runId);
      expect(run.outcomeReason).toContain(`${s.clients[TWO_CLIENTS === 'second' ? 1 : 0]!.name} has a download that may be for this episode, and Sonarr does not list it for this show: "${TITLE}" (${nzo('theirs')}). If Sonarr takes it after all, it can replace the current file with it.`);
      expect(run.report).toContain('The current file is still there for now.');
      expect(await ticket()).toContain('Whether another download may still replace it could not be told.');
      expect(await said(run.fixRequestId)).not.toContain('still there');
      // And that is what happens.
      promise = false;
      for (const j of s.jobs) j.agedOut = false;
      s.round();
      expect(s.holds(E)).toBe('THEIRS');
    });
    it('a download of this run that is in the client again is not another one', async () => {
      const runId = await press();
      s.releases = [release(1, { content: content('NEW1', 2_000_001, '1:00') })];
      await until(runId, 'downloading');
      const job = { ...s.jobs[0]! };
      for (let i = 0; i < 400 && !(await read(runId)).attempts[0]!.outcome; i += 1) {
        s.finish();
        await pass({ maxSteps: 1 });
      }
      s.jobs.push({ ...job, state: 'done', sizeLeft: 0, agedOut: true });
      for (let i = 0; i < 400 && !(await read(runId)).run.finishedAt; i += 1) await pass();
      const { run, attempts } = await read(runId);
      expect([run.state, s.jobs.map((x) => x.downloadId)]).toEqual(['not_fixed', [attempts[0]!.downloadId]]);
      expect(run.report).toContain('The current file is still there.');
      expect(run.report).not.toMatch(/for now|Another download|A download client has/);
    });
    it('the run had asked Sonarr to delete a file that is gone: it does not say that it did not', async () => {
      const runId = await press();
      await before(runId, 'cleaning');
      promise = false;
      const { current } = await read(runId);
      const ask = { id: 'x', kind: 'delete_staged', at: new Date(clock).toISOString(), intent: { fileId: 1, path: P_PATH, size: 2_000_001 }, result: { gone: false } };
      await t.db.update(episodeFixAttempts).set({ calls: [...current!.calls, ask] as never }).where(eq(episodeFixAttempts.id, current!.id));
      s.disk.delete(P_PATH);
      s.rescan();
      const { run } = await toEnd(runId);
      expect(run.report).toContain(`The new copy is not there any more: ${P_PATH} (2000001 bytes). There is no file in its place. This run had asked Sonarr to delete it.`);
      expect(run.report).not.toContain('did not delete it');
    });
  });
});

describe('a supervised run', () => {
  /** A person exchanges the two files back in Sonarr's own screen. */
  const putBack = () => {
    s.put([P], s.disk.get(P_PATH)!, P_PATH);
    s.put([E], s.disk.get(OLD_PATH)!, OLD_PATH);
  };

  it.each(['off', 'on'])('ends as stopped when a person put the old file back after the exchange and asked for a stop: switch %s', async (at) => {
    const runId = await press();
    await before(runId, 'cleaning');
    await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
    expect((await pass())!.waiting).toBe('the engine is off');
    putBack();
    await stopNow(runId);
    if (at === 'on') await setEpisodeFixEngine({ db: t.db, on: true, actorId: null });
    const { run } = await follow(runId, 5);
    expect(run).toMatchObject({ state: 'stopped', report: null });
    expect(swaps()).toHaveLength(2);
    expect(s.jobs).toEqual([]);
    untouched();
  });

  it('keeps both files when a stop is asked after the exchange with the switch off and nobody put the old one back', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
    await stopNow(runId);
    for (let i = 0; i < 3; i += 1) await pass();
    expect((await read(runId)).run).toMatchObject({ state: 'cleaning', finishedAt: null });
    expect((await listPausedEpisodeFixRuns(t.db)).map((p) => p.runId)).toEqual([runId]);
    expect([s.holds(E), s.holds(P)]).toEqual(['NEW1', 'OLD']);
  });

  it('with --max-steps=1 stops before the exchange and again before the delete, and says which step is next', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    const next = async () => episodeFixNextStep(await read(runId));
    expect(swaps()).toEqual([]);
    expect(await next()).toContain('THE EXCHANGE');
    await pass({ maxSteps: 1 });
    expect(swaps()).toHaveLength(1);
    expect([s.holds(E), s.holds(P)]).toEqual(['NEW1', null]);
    expect(await next()).toContain('read what the last command did: then the old file goes to the spare episode');
    await pass({ maxSteps: 1 });
    expect([s.holds(E), s.holds(P)]).toEqual(['NEW1', 'OLD']);
    await pass({ maxSteps: 1 });
    expect(sent('DELETE /episodefile')).toEqual([]);
    expect(await next()).toContain('THE DELETE');
    await pass({ maxSteps: 1 });
    expect(sent('DELETE /episodefile')).toHaveLength(1);
    expect(await next()).not.toContain('THE DELETE');
    expect((await toEnd(runId)).run.state).toBe('completed');
    expect(await next()).toBe('nothing: the run has ended');
  });
});

it('stores no address of our own services in an error', () => {
  expect(episodeFixErrorText(new Error('GET http://sonarr.media.svc.cluster.local:8989/api/v3/command?x=1 → HTTP 500'))).toBe('GET /api/v3/command?x=1 → HTTP 500');
  expect(episodeFixErrorText(new Error('getaddrinfo ENOTFOUND sonarr.media.svc.cluster.local'))).toBe('getaddrinfo ENOTFOUND (address)');
  expect(episodeFixErrorText(new Error('connect ECONNREFUSED 10.43.1.7:8989'))).toBe('connect ECONNREFUSED (address)');
});

it('reads both lists of the download client, and the folder of a completed job only', async () => {
  const slot = { category: 'tv', failMessage: null, completedAt: null };
  const removed: string[] = [];
  const client = sabnzbdFixClient({
    removeJob: async (id) => void removed.push(id),
    getQueue: async () => [{ nzoId: 'a', name: 'A', percentage: 5, status: 'Downloading', category: 'tv' }],
    listHistory: async () => [
      { nzoId: 'b', name: 'B', status: 'Completed', storage: '/dl/B', ...slot },
      { nzoId: 'c', name: 'C', status: 'Extracting', storage: '/dl/C', ...slot },
      { nzoId: 'd', name: 'D', status: 'Completed', storage: null, ...slot },
    ],
  }, 'http://sab.downloads:8080/sab');
  const jobs = await client.jobs();
  await client.remove('a');
  expect({ address: client.address, removed }).toEqual({ address: { host: 'sab.downloads', port: 8080 }, removed: ['a'] });
  const category = 'tv';
  expect(jobs).toEqual([{ id: 'a', name: 'A', category }, { id: 'b', name: 'B', category, folder: '/dl/B' }, { id: 'c', name: 'C', category }, { id: 'd', name: 'D', category }]);
});

it('finds a job that goes from the history back to the queue between two reads, and lists none twice', async () => {
  const slot = (nzoId: string, left?: number) => ({ nzoId, name: nzoId, percentage: 5, status: 'Downloading', category: 'tv', ...(left === undefined ? {} : { mb: 100, mbLeft: left, mbPerSecond: 2 }) });
  const done = (nzoId: string) => ({ nzoId, name: nzoId, status: 'Completed', storage: `/dl/${nzoId}`, category: 'tv', failMessage: null, completedAt: null });
  const queues = [[slot('moves', 50), slot('ends', 1), slot('hands over', 1)], [slot('moves', 40), slot('comes back', 30)]];
  const client = sabnzbdFixClient({ removeJob: async () => {}, getQueue: async () => queues.shift()!, listHistory: async () => [done('ends')] }, 'http://sab.downloads:8080');
  expect(await client.jobs()).toEqual([
    { id: 'moves', name: 'moves', category: 'tv', left: { mb: 40, ofMb: 100, mbPerSecond: 2 } },
    { id: 'ends', name: 'ends', category: 'tv', folder: '/dl/ends' },
    { id: 'hands over', name: 'hands over', category: 'tv' },
    { id: 'comes back', name: 'comes back', category: 'tv', left: { mb: 30, ofMb: 100, mbPerSecond: 2 } },
  ]);
});

describe('one slow run beside the others', () => {
  /** A second show, which this stand-in answers for as if it were the first. */
  const other = (seriesId = 78) =>
    startEpisodeFixRun({ db: t.db, mediaItemId, requesterId: null, seriesId, seasonNumber: 1, episodeId: seriesId * 10, episodeIds: [seriesId * 10], oldFile: { id: 1, path: '/tv/b.mkv', size: 1 }, label: 'S01E01', now: new Date(clock) });
  const asked = new Set<string>();
  /** The first request about our own show waits until the answer is let go. */
  function slow() {
    let go = () => {};
    const gate = new Promise<void>((r) => (go = r));
    const real = s.fetch;
    asked.clear();
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      const show = /\/series\/(\d+)$/.exec(new URL(String(input)).pathname)?.[1];
      if (show) asked.add(show);
      if (show === '77') await gate;
      return real(input as never, init);
    }) as typeof fetch;
    return () => go();
  }
  const askedFor = async (show: string) => {
    for (let i = 0; i < 300 && !asked.has(show); i += 1) await new Promise((r) => setTimeout(r, 10));
    return asked.has(show);
  };

  it('does not hold up a run of another show, also one that starts after it', async () => {
    const mine = await press();
    const go = slow();
    await other(78);
    const worker = advanceEpisodeFixRuns(deps({ lookAgainMs: 20 }));
    const first = await askedFor('78');
    await other(79);
    const late = await askedFor('79');
    go();
    const { passes } = await worker;
    expect([first, late, passes.filter((p) => p.runId === mine).length]).toEqual([true, true, 1]);
  });

  it('works on at most four at once, and never on two of one show', async () => {
    let [now, most] = [0, 0];
    const real = s.fetch;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      if (!/\/series\/\d+$/.test(new URL(String(input)).pathname)) return real(input as never, init);
      now += 1;
      most = Math.max(most, now);
      await new Promise((r) => setTimeout(r, 40));
      now -= 1;
      return new Response('starting', { status: 503 });
    }) as typeof fetch;
    for (let n = 0; n < 6; n += 1) await other(80 + n);
    await startEpisodeFixRun({ db: t.db, mediaItemId, requesterId: null, seriesId: 80, seasonNumber: 1, episodeId: 9_999, episodeIds: [9_999], oldFile: { id: 1, path: '/tv/c.mkv', size: 1 }, label: 'S01E02', now: new Date(clock + 1) });
    const { passes, failed } = await advanceEpisodeFixRuns(deps());
    expect([passes.length + failed.length, most]).toEqual([6, 4]);
  });

  it('lets the other runs finish their pass when the lease of one cannot be given back', async () => {
    const mine = await press();
    const second = (await other(78)).runId;
    let once = true;
    // Only the lease is given back outside a transaction.
    const db = new Proxy(t.db, { get: (target, key) => {
      if (key === 'update' && once) {
        once = false;
        throw new Error('the database is away');
      }
      const value = Reflect.get(target, key) as unknown;
      return typeof value === 'function' ? (value.bind(target) as unknown) : value;
    } });
    const { passes, failed } = await advanceEpisodeFixRuns(deps({ db, maxSteps: 1 }));
    expect(failed.map((f) => f.error)).toContain('the database is away');
    expect(new Set([...passes, ...failed].map((p) => p.runId))).toEqual(new Set([mine, second]));
  });

  it('waits for the pass under way before it reports that it could not take up another run', async () => {
    const mine = await press();
    const go = slow();
    // Later than ours, which is then taken up first.
    clock += 1_000;
    await other(78);
    let claims = 0;
    const db = new Proxy(t.db, { get: (target, key) => {
      if (key === 'transaction' && !asked.has('77') && (claims += 1) === 2) throw new Error('the database is away');
      const value = Reflect.get(target, key) as unknown;
      return typeof value === 'function' ? (value.bind(target) as unknown) : value;
    } });
    let over = false;
    const worker = advanceEpisodeFixRuns(deps({ db })).catch((err: Error) => err.message).finally(() => (over = true));
    expect(await askedFor('77')).toBe(true);
    await new Promise((r) => setTimeout(r, 100));
    expect(over).toBe(false);
    go();
    expect(await worker).toBe('the database is away');
    expect((await read(mine)).run.leaseUntil).toBeNull();
  });

  it('tells again of each run that needs a person while one pass goes on for long, so that the alert does not end in between', async () => {
    const mine = await press();
    const ended = (await other(78)).runId;
    await t.db.update(episodeFixRuns).set({ state: 'needs_staff', finishedAt: new Date(clock) }).where(eq(episodeFixRuns.id, ended));
    clock += 26 * 60 * MIN;
    const go = slow();
    const said: string[] = [];
    const worker = advanceEpisodeFixRuns(deps({ tellAgainMs: 30, onNeedsPerson: (r) => said.push(`${r.runId} ${r.why.join()}`) }));
    await askedFor('77');
    // At its start only the one that has ended: this pass may be the one that ends the other.
    expect(said.slice(0, 1)).toEqual([`${ended} needs_staff`]);
    const times = (line: string) => said.filter((x) => x === line).length;
    for (let i = 0; i < 300 && times(`${mine} overdue`) < 2; i += 1) await new Promise((r) => setTimeout(r, 10));
    expect([times(`${mine} overdue`) >= 2, times(`${ended} needs_staff`) >= 3]).toEqual([true, true]);
    go();
    await worker;
    // And nothing goes on after the job.
    const n = said.length;
    await new Promise((r) => setTimeout(r, 100));
    expect(said).toHaveLength(n);
  });

  it('begins no first pass after the time of two, so that the job has an end, and the next start takes that run', async () => {
    await press();
    const go = slow();
    const worker = advanceEpisodeFixRuns(deps({ lookAgainMs: 20, passMs: 50 }));
    await askedFor('77');
    await new Promise((r) => setTimeout(r, 150));
    const late = (await other(78)).runId;
    go();
    const { passes, failed } = await worker;
    expect([...passes, ...failed].map((p) => p.runId)).not.toContain(late);
    expect((await advanceEpisodeFixRuns(deps())).failed.map((p) => p.runId)).toContain(late);
  });

  it('gives each run one step only when it was asked for one, however long another takes', async () => {
    const mine = await press();
    const go = slow();
    const second = (await other(78)).runId;
    const worker = advanceEpisodeFixRuns(deps({ lookAgainMs: 5, maxSteps: 1 }));
    await new Promise((r) => setTimeout(r, 200));
    go();
    const { passes, failed } = await worker;
    expect([...passes, ...failed].map((p) => p.runId).sort()).toEqual([mine, second].sort());
  });
});

it('goes on with the next show when one run breaks off on an error of our own, and takes it up again later', async () => {
  const runId = await held();
  // A second show that this stand-in does not know: its requests throw, which no Sonarr answer does.
  const other = await startEpisodeFixRun({ db: t.db, mediaItemId, requesterId: null, seriesId: 78, seasonNumber: 1, episodeId: 900, episodeIds: [900], oldFile: { id: 1, path: '/tv/b.mkv', size: 1 }, label: 'S01E01', now: new Date(clock) });
  const result = await advanceEpisodeFixRuns(deps({ sleep: async () => {
    throw new Error('a bug');
  } }));
  expect(result.failed.map((f) => f.runId).sort()).toEqual([runId, other.runId].sort());
  expect(result.failed.find((f) => f.runId === runId)!.error).toBe('a bug');
  // The second show fails on every pass.
  expect((await toEnd(runId, 1_500, true)).run.state).toBe('completed');
});

it('adds a second failure to the ticket that is still open', async () => {
  s.releases = [];
  await toEnd(await press({ requesterId: viewer }));
  await toEnd(await press({ requesterId: viewer }));
  expect(await t.db.select().from(tickets)).toHaveLength(1);
  expect(await t.db.select().from(ticketReplies)).toHaveLength(1);
});

describe('a download that Sonarr took out because it failed (decision 3)', () => {
  const RECORDED = 'The download failed or could not be unpacked. Sonarr recorded it as failed, and blocks the release when it does that.';
  /** Sonarr's own round records the failure, blocks the release and removes the job. */
  const fails = () => {
    s.jobs[0]!.state = 'failed';
    s.round();
    expect(s.jobs).toEqual([]);
  };
  const outcomes = async (runId: string) => (await read(runId)).attempts.map((a) => [a.outcome, a.outcomeReason]);

  it('is over at the next pass, and the next release is taken', async () => {
    const runId = await press();
    await until(runId, 'downloading');
    fails();
    await pass();
    expect(await outcomes(runId)).toEqual([['failed', RECORDED], [null, null]]);
    expect((await toEnd(runId)).run.state).toBe('completed');
    expect(s.blocked).toEqual([s.releases[0]!.title]);
  });

  it.each([
    ['the client still lists the job', () => Object.assign(s.jobs[0]!, { agedOut: true })],
    ['Sonarr still lists it', () => {}],
  ])('is not over while %s, whatever the history says', async (_, still) => {
    const runId = await press();
    await until(runId, 'downloading');
    s.event('downloadFailed', s.jobs[0]!.title, s.jobs[0]!.downloadId, P);
    still();
    for (let i = 0; i < 6; i += 1) await pass();
    expect(await outcomes(runId)).toEqual([[null, null]]);
    expect(sent('POST /release')).toHaveLength(1);
  });

  it.each([
    ['another download', () => s.event('downloadFailed', s.releases[0]!.title, nzo('other'), P)],
    ['this one, from before the grab,', () => s.history.unshift({ ...s.history[0]!, id: 0, eventType: 'downloadFailed', downloadId: nzo('g1') })],
  ])('waits its 10 minutes when only a failure of %s is recorded', async (_, record) => {
    const runId = await press();
    await until(runId, 'downloading');
    record();
    s.jobs = [];
    for (let i = 0; i < 5; i += 1) await pass();
    expect(await outcomes(runId)).toEqual([[null, null]]);
    for (let i = 0; i < 2; i += 1) await pass();
    expect((await outcomes(runId))[0]).toEqual(['failed', 'The download is gone from the download client.']);
  });

  it('waits while one of the two lists cannot be read', async () => {
    const runId = await press();
    await until(runId, 'downloading');
    fails();
    const jobs = () => Promise.reject(new TypeError('fetch failed'));
    for (let i = 0; i < 3; i += 1) await pass({ downloadClient: { ...s.client, jobs } });
    expect(await outcomes(runId)).toEqual([[null, null]]);
    await pass();
    expect((await outcomes(runId))[0]).toEqual(['failed', RECORDED]);
  });
});

describe('a job that had finished and stays in the archive of the client', () => {
  it('is not left there by our own removal, so the same release can be taken again', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    await pass({ maxSteps: 1, ...waiting(() => s.finish()) });
    expect(s.removed).toEqual([nzo('g1')]);
    expect([...s.archived]).toEqual([]);
    s.restart();
    const { run, attempts } = await toEnd(runId);
    expect(run.state).toBe('completed');
    expect(attempts.map((a) => [a.releaseTitle.slice(-4), a.outcome])).toEqual([['NEW1', 'failed'], ['NEW1', 'used']]);
  });

  it.each([
    ['when Sonarr has recorded it', true],
    ['when it has not yet', false],
  ])('makes the client refuse the release as a duplicate, which the reason says, %s', async (_, recorded) => {
    s.archived.add(s.releases[0]!.title);
    const runId = await press();
    if (recorded) await pass({ maxSteps: 4 });
    // Sonarr lists the refused job, and has no round before the app removes it.
    for (let i = 0; i < 10 && (await read(runId)).attempts.length < 2; i += 1) {
      for (const j of s.jobs) j.unlisted = false;
      await advanceEpisodeFixRuns(deps());
    }
    const { run, attempts } = await toEnd(runId);
    expect(run.state).toBe('completed');
    expect(attempts.map((a) => a.outcome)).toEqual(['failed', 'used']);
    const why = 'The download client refused the release as a duplicate, because it has downloaded it before. Nothing was downloaded, and nothing is known against the release.';
    expect(attempts[0]!.outcomeReason).toBe(recorded ? `${why} Sonarr has put it on its blocklist all the same, where staff can take it off.` : why);
    expect(s.blocked).toEqual(recorded ? [s.releases[0]!.title] : []);
    // It is no copy, but nobody asks for it again: the client would refuse it again.
    const tried = await recentEpisodeFixAttempts({ db: t.db, seriesId: 77, episodeIds: [E], now: new Date(clock) });
    expect({ ...tried, titles: tried.titles.sort(), guids: tried.guids.sort() }).toEqual({ titles: [s.releases[0]!.title, s.releases[1]!.title].sort(), guids: ['g1', 'g2'], downloads: 1, tooLong: 0 }); // the read promises no order
  });

  it('is not one of the 3 copies of a press, however many are refused, and the reason counts the real ones', async () => {
    s.releases = Array.from({ length: 8 }, (_, i) => release(i + 1, i < 3 ? {} : { content: content(`BAD${i + 1}`, 2_000_000 + i, '02:00') }));
    for (const r of s.releases.slice(0, 3)) s.archived.add(r.title);
    const { run, attempts } = await toEnd(await press());
    expect(attempts.map((a) => a.outcome)).toEqual(['failed', 'failed', 'failed', 'rejected', 'rejected', 'rejected']);
    expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: '3 copies were tried and none could be used.' });
    untouched();
  });
});

describe('a client that refuses every connection for a while', () => {
  it('is still heard when it answers again, however often it refused, and the job goes before Sonarr is back', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    // A small job: it is not left alone for being far from finished.
    s.fetching = () => ({ mb: 100, left: 5, speed: 10 });
    const from = clock;
    let refused = 0;
    const downloadClient: FixDownloadClient = {
      ...s.client,
      jobs: async (signal) => {
        if (s.crash !== null) return s.client.jobs(signal);
        if (clock - from < 5 * MIN) {
          refused += 1;
          throw new TypeError('fetch failed');
        }
        // An answer takes some time, by the machine's own clock.
        await new Promise((r) => setTimeout(r, 20));
        signal?.throwIfAborted();
        return s.client.jobs(signal);
      },
    };
    await pass({ maxSteps: 1, downloadClient });
    expect(refused).toBeGreaterThan(60);
    // One poll after each refusal: no request without a pause before it.
    expect(refused).toBeLessThanOrEqual(5 * MIN / 3_000 + 5);
    expect(s.removed).toEqual([nzo('g1')]);
    // Two minutes of that pass's own clock come after it.
    expect(clock - from).toBeLessThan(8 * MIN);
    s.restart();
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  // Sonarr is away and never wrote the grab down. The client restarts in the middle of our removal: `from` is the first of its
  // reads, counted from the first request to remove the job, that finds nobody. It refuses for 20 polls.
  const restartsDuringTheRemoval = (first: number) => {
    let removals = 0;
    let since = 0;
    let refused = 0;
    const down = () => since >= first && refused < 20;
    const refuse = () => {
      refused += 1;
      throw new TypeError('fetch failed');
    };
    const client: FixDownloadClient = {
      ...s.client,
      jobs: async (signal) => {
        if (removals > 0) since += 1;
        if (removals > 0 && down()) refuse();
        return s.client.jobs(signal);
      },
      remove: async (id) => {
        removals += 1;
        // The first request is lost with the client.
        if (removals === 1) throw new TypeError('fetch failed');
        return s.client.remove(id);
      },
    };
    return { client, refused: () => refused };
  };

  it.each([1, 2])('does not leave the job there when the client restarts during the removal (read %i)', async (first) => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    s.fetching = () => ({ mb: 100, left: 5, speed: 10 });
    const { client, refused } = restartsDuringTheRemoval(first);
    const from = clock;
    await pass({ maxSteps: 1, downloadClient: client });
    expect(refused()).toBe(20);
    expect(s.removed).toEqual([nzo('g1')]);
    expect(clock - from).toBeLessThan(5 * MIN);
    s.restart();
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  // The nth read of the client after the grab is refused, and the 19 after it. One of them is the read that takes back what was not seen.
  it.each([1, 2, 3, 4, 5, 6, 7])('takes the job out in the same pass when the client restarts at its read %i after the grab', async (first) => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    s.fetching = () => ({ mb: 100, left: 5, speed: 10 });
    let reads = 0;
    let refused = 0;
    const downloadClient: FixDownloadClient = {
      ...s.client,
      jobs: async (signal) => {
        if (s.crash === null && (reads += 1) >= first && refused < 20) {
          refused += 1;
          throw new TypeError('fetch failed');
        }
        return s.client.jobs(signal);
      },
    };
    await pass({ maxSteps: 1, downloadClient });
    expect(refused).toBe(20);
    expect(s.removed).toEqual([nzo('g1')]);
  });

  it('asks on when both are away while it looks for a download that nothing holds', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.recordGrabOn = [E];
    let looks = 0;
    let refused = 0;
    const downloadClient: FixDownloadClient = {
      ...s.client,
      jobs: async (signal) => {
        // Sonarr answered the grab and its first looks, and then both go.
        if (s.jobs.length > 0) looks += 1;
        if (looks > 3) s.down = true;
        if (looks > 3 && refused < 20) {
          refused += 1;
          throw new TypeError('fetch failed');
        }
        return s.client.jobs(signal);
      },
    };
    await pass({ maxSteps: 1, downloadClient });
    expect(refused).toBe(20);
    expect(s.removed).toEqual([nzo('g1')]);
  });

  it('ends with the pass when the client never answers again', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    s.fetching = () => ({ mb: 100, left: 5, speed: 10 });
    let removals = 0;
    const downloadClient: FixDownloadClient = {
      ...s.client,
      jobs: async (signal) => {
        if (removals > 0) throw new TypeError('fetch failed');
        return s.client.jobs(signal);
      },
      remove: async () => {
        removals += 1;
        throw new TypeError('fetch failed');
      },
    };
    const from = clock;
    const end = await pass({ maxSteps: 1, downloadClient });
    expect(end).toMatchObject({ ended: false });
    expect(clock - from).toBeGreaterThanOrEqual(30 * MIN);
    // Two minutes of it are the helper's own.
    expect(clock - from).toBeLessThan(33 * MIN);
  });
});

describe('a download that Sonarr never wrote down, with Sonarr back at once (rig case due_0)', () => {
  type Hook = (id: string) => void;
  /** The client, with a look at the clock and at Sonarr right before each request to remove a job. */
  const watched = (at: number[], first: Hook = () => {}): FixDownloadClient => ({
    ...s.client,
    remove: async (id) => {
      at.push(clock);
      if (at.length === 1) first(id);
      return s.client.remove(id);
    },
  });
  /** The grab reaches the client, Sonarr dies before it writes it down, and is up again 3 seconds later. The small job is done by then. */
  const backAtOnce = async (o: Deps, each: (seconds: number) => void = () => {}) => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    let back = 0;
    await pass({ maxSteps: 1, ...waiting((sec) => {
      if (back === 0) {
        s.finish();
        s.restart();
        back = clock;
      }
      each(sec);
    }, o) });
    return { runId, back };
  };

  it('is removed in the client within 10 seconds, long before the first round of Sonarr', async () => {
    const at: number[] = [];
    const { runId, back } = await backAtOnce({ downloadClient: watched(at) });
    expect(at).toHaveLength(1);
    expect(at[0]! - back).toBeLessThanOrEqual(10_000);
    expect(s.removed).toEqual([nzo('g1')]);
    // Its video stays on the download disk. The ticket and `fix-show` name it.
    expect(leftFolders((await read(runId)).attempts)).toEqual([expect.stringContaining('/dl/')]);
    s.round();
    untouched();
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  it('waits its 20 seconds when the history of Sonarr cannot be read once more', async () => {
    const at: number[] = [];
    const real = s.fetch;
    let reads = 0;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      // The two reads that look for the grab are answered, the ones after them are not.
      if (s.jobs.length > 0 && !s.down && String(input).includes('/history/series') && (reads += 1) > 2) throw new TypeError('fetch failed');
      return real(input as never, init);
    }) as typeof fetch;
    const { runId, back } = await backAtOnce({ downloadClient: watched(at) });
    s.fetch = real;
    expect(reads).toBeGreaterThan(2);
    expect(at[0]! - back).toBeGreaterThanOrEqual(20_000);
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  // Sonarr answers a grab after it wrote it down. Only one that was never answered can be written down later than we look.
  it.each([
    [2, ['used']],
    [6, ['failed', 'used']],
  ])('an unanswered grab that Sonarr writes down %i seconds after the client has it ends as %j', async (late, outcomes) => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.recordGrabOn = [];
    const real = s.fetch;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      const answer = await real(input as never, init);
      if (init.method === 'POST' && String(input).endsWith('/release')) throw new TypeError('fetch failed');
      return answer;
    }) as typeof fetch;
    let written = false;
    await pass({ maxSteps: 1, ...waiting((sec) => {
      if (written || sec < late) return;
      written = true;
      s.event('grabbed', s.releases[0]!.title, nzo('g1'), P, { downloadClient: 'SABnzbd', downloadClientName: s.clientOf().name });
    }) });
    s.fetch = real;
    s.recordGrabOn = null;
    expect(s.holds(E)).toBe('OLD');
    expect((await toEnd(runId)).attempts.map((a) => a.outcome)).toEqual(outcomes);
  });

  it('is gone only after Sonarr has let go of it, when a round lists it right before our request', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    s.fetching = () => ({ mb: 100, left: 5, speed: 10 });
    const at: number[] = [];
    let back = false;
    await pass({ maxSteps: 1, ...waiting((sec) => {
      if (!back) s.restart();
      back = true;
      if (sec % 60 === 0) s.round();
    }, { downloadClient: watched(at, () => s.round()) }) });
    expect(s.jobs).toEqual([]);
    expect((await read(runId)).attempts[0]!.calls.at(-1)).toMatchObject({ kind: 'remove_job', result: { gone: true } });
    untouched();
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  it('says what became of the old file when Sonarr imported it right before our request', async () => {
    promise = false;
    readAsBest();
    const { runId } = await backAtOnce({ downloadClient: watched([], () => s.round()) });
    const { run } = await toEnd(runId);
    expect(run.state).toBe('superseded');
    expect(run.outcomeReason).toContain(`this Fix's own download (${nzo('g1')})`);
    expect(s.holds(E)).not.toBe('OLD');
    expect(sent('POST /release')).toHaveLength(1);
  });

  it.each(['RefreshMonitoredDownloads', 'ProcessMonitoredDownloads'])('takes no other release while a round that saw the job is still running (%s)', async (name) => {
    promise = false;
    readAsBest();
    let from = 0;
    let round: (typeof s.commands)[number] | null = null;
    let job: (typeof s.jobs)[number] | null = null;
    const first: Hook = () => {
      from = clock;
      job = s.jobs[0]!;
      round = { id: 9_001, name, status: 'started', body: {} } as (typeof s.commands)[number];
      s.commands.push(round);
    };
    const { runId } = await backAtOnce({ downloadClient: watched([], first) }, () => {
      // It had read the job before our request, and is done with the import half a minute later.
      if (from === 0 || clock - from < 30_000 || round!.status === 'completed') return;
      s.jobs.push(job!);
      s.round();
      s.jobs = s.jobs.filter((j) => j !== job);
      round!.status = 'completed';
    });
    expect(round!.status).toBe('completed');
    const { run } = await toEnd(runId);
    expect(sent('POST /release')).toHaveLength(1);
    expect(run.state).toBe('superseded');
    expect(run.outcomeReason).toContain(`this Fix's own download (${nzo('g1')})`);
  });

  /** Another command of Sonarr's is under way at every look: a new one each time. */
  const alwaysBusy = (name: string) => {
    let id = 70_000;
    return () => {
      s.commands = s.commands.filter((c) => c.id < 70_000);
      s.commands.push({ id: id++, name, status: 'started', body: {} } as (typeof s.commands)[number]);
    };
  };

  it.each(['RefreshMonitoredDownloads', 'ProcessMonitoredDownloads', 'RefreshSeries', 'DownloadedEpisodesScan'])('goes on while Sonarr is always busy with a new %s', async (name) => {
    const busy = alwaysBusy(name);
    const { runId } = await backAtOnce({}, busy);
    expect(await read(runId)).toMatchObject({ run: { state: 'choosing' }, attempts: [{ outcome: 'failed' }] });
    s.commands = [];
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  it('waits for the import that such a round queues at its end, also while later rounds come and go', async () => {
    promise = false;
    readAsBest();
    let from = 0;
    let job: (typeof s.jobs)[number] | null = null;
    const round = { id: 9_001, name: 'RefreshMonitoredDownloads', status: 'started', body: {} } as (typeof s.commands)[number];
    const queued = { id: 9_002, name: 'ProcessMonitoredDownloads', status: 'started', body: {} } as (typeof s.commands)[number];
    const busy = alwaysBusy('RefreshMonitoredDownloads');
    const first: Hook = () => {
      from = clock;
      job = s.jobs[0]!;
      s.commands.push(round);
    };
    const { runId } = await backAtOnce({ downloadClient: watched([], first) }, () => {
      if (from === 0) return;
      if (round.status === 'started' && clock - from >= 30_000) {
        round.status = 'completed';
        s.commands.push(queued);
      } else if (round.status === 'completed' && queued.status !== 'completed') {
        busy();
        if (clock - from < 60_000) return;
        s.jobs.push(job!);
        s.round();
        s.jobs = s.jobs.filter((j) => j !== job);
        queued.status = 'completed';
      }
    });
    expect(queued.status).toBe('completed');
    s.commands = [];
    const { run } = await toEnd(runId);
    expect(sent('POST /release')).toHaveLength(1);
    expect(run.state).toBe('superseded');
  });

  it('a stop waits for such a round too, and says that the episode holds a copy that nobody has checked', async () => {
    promise = false;
    readAsBest();
    const runId = await press();
    await before(runId, 'grabbing');
    // The worker is lost with its grab, so the clean-up after the stop is what finds and removes the job.
    s.crash = 'unwritten';
    const dead = s.kill('POST /release', true);
    void advanceEpisodeFixRuns(deps());
    await dead;
    s.finish();
    s.restart();
    await requestEpisodeFixStop({ db: t.db, runId, actorId: null, now: new Date(clock) });
    await lapse();
    let from = 0;
    let job: (typeof s.jobs)[number] | null = null;
    const round = { id: 9_001, name: 'RefreshMonitoredDownloads', status: 'started', body: {} } as (typeof s.commands)[number];
    const downloadClient = watched([], () => {
      from = clock;
      job = s.jobs[0]!;
      s.commands.push(round);
    });
    const sleep = async (ms: number) => {
      clock += ms;
      if (from === 0 || clock - from < 30_000 || round.status === 'completed') return;
      s.jobs.push(job!);
      s.round();
      s.jobs = s.jobs.filter((j) => j !== job);
      round.status = 'completed';
    };
    for (let i = 0; i < 6 && !(await read(runId)).run.finishedAt; i += 1) {
      await advanceEpisodeFixRuns(deps({ downloadClient, sleep }));
      clock += 5_000;
    }
    expect(round.status).toBe('completed');
    expect(s.holds(E)).toBe('NEW1');
    const { run } = await read(runId);
    expect(run.state).toBe('superseded');
    expect(run.outcomeReason).toContain('Stopped by a person.');
    expect(run.outcomeReason).toContain(`this Fix's own download (${nzo('g1')})`);
  });
});

describe('grabs that Sonarr refuses (D-16, bounds)', () => {
  const HOUR = 60 * MIN;
  /** Every request for the list of releases, and every grab, with its time. `how` can answer a grab itself. */
  const recorded = (how: (n: number, pass: () => Promise<Response>) => Promise<Response> = (_, go) => go()) => {
    const seen = { searches: 0, grabs: [] as number[] };
    const real = s.fetch;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      const go = () => real(input as never, init);
      if (!new URL(String(input)).pathname.endsWith('/release')) return go();
      if (init.method !== 'POST') {
        seen.searches += 1;
        return go();
      }
      seen.grabs.push(clock);
      return how(seen.grabs.length, go);
    }) as typeof fetch;
    return seen;
  };
  const no = async () => new Response(JSON.stringify({ message: 'Getting release from indexer failed' }), { status: 409 });
  const REFUSED_LAST = (found: number) => `Sonarr or the indexer refused the last release that was asked for, and a search after that found no other one that can be used (${found} were found). A new Fix can ask again when the indexer works.`;
  const tried = (runId?: string) => recentEpisodeFixAttempts({ db: t.db, seriesId: 77, episodeIds: [E], runId, now: new Date(clock) });
  const many = (n = 12) => void (s.releases = Array.from({ length: n }, (_, i) => release(i + 1)));

  it('waits an hour after three in a row, and again after each one more, without a search in between', async () => {
    many();
    const seen = recorded(no);
    const { run } = await toEnd(await press());
    expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: '8 releases were tried and none could be used.' });
    expect(seen.searches).toBe(8);
    const gaps = seen.grabs.slice(1).map((at, i) => at - seen.grabs[i]!);
    expect(gaps).toHaveLength(7);
    for (const gap of gaps.slice(0, 2)) expect(gap).toBeLessThan(5 * MIN);
    for (const gap of gaps.slice(2)) {
      expect(gap).toBeGreaterThanOrEqual(HOUR);
      expect(gap).toBeLessThan(HOUR + 5 * MIN);
    }
    untouched();
  });

  it('says what it waits for, and hears a stop meanwhile', async () => {
    many();
    recorded(no);
    const runId = await press();
    await pass();
    expect(await pass()).toMatchObject({ state: 'choosing', ended: false, waiting: expect.stringMatching(/^an hour to pass after 3 refused releases in a row, until 2026-12-29T1\d:.*Z$/) });
    await requestEpisodeFixStop({ db: t.db, runId, actorId: null, now: new Date(clock) });
    await pass();
    expect((await read(runId)).run.state).toBe('stopped');
    untouched();
  });

  it('replaces the file when the indexer works again after the hour', async () => {
    many();
    recorded((n, go) => (n <= 3 ? no() : go()));
    const { run, attempts } = await toEnd(await press());
    expect(run.state).toBe('completed');
    expect(attempts.map((a) => [a.releaseTitle.slice(-4), a.outcome])).toEqual([['NEW1', 'failed'], ['NEW2', 'failed'], ['NEW3', 'failed'], ['NEW4', 'used']]);
  });

  it('counts only those in a row', async () => {
    many();
    const from = clock;
    recorded((n, go) => (n === 3 || n > 5 ? go() : no()));
    // The third is taken, and it is a bad copy.
    s.releases[2]!.content = content('BAD', 2_000_003, '02:00');
    const { run, attempts } = await toEnd(await press());
    expect(run.state).toBe('completed');
    expect(attempts.map((a) => a.outcome)).toEqual(['failed', 'failed', 'rejected', 'failed', 'failed', 'used']);
    expect(clock - from).toBeLessThan(HOUR);
  });

  it('leaves them out for the rest of the run, and not for a later press. One that Sonarr never answered stays out', async () => {
    many(3);
    recorded((n) => (n === 1 ? Promise.reject(new TypeError('fetch failed')) : no()));
    const runId = await press();
    expect((await toEnd(runId)).run).toMatchObject({ state: 'not_fixed', outcomeReason: REFUSED_LAST(3) });
    expect((await tried(runId)).guids.sort()).toEqual(['g1', 'g2', 'g3']); // the read promises no order
    expect(await tried()).toEqual({ titles: [s.releases[0]!.title], guids: ['g1'], downloads: 0, tooLong: 0 });
    fresh();
    const { run, attempts } = await toEnd(await press());
    expect(run.state).toBe('completed');
    expect(attempts.map((a) => a.releaseTitle.slice(-4))).toEqual(['NEW2']);
  });

  it('searches again at once for a release that Sonarr has forgotten, and takes the same one', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    // The app was away for longer than Sonarr keeps what a search found.
    clock += 31 * MIN;
    const from = clock;
    const { run, attempts } = await toEnd(runId);
    expect(run.state).toBe('completed');
    expect(clock - from).toBeLessThan(HOUR);
    expect(attempts.map((a) => [a.releaseTitle.slice(-4), a.outcome, a.outcomeReason])).toEqual([
      ['NEW1', 'failed', 'Sonarr no longer knew the release from its search, so it is searched for again.'],
      ['NEW1', 'used', expect.any(String)],
    ]);
  });

  /** So many workers in a row die right before the grab is sent. */
  const diesAtTheGrab = async (times: number) => {
    for (let n = 0; n < times; n += 1) {
      let gone = false;
      const dead = s.kill('POST /release', false).then(() => (gone = true));
      for (let i = 0; i < 60 && !gone; i += 1) await Promise.race([pass(), dead]);
      expect(gone).toBe(true);
      await lapse();
    }
  };

  it('takes the same release again when the worker died right before the grab', async () => {
    s.releases = [release(1)];
    const runId = await press();
    await diesAtTheGrab(1);
    const from = clock;
    const { run, attempts } = await toEnd(runId);
    // It costs the 10 minutes in which the grab is looked for, and not the repair.
    expect(run.state).toBe('completed');
    expect(clock - from).toBeLessThan(HOUR);
    expect(attempts.map((a) => [a.releaseTitle.slice(-4), a.outcome, a.outcomeReason])).toEqual([
      ['NEW1', 'failed', 'Sonarr never took the release.'],
      ['NEW1', 'used', expect.any(String)],
    ]);
  });

  it.each([true, false])('loses no file when the download of the first grab shows up beside that of the second (written down by Sonarr: %s)', async (written) => {
    s.releases = [release(1)];
    const runId = await press();
    await diesAtTheGrab(1);
    await until(runId, 'downloading');
    // The first one after all, more than 10 minutes late, and done at once.
    s.grab(s.releases[0]!.title, s.releases[0]!.content, written ? [P] : [], 'LATE1');
    if (!written) s.archived.clear();
    let ended = null;
    for (let i = 0; i < 200 && !ended; i += 1) {
      s.finish();
      await pass();
      const { run } = await read(runId);
      ended = run.finishedAt ? run : null;
    }
    // The run takes its own back, and leaves the other to a person. The file and its mark stay.
    expect(ended).toMatchObject({ state: 'not_fixed', keepMark: { kept: true }, outcomeReason: expect.stringContaining('a second time (LATE1). It was left alone') as string });
    expect(ended!.report).toContain('repair-guide.ts fix-unmark');
    expect(s.jobs.map((j) => j.downloadId)).toEqual(['LATE1']);
    expect([s.holds(E), s.qualityOf(E), s.holds(P)]).toEqual(['OLD', 'Bluray-2160p Remux v99 r99', null]);
  });

  it('says nothing of another download that waits while the mark stays on the file: Sonarr does not take it', async () => {
    s.releases = [release(1)];
    const runId = await press();
    await diesAtTheGrab(1);
    await until(runId, 'downloading');
    s.grab(s.releases[0]!.title, s.releases[0]!.content, [P], 'LATE1');
    s.grab('Some.Show.S01E03.720p-THEIRS', content('THEIRS', 9_000, '1:00'), [E], nzo('theirs'));
    const { run } = await toEnd(runId, 200);
    expect(run).toMatchObject({ state: 'not_fixed', keepMark: { kept: true } });
    expect(s.jobs.map((j) => j.downloadId)).toContain(nzo('theirs'));
    expect(run.report).toContain('The current file is still there.');
    expect(run.report).not.toMatch(/for now|Another download|will probably/);
    for (let i = 0; i < 5; i += 1) s.round();
    expect(s.holds(E)).toBe('OLD');
  });

  it('goes to the next release when the same one was not seen anywhere twice', async () => {
    const runId = await press();
    await diesAtTheGrab(2);
    const { run, attempts } = await toEnd(runId);
    expect(run.state).toBe('completed');
    expect(attempts.map((a) => [a.releaseTitle.slice(-4), a.outcome])).toEqual([['NEW1', 'failed'], ['NEW1', 'failed'], ['NEW2', 'used']]);
  });

  it('does not hold a grab that nobody saw against the release at the next press', async () => {
    s.releases = [release(1)];
    const runId = await press();
    await diesAtTheGrab(2);
    expect((await toEnd(runId)).run).toMatchObject({ state: 'not_fixed' });
    untouched();
    const next = await toEnd(await press());
    expect(next.run.state).toBe('completed');
    expect(next.attempts.map((a) => a.releaseTitle.slice(-4))).toEqual(['NEW1']);
  });

  it('does not take a forgotten release for a sign that the indexer works again', async () => {
    many();
    const seen = recorded((n, go) => {
      if (n !== 3) return no();
      s.restart();
      return go();
    });
    await press();
    await pass();
    expect(await pass()).toMatchObject({ waiting: expect.stringMatching(/^an hour to pass after 3 refused releases in a row, until 2026-12-29T1\d:.*Z$/) });
    expect(seen.grabs).toHaveLength(4);
  });

  it('gives up after 8 when Sonarr forgets each one at once', async () => {
    const seen = recorded(async (_, go) => {
      s.restart();
      return go();
    });
    const { run } = await toEnd(await press());
    expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: '8 releases were tried and none could be used.' });
    expect(seen.grabs).toHaveLength(8);
    expect(await tried()).toEqual({ titles: [], guids: [], downloads: 0, tooLong: 0 });
    untouched();
  });

  it('treats any other 404 as a refusal', async () => {
    many();
    const seen = recorded(async () => new Response(JSON.stringify({ message: 'Unable to parse episodes in the release, will need to be manually provided' }), { status: 404 }));
    const runId = await press();
    await pass();
    await pass();
    expect(seen.grabs).toHaveLength(3);
    expect((await read(runId)).attempts.map((a) => a.releaseTitle.slice(-4))).toEqual(['NEW1', 'NEW2', 'NEW3']);
  });

  describe('when nothing is left after a refusal, as when Sonarr leaves the indexer out of its next search', () => {
    /** Sonarr leaves the only indexer out of its searches for so long after a refused grab (rig case refused_503). */
    const alone = (how: Parameters<typeof recorded>[0], minutes = 1) => {
      let until = 0;
      const all = s.releases;
      const seen = recorded(async (n, go) => {
        const answer = await how!(n, go);
        if (!answer.ok) until = clock + minutes * MIN;
        return answer;
      });
      const next = s.fetch;
      s.fetch = (async (input: unknown, init: RequestInit = {}) => {
        s.releases = clock < until ? [] : all;
        return next(input as never, init);
      }) as typeof fetch;
      return seen;
    };
    /** The first passes, until the run waits. */
    const waits = async () => {
      const runId = await press();
      expect(await pass()).toMatchObject({ state: 'choosing', ended: false, waiting: expect.stringMatching(/^an hour to pass after a refused release, until .*Z, for one more search$/) });
      return runId;
    };

    it('waits an hour, searches once more, and takes what it finds', async () => {
      const seen = alone((n, go) => (n === 1 ? no() : go()));
      const runId = await waits();
      const { run, attempts } = await toEnd(runId);
      expect(run.state).toBe('completed');
      expect(attempts.map((a) => [a.releaseTitle.slice(-4), a.outcome])).toEqual([['NEW1', 'failed'], ['NEW2', 'used']]);
      expect(seen.searches).toBe(3);
      expect(seen.grabs[1]! - seen.grabs[0]!).toBeGreaterThanOrEqual(HOUR);
      expect(seen.grabs[1]! - seen.grabs[0]!).toBeLessThan(HOUR + 5 * MIN);
    });

    it('says for fix-show until when, and keeps what it had found out about the file', async () => {
      alone(no);
      const from = clock;
      const runId = await waits();
      const rec = await read(runId);
      const until = new Date(from + HOUR).toISOString();
      expect(rec.run.diagnosis).toMatchObject({ cause: expect.any(String), evidence: expect.any(Array), searchAgainAt: until });
      expect(episodeFixNextStep(rec, new Date(clock))).toBe(`wait for an hour to pass after a refused release, until ${until}, for one more search`);
      expect(episodeFixNextStep(rec, new Date(from + HOUR))).toBe('search for a release and choose one');
    });

    it('ends when the second search finds nothing either, and says that the indexer refused', async () => {
      const seen = alone(no, 600);
      const { run } = await toEnd(await waits());
      expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: REFUSED_LAST(0) });
      expect(seen.searches).toBe(3);
      untouched();
    });

    it('does that once in a run, not once for each refusal', async () => {
      const seen = alone(no);
      const from = clock;
      const { run, attempts } = await toEnd(await waits());
      expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: REFUSED_LAST(0) });
      expect(attempts).toHaveLength(2);
      expect(seen.searches).toBe(4);
      expect(clock - from).toBeLessThan(HOUR + 10 * MIN);
    });

    it('neither forgets it nor searches again when the pod is lost meanwhile', async () => {
      const seen = alone(no);
      const runId = await waits();
      for (const owner of ['second', 'third']) {
        await lapse();
        expect(await pass({ owner })).toMatchObject({ state: 'choosing', waiting: expect.stringContaining('for one more search') });
      }
      expect(seen.searches).toBe(2);
      expect((await read(runId)).run.finishedAt).toBeNull();
    });

    it('hears a stop at the next pass, without a search', async () => {
      const seen = alone(no);
      const runId = await waits();
      await requestEpisodeFixStop({ db: t.db, runId, actorId: null, now: new Date(clock) });
      await pass();
      expect((await read(runId)).run).toMatchObject({ state: 'stopped', outcomeReason: 'Stopped by a person.' });
      expect(seen.searches).toBe(2);
    });

    it('ends with its 24 hours, also in the middle of that hour', async () => {
      const seen = alone(no);
      const runId = await waits();
      await t.db.update(episodeFixRuns).set({ deadlineAt: new Date(clock + 10 * MIN) });
      clock += 11 * MIN;
      await pass();
      expect((await read(runId)).run).toMatchObject({ state: 'not_fixed', outcomeReason: 'It did not finish in its 24 hours.' });
      expect(seen.searches).toBe(2);
    });

    it('ends as before when nothing was refused: with a first search that is empty, and after a bad copy', async () => {
      s.releases = [];
      const none = await toEnd(await press());
      expect(none.run).toMatchObject({ state: 'not_fixed', outcomeReason: 'No other release can be used (0 were found).' });
      s.releases = [release(1, { content: content('BAD', 2_000_001, '02:00') })];
      const from = clock;
      const bad = await toEnd(await press());
      expect(bad.attempts.map((a) => a.outcome)).toEqual(['rejected']);
      expect(bad.run.outcomeReason).toBe('No other release can be used (1 were found).');
      expect(clock - from).toBeLessThan(HOUR);
    });

    // Sonarr answers 500 to what its ReleaseController does not catch. The description starts with the kind of the error.
    const error = (kind: string, message: string) => async () => new Response(JSON.stringify({ message, description: `NzbDrone.Core.${kind}: ${message}\n   at ...` }, null, 2), { status: 500 });

    it('takes a 500 for a refusal too, once the 10 minutes have shown that nothing was sent', async () => {
      const refused = error('Download.InvalidNzbException', 'Invalid NZB: Contains indexer error: 910 - API limit reached');
      const seen = alone((n, go) => (n === 1 ? refused() : go()), 30);
      const runId = await press();
      for (let i = 0; i < 10 && (await read(runId)).run.state !== 'choosing'; i += 1) await pass();
      const { run, attempts } = await toEnd(runId);
      expect(attempts.map((a) => [a.outcome, a.outcomeReason])).toEqual([['failed', 'Sonarr or the indexer refused the release.'], ['used', expect.any(String)]]);
      expect(run.state).toBe('completed');
      expect(seen.grabs[1]! - seen.grabs[0]!).toBeGreaterThanOrEqual(HOUR);
    });

    // ReleaseController answers 409 to anything that goes wrong while it fetches the release, also after the client took it.
    it.each([1, 10, 19])('finds a job that shows up %i seconds after a 409, and takes it out before anything else', async (seconds) => {
      let at = Infinity;
      const seen = recorded(async (n, go) => {
        if (n > 1) return go();
        at = clock + seconds * 1000;
        return no();
      });
      const runId = await press();
      const d = deps();
      const sleep = async (ms: number) => {
        await d.sleep!(ms);
        if (clock < at) return;
        at = Infinity;
        s.grab(s.releases[0]!.title, s.releases[0]!.content, [], nzo('late'));
      };
      await pass({ sleep, maxSteps: 3 });
      await pass({ sleep, maxSteps: 1 });
      const [first] = (await read(runId)).attempts;
      expect(first).toMatchObject({ outcome: 'failed', downloadId: nzo('late') });
      expect(first!.calls.map((c) => [c.kind, c.result])).toEqual([
        ['grab', { ok: false, error: expect.any(String) }],
        [expect.stringMatching(/^remove_/), expect.objectContaining({ gone: true })],
      ]);
      expect(s.jobs).toEqual([]);
      untouched();
      expect((await toEnd(runId)).run.state).toBe('completed');
      expect(seen.grabs).toHaveLength(2);
    });

    it('looks for 20 seconds after a 409, and not at all when Sonarr no longer knew the release', async () => {
      const looks = async (how: () => void) => {
        fresh();
        const runId = await press();
        await before(runId, 'grabbing');
        how();
        const from = clock;
        await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
        expect((await read(runId)).attempts[0]!.outcome).toBe('failed');
        const took = clock - from;
        await toEnd(runId);
        return took;
      };
      const refused = await looks(() => void s.refuse.add('grab'));
      expect(refused).toBeGreaterThanOrEqual(20_000);
      expect(refused).toBeLessThan(30_000);
      expect(await looks(() => s.restart())).toBeLessThan(5_000);
    });

    it.each([
      ['is not there', 'Download.Clients.DownloadClientUnavailableException', 'Unable to connect to SABnzbd, HTTP request failed at [http://sab:8080/api?mode=addfile&apikey=a-secret-key&output=json]'],
      ['answers with an error', 'Download.Clients.DownloadClientException', 'Error response received from SABnzbd: API Key Incorrect'],
    ])('does not blame the indexer when Sonarr says that its download client %s', async (_, kind, message) => {
      const seen = alone(error(kind, message), 600);
      const runId = await press();
      const { run, attempts } = await toEnd(runId);
      expect(attempts.map((a) => a.outcomeReason)).toEqual(['Sonarr could not hand the release to the download client.']);
      expect(run.outcomeReason).toBe('No other release can be used (0 were found).');
      expect(seen.searches).toBe(2);
      expect(attempts[0]!.checks).toEqual({ grabError: { status: 500, client: true } });
      // As before: it stays out for 30 days.
      expect((await tried()).guids).toEqual(['g1']);
    });

    it('still finds and holds a download that was sent although Sonarr answered 500', async () => {
      recorded(async (_, go) => {
        await go();
        return error('Datastore.ModelNotFoundException', 'x')();
      });
      const { run, attempts } = await toEnd(await press());
      expect(run.state).toBe('completed');
      expect(attempts.map((a) => a.outcome)).toEqual(['used']);
    });
  });
});

describe('the Keep Mark (D-16, decision 14)', () => {
  const OWN = 'WEBDL-1080p v1 r0';
  const MARK = 'Bluray-2160p Remux v99 r99';
  const REMUX = 'Bluray-2160p Remux';
  const stop = (runId: string) => requestEpisodeFixStop({ db: t.db, runId, actorId: null, now: new Date(clock) });
  const mark = async (runId: string) => (await read(runId)).run.keepMark!;
  const writes = () => s.qualityWrites.map((w) => [w.from, w.to]);
  /** Nobody looks for so long. Sonarr has a round every minute. */
  const nobody = (rounds: number) => {
    for (let i = 0; i < rounds; i += 1) {
      clock += MIN;
      s.work();
      s.round();
    }
  };
  /** Something happens once, in the middle of the first matching request. */
  const during = (what: string, then: () => void, after = false) => {
    const real = s.fetch;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      if (`${init.method ?? 'GET'} ${new URL(String(input)).pathname}`.includes(what)) {
        s.fetch = real;
        if (!after) then();
        const answer = await real(input as never, init);
        if (after) then();
        return answer;
      }
      return real(input as never, init);
    }) as typeof fetch;
  };

  it('is on the old file before the grab, and on both files from the exchange to the delete', async () => {
    const runId = await press();
    await until(runId, 'downloading');
    expect(s.qualityOf(E)).toBe(MARK);
    expect(s.sent.map((x) => x.what)).toEqual(['PUT /episodefile/bulk', 'POST /release']);
    expect(s.sent[0]!.body).toEqual([{ id: (await read(runId)).run.oldFileId, quality: Q(REMUX, 99, 99) }]);
    await before(runId, 'cleaning');
    expect([s.qualityOf(E), s.qualityOf(P)]).toEqual([MARK, MARK]);
    const { run } = await toEnd(runId);
    expect(run.state).toBe('completed');
    expect(s.qualityOf(E)).toBe(OWN);
    // The old file is gone, and the new one has its own quality before it is renamed.
    expect(run.keepMark!.calls.map((c) => [c.kind, c.intent.path, c.result])).toEqual([['mark', OLD_PATH, { on: true }], ['unmark', P_PATH, { off: true }]]);
    expect(run.keepMark).toMatchObject({ original: Q('WEBDL-1080p'), marks: [Q(REMUX, 99, 99)], propers: 'doNotPrefer', kept: false, fresh: { original: Q('WEBDL-1080p'), path: P_PATH, size: 2_000_001, kept: false } });
    expect(writes()).toEqual([[OWN, MARK], [MARK, OWN]]);
    const order = s.sent.map((x) => x.what);
    expect(order.lastIndexOf('PUT /episodefile/bulk')).toBeGreaterThan(order.findIndex((x) => x.startsWith('DELETE /episodefile')));
    expect(order.lastIndexOf('PUT /episodefile/bulk')).toBeLessThan(order.findIndex((x) => x.includes('RenameFiles')));
  });

  it('comes off at any other end, with every field of the quality as it was, and stays on between two copies', async () => {
    s.records.find((r) => r.path === OLD_PATH)!.quality = Q('HDTV-720p', 2, 1);
    s.releases = [release(1, { content: content('OLD', 1_300_000, '23:03') }), release(2, { content: content('OLD', 1_300_000, '23:03') })];
    const { run, attempts } = await toEnd(await press());
    expect(run.state).toBe('not_fixed');
    expect(attempts).toHaveLength(2);
    expect(run.outcomeReason).not.toContain('mark');
    expect(s.records.find((r) => r.path === OLD_PATH)!.quality).toEqual(Q('HDTV-720p', 2, 1));
    expect(writes()).toEqual([['HDTV-720p v2 r1', MARK], [MARK, 'HDTV-720p v2 r1']]);
    expect(run.keepMark!.calls.map((c) => [c.kind, c.result])).toEqual([['mark', { on: true }], ['unmark', { off: true }]]);
    const { actionsTaken } = (await t.db.select().from(fixRequests))[0]!;
    expect((actionsTaken as Array<{ call?: string }>).flatMap((x) => (x.call ? [x.call] : [])).filter((x) => x.includes('mark'))).toEqual(['mark-1', 'mark-1', 'unmark-2', 'unmark-2']);
    untouched();
  });

  // THE CASE THE MARK IS FOR. Without it the old file is gone in the first round (rig, case 2, control).
  it.each([
    ['nothing else', (): void => {}],
    ['Sonarr and the client start again', (): void => s.restart()],
    ['a rescan', (): void => s.rescan()],
    ['propers are preferred now', (): void => void (s.propers = 'preferAndUpgrade')],
  ] as const)('keeps the old file while nobody looks after a grab that Sonarr did not write down, and outlives the job: %s', async (_, meanwhile) => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    const dead = s.kill('POST /release', true);
    await Promise.race([pass(), dead]);
    await lapse();
    s.restart();
    s.finish();
    nobody(3);
    meanwhile();
    nobody(20);
    expect(s.jobs.map((j) => j.state)).toEqual(['done']);
    expect(s.qualityOf(E)).toBe(MARK);
    untouched();
    const order: string[] = [];
    const real = s.fetch;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      if (init.method === 'PUT') order.push(`quality with ${s.jobs.length} jobs`);
      return real(input as never, init);
    }) as typeof fetch;
    await stop(runId);
    const { run } = await toEnd(runId);
    expect(run.state).toBe('stopped');
    expect(order).toEqual(['quality with 0 jobs']);
    expect(s.qualityOf(E)).toBe(OWN);
    nobody(5);
    untouched();
  });

  it('is what keeps it: the same without the mark loses the old file in the first round', async () => {
    s.grab(s.releases[0]!.title, s.releases[0]!.content, [], nzo('g1'));
    s.finish();
    promise = false;
    nobody(1);
    expect(s.holds(E)).toBe('NEW1');
  });

  it.each(['500', 'no connection'])('asks the client again when a delete fails there, in the same pass: %s', async (how) => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    const dead = s.kill('POST /release', true);
    await Promise.race([pass(), dead]);
    await lapse();
    s.restart();
    s.finish();
    let failed = 0;
    let asked = 0;
    // The app's real client, with its own error class.
    const real = s.api;
    const fetchImpl = (async (input: unknown, init: RequestInit = {}) => {
      if (new URL(String(input)).searchParams.get('name') === 'delete') {
        asked += 1;
        if (failed < 1) {
          failed += 1;
          if (how === '500') return new Response('busy', { status: 500 });
          throw new TypeError('fetch failed');
        }
      }
      return real(input as never, init);
    }) as typeof fetch;
    const url = `http://${s.client.address.host}:${s.client.address.port}`;
    const downloadClient = sabnzbdFixClient(new SabnzbdWriteClient({ baseUrl: url, apiKey: 'test', fetchImpl }), url);
    const { failed: broken } = await advanceEpisodeFixRuns(deps({ downloadClient }));
    expect(broken).toEqual([]);
    expect([failed, asked > 1]).toEqual([1, true]);
    expect(s.removed).toHaveLength(1);
    s.round();
    untouched();
    await stop(runId);
    await toEnd(runId);
  });

  it.each<[string, () => Response, string]>([
    ['403', () => new Response('API Key Incorrect', { status: 403 }), '(HTTP 403)'],
    ['200 with status false', () => Response.json({ status: false, error: 'API Key Incorrect' }), 'API Key Incorrect'],
  ])('the report names the last error when the client refuses every delete: %s', async (_, answer, text) => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    const dead = s.kill('POST /release', true);
    await Promise.race([pass(), dead]);
    await lapse();
    s.restart();
    s.finish();
    s.refuse.add('remove');
    const real = s.api;
    const fetchImpl = (async (input: unknown, init: RequestInit = {}) => (new URL(String(input)).searchParams.get('name') === 'delete' ? answer() : real(input as never, init))) as typeof fetch;
    const url = `http://${s.client.address.host}:${s.client.address.port}`;
    const downloadClient = sabnzbdFixClient(new SabnzbdWriteClient({ baseUrl: url, apiKey: 'test', fetchImpl }), url);
    await pass({ downloadClient });
    clock += 26 * 60 * MIN;
    for (let i = 0; i < 2; i += 1) await pass({ downloadClient });
    const { run, attempts } = await read(runId);
    expect(attempts.at(-1)!.calls.filter((c) => c.kind === 'remove_job').at(-1)!.result).toMatchObject({ gone: false, error: expect.stringContaining(text) as string });
    expect(run.report!.split('\n').find((l) => l.startsWith('The last error when its download was to be removed:'))).toContain(text);
    s.refuse.clear();
    await toEnd(runId);
  });

  it('is on for as long as the client is away and the job may still be there', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    await pass({ maxSteps: 1, passMs: 1_000 });
    s.restart();
    s.finish();
    await stop(runId);
    const away: FixDownloadClient = { ...s.client, jobs: () => Promise.reject(new TypeError('fetch failed')) };
    for (let i = 0; i < 5; i += 1) await pass({ downloadClient: away, passMs: 10_000 });
    expect((await read(runId)).run.finishedAt).toBeNull();
    expect(s.qualityOf(E)).toBe(MARK);
    untouched();
    expect((await toEnd(runId)).run.state).toBe('stopped');
    expect(s.qualityOf(E)).toBe(OWN);
  });

  it('sends no grab while Sonarr does not keep it, and none when the write fails', async () => {
    const runId = await press();
    s.keepsQuality = true;
    expect((await pass())!.waiting).toBe('Sonarr to keep the mark on the current file');
    s.refuse.add('quality');
    expect((await pass())!.waiting).toBe('Sonarr to keep the mark on the current file');
    expect((await mark(runId)).calls.at(-1)!.result).toMatchObject({ on: false, error: expect.stringContaining('500') });
    expect(sent('POST /release')).toEqual([]);
    s.keepsQuality = false;
    s.refuse.clear();
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  it.each(['mark', 'unmark'])('is not fooled by a scan that read the record before the write and writes it back after it: %s', async (which) => {
    const runId = await press();
    if (which === 'unmark') {
      await until(runId, 'downloading');
      await stop(runId);
    }
    let end: (() => void) | null = null;
    during('PUT /api/v3/episodefile/bulk', () => (end = s.slowScan()));
    let polls = 0;
    const sleep = async (ms: number) => {
      clock += ms;
      if (end && (polls += 1) > 5) {
        end();
        end = null;
      }
      s.work();
    };
    await pass({ sleep });
    if (which === 'mark') expect(sent('POST /release')).toEqual([]);
    else expect((await read(runId)).run.finishedAt).toBeNull();
    const { run } = await toEnd(runId);
    expect(run.state).toBe(which === 'mark' ? 'completed' : 'stopped');
    expect(run.keepMark!.calls.filter((c) => c.kind === which).map((c) => c.result)).toEqual([expect.objectContaining({ [which === 'mark' ? 'on' : 'off']: false }), { [which === 'mark' ? 'on' : 'off']: true }]);
    expect(s.qualityOf(E)).toBe(OWN);
  });

  it('waits for a scan that is running before it writes', async () => {
    const runId = await press();
    const end = s.slowScan();
    await pass({ passMs: 10_000 });
    expect(s.sent).toEqual([]);
    end();
    await until(runId, 'downloading');
    await stop(runId);
    const again = s.slowScan();
    await pass({ passMs: 10_000 });
    expect(s.qualityOf(E)).toBe(MARK);
    again();
    expect((await toEnd(runId)).run.state).toBe('stopped');
    expect(s.qualityOf(E)).toBe(OWN);
  });

  it.each([false, true])('is taken off by the next worker when one dies at that write (after it: %s)', async (after) => {
    const runId = await press();
    await until(runId, 'downloading');
    await stop(runId);
    const dead = s.kill('PUT /episodefile/bulk', after);
    await Promise.race([pass(), dead]);
    await lapse();
    nobody(10);
    untouched();
    const { run } = await toEnd(runId);
    expect(run.state).toBe('stopped');
    expect(run.keepMark!.calls.every((c) => c.result !== undefined)).toBe(true);
    expect(s.qualityOf(E)).toBe(OWN);
  });

  it('is written anew, without a grab before that, when the best entry of the profile or the propers setting changed', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    s.profile.push('Raw-HD');
    await pass({ maxSteps: 1 });
    expect(sent('POST /release')).toEqual([]);
    expect(s.qualityOf(E)).toBe('Raw-HD v99 r99');
    s.propers = 'doNotUpgrade';
    await pass({ maxSteps: 1 });
    expect(sent('POST /release')).toEqual([]);
    expect(await mark(runId)).toMatchObject({ propers: 'doNotUpgrade', original: Q('WEBDL-1080p'), marks: [Q(REMUX, 99, 99), Q('Raw-HD', 99, 99)] });
    await until(runId, 'downloading');
    await stop(runId);
    await toEnd(runId);
    expect(s.qualityOf(E)).toBe(OWN);
  });

  it('starts nothing, and downloads nothing, when the best entry of the profile is a group', async () => {
    const early = await press();
    s.profile = ['WEBDL-1080p', ['Bluray-2160p', REMUX]];
    expect((await toEnd(early)).run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringContaining('is a group') as string });
    await expect(press()).rejects.toThrow('is a group');
    s.profile = [...s.profile.slice(0, 1), REMUX];
    const runId = await press();
    await before(runId, 'grabbing');
    s.profile = ['WEBDL-1080p', ['Bluray-2160p', REMUX]];
    expect((await toEnd(runId)).run).toMatchObject({ state: 'not_fixed' });
    expect(sent('POST /release')).toEqual([]);
    expect(s.qualityOf(E)).toBe(OWN);
  });

  it('does not take a release of the best quality of the profile, and compares group and quality with those of the file itself', async () => {
    s.releases = [
      release(1, { title: 'Some.Show.S01E03.The.Third.Story.1080p.BluRay.REMUX-A' }),
      release(2, { quality: REMUX }),
      release(3, { group: 'GRP' }), // The group and quality of the current file.
      release(4),
    ];
    const runId = await press();
    await until(runId, 'downloading');
    expect((await read(runId)).attempts.map((a) => a.releaseTitle)).toEqual([s.releases[3]!.title]);
    s.jobs = [];
    const { run } = await toEnd(runId);
    expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringContaining("No other release can be used (4 were found, of which 2 say remux or have the best quality of the show's profile, and a Fix never takes those).") as string });
  });

  it('stays while the run waits for the switch, and comes off when a person stops it then', async () => {
    const runId = await held();
    await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
    for (let i = 0; i < 3; i += 1) await pass();
    expect(s.qualityOf(E)).toBe(MARK);
    await stop(runId);
    expect((await toEnd(runId)).run.state).toBe('stopped');
    expect(s.qualityOf(E)).toBe(OWN);
  });

  it('is not written when the switch goes off or a person stops the run right before', async () => {
    for (const how of ['off', 'stop']) {
      const runId = await press();
      during('GET /api/v3/release', () => {}, true);
      const real = s.fetch;
      s.fetch = (async (input: unknown, init: RequestInit = {}) => {
        const answer = await real(input as never, init);
        if (new URL(String(input)).pathname.endsWith('/release')) await (how === 'off' ? setEpisodeFixEngine({ db: t.db, on: false, actorId: null }) : stop(runId));
        return answer;
      }) as typeof fetch;
      await pass();
      expect(s.sent).toEqual([]);
      if (how === 'off') await stop(runId);
      expect((await toEnd(runId)).run.state).toBe('stopped');
      await setEpisodeFixEngine({ db: t.db, on: true, actorId: null });
    }
  });

  it('reads and writes nothing while the switch is off and no run is open', async () => {
    await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
    let asked = 0;
    const real = s.fetch;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      asked += 1;
      return real(input as never, init);
    }) as typeof fetch;
    await pass();
    await expect(press()).rejects.toThrow('switched off');
    expect(asked).toBe(0);
  });

  it('comes off a file too that somebody has written over in place', async () => {
    const runId = await held();
    promise = false;
    s.disk.set(OLD_PATH, content('BY HAND', 4_321, '20:00'));
    s.rescan();
    await stop(runId);
    const { run } = await toEnd(runId);
    expect(run.state).toBe('superseded');
    expect(run.outcomeReason).toContain('Somebody changed the old file during the run');
    expect(run.report).toMatch(/Changed by somebody during the run: .*\(file \d+, 4321 bytes now, 1300000 before\)\. Its quality in Sonarr, WEBDL-1080p, is that of the old file\. Nobody has read it from this one, so do not trust it\./);
    expect(run.keepMark!.kept).toBe(false);
    expect(s.records.find((r) => r.path === OLD_PATH)).toMatchObject({ size: 4_321, quality: Q('WEBDL-1080p') });
    expect(writes()).toHaveLength(2);
  });

  it('leaves a quality alone that somebody set meanwhile', async () => {
    const runId = await held();
    s.records.find((r) => r.path === OLD_PATH)!.quality = Q('Bluray-1080p');
    await stop(runId);
    const { run } = await toEnd(runId);
    expect(run).toMatchObject({ state: 'stopped', report: null });
    expect(s.qualityOf(E)).toBe('Bluray-1080p v1 r0');
    expect(writes()).toEqual([[OWN, MARK]]);
  });

  it('stays on after an exchange that never worked, until the next copy, and the first quality goes back', async () => {
    s.records.find((r) => r.path === OLD_PATH)!.quality = Q('HDTV-720p'); // Its name says another one.
    s.releases = [release(1), release(2)];
    const runId = await press();
    await before(runId, 'exchanging');
    for (let i = 0; i < 2; i += 1) {
      s.crash = 'inside';
      while (swaps().length <= i) await pass({ maxSteps: 1 });
      s.restart();
    }
    s.rescan();
    expect([s.holds(E), s.qualityOf(E)]).toEqual(['OLD', MARK]);
    await until(runId, 'downloading');
    expect(s.qualityOf(E)).toBe(MARK);
    expect(writes()).toEqual([['HDTV-720p v1 r0', MARK]]);
    await stop(runId);
    expect((await toEnd(runId)).run.state).toBe('stopped');
    expect(s.qualityOf(E)).toBe('HDTV-720p v1 r0');
  });

  it('stays, and says so, while a copy of its release is there that the run did not take out', async () => {
    const runId = await held();
    s.jobs.push({ ...s.jobs[0]!, queueId: 5, downloadId: nzo('retry') });
    const { run } = await toEnd(runId);
    expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringContaining(`The old file keeps its mark in Sonarr, so that nothing is imported over it: the release is still in the download client or in Sonarr's queue (${nzo('retry')}).`) as string });
    expect(run.report).toContain(`take the mark off: repair-guide.ts fix-unmark --run ${runId} --apply.`);
    expect(run.report).toContain('Its own quality is WEBDL-1080p.');
    nobody(20);
    expect(s.qualityOf(E)).toBe(MARK);
    untouched();
    expect(run.keepMark!.kept).toBe(true);
    // Staff see it, and cannot take it off while that download is there.
    expect(runsThatKeptTheirMark(await listEpisodeFixRuns({ db: t.db })).map((r) => r.id)).toEqual([runId]);
    const { marks, failed } = await listKeepMarks({ db: t.db, arr: deps().arr });
    expect(failed).toEqual([]);
    expect(marks).toEqual([{ series: 'Some Show', seriesId: 77, fileId: run.oldFileId, path: OLD_PATH, size: 1_300_000, quality: 'Bluray-2160p Remux, version 99, real 99', run: { id: runId, open: false, state: 'not_fixed', ownQuality: 'WEBDL-1080p' } }]);
    await expect(unmark(runId)).rejects.toThrow(`still there (${nzo('retry')})`);
    expect(s.qualityOf(E)).toBe(MARK);
    // The next Fix finds a mark that is not its own, and knows what was there before it.
    s.jobs = [];
    s.releases = [release(7, { group: 'GRP' }), release(8)];
    const next = await press();
    await until(next, 'downloading');
    expect((await read(next)).attempts.map((a) => a.releaseTitle.slice(-4))).toEqual(['NEW8']);
    expect(await mark(next)).toMatchObject({ original: Q('WEBDL-1080p') });
    await stop(next);
    await toEnd(next);
    expect(s.qualityOf(E)).toBe(OWN);
  });

  const unmark = (runId: string, o: Partial<Parameters<typeof takeKeepMarkOff>[0]> = {}) =>
    takeKeepMarkOff({ db: t.db, arr: deps().arr, downloadClients: clientsWith(s.client), runId, apply: true, now: () => new Date(clock), sleep: deps().sleep!, ...o });

  it('is taken off by staff once that download is gone, and only with --apply', async () => {
    const runId = await held();
    s.jobs.push({ ...s.jobs[0]!, queueId: 5, downloadId: nzo('retry') });
    await toEnd(runId);
    s.jobs = [];
    const plan = await unmark(runId, { apply: false });
    expect(plan).toMatchObject({ done: false, lines: expect.arrayContaining(['In Sonarr now: Bluray-2160p Remux, version 99, real 99. Its own quality: WEBDL-1080p.', 'Nothing was written. Add --apply to write its own quality.']) as string[] });
    expect(s.qualityOf(E)).toBe(MARK);
    s.keepsQuality = true; // Sonarr answers, and nothing changes.
    expect((await unmark(runId)).done).toBe(false);
    expect((await mark(runId)).kept).toBe(true);
    s.keepsQuality = false;
    // A scan that read the record before the write puts the mark back.
    let end: (() => void) | null = null;
    during('PUT /api/v3/episodefile/bulk', () => (end = s.slowScan()));
    let naps = 0;
    const sleep = async (ms: number) => {
      clock += ms;
      if (end && (naps += 1) > 3) {
        end();
        end = null;
      }
    };
    expect(await unmark(runId, { sleep })).toMatchObject({ done: false });
    expect(s.qualityOf(E)).toBe(MARK);
    expect(await unmark(runId)).toMatchObject({ done: true });
    expect(s.qualityOf(E)).toBe(OWN);
    expect((await mark(runId)).kept).toBe(false);
    expect(runsThatKeptTheirMark(await listEpisodeFixRuns({ db: t.db }))).toEqual([]);
    expect((await unmark(runId)).lines).toContain('It has its own quality. There is nothing to take off.');
    expect((await listKeepMarks({ db: t.db, arr: deps().arr })).marks).toEqual([]);
    const { actionsTaken } = (await t.db.select().from(fixRequests))[0]!;
    expect((actionsTaken as Array<{ intent?: { by?: string } }>).filter((x) => x.intent?.by === 'staff')).toHaveLength(3);
    untouched();
  });

  it('stays with its run: staff cannot take it off while that run or another of the show is open', async () => {
    const runId = await held();
    await expect(unmark(runId)).rejects.toThrow('still open');
    await stop(runId);
    await toEnd(runId);
    const next = await held();
    await expect(unmark(runId)).rejects.toThrow(`Another Fix of this show is open (${next})`);
    expect(s.qualityOf(E)).toBe(MARK);
    await stop(next);
    await toEnd(next);
  });

  it('is found when an image from before the mark has ended the run', async () => {
    const runId = await held();
    await stop(runId);
    s.jobs = [];
    // What that image writes. It does not know the column.
    await t.db.update(episodeFixRuns).set({ state: 'stopped', finishedAt: new Date(clock), outcomeReason: 'Stopped by a person.' });
    expect(runsThatKeptTheirMark(await listEpisodeFixRuns({ db: t.db })).map((r) => r.id)).toEqual([runId]);
    expect((await listKeepMarks({ db: t.db, arr: deps().arr })).marks).toHaveLength(1);
    expect((await unmark(runId)).done).toBe(true);
    expect(s.qualityOf(E)).toBe(OWN);
  });

  it('leaves a quality alone that somebody has set since, unless staff name the file', async () => {
    const runId = await held();
    await stop(runId);
    await toEnd(runId);
    s.records.find((r) => r.path === OLD_PATH)!.quality = Q('Bluray-1080p');
    expect(await unmark(runId)).toMatchObject({ done: true, lines: expect.arrayContaining([expect.stringContaining('which somebody else has set. That was left alone')]) as string[] });
    expect(s.qualityOf(E)).toBe('Bluray-1080p v1 r0');
    await expect(unmark(runId, { fileId: 9_999 })).rejects.toThrow('no file 9999');
    expect((await unmark(runId, { fileId: s.records.find((r) => r.path === OLD_PATH)!.id })).done).toBe(true);
    expect(s.qualityOf(E)).toBe(OWN);
  });

  it('is never taken for the own quality of a file that no record describes', async () => {
    s.records.find((r) => r.path === OLD_PATH)!.quality = Q(REMUX, 99, 99);
    const { run } = await toEnd(await press());
    expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringContaining('no record says what its own quality is') as string });
    expect(s.sent).toEqual([]);
  });

  it('stays on both files when the old one is left on the spare episode, and the report says what to do', async () => {
    const runId = await press();
    s.refuse.add('delete');
    const { run } = await toEnd(runId);
    expect(run.state).toBe('needs_staff');
    expect([s.qualityOf(E), s.qualityOf(P)]).toEqual([MARK, MARK]);
    expect(run.outcomeReason).toContain('The new copy has the mark in Sonarr as well.');
    const [fresh, old] = [E, P].map((id) => s.ep(id).episodeFileId);
    expect(run.report).toContain(`The new copy, marked in Sonarr as Bluray-2160p Remux, version 99, real 99: ${P_PATH} (file ${fresh}). Its own quality is WEBDL-1080p.`);
    expect(run.report).toContain(`fix-unmark --run ${runId} --file ${fresh} --apply. After that, rename the new copy in Sonarr.`);
    expect(run.report).toContain(`fix-unmark --run ${runId} --file ${old} --apply.`);
    expect(run.report).not.toContain('FIRST give');
    expect(run.keepMark).toMatchObject({ kept: true, fresh: { kept: true } });
    expect(run.outcomeReason).toContain('The old file keeps its mark in Sonarr, so that nothing is imported over it.');
    expect(run.report).toContain(`Marked in Sonarr as Bluray-2160p Remux, version 99, real 99: ${OLD_PATH}`);
  });

  describe('a rename while the file is marked', () => {
    const NAME = '/tv/Some Show/Season 01/Some Show - S01E03 - WEBDL-1080p.mkv';
    const FALSE = '/tv/Some Show/Season 01/Some Show - S01E03 - Bluray-2160p Remux Proper REAL.mkv';
    const renamed = async () => {
      s.qualityInName = true;
      s.disk.delete(OLD_PATH);
      s.records = s.records.filter((r) => r.path !== OLD_PATH);
      s.put([E], content('OLD', 1_300_000, '23:03'));
      expect(s.disk.has(NAME)).toBe(true);
      const runId = await held();
      s.rename(s.records.map((r) => r.id));
      expect(s.disk.has(FALSE)).toBe(true);
      return runId;
    };

    it('ends the run, puts the quality back, and names the false name', async () => {
      const { run } = await toEnd(await renamed());
      expect(run.state).toBe('superseded');
      expect(run.outcomeReason).toContain('The old file was renamed while it was marked, so its name now says "Bluray-2160p Remux", which is false.');
      expect(run.report).toContain(`The false name: ${FALSE}`);
      expect(run.report).toContain(`It was: ${NAME}.`);
      expect(run.report).toContain('Rename the file in Sonarr, and it gets its old name back.');
      expect([s.holds(E), s.qualityOf(E)]).toEqual(['OLD', OWN]);
      s.rename(s.records.map((r) => r.id));
      expect(s.disk.has(NAME)).toBe(true);
    });

    it('says that the quality is false too when the record was lost and made again from that name', async () => {
      const runId = await renamed();
      s.records = s.records.filter((r) => r.path !== FALSE);
      s.ep(E).episodeFileId = 0;
      s.rescan();
      expect(s.qualityOf(E)).toBe('Bluray-2160p Remux v2 r1');
      const { run } = await toEnd(runId);
      expect(run.report).toContain(`Sonarr has read the false quality back from the name. First set its own quality: repair-guide.ts fix-unmark --run ${runId} --apply. Then rename the file in Sonarr.`);
      expect(s.holds(E)).toBe('OLD');
      expect(await unmark(runId)).toMatchObject({ done: true, lines: expect.arrayContaining(['Its name says "Bluray-2160p Remux", which is false. Rename the file in Sonarr, and it gets its old name back.']) as string[] });
      s.rename(s.records.map((r) => r.id));
      expect([s.disk.has(NAME), s.qualityOf(E)]).toEqual([true, OWN]);
    });
  });

  describe('both files have the mark, and somebody renames them', () => {
    const FALSE = 'Bluray-2160p Remux Proper REAL';
    const NEW_THERE = `/tv/Some Show/Season 01/Some Show - S01E03 - ${FALSE}.mkv`;
    const OLD_THERE = `/tv/Some Show/Season 01/Some Show - S01E05 - ${FALSE}.mkv`;
    const of = (what: string) => s.records.find((x) => x.what.what === what)!;
    const move = (what: string, to: string) => {
      const r = of(what);
      s.disk.set(to, r.what);
      s.disk.delete(r.path);
      r.path = to;
    };
    /** Sonarr makes the record anew. What it knows of the file then is its name. */
    const anew = (...paths: string[]) => {
      s.records = s.records.filter((r) => !paths.includes(r.path));
      for (const e of s.episodes) if (!s.records.some((r) => r.id === e.episodeFileId)) e.episodeFileId = 0;
      s.rescan();
    };
    /** Both files have been exchanged, each with a quality of its own, and the old one cannot be deleted. */
    const exchanged = async (size?: number) => {
      of('OLD').quality = Q('HDTV-720p');
      if (size) s.releases = [release(1, { content: content('NEW1', size, '25:00') })];
      const runId = await press();
      await before(runId, 'cleaning');
      s.refuse.add('delete');
      return runId;
    };
    const ended = async (runId: string) => {
      const { run } = await toEnd(runId);
      s.refuse.clear();
      expect(run.state).toBe('needs_staff');
      return run;
    };
    const open_ = async () => runsThatKeptTheirMark(await listEpisodeFixRuns({ db: t.db })).map((r) => r.id);
    const own = async (what: string) => (await listKeepMarks({ db: t.db, arr: deps().arr })).marks.find((m) => m.path === of(what).path)?.run?.ownQuality;

    it.each(['the new one', 'both', 'both, and Sonarr has made their records again since'])('%s: each file gets its own quality back, never that of the other', async (which) => {
      const runId = await exchanged();
      move('NEW1', NEW_THERE);
      if (which.startsWith('both')) move('OLD', OLD_THERE);
      if (which.endsWith('since')) {
        const quality = [of('NEW1').quality, of('OLD').quality];
        s.put([E], of('NEW1').what, NEW_THERE);
        s.put([P], of('OLD').what, OLD_THERE);
        [of('NEW1').quality, of('OLD').quality] = [quality[0]!, quality[1]!];
      }
      const run = await ended(runId);
      expect(run.report).toContain(`${NEW_THERE} (file ${of('NEW1').id}). Its own quality is WEBDL-1080p.`);
      expect(run.report).toContain(`${of('OLD').path} (file ${of('OLD').id}). Its own quality is HDTV-720p.`);
      expect([await own('NEW1'), await own('OLD')]).toEqual(['WEBDL-1080p', 'HDTV-720p']);
      expect(run.keepMark).toMatchObject({ kept: true, fresh: { kept: true } });
      expect(await open_()).toEqual([runId]);
      await expect(unmark(runId)).rejects.toThrow('More than one file could be meant');
      expect((await unmark(runId, { fileId: of('NEW1').id })).done).toBe(true);
      expect([s.qualityOf(E), s.qualityOf(P)]).toEqual([OWN, MARK]);
      expect(await open_()).toEqual([runId]);
      expect((await unmark(runId)).done).toBe(true);
      expect(s.qualityOf(P)).toBe('HDTV-720p v1 r0');
      expect(await open_()).toEqual([]);
    });
    it('the new one, and Sonarr then reads the false quality from its name: staff are told, and the record stays open', async () => {
      const runId = await exchanged();
      move('NEW1', NEW_THERE);
      anew(NEW_THERE);
      expect(s.qualityOf(E)).toBe('Bluray-2160p Remux v2 r1');
      const run = await ended(runId);
      expect(run.report).toContain(`${NEW_THERE} (file ${of('NEW1').id}). Its own quality is WEBDL-1080p.`);
      expect(run.keepMark).toMatchObject({ kept: true, fresh: { kept: true } });
      // The old one is put right by hand. The record of the new one is not closed with it.
      of('OLD').quality = Q('HDTV-720p');
      expect((await unmark(runId, { fileId: of('OLD').id })).done).toBe(true);
      expect((await read(runId)).run.keepMark).toMatchObject({ kept: false, fresh: { kept: true } });
      expect((await unmark(runId)).done).toBe(true);
      expect(s.qualityOf(E)).toBe(OWN);
    });
    it('the new one between the two commands: the run ends, and both files are told apart', async () => {
      of('OLD').quality = Q('HDTV-720p');
      const runId = await press();
      await before(runId, 'exchanging');
      await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
      move('NEW1', NEW_THERE);
      const run = await ended(runId);
      expect(run.report).toContain(`FIRST give the old file a place in Sonarr: ${OLD_PATH} has none`);
      expect(run.report).toContain(`${NEW_THERE} (file ${of('NEW1').id}). Its own quality is WEBDL-1080p.`);
      expect(run.outcomeReason).not.toContain('so that nothing is imported over it');
      s.put([P], s.disk.get(OLD_PATH)!, OLD_PATH);
      expect((await unmark(runId)).done).toBe(true);
      expect([s.qualityOf(E), await open_()]).toEqual([OWN, [runId]]); // The record of the old one, which had the mark at the end.
      expect((await unmark(runId)).done).toBe(true);
      expect(await open_()).toEqual([]);
    });
    it('the new one was written over as well: its id tells whose it is, and that its quality is not to be trusted', async () => {
      const runId = await exchanged();
      const r_ = of('NEW1');
      r_.what = { ...r_.what, size: 2_111_111 };
      r_.size = 2_111_111;
      s.disk.set(r_.path, r_.what);
      const run = await ended(runId);
      expect(run.report).toContain('Its own quality is WEBDL-1080p. Somebody has changed it since: it had 2000001 bytes and has 2111111 now, so do not trust that quality.');
      expect(run.keepMark).toMatchObject({ kept: true, fresh: { kept: true } });
      expect(await unmark(runId, { fileId: r_.id })).toMatchObject({ done: true, lines: expect.arrayContaining([expect.stringContaining('Do not trust that quality.')]) as string[] });
      expect([s.qualityOf(E), s.qualityOf(P)]).toEqual([OWN, MARK]);
      expect(await open_()).toEqual([runId]);
    });
    it('nothing tells whose a marked file is: it is named as one of unknown origin, nothing is written to it, and the record stays open', async () => {
      const runId = await exchanged();
      const THERE = '/tv/Some Show/Season 01/Some Show - S01E03 - x.mkv';
      const what = { ...of('NEW1').what, size: 2_111_111 };
      s.disk.delete(P_PATH);
      s.records = s.records.filter((x) => x.path !== P_PATH);
      s.put([E], what, THERE);
      of('NEW1').quality = Q(REMUX, 99, 99);
      const run = await ended(runId);
      const id = of('NEW1').id;
      expect(run.outcomeReason).toContain('A marked file of unknown origin is in the show.');
      expect(run.report).toContain(`A marked file of unknown origin: ${THERE} (file ${id}, 2111111 bytes).`);
      expect(run.report).not.toContain(`--file ${id}`);
      expect(run.report).toMatch(/^The new copy is not there any more/);
      expect(run.keepMark).toMatchObject({ kept: true, fresh: { kept: true } });
      expect(await own('NEW1')).toBeUndefined();
      const from = s.sent.length;
      await expect(unmark(runId, { fileId: id })).rejects.toThrow('A marked file of unknown origin');
      expect(s.sent).toHaveLength(from);
      expect((await unmark(runId)).done).toBe(true); // The old file, which is known.
      expect(s.qualityOf(P)).toBe('HDTV-720p v1 r0');
      expect(await open_()).toEqual([runId]);
      expect(await unmark(runId)).toMatchObject({ done: false, lines: expect.arrayContaining(['The record of this run stays open because of that file.']) as string[] });
      expect(s.qualityOf(E)).toBe(MARK);
      // Somebody sets it by hand.
      of('NEW1').quality = Q('WEBDL-1080p');
      expect((await unmark(runId)).done).toBe(true);
      expect(await open_()).toEqual([]);
    });
    it('such a file is on the episode and the old one is gone: its place does not make it the old one', async () => {
      const runId = await exchanged();
      const THERE = '/tv/Some Show/Season 01/Some Show - S01E03 - x.mkv';
      const what = { ...of('NEW1').what, size: 2_111_111 };
      for (const path of [P_PATH, OLD_PATH]) s.disk.delete(path);
      s.records = s.records.filter((x) => x.path !== P_PATH && x.path !== OLD_PATH);
      s.ep(P).episodeFileId = 0;
      s.put([E], what, THERE);
      of('NEW1').quality = Q(REMUX, 99, 99);
      promise = false;
      const run = await ended(runId);
      expect(run.report).toMatch(/^The old file is not there any more/);
      expect(run.report).toContain(`A marked file of unknown origin: ${THERE}`);
      expect(run.report).not.toContain('Its own quality is HDTV-720p');
    });
    it('both files have one size: that says nothing, so without their ids and names neither gets a quality', async () => {
      const runId = await exchanged(1_300_000);
      move('NEW1', NEW_THERE);
      move('OLD', OLD_THERE);
      expect(fileOfRun((await read(runId)).run, { ...of('NEW1'), quality: of('NEW1').quality })).toBe('fresh');
      expect(fileOfRun((await read(runId)).run, { ...of('OLD'), quality: of('OLD').quality })).toBe('old');
      for (const x of ['NEW1', 'OLD']) of(x).id += 5_000;
      s.ep(E).episodeFileId = of('NEW1').id;
      s.ep(P).episodeFileId = of('OLD').id;
      const run = await ended(runId);
      for (const x of ['NEW1', 'OLD']) expect(run.report).toContain(`A marked file of unknown origin: ${of(x).path}`);
      expect(run.report).not.toMatch(/Its own quality is (?!not known)/);
      expect(run.keepMark).toMatchObject({ kept: true, fresh: { kept: true } });
      expect(await unmark(runId)).toMatchObject({ done: false });
      expect([s.qualityOf(E), s.qualityOf(P), await open_()]).toEqual([MARK, MARK, [runId]]);
    });
    it('and when Sonarr has made their records again before they are renamed, the new ids tell them apart', async () => {
      const runId = await exchanged(1_300_000);
      for (const x of ['NEW1', 'OLD']) of(x).id += 5_000;
      s.ep(E).episodeFileId = of('NEW1').id;
      s.ep(P).episodeFileId = of('OLD').id;
      await pass({ maxSteps: 1 });
      move('NEW1', NEW_THERE);
      move('OLD', OLD_THERE);
      const run = await ended(runId);
      expect(run.report).toContain(`${NEW_THERE} (file ${of('NEW1').id}). Its own quality is WEBDL-1080p.`);
      expect(run.report).toContain(`${OLD_THERE} (file ${of('OLD').id}). Its own quality is HDTV-720p.`);
    });
    it('a later Fix starts on the new file, which was renamed while it had the mark: its own quality is known, and the record of the first run is closed', async () => {
      const runId = await exchanged();
      move('NEW1', '/tv/Some Show/Season 01/Some Show - S01E03 - x.mkv');
      await ended(runId);
      s.disk.delete(OLD_PATH);
      s.rescan();
      s.releases = [release(7)];
      const next = await press();
      await until(next, 'downloading');
      expect(await mark(next)).toMatchObject({ original: Q('WEBDL-1080p') });
      expect((await read(runId)).run.keepMark).toMatchObject({ kept: true, fresh: { kept: false } });
      promise = false;
      s.jobs.push({ ...s.jobs[0]!, queueId: 5, downloadId: nzo('retry') });
      await stop(next);
      await toEnd(next);
      expect(await open_()).toEqual([next, runId]);
      s.jobs = [];
      // Staff may name the first run all the same: then the later one has nothing left there either.
      expect((await unmark(runId, { fileId: of('NEW1').id })).done).toBe(true);
      expect(s.qualityOf(E)).toBe(OWN);
      expect((await read(next)).run.keepMark).toMatchObject({ kept: false });
    });
    it('somebody has given the new one its own quality by hand: only its half of the record is closed', async () => {
      const runId = await exchanged();
      await ended(runId);
      of('NEW1').quality = Q('WEBDL-1080p');
      expect(await unmark(runId, { fileId: of('NEW1').id })).toMatchObject({ done: true, lines: expect.arrayContaining(['It has its own quality. There is nothing to take off.']) as string[] });
      expect((await read(runId)).run.keepMark).toMatchObject({ kept: true, fresh: { kept: false } });
      expect(await open_()).toEqual([runId]);
    });
    it('the new file of one Fix is never taken for a file of another one', async () => {
      const runId = await exchanged();
      await ended(runId);
      s.releases = [release(7, { title: 'Some.Show.S01E02.1080p.WEB-DL-NEW7' })];
      s.episodes.push({ ...s.ep(106), id: 107, episodeNumber: 7 }); // A spare one for it.
      const other = await press({ episodeId: 102 });
      await until(other, 'downloading');
      s.finish();
      s.jobs.push({ ...s.jobs[0]!, queueId: 5, downloadId: nzo('retry') });
      await stop(other);
      await toEnd(other);
      s.jobs = [];
      for (const x of ['NEW1', 'OLD']) await expect(unmark(other, { fileId: of(x).id })).rejects.toThrow(`Name that run instead.`);
      expect((await unmark(other)).done).toBe(true);
      expect(await open_()).toEqual([runId]);
      expect([s.qualityOf(E), s.qualityOf(P)]).toEqual([MARK, MARK]);
    });
  });

  describe('the mark of the new file after the delete', () => {
    const gone = async () => {
      const runId = await press();
      await before(runId, 'cleaning');
      await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
      expect([s.onDisk('OLD'), s.qualityOf(E)]).toEqual([[], MARK]);
      return runId;
    };
    const done = async (runId: string) => {
      const { run } = await toEnd(runId);
      expect(run).toMatchObject({ state: 'completed', keepMark: { kept: false, fresh: { kept: false } } });
      expect(s.qualityOf(E)).toBe(OWN);
    };
    it.each([
      ['a round of Sonarr that may have seen a download', { name: 'RefreshMonitoredDownloads', body: {} }, 'a round of Sonarr'],
      ['a scan', { name: 'RescanSeries', body: { seriesId: 77 } }, "a scan, refresh or import of the show's files"],
    ])('it is not taken off during %s', async (_, command, why) => {
      const runId = await gone();
      const n = s.qualityWrites.length;
      s.frozen = true;
      s.commands.push({ id: 1, status: 'started', ...command });
      expect((await advanceEpisodeFixRuns(deps({ passMs: 10_000 }))).passes[0]!.waiting).toContain(why);
      expect([s.qualityWrites.length, sent('RenameFiles').length]).toEqual([n, 0]);
      s.frozen = false;
      s.commands = [];
      await done(runId);
    });
    it.each([false, true])('a scan from before that write puts it back: it is taken off again, and the file is not renamed before that (the worker dies right after the write: %s)', async (dies) => {
      const runId = await gone();
      let end: (() => void) | null = null;
      during('PUT /api/v3/episodefile/bulk', () => (end = s.slowScan()));
      if (dies) {
        const dead = s.kill('PUT /episodefile/bulk', true);
        await Promise.race([pass(), dead]);
        await lapse();
      }
      for (let i = 0; i < 2; i += 1) expect((await pass({ passMs: 10_000 }))?.waiting).toBe("a scan, refresh or import of the show's files");
      expect([s.qualityWrites.length, sent('RenameFiles').length]).toEqual([2, 0]);
      end!();
      expect(s.qualityOf(E)).toBe(MARK);
      await done(runId);
      expect(s.qualityWrites).toHaveLength(3);
    });
    it.each(['it cannot be written', 'a scan never ends'])('%s in 24 hours: the run ends, staff read how to take it off, and the file is not renamed with the false quality', async (how) => {
      const runId = await gone();
      s.refuse.add('quality');
      await pass();
      if (how.startsWith('a scan')) {
        const dead = s.kill('PUT /episodefile/bulk', true);
        await Promise.race([pass(), dead]);
        await lapse();
        s.frozen = true;
        s.commands.push({ id: 1, status: 'started', name: 'RescanSeries', body: { seriesId: 77 } });
      }
      clock += 24 * 60 * MIN;
      const { run } = await toEnd(runId, 5);
      expect(run).toMatchObject({ state: 'completed', keepMark: { kept: false, fresh: { kept: true } } });
      expect(run.outcomeReason).toContain('The new copy has the mark in Sonarr.');
      expect(run.report).toContain(`fix-unmark --run ${runId} --file ${s.ep(E).episodeFileId} --apply. After that, rename the new copy in Sonarr.`);
      expect(sent('RenameFiles')).toEqual([]);
      s.refuse.clear();
      s.frozen = false;
      s.commands = [];
      expect((await unmark(runId)).done).toBe(true);
      expect(s.qualityOf(E)).toBe(OWN);
    });
  });

  describe('the first line of the report when a file is lost', () => {
    const first = (report: string | null) => report!.split('\n')[0]!;
    /** A copy got the old file's name, in the one way that is left. */
    const overwritten = async () => {
      const runId = await press();
      await before(runId, 'cleaning');
      promise = false;
      s.disk.set(OLD_PATH, content('COPY', 1_900_000, '25:00'));
      s.rescan();
      return runId;
    };
    it('the old file is not there any more, and another one has its name', async () => {
      const { run } = await toEnd(await overwritten());
      expect(run.state).toBe('needs_staff');
      expect(first(run.report)).toBe(`The old file is not there any more: ${OLD_PATH} (1300000 bytes). Another file has taken its place. This run did not delete it. The way back is the safe copy, if one was made.`);
    });
    it('it is gone and nothing has its name', async () => {
      const runId = await press();
      await before(runId, 'cleaning');
      promise = false;
      s.disk.delete(OLD_PATH);
      s.rescan();
      const { run } = await toEnd(runId);
      expect(first(run.report)).toBe(`The old file is not there any more: ${OLD_PATH} (1300000 bytes). There is no file in its place. This run did not delete it. The way back is the safe copy, if one was made.`);
    });
    it('a file of its size is somewhere else: that may be it', async () => {
      const runId = await press();
      await before(runId, 'cleaning');
      promise = false;
      s.disk.set('/tv/Some Show/Extras/a.mkv', s.disk.get(OLD_PATH)!);
      s.disk.delete(OLD_PATH);
      s.rescan();
      expect(first((await toEnd(runId)).run.report)).toBe(`The old file is not at its place any more: ${OLD_PATH} (1300000 bytes). A file of exactly that size is at /tv/Some Show/Extras/a.mkv, and that may be it. The way back is the safe copy, if one was made.`);
    });
    it('it has another name in Sonarr', async () => {
      const runId = await press();
      await before(runId, 'cleaning');
      const r_ = s.records.find((x) => x.what.what === 'OLD')!;
      s.disk.set('/tv/Some Show/Season 01/Some Show - S01E05 - x.mkv', r_.what);
      s.disk.delete(OLD_PATH);
      r_.path = '/tv/Some Show/Season 01/Some Show - S01E05 - x.mkv';
      expect(first((await toEnd(runId)).run.report)).toBe(`The old file has another name now: ${r_.path} (1300000 bytes). It was ${OLD_PATH}.`);
    });
    it('the folder cannot be read: then nobody knows', async () => {
      const runId = await overwritten();
      const real = s.fetch;
      s.fetch = (async (input: unknown, init: RequestInit = {}) => (String(input).includes('/filesystem') && (await read(runId)).run.ending ? new Response('{}', { status: 500 }) : real(input as never, init))) as typeof fetch;
      const { run } = await toEnd(runId, 20);
      s.fetch = real;
      expect(first(run.report)).toBe(`It is not known whether the old file is still there: ${OLD_PATH} (1300000 bytes). The show's folder could not be read. The way back is the safe copy, if one was made.`);
    });
    it.each([
      ['answers that it is empty', { status: 200, body: { parent: '/', directories: [], files: [] } }, 'Its folder answers that it is empty, and that can also be a folder that is away.'],
      ['cannot be read', { status: 500, body: {} }, "The show's folder could not be read."],
    ] as const)('only the season folder %s, and both files are there: it does not say that they are gone', async (_, { status, body }, why) => {
      const runId = await press();
      await before(runId, 'cleaning');
      s.refuse.add('delete');
      s.disk.set('/tv/Some Show/tvshow.nfo', content('NFO', 5, '0:01'));
      const real = s.fetch;
      s.fetch = (async (input: unknown, init: RequestInit = {}) =>
        decodeURIComponent(String(input)).includes('/filesystem') && /Season/.test(decodeURIComponent(String(input))) ? new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }) : real(input as never, init)) as typeof fetch;
      const { run } = await toEnd(runId);
      s.fetch = real;
      expect(run.state).toBe('needs_staff');
      expect(s.onDisk('OLD')).toHaveLength(1);
      expect(run.report!.split('\n').slice(0, 2)).toEqual([
        `It is not known whether the old file is still there: ${OLD_PATH} (1300000 bytes). ${why} The way back is the safe copy, if one was made.`,
        `It is not known whether the new copy is still there: ${P_PATH} (2000001 bytes). ${why}`,
      ]);
    });
    it('the new copy is gone at the end', async () => {
      const runId = await press();
      await before(runId, 'cleaning');
      promise = false;
      s.disk.delete(P_PATH);
      s.rescan();
      const { run } = await toEnd(runId);
      expect(run.state).toBe('needs_staff');
      expect(first(run.report)).toBe(`The new copy is not there any more: ${P_PATH} (2000001 bytes). There is no file in its place. This run did not delete it.`);
    });
    it('the new copy is gone after the old file was deleted', async () => {
      const runId = await press();
      await before(runId, 'cleaning');
      await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
      expect(s.onDisk('OLD')).toEqual([]);
      promise = false;
      s.disk.delete(s.records.find((x) => x.what.what === 'NEW1')!.path);
      s.rescan();
      const { run } = await toEnd(runId);
      expect(run).toMatchObject({ state: 'needs_staff', outcomeReason: expect.stringContaining('now the episode does not hold the new one') as string });
      expect(first(run.report)).toMatch(/^The new copy is not there any more/);
      expect(run.report).not.toContain('The old file is not there any more');
    });
    it('both are there: the report begins as always', async () => {
      const runId = await press();
      s.refuse.add('delete');
      expect(first((await toEnd(runId)).run.report)).toBe('The Fix stopped half way and needs a person.');
    });
  });

  describe('the episode has a file with the mark at every moment of the exchange', () => {
    /** E has one of the two files, whole and with the mark, and the old one is on the disk. */
    const guarded = () => {
      const on = s.holds(E);
      expect(['OLD', 'NEW1']).toContain(on);
      expect([s.qualityOf(E), s.onDisk('OLD')]).toEqual([MARK, [OLD_PATH]]);
      expect(s.disk.get(s.records.find((r) => r.id === s.ep(E).episodeFileId)!.path)!.what).toBe(on);
    };
    /** Nobody looks: Sonarr's own rounds, and what it does between them. */
    const alone = (minutes: number, check = guarded) => {
      for (let i = 0; i < minutes; i += 1) {
        clock += MIN;
        s.work();
        s.round();
        if (i % 20 === 5) s.rescan();
        if (i % 60 === 30) s.housekeeping();
        check();
      }
    };
    /** A finished copy of the release that nobody of ours sent for. Its name on the disk is the old file's, unless the quality is in the names. */
    const copy = (what = 'NEW1') => s.jobs.push({ queueId: 77, downloadId: nzo('retry9'), title: s.releases[0]!.title, file: { path: '/dl/x/x.mkv', content: { ...s.releases[0]!.content, what } }, sizeLeft: 0, state: 'done' });
    const passes = async (runId: string, max = 40) => {
      await lapse();
      for (let i = 0; i < max && !(await read(runId)).run.finishedAt; i += 1) await pass({ maxSteps: 1 });
      return (await read(runId)).run;
    };
    const commands = async (runId: string) => (await read(runId)).attempts[0]!.calls.map((c) => c.kind).filter((k) => /exchange|park|undo|delete_old/.test(k));
    type Write = NonNullable<StubSonarr['stopAt']>['write'];
    /** One command stops right before one of its writes: Sonarr dies there, or only that write fails. */
    const stopped = async (command: 'exchange' | 'park', write: Write, dies: boolean) => {
      const runId = await press();
      await before(runId, 'exchanging');
      if (command === 'park') await pass({ maxSteps: 1 });
      s.stopAt = { write, dies };
      await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
      expect(s.stopAt).toBeNull();
      s.restart();
      return runId;
    };
    /** The worker dies as soon as its next command has reached Sonarr, which carries it out. */
    const dies = async () => {
      const dead = s.kill('POST /command ManualImport', true);
      await Promise.race([advanceEpisodeFixRuns(deps({ maxSteps: 1 })), dead]);
      s.work();
      await lapse();
    };
    /** E is empty for Sonarr, and neither file has a record: its housekeeping ran beside each of the two sends, right after the new file's record was written. No worker was left to see that. */
    const emptied = async (sends = 2) => {
      const runId = await press();
      await before(runId, 'exchanging');
      s.beforeWrite = (write) => void (write === 'link' && s.housekeeping());
      for (let i = 0; i < sends; i += 1) await dies();
      s.beforeWrite = null;
      expect([s.holds(E), s.holds(P), s.records.filter((r) => r.path === OLD_PATH).length]).toEqual(['DANGLING', null, 2 - sends]);
      return runId;
    };

    it('is sent as two commands: the new file to the episode first, then the old one to the spare episode', async () => {
      const runId = await press();
      await before(runId, 'exchanging');
      const seen: unknown[] = [];
      s.beforeWrite = (write) => {
        guarded();
        seen.push([write, s.holds(E), s.holds(P)]);
      };
      await pass();
      s.beforeWrite = null;
      expect((await read(runId)).run.state).toBe('completed');
      expect(swapped()).toEqual([[[P_PATH, [E]]], [[OLD_PATH, [P]]]]);
      expect(seen).toEqual([
        ['delete', 'OLD', 'NEW1'],
        ['clear', 'OLD', 'DANGLING'],
        ['insert', 'OLD', null],
        ['link', 'OLD', null],
        ['delete', 'NEW1', null],
        ['clear', 'NEW1', null],
        ['insert', 'NEW1', null],
        ['link', 'NEW1', null],
      ]);
    });

    const WRITES = (['exchange', 'park'] as const).flatMap((command) => (['delete', 'clear', 'insert', 'link'] as const).flatMap((write) => [true, false].map((dies) => [command, write, dies ? 'Sonarr dies there' : 'only that write fails'] as const)));
    /** The one write whose failure changes nothing: the episode that had the file keeps the id of a record that is gone. */
    const worked = (write: Write, how: string) => write === 'clear' && !how.startsWith('Sonarr');
    it.each(WRITES)('%s stops before its %s (%s): nobody looks for 23 hours, with a finished copy there', async (command, write, how) => {
      const runId = await stopped(command, write, how.startsWith('Sonarr'));
      copy();
      alone(23 * 60);
      const run = await passes(runId);
      if (command === 'exchange' && !worked(write, how)) {
        expect(run).toMatchObject({ state: 'not_fixed', keepMark: { kept: true, fresh: { kept: false } }, outcomeReason: expect.stringContaining(nzo('retry9')) as string });
        nobody(5);
        untouched();
        s.jobs = [];
        expect((await unmark(runId)).done).toBe(true);
        expect(s.qualityOf(E)).toBe(OWN);
        return;
      }
      // The new file is in place: the old one gets its own, and is deleted when that copy is gone.
      expect(run.finishedAt).toBeNull();
      expect([s.holds(E), s.holds(P)]).toEqual(['NEW1', 'OLD']);
      guarded();
      s.jobs = [];
      expect((await toEnd(runId)).run.state).toBe('completed');
    });
    it.each(WRITES)('%s stops before its %s (%s): the next pass goes on from there', async (command, write, how) => {
      const runId = await stopped(command, write, how.startsWith('Sonarr'));
      guarded();
      expect(await passes(runId)).toMatchObject({ state: 'completed' });
      expect([s.holds(E), s.qualityOf(E), s.onDisk('OLD'), s.onDisk('NEW1').length]).toEqual(['NEW1', OWN, [], 1]);
      expect(await commands(runId)).toEqual(worked(write, how) ? ['exchange', 'park', 'delete_old'] : command === 'exchange' ? ['exchange', 'exchange', 'park', 'delete_old'] : ['exchange', 'park', 'park', 'delete_old']);
    });
    it.each([['the same name', false], ['another name', true]])('between the two commands, with a finished copy that gets %s on the disk: Sonarr takes neither file for it', async (_, other) => {
      if (other) s.qualityInName = true;
      const runId = await stopped('park', 'delete', true);
      copy('COPY');
      alone(23 * 60);
      expect(s.onDisk('COPY')).toEqual([]);
      expect(s.jobs).toHaveLength(1);
      expect((await read(runId)).run.finishedAt).toBeNull();
    });
    it('the record of the old file is gone before the second command: its entry was saved before the first one', async () => {
      const runId = await stopped('park', 'delete', true);
      s.housekeeping();
      s.rescan();
      expect(s.records.filter((r) => r.path === OLD_PATH)).toEqual([]);
      expect(await passes(runId)).toMatchObject({ state: 'completed' });
      expect(swapped().at(-1)).toEqual([[OLD_PATH, [P]]]);
      expect(s.onDisk('OLD')).toEqual([]);
    });
    it('Sonarr works for nobody else while a command is being judged: both sides are read when that is over', async () => {
      const runId = await press();
      await before(runId, 'exchanging');
      await dies();
      s.frozen = true;
      s.commands.push({ id: 1, status: 'started', name: 'Housekeeping', body: {} });
      await pass({ passMs: 10_000 });
      const last = (await read(runId)).attempts[0]!.calls.at(-1)!;
      expect([last.kind, last.result]).toEqual(['exchange', undefined]);
      s.frozen = false;
      s.commands = [];
      expect((await toEnd(runId)).run.state).toBe('completed');
    });

    it.each([['Housekeeping', 60_000], ['RefreshSeries', 90_000], ['RescanSeries', -5 * MIN]])('no command is sent while Sonarr is about to start %s by itself', async (taskName, inMs) => {
      const runId = await press();
      await before(runId, 'exchanging');
      s.tasks = [{ taskName, nextExecution: new Date(clock + inMs).toISOString() }];
      expect((await advanceEpisodeFixRuns(deps({ passMs: 10_000 }))).passes[0]!.waiting).toContain("one of Sonarr's own tasks that is about to start");
      expect(swaps()).toEqual([]);
      s.tasks = [{ taskName, nextExecution: new Date(clock + 60 * MIN).toISOString() }, { taskName: 'RssSync', nextExecution: new Date(clock).toISOString() }];
      expect((await toEnd(runId)).run.state).toBe('completed');
    });
    it('nor while that schedule cannot be read', async () => {
      const runId = await press();
      await before(runId, 'exchanging');
      s.refuse.add('tasks');
      for (let i = 0; i < 3; i += 1) await advanceEpisodeFixRuns(deps({ passMs: 10_000 }));
      expect(swaps()).toEqual([]);
      s.refuse.delete('tasks');
      expect((await toEnd(runId)).run.state).toBe('completed');
    });
    it.each(['a task is due by now', 'a scan has begun', 'a finished copy has come'])('it is the last read before the first command that counts: %s', async (what) => {
      const runId = await press();
      await before(runId, 'exchanging');
      const back = afterRead('/command', 3, () => {
        if (what.startsWith('a task')) s.tasks = [{ taskName: 'Housekeeping', nextExecution: new Date(clock).toISOString() }];
        else if (what.startsWith('a scan')) s.commands.push({ id: 1, status: 'started', name: 'RescanSeries', body: { seriesId: 77 } });
        else s.jobs.push({ queueId: 77, downloadId: nzo('retry9'), title: release(1).title, file: { path: '/dl/x/x.mkv', content: content('COPY', 1_900_000, '25:00') }, sizeLeft: 0, state: 'done', unlisted: true });
      });
      await advanceEpisodeFixRuns(deps({ passMs: 10_000, maxSteps: 1 }));
      back();
      expect(swaps()).toEqual([]);
      s.tasks = [];
      s.commands = [];
      expect(await passes(runId)).toMatchObject({ state: what.startsWith('a finished') ? 'not_fixed' : 'completed' });
    });
    it.each(['empty', 'without Housekeeping', 'without RefreshSeries'] as const)('Sonarr has just started and its schedule is still %s: nothing is sent', async (schedule) => {
      const runId = await press();
      await before(runId, 'exchanging');
      s.schedule = schedule;
      for (let i = 0; i < 3; i += 1) expect((await pass())?.waiting).toContain('Sonarr to have its schedule');
      expect([swaps(), s.holds(E), s.qualityOf(E)]).toEqual([[], 'OLD', MARK]);
      s.schedule = 'whole';
      expect((await toEnd(runId)).run.state).toBe('completed');
    });
    it('a scan that Sonarr has put back into its queue by the time it has its schedule is seen: the commands are read after that', async () => {
      const runId = await press();
      await before(runId, 'exchanging');
      const back = afterRead('/system/task', 1, () => s.commands.push({ id: 1, status: 'queued', name: 'RescanSeries', body: { seriesId: 77 } }));
      await advanceEpisodeFixRuns(deps({ passMs: 10_000, maxSteps: 1 }));
      back();
      expect(swaps()).toEqual([]);
      s.commands = [];
      expect((await toEnd(runId)).run.state).toBe('completed');
    });
    it('the way back does not wait for such a task: the episode has no file', async () => {
      await emptied();
      s.tasks = [{ taskName: 'Housekeeping', nextExecution: new Date(clock + 60_000).toISOString() }];
      await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
      expect([s.holds(E), s.qualityOf(E)]).toEqual(['OLD', MARK]);
    });
    it.each(['Housekeeping', 'RefreshSeries', 'RescanSeries'])('%s is long past its time: Sonarr starts it 30 seconds after its own start, so nothing is sent before it has run', async (taskName) => {
      const runId = await press();
      await before(runId, 'exchanging');
      s.tasks = [{ taskName, nextExecution: new Date(clock - 6 * 60 * MIN).toISOString() }];
      for (let i = 0; i < 3; i += 1) expect((await pass())?.waiting).toContain("one of Sonarr's own tasks that is about to start");
      expect(swaps()).toEqual([]);
      // One that is switched off never starts.
      s.tasks = [{ taskName, nextExecution: new Date(clock - 6 * 60 * MIN).toISOString(), interval: 0 }];
      expect((await toEnd(runId)).run.state).toBe('completed');
    });
    it.each([
      ['Sonarr is ten minutes ahead of us', 10 * MIN, 11 * MIN, true],
      ['Sonarr is ten minutes behind us', -10 * MIN, MIN, false],
      ['it does not say what time it is', null, MIN, true],
      ['it does not say, and there is time', null, 3 * MIN, false],
    ] as const)('its own clock counts: %s', async (_, ahead, inMs, waits) => {
      const runId = await press();
      await before(runId, 'exchanging');
      s.ahead = ahead;
      s.tasks = [{ taskName: 'Housekeeping', nextExecution: new Date(clock + inMs).toISOString() }];
      await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
      expect(swaps()).toHaveLength(waits ? 0 : 1);
      s.tasks = [];
      expect((await toEnd(runId)).run.state).toBe('completed');
    });

    describe('while the episode has no file', () => {
      const other = (o: object = {}) => ({ queueId: 88, downloadId: nzo('other9'), title: 'Some.Show.S01E02.1080p.WEB-DL-ELSE', file: { path: '/dl/y/y.mkv', content: content('TWO2', 1_250_000, '22:10', { reads: 'HDTV-720p' }) }, sizeLeft: 0, state: 'done' as const, ...o });
      it.each(['cannot be read', 'is still empty', 'has a task that is due', 'does not matter: another download of the show is there'])('the schedule %s: a file goes there at once, on the first look', async (how) => {
        await emptied(1);
        if (how.startsWith('cannot')) s.refuse.add('tasks');
        else if (how.startsWith('is still')) s.schedule = 'empty';
        else if (how.startsWith('has')) s.tasks = [{ taskName: 'Housekeeping', nextExecution: new Date(clock).toISOString() }];
        else s.jobs.push(other());
        await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
        expect([s.holds(E), s.qualityOf(E), s.onDisk('OLD')]).toEqual(['NEW1', MARK, [OLD_PATH]]);
      });
      it.each(['cannot be read', 'has a task that is due'])('the same for the way back, when the schedule %s', async (how) => {
        await emptied();
        if (how.startsWith('cannot')) s.refuse.add('tasks');
        else s.tasks = [{ taskName: 'RescanSeries', nextExecution: new Date(clock - 60 * MIN).toISOString() }];
        await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
        expect([s.holds(E), s.qualityOf(E)]).toEqual(['OLD', MARK]);
      });
      /** Another command empties the episode inside ours, and the worker lives. */
      const beside = async (then: () => void = () => {}) => {
        const runId = await press();
        await before(runId, 'exchanging');
        s.beforeWrite = (write) => {
          if (write !== 'link') return;
          s.beforeWrite = null;
          s.housekeeping();
          then();
        };
        return runId;
      };
      it('a supervised pass of one step does not end before the episode has a file again', async () => {
        const runId = await beside();
        await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
        expect([s.holds(E), s.qualityOf(E), s.holds(P)]).toEqual(['NEW1', MARK, null]);
        expect(await commands(runId)).toEqual(['exchange', 'exchange']);
      });
      it('and between the two commands it stops, once the first one was read back', async () => {
        const runId = await press();
        await before(runId, 'exchanging');
        await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
        expect((await read(runId)).attempts[0]!.calls.at(-1)).toMatchObject({ kind: 'exchange', result: { e: 'new', p: 'none' } });
        expect(await commands(runId)).toEqual(['exchange']);
      });
      it('nor does the time limit of the pass end it', async () => {
        const runId = await beside(() => (clock += 20 * MIN));
        const back = afterRead('/command', 1, () => (clock += 15 * MIN));
        const { passes } = await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
        back();
        expect(passes[0]!.waiting).toBe('stopped as asked, after its last step');
        expect([s.holds(E), s.qualityOf(E), (await commands(runId)).length]).toEqual(['NEW1', MARK, 2]);
      });
      it('nor a scan of the show that takes longer than the pass has', async () => {
        const runId = await beside(() => (end = s.slowScan()));
        let end: (() => void) | null = null;
        const from = clock;
        const back = afterRead('/system/task', 1, () => (clock += 20 * MIN));
        await advanceEpisodeFixRuns(deps({ maxSteps: 1, sleep: async (ms) => void ((clock += ms), s.work(), clock - from > 40 * MIN && end?.()) }));
        back();
        expect(clock - from).toBeGreaterThan(40 * MIN);
        expect([s.holds(E), s.qualityOf(E), (await commands(runId)).length]).toEqual(['NEW1', MARK, 2]);
      });
      it('nor a Sonarr that is away for a while', async () => {
        const runId = await beside(() => (s.refuse.add('tasks'), (away = true)));
        let away = false;
        let naps = 0;
        await advanceEpisodeFixRuns(
          deps({
            maxSteps: 1,
            sleep: async (ms) => {
              clock += ms;
              s.work();
              if (away && (naps += 1) === 1) s.down = true;
              if (naps === 100) s.restart();
            },
          }),
        );
        expect(naps).toBeGreaterThanOrEqual(100);
        expect([s.holds(E), s.qualityOf(E), (await commands(runId)).length]).toEqual(['NEW1', MARK, 2]);
      });
      it('one that stays away ends it after the time of one more pass: the job of the worker has to end', async () => {
        const runId = await beside();
        const from = clock;
        await advanceEpisodeFixRuns(
          deps({
            sleep: async (ms) => {
              clock += ms;
              s.work();
              if (swaps().length > 0) s.down = true;
            },
          }),
        );
        expect(clock - from).toBeGreaterThan(29 * MIN);
        expect(clock - from).toBeLessThan(35 * MIN);
        s.restart();
        expect(await passes(runId)).toMatchObject({ state: 'completed' });
      });
      it('for more than 24 hours, because nobody looked: the way back is sent before the run ends', async () => {
        const runId = await emptied(1);
        clock += 25 * 60 * MIN;
        const run = await passes(runId);
        expect(await commands(runId)).toEqual(['exchange', 'undo']);
        expect(run).toMatchObject({ state: 'not_fixed', keepMark: { kept: false } });
        expect(run.outcomeReason).toContain('The two files were not exchanged in 24 hours. The old file is on the episode.');
        untouched();
      });
      it('and it stays so, because the way back does not work: the report does not say that a mark protects anything', async () => {
        const runId = await emptied(1);
        clock += 25 * 60 * MIN;
        s.refuse.add(`link:${E}`);
        const run = await passes(runId);
        expect(await commands(runId)).toEqual(['exchange', 'undo', 'undo']);
        expect(run).toMatchObject({ state: 'needs_staff', keepMark: { kept: true } });
        expect(run.outcomeReason).toContain('The exchange was still half done after 24 hours. The episode has no file');
        expect(run.outcomeReason).toContain('The old file has the mark in Sonarr, but it is on no episode, and nothing protects it.');
        expect(run.outcomeReason).not.toContain('so that nothing is imported over it');
        expect(run.report).toContain(OLD_PATH);
      });
    });

    describe('another download of the show, for whatever episode', () => {
      const other = (o: object = {}) => ({ queueId: 88, downloadId: nzo('other9'), title: 'Some.Show.S01E02.1080p.WEB-DL-ELSE', file: { path: '/dl/y/y.mkv', content: content('TWO2', 1_250_000, '22:10', { reads: 'HDTV-720p' }) }, sizeLeft: 0, state: 'done' as const, unlisted: false, ...o });
      it.each([
        ['is downloading', 'downloading', true],
        ['is paused', 'paused', true],
        ['waits for its import', 'done', true],
        ['has failed', 'failed', false],
      ] as const)('%s: the first command waits for it only while it can still be imported', async (_, state, waits) => {
        const runId = await press();
        await before(runId, 'exchanging');
        s.jobs.push(other({ state, sizeLeft: state === 'done' ? 0 : 500 }));
        const { passes: [one] } = await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
        expect(swaps()).toHaveLength(waits ? 0 : 1);
        if (waits) expect(one!.waiting).toBe(`a download of this show to leave Sonarr's queue, because its import can start a scan: "Some.Show.S01E02.1080p.WEB-DL-ELSE" (${nzo('other9')})`);
        s.jobs = s.jobs.filter((j) => j.queueId !== 88);
        expect((await toEnd(runId)).run.state).toBe('completed');
      });
      it('Sonarr has imported it before, and the client keeps the job: it holds nothing up', async () => {
        const runId = await press();
        await before(runId, 'exchanging');
        s.jobs.push(other());
        s.event('downloadFolderImported', other().title, nzo('other9'), 102);
        await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
        expect(swaps()).toHaveLength(1);
      });
      it('of a pack only one episode was imported: the other one can still be', async () => {
        const runId = await press();
        await before(runId, 'exchanging');
        s.jobs.push(other());
        s.alsoQueued.push({ downloadId: nzo('other9'), episodeId: 101, seasonNumber: 1 });
        s.event('downloadFolderImported', other().title, nzo('other9'), 102);
        await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
        expect(swaps()).toEqual([]);
      });
      it.each([['a minute ago', MIN, 0], ['twenty minutes ago', 20 * MIN, 1]] as const)('only the history knows it: Sonarr took it %s', async (_, ago, sends) => {
        const runId = await press();
        await before(runId, 'exchanging');
        s.event('grabbed', other().title, nzo('other9'), 102, {}, clock - ago);
        await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
        expect(swaps()).toHaveLength(sends);
      });
      it('it comes between the two commands: the old file still gets its place', async () => {
        const runId = await stopped('park', 'delete', false);
        s.jobs.push(other({ state: 'downloading', sizeLeft: 500 }));
        s.round(); // Sonarr lists it.
        await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
        expect([s.holds(E), s.holds(P)]).toEqual(['NEW1', 'OLD']);
        expect(await commands(runId)).toEqual(['exchange', 'park', 'park']);
      });
      it('it never goes: the run ends after its 24 hours, names it, and the old file is in place', async () => {
        const runId = await press();
        await before(runId, 'exchanging');
        s.jobs.push(other({ state: 'paused', sizeLeft: 500 }));
        expect((await pass())?.waiting).toContain(nzo('other9'));
        clock += 24 * 60 * MIN;
        const run = await passes(runId);
        expect(run).toMatchObject({ state: 'not_fixed', keepMark: { kept: false } });
        expect(run.outcomeReason).toContain(`It did not finish in its 24 hours. It waited for a download of this show to leave Sonarr's queue, because its import can start a scan: "Some.Show.S01E02.1080p.WEB-DL-ELSE" (${nzo('other9')}).`);
        expect(swaps()).toEqual([]);
        untouched();
      });
      it.each([
        ['stuck for more than a day', 'done', 25, true],
        ['stopped for more than a day', 'paused', 25, true],
        ['stuck for less than that', 'done', 23, false],
        ['on its way for more than a day', 'downloading', 25, false],
      ] as const)('%s when Fix is pressed: nothing is downloaded only when it cannot be expected to go', async (_, state, hours, ends) => {
        s.jobs.push(other({ state, sizeLeft: state === 'done' ? 0 : 500, added: new Date(clock - hours * 60 * MIN).toISOString() }));
        const runId = await press();
        for (let i = 0; i < 6 && !(await read(runId)).run.finishedAt; i += 1) await pass({ maxSteps: 1 });
        expect(sent('POST /release').length > 0).toBe(!ends);
        if (!ends) return;
        const { run } = await read(runId);
        expect(run).toMatchObject({ state: 'not_fixed', keepMark: null });
        expect(run.outcomeReason).toContain(`a download of this show has been stuck in Sonarr for more than a day, and the exchange cannot be made while it is there: "Some.Show.S01E02.1080p.WEB-DL-ELSE" (${nzo('other9')}). Import or remove it in Sonarr, then press Fix again.`);
        expect(s.sent).toEqual([]);
      });
    });

    // THE REST (decision 6): a scan, a refresh or the housekeeping in the few milliseconds of a command.
    it.each(['the housekeeping', 'a scan that has read the episodes before'])('%s inside the first command empties the episode: the same pass puts that right', async (who) => {
      const runId = await press();
      await before(runId, 'exchanging');
      if (who === 'the housekeeping') {
        s.beforeWrite = (write) => {
          if (write !== 'link') return;
          s.housekeeping();
          s.beforeWrite = null;
        };
      } else {
        s.between = () => {
          s.records = s.records.filter((r) => r.path !== P_PATH);
          s.ep(E).episodeFileId = 0;
        };
      }
      await pass();
      expect((await read(runId)).run.state).toBe('completed');
      expect(await commands(runId)).toEqual(['exchange', 'exchange', 'park', 'delete_old']);
    });
    it('the same, but the worker is dead, a finished copy has the same name, and nobody looks: THE ONE WAY THAT IS LEFT to lose the old file', async () => {
      promise = false;
      await emptied(1);
      copy('COPY');
      alone(60, () => {});
      expect([s.onDisk('OLD'), s.holds(E)]).toEqual([[], 'COPY']);
    });
    it('the episode is still empty after both sends: the old file goes back with its mark before anything looks at the folder', async () => {
      const runId = await emptied();
      const scans = sent('RescanSeries').length;
      await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
      expect([s.holds(E), s.qualityOf(E), sent('RescanSeries').length]).toEqual(['OLD', MARK, scans]);
      s.releases = s.releases.slice(0, 1);
      expect(await passes(runId)).toMatchObject({ state: 'not_fixed' });
      expect((await commands(runId)).slice(0, 3)).toEqual(['exchange', 'exchange', 'undo']);
      untouched();
    });
    it.each((['insert', 'link'] as const).flatMap((write) => [[write, true], [write, false]] as const))('the way back stops before its %s (Sonarr dies: %s): it is sent once more', async (write, dies) => {
      const runId = await emptied();
      s.stopAt = { write, dies };
      await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
      expect(s.holds(E)).toBe(dies ? 'DANGLING' : 'OLD');
      s.restart();
      if (dies) await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
      expect([s.holds(E), s.qualityOf(E), s.onDisk('OLD')]).toEqual(['OLD', MARK, [OLD_PATH]]);
      expect((await commands(runId)).slice(0, 4)).toEqual(['exchange', 'exchange', 'undo', 'undo']);
    });
    it('the new file is gone from the disk before the second command: the old file goes back with its mark', async () => {
      const runId = await stopped('park', 'delete', true);
      s.disk.delete(P_PATH);
      s.housekeeping();
      s.records = s.records.filter((r) => r.path !== P_PATH);
      s.ep(E).episodeFileId = 0;
      s.releases = s.releases.slice(0, 1);
      expect(await passes(runId)).toMatchObject({ state: 'not_fixed' });
      untouched();
    });
    it('the new file is gone after both commands: the old one is the only file with a place, so it is not touched', async () => {
      const runId = await press();
      await before(runId, 'cleaning');
      promise = false;
      s.disk.delete(P_PATH);
      const run = await passes(runId);
      expect(run).toMatchObject({ state: 'needs_staff', keepMark: { kept: true }, outcomeReason: expect.stringContaining('The episode has no file, and the old file is on the spare episode. Nothing was deleted.') as string });
      expect(run.report).toContain(`Marked in Sonarr as Bluray-2160p Remux, version 99, real 99: ${OLD_PATH}`);
      expect([s.holds(P), s.qualityOf(P), s.onDisk('OLD')]).toEqual(['OLD', MARK, [OLD_PATH]]);
      expect(sent('DELETE /episodefile')).toEqual([]);
    });

    it.each([['a copy of a release this run sent for', 0], ['a copy that an earlier Fix of the file left', 1]])('is not sent while %s is there: the old file stays on the episode, marked', async (_, earlier) => {
      if (earlier) {
        s.releases = [release(9)];
        await toEnd(await press().then(async (id) => (await until(id, 'downloading'), await stop(id), id)));
        s.releases = [release(1), release(2), release(3)];
      }
      const runId = await press();
      await before(runId, 'exchanging');
      s.jobs.push({ queueId: 77, downloadId: nzo('retry9'), title: release(earlier ? 9 : 1).title, file: { path: '/dl/x/x.mkv', content: content('COPY', 1_900_000, '25:00') }, sizeLeft: 0, state: 'done' });
      const run = await passes(runId);
      expect(run).toMatchObject({ state: 'not_fixed', keepMark: { kept: true }, outcomeReason: expect.stringContaining(`The two files were not exchanged: a download of a Fix for this episode is still there (${nzo('retry9')}).`) as string });
      expect(swaps()).toEqual([]);
      alone(60);
      untouched();
    });
    it('nor is the old file deleted while one is there', async () => {
      const runId = await press();
      await before(runId, 'cleaning');
      s.jobs.push({ queueId: 77, downloadId: nzo('retry9'), title: release(1).title, file: { path: '/dl/x/x.mkv', content: content('COPY', 1_900_000, '25:00') }, sizeLeft: 0, state: 'done', unlisted: true });
      expect((await pass())?.waiting).toContain(nzo('retry9'));
      expect(sent('DELETE /episodefile')).toEqual([]);
      guarded();
      s.jobs = [];
      expect((await toEnd(runId)).run.state).toBe('completed');
    });

    it('a job with the name of the release that was there before the grab is somebody\'s own, and may land on the episode: it holds the delete back', async () => {
      const runId = await press();
      await before(runId, 'cleaning');
      // The client of the stub refuses a second job of that name, so it is written into the record of the grab here.
      const [a] = (await read(runId)).attempts;
      await t.db.update(episodeFixAttempts).set({ calls: a!.calls.map((c) => (c.kind === 'grab' ? { ...c, intent: { ...c.intent, queued: [nzo('before')] } } : c)) });
      s.jobs.push({ queueId: 77, downloadId: nzo('before'), title: release(1).title, file: { path: '/dl/x/x.mkv', content: content('COPY', 1_900_000, '25:00') }, sizeLeft: 0, state: 'done', agedOut: true });
      expect((await pass())?.waiting).toContain(nzo('before'));
      expect(sent('DELETE /episodefile')).toEqual([]);
      s.jobs = s.jobs.filter((j) => j.downloadId !== nzo('before'));
      expect((await toEnd(runId)).run.state).toBe('completed');
    });
    it('another download for the episode has come since the first command did nothing: it is not sent again', async () => {
      const runId = await stopped('exchange', 'insert', true);
      expect([s.holds(E), s.holds(P)]).toEqual(['OLD', null]);
      s.jobs.push({ queueId: 88, downloadId: nzo('other9'), title: 'Some.Show.S01E03.1080p.WEB-DL-ELSE', file: { path: '/dl/y/y.mkv', content: content('ELSE', 1_250_000, '22:10') }, sizeLeft: 500, state: 'downloading' });
      const run = await passes(runId);
      expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringContaining(`Another download for this episode appeared: "Some.Show.S01E03.1080p.WEB-DL-ELSE" (${nzo('other9')}). It was left alone. The old file is on the episode.`) as string });
      expect(await commands(runId)).toEqual(['exchange']);
      untouched();
    });
    it('the new file is gone from the disk and the old one has no place: the scan that shows it puts the old one on the episode, and it is marked in the same step', async () => {
      const runId = await press();
      await before(runId, 'exchanging');
      s.refuse.add(`link:${P}`);
      while (swaps().length < 3) await pass({ maxSteps: 1 });
      promise = false;
      s.disk.delete(P_PATH);
      const scans = sent('RescanSeries').length;
      while (sent('RescanSeries').length === scans) await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
      expect([s.holds(E), s.qualityOf(E), s.onDisk('OLD')]).toEqual(['OLD', MARK, [OLD_PATH]]);
      expect(await commands(runId)).toEqual(['exchange', 'park', 'park']);
    });

    describe('the 24 hours of a half done exchange', () => {
      it('nobody looks for two days between the two commands: no command is sent so late, and staff read what is there', async () => {
        const runId = await stopped('park', 'delete', true);
        clock += 49 * 60 * MIN;
        const run = await passes(runId);
        expect(run).toMatchObject({ state: 'needs_staff', keepMark: { fresh: { kept: true } } });
        expect(run.outcomeReason).toContain('The exchange was still half done after 24 hours. The new copy is in place, and the spare episode has no file.');
        expect(await commands(runId)).toEqual(['exchange', 'park']);
        guarded();
      });
      it('the switch is off for longer than that between the two commands: the old file gets its place first', async () => {
        const runId = await stopped('park', 'delete', true);
        await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
        copy();
        alone(25 * 60);
        await setEpisodeFixEngine({ db: t.db, on: true, actorId: null });
        await lapse();
        for (let i = 0; i < 4; i += 1) await pass({ maxSteps: 1 });
        expect([s.holds(E), s.holds(P)]).toEqual(['NEW1', 'OLD']);
        guarded();
        s.jobs = [];
        expect((await toEnd(runId)).run.state).toBe('completed');
      });
      it('the exchange was complete, and nobody looked for longer than that: the run goes on', async () => {
        const runId = await press();
        await before(runId, 'exchanging');
        for (let i = 0; i < 2; i += 1) await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
        clock += 25 * 60 * MIN;
        expect(await passes(runId)).toMatchObject({ state: 'completed' });
      });
      it('the first command never worked: the old file is on the episode', async () => {
        const runId = await stopped('exchange', 'insert', true);
        alone(25 * 60);
        const run = await passes(runId);
        expect(run).toMatchObject({ state: 'not_fixed', keepMark: { kept: false } });
        expect(run.outcomeReason).toContain('The two files were not exchanged in 24 hours. The old file is on the episode.');
        untouched();
      });
      it.each([[1, false], [2, true]])('something never ends that works on the files: day %i', async (days, ends) => {
        const runId = await stopped('park', 'delete', true);
        s.frozen = true;
        s.commands.push({ id: 1, status: 'started', name: 'RescanSeries', body: { seriesId: 77 } });
        clock += (days * 24 + 1) * 60 * MIN;
        await pass({ passMs: 10_000 });
        const { run } = await read(runId);
        expect(run.ending !== null || run.finishedAt !== null).toBe(ends);
        if (!ends) return;
        expect(run.outcomeReason ?? run.ending!.reason).toContain('The exchange was still half done after 24 hours. The new copy is in place, and the spare episode has no file. Nothing was deleted.');
        guarded();
      });
      it('a search of Sonarr never ends before the delete: the report says what is there', async () => {
        const runId = await press();
        await before(runId, 'cleaning');
        s.frozen = true;
        s.commands.push({ id: 1, status: 'started', name: 'MissingEpisodeSearch', body: {} });
        clock += 25 * 60 * MIN;
        const run = await passes(runId);
        expect(run).toMatchObject({ state: 'needs_staff', keepMark: { kept: true, fresh: { kept: true } } });
        expect(run.outcomeReason).toContain('The old file was not deleted in 24 hours. The new copy is in place, and the old file is on the spare episode.');
      });
    });

    describe('staff, after an end in between', () => {
      /** The second command never works. The new file is on E and the old one has no place in Sonarr. */
      const half = async () => {
        const runId = await press();
        await before(runId, 'exchanging');
        s.refuse.add(`link:${P}`);
        const { run } = await toEnd(runId);
        expect(run).toMatchObject({ state: 'needs_staff', keepMark: { kept: false, fresh: { kept: true } } });
        s.refuse.delete(`link:${P}`);
        s.housekeeping();
        return { runId, run };
      };
      const open_ = async () => runsThatKeptTheirMark(await listEpisodeFixRuns({ db: t.db })).map((r) => r.id);
      const FIRST = `The old file has no place in Sonarr: ${OLD_PATH}.`;

      it('are told to give the old file a place first, and cannot take the mark off the new one before that', async () => {
        const { runId, run } = await half();
        expect(run.report).toContain(`FIRST give the old file a place in Sonarr: ${OLD_PATH} has none`);
        expect(run.report).toContain(`Then take the mark off the new copy: repair-guide.ts fix-unmark --run ${runId} --file ${s.ep(E).episodeFileId} --apply.`);
        expect(await open_()).toEqual([runId]);
        for (const apply of [false, true]) await expect(unmark(runId, { apply })).rejects.toThrow(FIRST);
        alone(60);
        // Manage Episodes.
        s.put([P], s.disk.get(OLD_PATH)!, OLD_PATH);
        expect(await unmark(runId)).toMatchObject({ done: true, lines: expect.arrayContaining(['Its name is still that of the spare episode. Rename the file in Sonarr.']) as string[] });
        expect([s.holds(E), s.qualityOf(E)]).toEqual(['NEW1', OWN]);
        expect(await open_()).toEqual([]);
        s.rescan();
        expect(s.holds(E)).toBe('NEW1');
      });
      it('the old file loses its place while the command waits: it is read again right before the write', async () => {
        const { runId } = await half();
        s.put([P], s.disk.get(OLD_PATH)!, OLD_PATH);
        const back = afterRead('/command', 1, () => {
          s.ep(P).episodeFileId = 0;
          s.housekeeping();
        });
        await expect(unmark(runId)).rejects.toThrow(FIRST);
        back();
        expect(s.qualityOf(E)).toBe(MARK);
      });
      it('or delete it from the disk', async () => {
        const { runId } = await half();
        s.disk.delete(OLD_PATH);
        expect((await unmark(runId)).done).toBe(true);
        expect(s.qualityOf(E)).toBe(OWN);
      });
      it('it is refused as well when the folder cannot be read', async () => {
        const { runId } = await half();
        s.folderGone = true;
        await expect(unmark(runId)).rejects.toThrow(FIRST);
      });
      it('with both files marked, one has to be named, and each is closed for itself', async () => {
        const runId = await press();
        s.refuse.add('delete');
        await toEnd(runId);
        s.refuse.delete('delete');
        const [fresh, old] = [E, P].map((id) => s.ep(id).episodeFileId);
        await expect(unmark(runId)).rejects.toThrow('--file');
        expect(await unmark(runId, { fileId: fresh })).toMatchObject({ done: true, lines: expect.arrayContaining([`The other file of this run still has its mark: ${OLD_PATH} (file ${old}).`]) as string[] });
        expect([s.qualityOf(E), s.qualityOf(P)]).toEqual([OWN, MARK]);
        expect((await read(runId)).run.keepMark).toMatchObject({ kept: true, fresh: { kept: false } });
        expect(await open_()).toEqual([runId]);
        expect((await unmark(runId)).done).toBe(true);
        expect(s.qualityOf(P)).toBe(OWN);
        expect(await open_()).toEqual([]);
      });
      it('a later Fix of the new file says that its mark comes off first, and then its name has to be put right', async () => {
        const { runId } = await half();
        s.disk.delete(OLD_PATH);
        promise = false;
        const { run } = await toEnd(await press());
        expect(run).toMatchObject({ state: 'not_fixed', keepMark: null });
        expect(run.outcomeReason).toContain(`Sonarr reads another episode (S01E05) in the name of ${P_PATH}.`);
        expect(run.outcomeReason).toContain(`First take the mark of an earlier Fix off it: repair-guide.ts fix-unmark --run ${runId} --file ${s.ep(E).episodeFileId} --apply. Then rename it in Sonarr, and press Fix again.`);
        expect((await unmark(runId)).done).toBe(true);
        s.rename([s.ep(E).episodeFileId]);
        s.releases = [release(7)];
        expect((await toEnd(await press())).run.state).toBe('completed');
        expect(s.holds(E)).toBe('NEW7');
      });
    });

    describe('a file whose name says another episode', () => {
      const X = '/tv/Some Show/Season 01/Some Show - S01E04 - The Third Story.mkv';
      /** The file of E was put there by hand, and never renamed. */
      const named = (path: string) => {
        const r = s.records.find((x) => x.path === OLD_PATH)!;
        s.disk.set(path, s.disk.get(OLD_PATH)!);
        s.disk.delete(OLD_PATH);
        r.path = path;
      };
      it.each([['which has a file', true], ['which has none', false]])('of an episode %s: nothing is downloaded, and staff read why', async (_, has) => {
        promise = false;
        if (!has) {
          s.disk.delete(s.records.find((r) => r.id === s.ep(104).episodeFileId)!.path);
          s.rescan();
        }
        named(X);
        const { run } = await toEnd(await press());
        expect(run).toMatchObject({ state: 'not_fixed', keepMark: null });
        expect(run.outcomeReason).toContain(`Nothing was downloaded: Sonarr reads another episode (S01E04) in the name of ${X}.`);
        expect(s.sent).toEqual([]);
      });
      it('of no episode: the same', async () => {
        promise = false;
        named('/tv/Some Show/Season 01/the third story.mkv');
        expect((await toEnd(await press())).run.outcomeReason).toContain('Sonarr reads no episode it knows in the name of');
        expect(s.sent).toEqual([]);
      });
      it.each([['of the old file', () => OLD_PATH], ['of the new file', () => P_PATH]])('it is read again right before the exchange: the name %s', async (_, which) => {
        const runId = await press();
        await before(runId, 'exchanging');
        s.reads.set(which(), [104]);
        const run = await passes(runId);
        expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringContaining('The two files were not exchanged: Sonarr reads another episode (S01E04) in the name of') as string });
        expect(swaps()).toEqual([]);
        untouched();
      });
    });

    describe('a file of two episodes', () => {
      it.each([
        ['exchange', 'link', ['OLD', 'OLD'], [null, null], 'completed'],
        ['exchange', 'link2', ['NEW2', 'OLD'], [null, null], 'needs_staff'],
        ['park', 'link', ['NEW2', 'NEW2'], [null, null], 'completed'],
        ['park', 'link2', ['NEW2', 'NEW2'], ['OLD', null], 'needs_staff'],
      ] as const)('%s dies before its %s: every episode of the pair keeps a file with the mark, and a half set pair is not touched again', async (command, write, onE, onP, end) => {
        pair();
        promise = false;
        const runId = await press({ episodeId: 104 });
        await before(runId, 'exchanging');
        if (command === 'park') await pass({ maxSteps: 1 });
        s.stopAt = { write, dies: true };
        await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
        s.restart();
        const both = () => {
          expect([103, 104].map((id) => s.holds(id))).toEqual(onE);
          // A scan can put the new file back on the spare episodes when the first command did nothing.
          if (command === 'park' || write === 'link2') expect([105, 106].map((id) => s.holds(id))).toEqual(onP);
          expect([103, 104].map((id) => s.qualityOf(id))).toEqual([MARK, MARK]);
          expect([s.onDisk('OLD').length, s.onDisk('NEW2').length]).toEqual([1, 1]);
        };
        both();
        s.jobs.push({ queueId: 77, downloadId: nzo('retry9'), title: s.releases[1]!.title, file: { path: '/dl/x/x.mkv', content: { ...s.releases[1]!.content, what: 'COPY' } }, sizeLeft: 0, state: 'done' });
        const n = swaps().length;
        alone(60, both);
        s.jobs = [];
        expect(await passes(runId, 60)).toMatchObject({ state: end });
        if (end === 'completed') return;
        both();
        expect(swaps()).toHaveLength(n);
        expect(sent('DELETE /episodefile')).toEqual([]);
      });
    });

    /** A run of an image from before this order: both files in one command, the new one with its own quality. */
    it.each(['between its two entries', 'inside the first one'])('an open run was saved with both files in one command, which stopped %s', async (where) => {
      const runId = await stopped(where.startsWith('between') ? 'park' : 'exchange', 'delete', true);
      const [a] = (await read(runId)).attempts;
      const { former, files, ...rest } = a!.calls.find((c) => c.kind === 'exchange')!.intent as { former: unknown; files: Array<Record<string, unknown>> };
      await t.db.update(episodeFixAttempts).set({ calls: a!.calls.filter((c) => c.kind !== 'park').map((c) => (c.kind === 'exchange' ? { ...c, intent: { ...rest, files: [{ ...files[0], quality: Q('WEBDL-1080p') }, former] } } : c)) });
      const { fresh: _fresh, ...mark_ } = await mark(runId);
      await t.db.update(episodeFixRuns).set({ keepMark: mark_ });
      if (where.startsWith('between')) s.records.find((r) => r.path === P_PATH)!.quality = Q('WEBDL-1080p');
      expect(await passes(runId)).toMatchObject({ state: 'completed' });
      expect([s.holds(E), s.qualityOf(E), s.onDisk('OLD')]).toEqual(['NEW1', OWN, []]);
    });
  });

  describe('a scan puts the old file back on the episode without its mark', () => {
    /** Somebody took its record away after the first command had failed. A retried copy of the release is downloading. */
    const lost = async (own = 'WEBDL-1080p') => {
      s.records.find((r) => r.path === OLD_PATH)!.quality = Q(own);
      const runId = await press();
      await before(runId, 'exchanging');
      s.crash = 'inside';
      await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
      s.restart();
      s.records = s.records.filter((r) => r.path !== OLD_PATH);
      s.ep(E).episodeFileId = 0;
      s.rescan();
      expect([s.holds(E), s.qualityOf(E)]).toEqual(['OLD', OWN]);
      return runId;
    };
    const copy = () => s.jobs.push({ queueId: 77, downloadId: nzo('retry9'), title: s.releases[0]!.title, file: { path: '/dl/x/x.mkv', content: s.releases[0]!.content }, sizeLeft: 0, state: 'downloading' });
    const kept = async (runId: string, state: string, own = 'WEBDL-1080p') => {
      const { run } = await read(runId);
      expect(run).toMatchObject({ state, keepMark: { kept: true, original: Q(own) } });
      expect(run.outcomeReason).toContain(`The old file keeps its mark in Sonarr, so that nothing is imported over it: the release is still in the download client or in Sonarr's queue (${nzo('retry9')}).`);
      expect(s.qualityOf(E)).toBe(MARK);
      s.finish();
      nobody(5);
      untouched();
      s.jobs = [];
      expect((await unmark(runId)).done).toBe(true);
      expect(s.qualityOf(E)).toBe(`${own} v1 r0`);
    };
    const follows = async (runId: string) => {
      for (let i = 0; i < 40 && !(await read(runId)).run.finishedAt; i += 1) await pass({ maxSteps: 1 });
    };

    it.each(['nothing', 'a stop', 'the switch off', 'both', 'the switch off for 25 hours'])('it is marked again before anything is decided, and keeps the mark while a copy is there, also after %s', async (how) => {
      const runId = await lost();
      if (how === 'a stop' || how === 'both') await stop(runId);
      if (/switch|both/.test(how)) await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
      if (how.endsWith('hours')) clock += 25 * 60 * MIN;
      copy();
      await lapse();
      await pass({ maxSteps: 1 });
      expect(s.qualityOf(E)).toBe(MARK);
      await follows(runId);
      await kept(runId, how === 'a stop' || how === 'both' ? 'stopped' : 'not_fixed');
    });
    it.each([false, true])('also when the worker dies at that write (after it: %s)', async (after) => {
      const runId = await lost();
      copy();
      const dead = s.kill('PUT /episodefile/bulk', after);
      await Promise.race([pass(), dead]);
      await lapse();
      await follows(runId);
      await kept(runId, 'not_fixed');
    });
    it.each([false, true])('also when a scan from before that write takes the mark off once more (the worker dies right after it: %s)', async (dies) => {
      const runId = await lost('HDTV-720p'); // The name of the file says another quality than its own.
      copy();
      let end: (() => void) | null = null;
      during('PUT /api/v3/episodefile/bulk', () => (end = s.slowScan()));
      if (dies) {
        const dead = s.kill('PUT /episodefile/bulk', true);
        await Promise.race([pass(), dead]);
        await lapse();
      }
      for (let i = 0; i < (dies ? 3 : 10) && (dies || !end); i += 1) await pass({ maxSteps: 1, passMs: 20_000 });
      expect((await read(runId)).run.ending).toBeNull();
      end!();
      expect(s.qualityOf(E)).toBe(OWN);
      await follows(runId);
      await kept(runId, 'not_fixed', 'HDTV-720p');
    });
    it('a scan that never ends keeps the mark off: the run waits a second day for it, and then staff are told', async () => {
      const runId = await lost();
      s.frozen = true;
      s.commands.push({ id: 1, status: 'started', name: 'RescanSeries', body: { seriesId: 77 } });
      clock += 25 * 60 * MIN;
      await pass({ passMs: 10_000 });
      expect((await read(runId)).run.ending).toBeNull();
      clock += 24 * 60 * MIN;
      await pass({ passMs: 10_000 });
      const { run } = await read(runId);
      expect(run.outcomeReason ?? run.ending!.reason).toContain('The old file is on the episode.');
    });
    it('Sonarr refuses that write for two days: the run ends, and staff are told', async () => {
      const runId = await lost();
      s.refuse.add('quality');
      clock += 25 * 60 * MIN;
      await pass({ passMs: 10_000 });
      expect((await read(runId)).run.ending).toBeNull();
      clock += 24 * 60 * MIN;
      await pass({ passMs: 10_000 });
      const { run } = await read(runId);
      expect(run.state).toBe('needs_staff');
      expect(run.outcomeReason).toContain('The mark could not be written on the old file again in two days. The episode has the old file');
    });
    it('no copy is there: the exchange goes on', async () => {
      const runId = await lost();
      expect((await toEnd(runId)).run.state).toBe('completed');
      expect(writes()).toEqual([[OWN, MARK], [OWN, MARK], [MARK, OWN]]);
    });
    it('the scan before the delete does it, because both files had lost their place: the mark is written in the same step', async () => {
      const runId = await press();
      await before(runId, 'cleaning');
      s.records = s.records.filter((r) => ![P_PATH, OLD_PATH].includes(r.path));
      for (const id of [E, P]) s.ep(id).episodeFileId = 0;
      await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
      expect([s.holds(E), s.qualityOf(E)]).toEqual(['OLD', MARK]);
    });
  });

  describe('two runs on one file', () => {
    /** A run that ended and left its mark, because a retry of its release is there. Its next one can take the same releases again. */
    const leaves = async () => {
      const first = await held();
      s.jobs.push({ ...s.jobs[0]!, queueId: 5_000, downloadId: nzo('retry') });
      expect((await toEnd(first)).run.keepMark!.kept).toBe(true);
      s.releases = [release(7), release(8)];
      return first;
    };
    const listed = async () => runsThatKeptTheirMark(await listEpisodeFixRuns({ db: t.db })).map((r) => r.id);

    // The second run has no download of its own, so what it looks for has to be the first one's.
    it.each(['nobody asks: its removal is refused', 'stopped before its grab', 'stopped at once', 'switched off, then stopped'])('the second leaves the mark on while a copy of the first one is there: %s', async (how) => {
      const first = await leaves();
      if (how.startsWith('nobody')) s.refuse.add('remove');
      const next = await press();
      if (how === 'stopped at once') await stop(next);
      if (how.includes('before') || how.includes('switched')) {
        await before(next, 'grabbing');
        if (how.includes('switched')) await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
        await stop(next);
      }
      const { run } = await toEnd(next);
      expect(sent('POST /release')).toHaveLength(1);
      expect(s.qualityOf(E)).toBe(MARK);
      nobody(20);
      untouched();
      expect(run.keepMark === null).toBe(how === 'stopped at once');
      if (run.keepMark) {
        expect(run).toMatchObject({ keepMark: { kept: true }, outcomeReason: expect.stringContaining(`the release is still in the download client or in Sonarr's queue (${nzo('retry')})`) as string });
        expect(run.report).toContain(`fix-unmark --run ${next}`);
      }
      expect(await listed()).toEqual([run.keepMark ? next : first]);
      // Staff cannot take it off either, whichever run they name.
      for (const id of [first, next]) await expect(unmark(id)).rejects.toThrow(run.keepMark || id === first ? `still there (${nzo('retry')})` : 'has marked no file');
      s.jobs = [];
      expect((await unmark(run.keepMark ? next : first)).done).toBe(true);
      expect(s.qualityOf(E)).toBe(OWN);
      expect(await listed()).toEqual([]);
    });

    it('the second does not end, and the mark stays, while nobody can say whether a copy of the first one is there', async () => {
      await leaves();
      s.jobs = [];
      const next = await press();
      await before(next, 'grabbing');
      await stop(next);
      const away: FixDownloadClient = { ...s.client, jobs: () => Promise.reject(new TypeError('fetch failed')) };
      for (let i = 0; i < 5; i += 1) await pass({ downloadClient: away, passMs: 10_000 });
      expect((await read(next)).run.finishedAt).toBeNull();
      expect(s.qualityOf(E)).toBe(MARK);
      clock += 25 * 60 * MIN;
      await pass({ downloadClient: away, passMs: 10_000 });
      expect((await read(next)).run.report).toContain('Its old file is marked in Sonarr');
      expect((await toEnd(next)).run.state).toBe('stopped');
      expect(s.qualityOf(E)).toBe(OWN);
    });

    it('staff cannot take it off for the first while a copy of the second is there, and both are done with once it is off', async () => {
      const first = await leaves();
      s.jobs = [];
      const next = await press();
      await until(next, 'downloading');
      expect(await listed()).toEqual([]);
      s.finish();
      s.round();
      s.jobs.push({ ...s.jobs[0]!, queueId: 7_777, downloadId: nzo('second') });
      await toEnd(next);
      expect(await listed()).toEqual([next]);
      for (const id of [first, next]) await expect(unmark(id)).rejects.toThrow(`still there (${nzo('second')})`);
      nobody(3);
      untouched();
      s.jobs = [];
      expect((await unmark(first)).done).toBe(true);
      expect(await listed()).toEqual([]);
      expect(s.qualityOf(E)).toBe(OWN);
    });

    it('the first is no longer listed when the second has taken the mark over, and off', async () => {
      await leaves();
      s.jobs = [];
      const next = await press();
      await until(next, 'downloading');
      await stop(next);
      await toEnd(next);
      expect(s.qualityOf(E)).toBe(OWN);
      expect(await listed()).toEqual([]);
    });

    it.each([false, true])('the mark of the first is not forgotten when the profile has changed and the second dies at its own mark (after it: %s)', async (after) => {
      await leaves();
      s.jobs = [];
      s.profile.push('Raw-HD');
      const next = await press();
      await before(next, 'choosing');
      const dead = s.kill('PUT /episodefile/bulk', after);
      await Promise.race([pass(), dead]);
      await lapse();
      await stop(next);
      await toEnd(next);
      expect(s.qualityOf(E)).toBe(OWN);
      expect(await listed()).toEqual([]);
    });

    it('takes no quality from the first for a file that somebody has put in its place', async () => {
      await leaves();
      s.jobs = [];
      s.disk.set(OLD_PATH, content('OLD', 1_400_000, '23:03'));
      s.rescan();
      const next = await press();
      expect((await toEnd(next)).run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringContaining('no record says what its own quality is') as string });
      expect(s.qualityOf(E)).toBe(MARK);
    });
  });

  it('does not wait for a job that Sonarr has imported before', async () => {
    const runId = await held();
    s.jobs.push({ ...s.jobs[0]!, queueId: 5, downloadId: nzo('retry') });
    s.event('downloadFolderImported', s.jobs[0]!.title, nzo('retry'), 101);
    const { run } = await toEnd(runId);
    expect(s.jobs.map((j) => j.downloadId)).toEqual([nzo('retry')]);
    expect(run.keepMark!.kept ?? false).toBe(false);
    expect(s.qualityOf(E)).toBe(OWN);
  });

  it('waits for a scan from before the mark when the worker died right behind that write', async () => {
    const runId = await press();
    await before(runId, 'choosing');
    let end: (() => void) | null = null;
    during('PUT /api/v3/episodefile/bulk', () => (end = s.slowScan()));
    const dead = s.kill('PUT /episodefile/bulk', true);
    await Promise.race([pass(), dead]);
    await lapse();
    for (let i = 0; i < 3; i += 1) await pass({ passMs: 20_000, maxSteps: 3 });
    expect(sent('POST /release')).toEqual([]);
    end!();
    expect(s.qualityOf(E)).toBe(OWN);
    await until(runId, 'downloading');
    expect(s.qualityOf(E)).toBe(MARK);
    await stop(runId);
    await toEnd(runId);
  });

  describe('a round of Sonarr that has read the client before the job went', () => {
    /** It imports the job when it ends, unless the file is marked. */
    const round = (job: (typeof s.jobs)[number]) => {
      const c = { id: 9_001, name: 'RefreshMonitoredDownloads', status: 'started', body: {} } as never as (typeof s.commands)[number];
      s.commands.push(c);
      return () => {
        const now = s.jobs;
        s.jobs = [job];
        s.round();
        s.jobs = now;
        Object.assign(c, { status: 'completed' });
      };
    };

    it('is over before the run takes the mark off', async () => {
      await held();
      s.jobs.push({ ...s.jobs[0]!, queueId: 5, downloadId: nzo('retry') });
      const copy = s.jobs[1]!;
      await toEnd((await listEpisodeFixRuns({ db: t.db }))[0]!.id);
      s.jobs = [];
      s.releases = [release(8)];
      const next = await press();
      await before(next, 'grabbing');
      await stop(next);
      const end = round(copy);
      for (let i = 0; i < 3; i += 1) await advanceEpisodeFixRuns(deps({ passMs: 20_000 }));
      expect((await read(next)).run.finishedAt).toBeNull();
      expect(s.qualityOf(E)).toBe(MARK);
      end();
      untouched();
      await toEnd(next);
      expect(s.qualityOf(E)).toBe(OWN);
    });

    it('is over before staff take it off', async () => {
      const runId = await held();
      s.jobs.push({ ...s.jobs[0]!, queueId: 5, downloadId: nzo('retry') });
      const copy = s.jobs[1]!;
      await toEnd(runId);
      s.jobs = [];
      const end = round(copy);
      expect(await unmark(runId)).toMatchObject({ done: false, lines: expect.arrayContaining(['Nothing was written: a round of Sonarr that is still running. Try again later.']) as string[] });
      let naps = 0;
      const sleep = async (ms: number) => {
        clock += ms;
        if ((naps += 1) === 5) end();
      };
      expect((await unmark(runId, { sleep })).done).toBe(true);
      untouched();
      expect(s.qualityOf(E)).toBe(OWN);
    });
  });

  it.each([3, 9])('staff do not take it off when a retry appears while the command waits for a scan (at look %i)', async (at) => {
    const runId = await held();
    const job = { ...s.jobs[0]!, queueId: 5, downloadId: nzo('retry') };
    s.jobs.push(job);
    await toEnd(runId);
    s.jobs = [];
    const from = s.qualityWrites.length;
    let end: (() => void) | null = s.slowScan();
    let naps = 0;
    const sleep = async (ms: number) => {
      clock += ms;
      naps += 1;
      if (naps === at) s.jobs.push({ ...job, downloadId: nzo('retry2') });
      if (naps === 10) {
        // Nothing is written while the scan runs: it would put the mark back when it ends.
        expect(s.qualityWrites).toHaveLength(from);
        end!();
        end = null;
      }
    };
    await expect(unmark(runId, { sleep })).rejects.toThrow(`still there (${nzo('retry2')})`);
    expect(end).toBeNull();
    expect(s.qualityWrites).toHaveLength(from);
    nobody(3);
    untouched();
    expect(s.qualityOf(E)).toBe(MARK);
  });

  describe('the record of a mark that is not there any more', () => {
    const left = async () => {
      const runId = await held();
      s.jobs.push({ ...s.jobs[0]!, queueId: 5, downloadId: nzo('retry') });
      await toEnd(runId);
      s.jobs = [];
      expect(await open_()).toEqual([runId]);
      return runId;
    };
    const open_ = async () => runsThatKeptTheirMark(await listEpisodeFixRuns({ db: t.db })).map((r) => r.id);
    const old = () => s.records.find((r) => r.path === OLD_PATH)!;
    /** The run asks for a person because of its old file, until staff have looked. */
    const oldFile = async (runId: string) => expect(await closeEpisodeFixRun({ db: t.db, runId, now: new Date(clock), apply: true })).toEqual({ closes: ['old_file'] });

    it.each<[string, () => void]>([
      ['its own quality is back', () => (old().quality = Q('WEBDL-1080p'))],
      ['somebody set another one', () => (old().quality = Q('Bluray-1080p'))],
      [
        'the file is gone',
        () => {
          s.disk.delete(OLD_PATH);
          s.rescan();
        },
      ],
      [
        'the file was replaced',
        () => {
          s.disk.delete(OLD_PATH);
          s.rescan();
          s.put([E], content('PERSON', 5_000_000, '25:00'));
        },
      ],
    ])('is closed by staff, and nothing is written to Sonarr: %s', async (how, change) => {
      const runId = await left();
      change();
      const from = s.sent.length;
      expect((await unmark(runId, { apply: false })).lines.at(-1)).toBe('Nothing was written. Add --apply to close the record of this mark, so that fix-open does not name it any more.');
      expect(await open_()).toEqual([runId]);
      const { done, lines } = await unmark(runId);
      expect(done).toBe(true);
      expect(lines).toContain('The record of this mark is closed.');
      // Decision 15: a marked file that is gone still needs a person.
      const gone = how.startsWith('the file');
      expect(lines.at(-1)!.endsWith(`fix-close --run ${runId}`)).toBe(gone);
      if (gone) await oldFile(runId);
      expect(await open_()).toEqual([]);
      expect((await mark(runId)).kept).toBe(false);
      expect(s.sent).toHaveLength(from);
      const { actionsTaken } = (await t.db.select().from(fixRequests))[0]!;
      expect((actionsTaken as Array<{ step: string; by?: string }>).filter((x) => x.step === 'fix_run_mark_closed')).toMatchObject([{ by: 'staff' }]);
    });

    it('stays open while a scan runs, which can write the mark back', async () => {
      const runId = await left();
      const end = s.slowScan();
      old().quality = Q('WEBDL-1080p');
      expect((await unmark(runId)).done).toBe(false);
      expect(await open_()).toEqual([runId]);
      end();
      expect(s.qualityOf(E)).toBe(MARK);
      expect((await unmark(runId)).done).toBe(true);
      expect(s.qualityOf(E)).toBe(OWN);
    });

    it('is closed after a command that died between its write and its note', async () => {
      const runId = await left();
      const dead = s.kill('PUT /episodefile/bulk', true);
      await Promise.race([unmark(runId), dead]);
      expect([s.qualityOf(E), await open_()]).toEqual([OWN, [runId]]);
      expect((await unmark(runId)).done).toBe(true);
      expect(await open_()).toEqual([]);
    });

    /** Two episodes of the show, each with a file that a run has left marked. */
    const two = async () => {
      s.records.find((r) => r.what.what === 'FOUR')!.quality = Q('HDTV-720p');
      const first = await left();
      s.releases = [release(8, { title: 'Some.Show.S01E04.1080p.WEB-DL-NEW8', content: content('NEW8', 1_500_000, '25:00') })];
      const second = await press({ episodeId: 104 });
      await until(second, 'downloading');
      s.jobs.push({ ...s.jobs[0]!, queueId: 6, downloadId: nzo('second') });
      await stop(second);
      await toEnd(second);
      s.jobs = [];
      expect([s.qualityOf(E), s.qualityOf(104)]).toEqual([MARK, MARK]);
      return { first, second, four: s.records.find((r) => r.what.what === 'FOUR')! };
    };
    it.each(['is gone', 'was replaced by hand'])("the file of this run %s: the marked file of another run is not taken for it", async (how) => {
      const { first, second, four } = await two();
      s.disk.delete(OLD_PATH);
      s.rescan();
      if (how !== 'is gone') s.put([E], content('PERSON', 5_000_000, '25:00'));
      const from = s.sent.length;
      expect((await unmark(first, { apply: false })).lines).toContain('The file this run had marked is not in the show any more, and the marked files there are those of other runs.');
      await expect(unmark(first, { fileId: four.id })).rejects.toThrow(`is the file another Fix started with (run ${second})`);
      expect((await unmark(first)).done).toBe(true);
      await oldFile(first);
      expect(s.sent).toHaveLength(from);
      expect(s.qualityOf(104)).toBe(MARK);
      expect(await open_()).toEqual([second]);
      expect((await unmark(second)).done).toBe(true);
      expect(s.qualityOf(104)).toBe('HDTV-720p v1 r0');
    });
    it('a marked file with a new path and size, while another run misses its file as well: staff have to name it', async () => {
      const { first, second, four } = await two();
      s.disk.delete(OLD_PATH);
      s.rescan();
      const path = '/tv/Some Show/Season 01/Renamed - S01E04.mkv';
      s.disk.set(path, content('FOUR', 1_234_567, '25:00'));
      s.disk.delete(four.path);
      Object.assign(four, { path, size: 1_234_567, what: s.disk.get(path)!, id: 9_999 });
      s.ep(104).episodeFileId = 9_999;
      await expect(unmark(first)).rejects.toThrow(`can be the file of this run or of run ${second}`);
      expect((await unmark(second, { fileId: 9_999 })).done).toBe(true);
      expect(s.qualityOf(104)).toBe('HDTV-720p v1 r0');
    });
    /** The file of a run has another path now, and another size when `size` is given. */
    const moved = (r: (typeof s.records)[number], size = r.size) => {
      const path = r.path.replace('Some Show - ', 'Moved - ');
      const what = { ...s.disk.get(r.path)!, size };
      s.disk.delete(r.path);
      s.disk.set(path, what);
      for (const e of s.episodes) if (e.episodeFileId === r.id) e.episodeFileId = r.id + 5_000;
      Object.assign(r, { id: r.id + 5_000, path, size, what });
    };
    it('a run of another show that misses its file does not matter', async () => {
      const { first, second, four } = await two();
      s.disk.delete(four.path);
      s.rescan();
      await t.db.update(episodeFixRuns).set({ seriesId: 78 }).where(eq(episodeFixRuns.id, second));
      moved(old(), 1_111_111);
      expect((await unmark(first)).done).toBe(true);
      expect(s.qualityOf(E)).toBe(OWN);
    });
    it('the size tells it, also while another run misses its file', async () => {
      const { first, four } = await two();
      s.disk.delete(four.path);
      s.rescan();
      moved(old());
      expect((await unmark(first)).done).toBe(true);
      expect(s.qualityOf(E)).toBe(OWN);
    });
    it('an earlier run about the same file is named, and the file has another path and size by now', async () => {
      const first = await left();
      const second = await left();
      expect(await open_()).toEqual([second]);
      moved(old(), 1_111_111);
      expect((await unmark(first)).done).toBe(true);
      expect(s.qualityOf(E)).toBe(OWN);
    });
    it('the file is on another episode by now: a download of a Fix for that one refuses it too', async () => {
      const { first, second } = await two();
      expect((await unmark(second)).done).toBe(true);
      const file = old();
      s.ep(E).episodeFileId = 0;
      s.ep(104).episodeFileId = file.id;
      s.jobs.push({ queueId: 6, downloadId: nzo('again'), title: 'Some.Show.S01E04.1080p.WEB-DL-NEW8', file: { path: '/dl/x/x.mkv', content: content('NEW8', 1_500_000, '25:00') }, sizeLeft: 0, state: 'done' });
      await expect(unmark(first)).rejects.toThrow(`still there (${nzo('again')})`);
      s.jobs = [];
      expect((await unmark(first)).done).toBe(true);
    });
    it('names a copy that is still there when it closes the record', async () => {
      const runId = await left();
      old().quality = Q('WEBDL-1080p');
      s.jobs.push({ queueId: 5, downloadId: nzo('retry'), title: s.releases[0]!.title, file: { path: '/dl/x/x.mkv', content: s.releases[0]!.content }, sizeLeft: 0, state: 'downloading' });
      const says = expect.stringContaining(`CAREFUL: a download of a Fix for this episode is still there (${nzo('retry')}), and no mark protects the episode's file.`) as string;
      expect((await unmark(runId, { apply: false })).lines).toContainEqual(says);
      expect(await unmark(runId)).toMatchObject({ done: true, lines: expect.arrayContaining([says]) as string[] });
      expect(await open_()).toEqual([]);
    });

    it('is left open for another file of the show', async () => {
      const other = s.records.find((r) => r.id === s.episodes.find((x) => x.id === 104)!.episodeFileId)!;
      s.disk.set(other.path, { ...s.disk.get(other.path)!, size: old().size });
      other.size = old().size;
      const runId = await left();
      s.releases = [release(8, { title: 'Some.Show.S01E04.1080p.WEB-DL-NEW8' })];
      const next = await press({ episodeId: 104 });
      // Two files of a show can have the same size.
      expect((await read(next)).run.oldSize).toBe(old().size);
      await until(next, 'downloading');
      expect(await open_()).toEqual([runId]);
      s.jobs.push({ ...s.jobs[0]!, queueId: 6, downloadId: nzo('second') });
      await stop(next);
      await toEnd(next);
      expect((await open_()).sort()).toEqual([runId, next].sort());
      s.jobs = [];
      expect((await unmark(next)).done).toBe(true);
      expect(await open_()).toEqual([runId]);
      expect(s.qualityOf(E)).toBe(MARK);
    });
  });

  it.each(['a copy that was there at the first look goes', 'somebody sets another quality', 'the file is written over'])('staff write nothing when, while the command waits, %s', async (how) => {
    const runId = await held();
    const job = { ...s.jobs[0]!, queueId: 5, downloadId: nzo('retry') };
    s.jobs.push(job);
    await toEnd(runId);
    if (!how.startsWith('a copy')) s.jobs = [];
    const from = s.qualityWrites.length;
    const end = s.slowScan();
    let naps = 0;
    const sleep = async (ms: number) => {
      clock += ms;
      if ((naps += 1) !== 4) return;
      end();
      if (how.startsWith('a copy')) s.jobs = [];
      if (how.startsWith('somebody')) s.records.find((r) => r.path === OLD_PATH)!.quality = Q('Bluray-1080p');
      if (how.startsWith('the file')) {
        s.disk.set(OLD_PATH, content('BY HAND', 1_400_000, '23:03'));
        s.rescan();
      }
    };
    // With a copy at the first look, no round was waited for.
    if (how.startsWith('a copy')) await expect(unmark(runId, { sleep })).rejects.toThrow('still there');
    else expect(await unmark(runId, { sleep })).toMatchObject({ done: false, lines: expect.arrayContaining(['Nothing was written: the file has changed in Sonarr since it was read. Run this command again.']) as string[] });
    expect(s.qualityWrites).toHaveLength(from);
    promise = false;
  });

  it('staff write only when the scan that runs has ended', async () => {
    const runId = await held();
    s.jobs.push({ ...s.jobs[0]!, queueId: 5, downloadId: nzo('retry') });
    await toEnd(runId);
    s.jobs = [];
    const from = s.qualityWrites.length;
    const end = s.slowScan();
    let naps = 0;
    const sleep = async (ms: number) => {
      clock += ms;
      if ((naps += 1) === 5) {
        expect(s.qualityWrites).toHaveLength(from);
        end();
      }
    };
    expect((await unmark(runId, { sleep })).done).toBe(true);
    expect(naps).toBeGreaterThanOrEqual(5);
    expect(s.qualityOf(E)).toBe(OWN);
  });

  it('gives its quality to no other file of the show, also when staff name one', async () => {
    const runId = await held();
    s.jobs.push({ ...s.jobs[0]!, queueId: 5, downloadId: nzo('retry') });
    await toEnd(runId);
    s.jobs = [];
    const other = s.records.find((r) => r.path !== OLD_PATH)!;
    const had = s.qualityOf(s.episodes.find((e) => e.episodeFileId === other.id)!.id);
    await expect(unmark(runId, { fileId: other.id })).rejects.toThrow('is not the file this run had marked');
    expect(s.qualityOf(s.episodes.find((e) => e.episodeFileId === other.id)!.id)).toBe(had);
    // Somebody wrote over the marked one: it still has the mark, and that tells it.
    const old = s.records.find((r) => r.path === OLD_PATH)!;
    s.disk.set(OLD_PATH, content('OLD', 1_400_000, '23:03'));
    s.rescan();
    expect((await unmark(runId, { fileId: old.id })).done).toBe(true);
  });

  it('stays, and the ticket of a viewer says so, and the report what to do', async () => {
    const runId = await press({ requesterId: viewer });
    await until(runId, 'downloading');
    s.finish();
    s.jobs.push({ ...s.jobs[0]!, queueId: 5, downloadId: nzo('retry') });
    const { run } = await toEnd(runId);
    const [ticket] = await t.db.select().from(tickets);
    expect(ticket!.id).toBe(run.ticketId);
    expect(ticket!.body).toContain('No new copy can come onto this episode by itself until an admin lets it go.');
    expect(`${JSON.stringify(ticket)}${JSON.stringify(await t.db.select().from(ticketReplies))}`).not.toMatch(/fix-unmark|Sonarr/);
    expect(run.report).toContain(`fix-unmark --run ${runId} --apply`);
  });

  it('is one mark for a file of two episodes', async () => {
    pair();
    s.releases = [release(2, { title: 'Some.Show.S01E03E04.1080p.WEB-DL-PAIR' })];
    const runId = await press({ episodeId: 104 });
    await until(runId, 'downloading');
    expect([103, 104].map((id) => s.qualityOf(id))).toEqual([MARK, MARK]);
    await stop(runId);
    await toEnd(runId);
    expect(writes()).toEqual([[OWN, MARK], [MARK, OWN]]);
  });

  it('does not stop a file that itself reads as the best entry: the one way left, with propers not preferred and an equal score', async () => {
    s.releases = [release(1, { content: content('NEW1', 2_000_001, '25:00', { reads: REMUX }) })];
    const runId = await press();
    await before(runId, 'grabbing');
    s.crash = 'unwritten';
    const dead = s.kill('POST /release', true);
    await Promise.race([pass(), dead]);
    await lapse();
    s.restart();
    s.finish();
    promise = false;
    nobody(2);
    expect(s.holds(E)).toBe('NEW1');
    const { run } = await toEnd(runId);
    expect(run.state).toBe('superseded');
    expect(run.outcomeReason).toContain('The old file is gone from the episode');
    s.markedAtGrab = s.markedAtGrab.slice(0, 1);
  });
});

it('compares releases by number (OPS-004)', () => {
  expect(['v0.134.0', 'v0.134.10', 'v0.135.0', 'v1.0.0', 'v0.133.9', 'v0.99.200'].map((v) => Math.sign(compareReleases(v, 'v0.134.0')!))).toEqual([0, 1, 1, 1, -1, -1]);
  expect(['0.134.0', 'v0.134', 'latest', ''].map((v) => compareReleases(v, 'v0.134.0'))).toEqual([null, null, null, null]);
});

it.each(Object.entries({ EPISODE_FIX_LAST_IMAGE_BEFORE, ONE_PRESS_LAST_IMAGE_BEFORE }))('the last release that cannot take a run over, %s: the next one in the changelog has the change', (name, { release: last, change }) => {
  const root = new URL('../../../', import.meta.url);
  const { version } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')) as { version: string };
  expect(compareReleases(last, `v${version}`), `${last} is not released yet: set it to v${version}`).toBeLessThanOrEqual(0);
  const releases = readFileSync(new URL('CHANGELOG.md', root), 'utf8').split(/^## \[/m).slice(1);
  const later = releases.filter((r) => compareReleases(`v${r.split(']')[0]!}`, last)! > 0);
  // Only once there is a later release, which the release PR adds: its tests run on that text.
  const [first] = later.slice(-1);
  if (first) expect(first.includes(change), `v${first.split(']')[0]!} came without "${change}": set ${name} to it`).toBe(true);
});
