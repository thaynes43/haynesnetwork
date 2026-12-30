// DESIGN-055 D-16 (OpenProject #1562) — the Checked Swap against a stand-in Sonarr that behaves as the disposable one did
// (stub-sonarr.ts). The tests named in D-16's failure table are here under those names. Two promises are checked in
// every test: the old file's bytes exist until the new file is in place, and nothing is deleted that the run did not record.
import { SabnzbdWriteClient } from '@hnet/downloads/write';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { appSettings, episodeFixAttempts, episodeFixRuns, fixRequests, ledgerEvents, notificationOutbox, repairRequests, ticketReplies, tickets, watchCarries } from '@hnet/db';
import {
  advanceEpisodeFixRuns,
  buildArrClientBundle,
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
  type FixDownloadClient,
  listEpisodeFixRuns,
  listKeepMarks,
  runsThatKeptTheirMark,
  takeKeepMarkOff,
} from '../src/index';
import { bootMigratedDb, createUser, type TestDb } from './helpers';
import { nzo, Q, StubSonarr, type Content, type Release } from './stub-sonarr';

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
  // No run ends and leaves a mark behind without saying so.
  const runs = await t.db.select().from(episodeFixRuns);
  if (!s.showGone && runs.every((r) => r.finishedAt && !/keeps its mark|is the mark of a Fix/.test(r.outcomeReason ?? ''))) expect(s.records.filter((r) => r.quality.revision.version === 99)).toEqual([]);
});

function deps(o: Partial<EpisodeFixEngineDeps> = {}): EpisodeFixEngineDeps {
  const opts = { apiKey: 'test', retryDelayMs: 0, getRetries: 0, fetchImpl: s.fetch } as const;
  return {
    db: t.db,
    arr: buildArrClientBundle({
      sonarr: { ...opts, baseUrl: 'http://sonarr' },
      radarr: { ...opts, baseUrl: 'http://radarr' },
      lidarr: { ...opts, baseUrl: 'http://lidarr' },
      bazarr: { ...opts, baseUrl: 'http://bazarr' },
    }),
    downloadClient: s.client,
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
  (await startEpisodeFix({ db: t.db, arr: deps().arr, mediaItemId, episodeId: E, requesterId: null, clientAddress: s.client.address, now: new Date(clock), ...o })).runId;
/** One pass of the worker, then two minutes in which Sonarr does its own work. */
/** One pass of the worker. A pass that ends with an error of the app fails the test, unless that says it expects one. */
async function pass(o: Partial<EpisodeFixEngineDeps> = {}, mayFail = false) {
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
const swaps = () => sent('ManualImport').map((x) => (x.body as { files: Array<{ path: string; episodeIds: number[]; downloadId?: string }> }).files).filter((f) => f.length > 1);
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
      ['used', ['grab', 'look', 'stage', 'exchange', 'rescan', 'delete_old', 'rename', 'title_check', 'subtitles']],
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

  it('goes on when a job of that name was in the download client before the grab', async () => {
    s.noDupes = false;
    const runId = await press();
    await before(runId, 'grabbing');
    oldJob();
    const rec = await toEnd(runId);
    expect(rec.run.state).toBe('completed');
    expect(rec.attempts).toHaveLength(1);
    expect(s.jobs.map((j) => j.downloadId)).toEqual([nzo('old')]);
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
    expect(swaps()).toHaveLength(1);
    expect(swaps()[0]!.map((f) => [f.episodeIds, 'downloadId' in f])).toEqual([[[P], false], [[E], false]]); // The old file first.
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
    ['Sonarr died inside the first entry', (): void => void (s.crash = 'inside'), [null, 'NEW1'], [null, 'NEW1']],
    ['Sonarr died inside the first entry, and a scan put the old file back', (): void => void (s.crash = 'inside'), [null, 'NEW1'], ['OLD', 'NEW1']],
    ['Sonarr died before the second entry', (): void => void (s.crash = 'between'), [null, 'OLD'], [null, 'OLD']],
    ['Sonarr died before the second entry, and a scan changed nothing', (): void => void (s.crash = 'between'), [null, 'OLD'], [null, 'OLD']],
    ['only the first entry failed', (): void => void s.refuse.add('first_entry'), ['NEW1', null], ['NEW1', null]],
  ] as const)('sends the exchange once more when it was half done: %s', async (what, breaks, half, found) => {
    const runId = await press();
    await before(runId, 'exchanging');
    breaks();
    await pass({ maxSteps: 1 });
    s.refuse.delete('first_entry');
    s.restart();
    expect([s.holds(E), s.holds(P)]).toEqual(half);
    if (what.includes('a scan')) s.rescan();
    expect([s.holds(E), s.holds(P)]).toEqual(found);
    const { run } = await toEnd(runId);
    expect(run.state).toBe('completed');
    expect(swaps()).toHaveLength(2);
    expect(s.onDisk('NEW1')).toEqual([OLD_PATH]);
    expect(s.onDisk('OLD')).toEqual([]);
  });

  it('judges the exchange again when a scan after it put the old file back', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    // The scan before the delete finds the old file under E's name, because P lost its link.
    s.ep(P).episodeFileId = 0;
    expect((await toEnd(runId)).run.state).toBe('completed');
    expect(swaps()).toHaveLength(2);
    expect(s.holds(E)).toBe('NEW1');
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
    expect(swaps()).toHaveLength(1);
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
    expect(swaps()[0]!.map((f) => f.episodeIds)).toEqual([[105, 106], [103, 104]]);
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
    expect(run.report).toContain('needs a person');
  });

  it.each([[true], [false]])('goes back to the old file when the second half of the exchange never works, and takes the next release (a scan finds anything: %s)', async (scans) => {
    const runId = await press();
    await before(runId, 'exchanging');
    if (!scans) s.refuse.add('scan');
    for (let i = 0; i < 2; i += 1) {
      s.crash = 'between';
      await pass({ maxSteps: 1 });
      s.restart();
    }
    expect([s.holds(E), s.holds(P)]).toEqual([null, 'OLD']);
    const { run, attempts } = await toEnd(runId);
    expect(attempts.map((a) => a.outcome)).toEqual(['failed', 'used']);
    expect(run.state).toBe('completed');
    expect(s.onDisk('NEW1')).toEqual([]);
  });

  it('puts the old file back when the new one never lands on E, and does not block the release', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    // The new file's bytes are gone from the disk; Sonarr's record of it is not.
    s.disk.delete(P_PATH);
    await pass();
    expect(s.holds(E)).toBe('OLD');
    expect(s.onDisk('OLD')).toEqual([OLD_PATH]);
    const { attempts } = await read(runId);
    expect(attempts[0]!.calls.map((c) => c.kind).filter((k) => k === 'exchange' || k === 'undo')).toEqual(['exchange', 'exchange', 'undo']);
    const end = await toEnd(runId);
    expect(end.attempts.map((a) => a.outcome)).toEqual(['failed', 'used']);
    expect(end.run.state).toBe('completed');
    expect(s.blocked).not.toContain(s.releases[0]!.title);
  });

  it('ends needs_staff when the first half never works and a scan changes nothing either, and keeps both files', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    s.refuse.add('first_entry');
    s.refuse.add('scan');
    const { run } = await toEnd(runId);
    expect(run).toMatchObject({ state: 'needs_staff', outcomeReason: expect.stringContaining('The old file is on the disk without a place in Sonarr. Nothing was deleted.') as string });
    expect(s.holds(E)).toBe('NEW1');
    expect(s.onDisk('OLD')).toEqual([OLD_PATH]);
  });

  it('ends needs_staff, with nothing deleted, when the old file cannot be put back either', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    for (let i = 0; i < 2; i += 1) {
      s.crash = 'between';
      await pass({ maxSteps: 1 });
      s.restart();
    }
    s.refuse.add('first_entry'); // Of the undo: our copy is on P again, and no episode has the old file.
    s.refuse.add('scan'); // A scan would find it.
    const { run, attempts } = await toEnd(runId);
    expect(run).toMatchObject({ state: 'needs_staff', outcomeReason: expect.stringContaining('could not be put back') as string });
    expect(attempts[0]!.calls.map((c) => c.kind).filter((k) => /exchange|undo|delete/.test(k))).toEqual(['exchange', 'exchange', 'undo', 'undo']);
    expect([s.holds(E), s.holds(P)]).toEqual([null, 'NEW1']);
    expect(s.onDisk('OLD')).toEqual([OLD_PATH]);
    expect(s.onDisk('NEW1')).toHaveLength(1);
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
  const starting = async (o: Partial<EpisodeFixEngineDeps> = {}, passes = 3) => {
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
    const back = afterRead('/command', 2, () => byHand(id)); // The wait for quiet, after both sides were judged.
    const { run } = await toEnd(runId);
    back();
    expect(swaps()).toEqual([]);
    expect(run.state).toBe(end);
    expect(s.holds(id)).toBe('BY HAND');
  });

  it('reads both sides again right before the exchange is sent once more', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    s.crash = 'between';
    await pass();
    s.restart();
    expect([s.holds(E), s.holds(P)]).toEqual([null, 'OLD']);
    // Somebody completes it in the meantime: the new file is on E.
    const back = afterRead('/command', 2, () => void (s.ep(E).episodeFileId = s.records.find((r) => r.path === P_PATH)!.id));
    await pass({ maxSteps: 1 });
    expect(swaps()).toHaveLength(1); // Judged again before anything more is sent.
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
    expect(await advanceEpisodeFixRuns(deps())).toEqual({ off: true, passes: [], failed: [], paused: [] });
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
const oldJob = (id = nzo('old')) => void s.jobs.push({ queueId: 7, downloadId: id, title: s.releases[0]!.title, file: { path: `/dl/${id}/x.mkv`, content: content('OLDER', 5, '1:00') }, sizeLeft: 0, state: 'done', agedOut: true });
/** Every pass until the run ends, or `max` of them. Downloads stay as they are. */
async function follow(runId: string, max = 40, o: Partial<EpisodeFixEngineDeps> = {}) {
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
function waiting(each: (seconds: number) => void, o: Partial<EpisodeFixEngineDeps> = {}): Partial<EpisodeFixEngineDeps> {
  const { sleep } = deps();
  let ms = 0;
  return { ...o, sleep: async (n) => {
    await sleep!(n);
    each((ms += n) / 1000);
  } };
}

describe('two download clients (N1)', () => {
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
  it.each(refused)('downloads nothing when %s: at the press, at the start and right before the grab', async (_, change, why) => {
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
  const takenOutAfter = async (each: (sec: number) => void = () => {}, o: Partial<EpisodeFixEngineDeps> = {}) => {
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
    expect(await recentEpisodeFixAttempts({ db: t.db, seriesId: 77, episodeIds: [E], now: new Date(clock) })).toEqual({ titles: [s.releases[0]!.title], guids: ['g1'], downloads: 1 });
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
    expect(run.outcomeReason).toContain('The old file is not on the disk any more, and this run did not delete it.');
    expect(run.outcomeReason).not.toContain('is on the disk without');
  });

  it('lists a run as paused whose exchange was undone by a scan (N5)', async () => {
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

  it.each([
    ['the episode', [E], 'second'],
    ['the spare one', [P], 'second'],
    ['the episode', [E], 'first'],
    ['the spare one', [P], 'first'],
  ])('on %s, with the exchange half done: the old file goes back, and nothing is exchanged again', async (_, on, missing) => {
    const runId = await press();
    await before(runId, 'exchanging');
    if (missing === 'first') s.refuse.add('first_entry');
    else s.crash = 'between';
    await pass({ maxSteps: 1 });
    s.restart();
    s.refuse.delete('first_entry');
    expect([s.holds(E), s.holds(P)]).toEqual(missing === 'first' ? ['NEW1', null] : [null, 'OLD']);
    send(on);
    const run = await ends(runId);
    // Without the first entry the old file has no episode, and the scan that is asked for first puts it back.
    expect((await kinds(runId)).filter((k) => /exchange|undo/.test(k))).toEqual(missing === 'first' ? ['exchange'] : ['exchange', 'undo']);
    expect(run).toMatchObject({ state: 'not_fixed', report: expect.stringContaining(nzo('theirs')) as string });
    onlyTheirs();
    untouched();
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
      s.jobs.at(-1)!.state = 'failed';
      s.removesFailed = false;
    }
    clock += 10 * MIN;
    await pass();
    expect((await read(runId)).run.state).toBe('completed');
    onlyTheirs();
  });

  it('is not held up by one that Sonarr has imported, however new, onto the other episode it names', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    send([E, 104]);
    s.event('downloadFolderImported', 'THEIRS', nzo('theirs'), 104);
    s.jobs.pop();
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
    expect(swaps()).toHaveLength(1);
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
    expect([s.holds(E), s.holds(P)]).toEqual(['NEW1', 'OLD']);
    expect(await next()).toContain('read back');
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
  expect(jobs).toEqual([{ id: 'a', name: 'A' }, { id: 'b', name: 'B', folder: '/dl/B' }, { id: 'c', name: 'C' }, { id: 'd', name: 'D' }]);
});

it('finds a job that goes from the history back to the queue between two reads, and lists none twice', async () => {
  const slot = (nzoId: string, left?: number) => ({ nzoId, name: nzoId, percentage: 5, status: 'Downloading', category: 'tv', ...(left === undefined ? {} : { mb: 100, mbLeft: left, mbPerSecond: 2 }) });
  const done = (nzoId: string) => ({ nzoId, name: nzoId, status: 'Completed', storage: `/dl/${nzoId}`, category: 'tv', failMessage: null, completedAt: null });
  const queues = [[slot('moves', 50), slot('ends', 1), slot('hands over', 1)], [slot('moves', 40), slot('comes back', 30)]];
  const client = sabnzbdFixClient({ removeJob: async () => {}, getQueue: async () => queues.shift()!, listHistory: async () => [done('ends')] }, 'http://sab.downloads:8080');
  expect(await client.jobs()).toEqual([
    { id: 'moves', name: 'moves', left: { mb: 40, ofMb: 100, mbPerSecond: 2 } },
    { id: 'ends', name: 'ends', folder: '/dl/ends' },
    { id: 'hands over', name: 'hands over' },
    { id: 'comes back', name: 'comes back', left: { mb: 30, ofMb: 100, mbPerSecond: 2 } },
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
    expect({ ...tried, titles: tried.titles.sort(), guids: tried.guids.sort() }).toEqual({ titles: [s.releases[0]!.title, s.releases[1]!.title].sort(), guids: ['g1', 'g2'], downloads: 1 }); // the read promises no order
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
  const backAtOnce = async (o: Partial<EpisodeFixEngineDeps>, each: (seconds: number) => void = () => {}) => {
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
      s.event('grabbed', s.releases[0]!.title, nzo('g1'), P, { downloadClient: 'SABnzbd', downloadClientName: s.clients[0]!.name });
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
    expect(await tried()).toEqual({ titles: [s.releases[0]!.title], guids: ['g1'], downloads: 0 });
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
    expect(await tried()).toEqual({ titles: [], guids: [], downloads: 0 });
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

  it('is on the old file before the grab, on the spare episode after the exchange, and never on the new file', async () => {
    const runId = await press();
    await until(runId, 'downloading');
    expect(s.qualityOf(E)).toBe(MARK);
    expect(s.sent.map((x) => x.what)).toEqual(['PUT /episodefile/bulk', 'POST /release']);
    expect(s.sent[0]!.body).toEqual([{ id: (await read(runId)).run.oldFileId, quality: Q(REMUX, 99, 99) }]);
    await before(runId, 'cleaning');
    expect([s.qualityOf(E), s.qualityOf(P)]).toEqual([OWN, MARK]);
    const { run } = await toEnd(runId);
    expect(run.state).toBe('completed');
    expect(s.qualityOf(E)).toBe(OWN);
    // The old file is gone, so there is nothing to take the mark off.
    expect(run.keepMark!.calls.map((c) => [c.kind, c.result])).toEqual([['mark', { on: true }]]);
    expect(run.keepMark).toMatchObject({ original: Q('WEBDL-1080p'), marks: [Q(REMUX, 99, 99)], propers: 'doNotPrefer' });
    expect(writes()).toEqual([[OWN, MARK]]);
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
    const real = (s as never as { sab: typeof fetch }).sab;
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
    const real = (s as never as { sab: typeof fetch }).sab;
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

  it('is set again after a half done exchange, before the next copy is sent for, and the first quality goes back', async () => {
    s.records.find((r) => r.path === OLD_PATH)!.quality = Q('HDTV-720p'); // Its name says another one.
    s.releases = [release(1), release(2)];
    const runId = await press();
    await before(runId, 'exchanging');
    for (let i = 0; i < 2; i += 1) {
      s.crash = 'inside';
      await pass({ maxSteps: 1 });
      s.restart();
    }
    s.rescan(); // The old file is linked again by its name, under a new id.
    expect([s.holds(E), s.qualityOf(E)]).toEqual(['OLD', OWN]);
    await until(runId, 'downloading');
    expect(s.qualityOf(E)).toBe(MARK);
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
    takeKeepMarkOff({ db: t.db, arr: deps().arr, downloadClient: s.client, runId, apply: true, now: () => new Date(clock), sleep: deps().sleep!, ...o });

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

  it('stays on the old file when that is left on the spare episode, and the report says what to do', async () => {
    const runId = await press();
    s.refuse.add('delete');
    const { run } = await toEnd(runId);
    expect(run.state).toBe('needs_staff');
    expect([s.qualityOf(E), s.qualityOf(P)]).toEqual([OWN, MARK]);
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

  describe('the exchange sends the old file first', () => {
    /** Sonarr has died between the two entries and is back: E has no file, and the old one is on P with its mark. */
    const cut = async () => {
      const runId = await press();
      await before(runId, 'exchanging');
      s.crash = 'between';
      await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
      s.restart();
      onP();
      return runId;
    };
    const onP = () => {
      expect([s.holds(P), s.qualityOf(P)]).toEqual(['OLD', MARK]);
      expect(s.onDisk('OLD')).toEqual([OLD_PATH]);
    };
    /** Nobody looks: Sonarr's own rounds, and what it does between them. */
    const alone = (minutes: number) => {
      for (let i = 0; i < minutes; i += 1) {
        clock += MIN;
        s.work();
        s.round();
        if (i % 20 === 5) s.rescan();
        onP();
      }
    };
    const copy = (what = 'NEW1') => s.jobs.push({ queueId: 77, downloadId: nzo('retry9'), title: s.releases[0]!.title, file: { path: '/dl/x/x.mkv', content: { ...s.releases[0]!.content, what } }, sizeLeft: 0, state: 'done' });
    const passes = async (runId: string) => {
      await lapse();
      for (let i = 0; i < 40 && !(await read(runId)).run.finishedAt; i += 1) await pass({ maxSteps: 1 });
      return (await read(runId)).run;
    };

    it('so that it is marked at every moment, and the episode is empty for one', async () => {
      const runId = await press();
      await before(runId, 'exchanging');
      let seen: unknown;
      s.between = () => (seen = [s.holds(E), s.holds(P), s.qualityOf(P)]);
      await pass({ maxSteps: 1 });
      expect(seen).toEqual([null, 'OLD', MARK]);
      expect((await toEnd(runId)).run.state).toBe('completed');
    });

    it('nobody looks for 23 hours after Sonarr died in between, with a finished copy whose name on the disk is the old one: the old file goes back, marked', async () => {
      const runId = await cut();
      copy();
      alone(23 * 60);
      expect(s.holds(E)).toBeNull();
      const run = await passes(runId);
      expect(run).toMatchObject({ state: 'not_fixed', keepMark: { kept: true } });
      expect(run.outcomeReason).toContain(nzo('retry9'));
      expect([s.holds(E), s.qualityOf(E), s.holds(P)]).toEqual(['OLD', MARK, null]);
      nobody(5);
      untouched();
      s.jobs = [];
      expect((await unmark(runId)).done).toBe(true);
      expect(s.qualityOf(E)).toBe(OWN);
    });

    it('the same with a copy that gets another name: Sonarr puts it on the episode, both files stay, and staff are told', async () => {
      const runId = await cut();
      s.qualityInName = true;
      copy('COPY');
      alone(60);
      expect(s.holds(E)).toBe('COPY');
      const run = await passes(runId);
      expect(run).toMatchObject({ state: 'needs_staff', outcomeReason: expect.stringContaining('A third file appeared during the exchange. This run deleted nothing.') as string, keepMark: { kept: true } });
      expect(run.report).toContain(`Marked in Sonarr as Bluray-2160p Remux, version 99, real 99: ${OLD_PATH}`);
      onP();
      expect(s.onDisk('COPY')).toHaveLength(1);
      expect(sent('DELETE /episodefile')).toEqual([]);
    });

    it('nobody looks for 23 hours, and there is no copy: the exchange is finished', async () => {
      const runId = await cut();
      alone(23 * 60);
      expect(await passes(runId)).toMatchObject({ state: 'completed' });
      expect([s.holds(E), s.onDisk('OLD'), s.onDisk('NEW1').length]).toEqual(['NEW1', [], 1]);
    });

    it.each([[false], [true]])('nobody looks for longer than the 24 hours of a state (a copy is there: %s): staff are told where the old file is, and it keeps its mark', async (there) => {
      const runId = await cut();
      if (there) copy();
      alone(25 * 60);
      const run = await passes(runId);
      expect(run).toMatchObject({ state: 'needs_staff', keepMark: { kept: true } });
      expect(run.report).toContain(`The spare episode S01E05 now: ${OLD_PATH}`);
      onP();
    });

    it('Sonarr fetches another release while the episode is empty: the old file goes back, and keeps its mark while that is there', async () => {
      const runId = await cut();
      s.grab('Some.Show.S01E03.1080p.WEB-DL-RSS', content('RSS', 1_350_000, '23:00'), [E], nzo('rss'));
      const run = await passes(runId);
      expect(run).toMatchObject({ state: 'not_fixed', keepMark: { kept: true } });
      expect(run.report).toContain(nzo('rss'));
      s.finish();
      nobody(5);
      untouched();
      expect(s.qualityOf(E)).toBe(MARK);
      expect(s.jobs.map((j) => j.downloadId)).toEqual([nzo('rss')]);
      await expect(unmark(runId)).rejects.toThrow(`still there (${nzo('rss')})`);
      s.jobs = [];
      expect((await unmark(runId)).done).toBe(true);
    });

    it('a download of somebody else that was there before the exchange does not hold the mark', async () => {
      const runId = await press();
      await before(runId, 'exchanging');
      s.grab('Some.Show.S01E03.720p-THEIRS', content('THEIRS', 9_000, '1:00'), [E], nzo('theirs'));
      const run = await passes(runId);
      expect(run).toMatchObject({ state: 'not_fixed', keepMark: { kept: false } });
      expect(s.qualityOf(E)).toBe(OWN);
    });

    /** A run of an image from before this order: the same two entries, the new file first. */
    const olderOrder = async (runId: string) => {
      const [a] = (await read(runId)).attempts;
      await t.db.update(episodeFixAttempts).set({ calls: a!.calls.map((c) => (c.kind === 'exchange' ? { ...c, intent: { ...c.intent, files: [...(c.intent.files as unknown[])].reverse() } } : c)) });
    };
    it('also when the open run was saved with the new file first: sent once more, the old one goes first', async () => {
      const runId = await cut();
      await olderOrder(runId);
      expect(await passes(runId)).toMatchObject({ state: 'completed' });
      expect(swaps().map((files) => files.map((f) => [f.path, f.episodeIds]))).toEqual(Array(2).fill([[OLD_PATH, [P]], [P_PATH, [E]]]));
    });
    it('also when that run has to be taken back', async () => {
      const runId = await cut();
      await olderOrder(runId);
      copy();
      expect(await passes(runId)).toMatchObject({ state: 'not_fixed' });
      expect(swaps().at(-1)!.map((f) => [f.path, f.episodeIds])).toEqual([[OLD_PATH, [E]], [P_PATH, [P]]]);
      untouched();
    });
  });

  describe('Sonarr dies inside the exchange, and a scan puts the old file back on the episode without its mark', () => {
    /** One pass sends the exchange, and Sonarr dies inside its first entry, when the old file's record is deleted and not written again yet. A retried copy of the release is there when it is back. */
    const half = async (copy = true) => {
      const runId = await press();
      await before(runId, 'exchanging');
      const job = { queueId: 77, downloadId: nzo('retry9'), title: s.releases[0]!.title, file: { path: '/dl/x/x.mkv', content: s.releases[0]!.content }, sizeLeft: 0, state: 'downloading' } as (typeof s.jobs)[number];
      s.crash = 'inside';
      await advanceEpisodeFixRuns(deps({ maxSteps: 1 }));
      expect([s.holds(E), s.holds(P), s.onDisk('OLD').length]).toEqual([null, 'NEW1', 1]);
      s.restart();
      s.round();
      if (copy) {
        s.rescan();
        expect([s.holds(E), s.qualityOf(E)]).toEqual(['OLD', OWN]);
        s.jobs.push(job);
      }
      return runId;
    };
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

    it('is marked again before anything is decided, and keeps the mark for as long as a copy is there', async () => {
      const runId = await half();
      for (let i = 0; i < 40 && !(await read(runId)).run.finishedAt; i += 1) await pass({ maxSteps: 1 });
      await kept(runId, 'not_fixed');
    });

    it.each(['a stop', 'the switch off', 'both'])('also after %s', async (how) => {
      const runId = await half();
      if (how !== 'the switch off') await stop(runId);
      if (how !== 'a stop') await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
      for (let i = 0; i < 40 && !(await read(runId)).run.finishedAt; i += 1) await pass({ maxSteps: 1 });
      await kept(runId, how === 'the switch off' ? 'not_fixed' : 'stopped');
    });

    it.each([false, true])('also when the worker dies at that write (after it: %s)', async (after) => {
      const runId = await half();
      const dead = s.kill('PUT /episodefile/bulk', after);
      await Promise.race([pass(), dead]);
      await lapse();
      for (let i = 0; i < 40 && !(await read(runId)).run.finishedAt; i += 1) await pass({ maxSteps: 1 });
      await kept(runId, 'not_fixed');
    });

    it.each([false, true])('is marked again also when a scan from before that write takes the mark off once more (the worker dies right after it: %s)', async (dies) => {
      // The name of the file says another quality than its own.
      s.records.find((r) => r.path === OLD_PATH)!.quality = Q('HDTV-720p');
      const runId = await half();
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
      for (let i = 0; i < 40 && !(await read(runId)).run.finishedAt; i += 1) await pass({ maxSteps: 1 });
      await kept(runId, 'not_fixed', 'HDTV-720p');
    });

    it.each([false, true])('goes on with the exchange when no copy is there (after a scan by somebody else: %s)', async (scan) => {
      const runId = await half(false);
      if (scan) s.rescan();
      expect([s.holds(E), s.qualityOf(E)]).toEqual(scan ? ['OLD', OWN] : [null, null]);
      const { run } = await toEnd(runId);
      expect(run.state).toBe('completed');
      expect([s.holds(E), s.qualityOf(E), s.onDisk('OLD')]).toEqual(['NEW1', OWN, []]);
      // Without the scan the exchange itself, sent once more, links the old file with its mark.
      expect(writes()).toEqual(scan ? [[OWN, MARK], [OWN, MARK]] : [[OWN, MARK]]);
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
    ])('is closed by staff, and nothing is written to Sonarr: %s', async (_, change) => {
      const runId = await left();
      change();
      const from = s.sent.length;
      expect((await unmark(runId, { apply: false })).lines.at(-1)).toBe('Nothing was written. Add --apply to close the record of this mark, so that fix-open does not name it any more.');
      expect(await open_()).toEqual([runId]);
      const { done, lines } = await unmark(runId);
      expect([done, lines.at(-1)]).toEqual([true, 'The record of this mark is closed.']);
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

  it('stays, and the ticket of a viewer says so and what to do', async () => {
    const runId = await press({ requesterId: viewer });
    await until(runId, 'downloading');
    s.finish();
    s.jobs.push({ ...s.jobs[0]!, queueId: 5, downloadId: nzo('retry') });
    const { run } = await toEnd(runId);
    const [ticket] = await t.db.select().from(tickets);
    expect(ticket!.id).toBe(run.ticketId);
    expect(`${JSON.stringify(ticket)}${JSON.stringify(await t.db.select().from(ticketReplies))}`).toContain(`fix-unmark --run ${runId} --apply`);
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
