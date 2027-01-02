// DESIGN-055 D-16 decision 16 (OpenProject #1646) — a Fix of a show without a free episode, with the Staging Show. The stand-in Sonarr does what
// the disposable one did on 2027-01-01 (stub-sonarr.ts): an import out of another show's folder deletes the episode's file first.
// One promise is checked after every pass of every test: the old file's bytes are there, whole, until the new file is on the episode.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { appSettings, episodeFixAttempts, episodeFixRuns, fixRequests, ledgerEvents, mediaItems, notificationOutbox, tickets } from '@hnet/db';
import {
  advanceEpisodeFixRuns,
  buildArrClientBundle,
  clearStagingShow,
  episodeFixNextStep,
  getFixStagingShow,
  listEpisodeFixRunsForAPerson,
  listPausedEpisodeFixRuns,
  listTryLater,
  planEpisodeFix,
  pressOnePressFix,
  readEpisodeFixRun,
  readOnePressStatus,
  readStagingShow,
  readStagingShowUser,
  requestEpisodeFixStop,
  setEpisodeFixEngine,
  setFixStagingShow,
  setOnePressFix,
  startEpisodeFix,
  upsertMediaItemsBatch,
  type EpisodeFixEngineDeps,
  type SeerrRequestReader,
} from '../src/index';
import { beginEpisodeFixCall, closeEpisodeFixRun, reserveStagingShow } from '../src/episode-fix-run';
import { folderAnswers } from '../src/fix-staging-show';
import { bootMigratedDb, createUser, type TestDb } from './helpers';
import { nzo, Q, StubSonarr, STAGING, TWO_CLIENTS, type Content, type Release } from './stub-sonarr';

const E = 103;
const S1 = 8801;
const S2 = 8802;
const OLD_PATH = '/tv/Some Show/Season 01/Some Show - S01E03.mkv';
const S1_PATH = '/Hot Show/Hot Show - S01E01.mkv';
const S2_PATH = '/Hot Show/Hot Show - S01E02.mkv';
const MIN = 60_000;

let t: TestDb;
let mediaItemId: string;
let s: StubSonarr;
let clock: number;
/** Off in the tests in which something else than the run takes the old file away. */
let promise = true;

const content = (what: string, size: number, runTime: string | null, o: Partial<Content> = {}): Content => ({ what, size, runTime, ...o });
const release = (n: number, o: Partial<Release> = {}): Release => ({ guid: `g${n}`, title: `Some.Show.S01E03.The.Third.Story.1080p.WEB-DL-NEW${n}`, group: `NEW${n}`, content: content(`NEW${n}`, 2_000_000 + n, '25:00'), ...o });
const setShow = (enabled: boolean) => setFixStagingShow({ db: t.db, actorId: null, set: { enabled, seriesId: STAGING.id, tvdbId: STAGING.tvdbId } });

beforeAll(async () => {
  t = await bootMigratedDb();
  await upsertMediaItemsBatch({
    db: t.db,
    arrKind: 'sonarr',
    items: [{ arrItemId: 77, tvdbId: 1, title: 'Some Show', sortTitle: 'some show', monitored: true, qualityProfileId: 1, qualityProfileName: 'Any', rootFolder: '/tv' }],
  });
  mediaItemId = (await t.db.query.mediaItems.findMany())[0]!.id;
}, 240_000);
afterAll(async () => {
  await t?.stop();
});

/** A show whose every episode has a file. */
function fresh(seasons?: ConstructorParameters<typeof StubSonarr>[0]) {
  s = new StubSonarr(
    seasons ?? {
      1: [
        { n: 1, title: 'The First Story', content: content('ONE', 1_100_000, '21:01') },
        { n: 2, title: 'The Second Story', content: content('TWO', 1_200_000, '22:02') },
        { n: 3, title: 'The Third Story', content: content('OLD', 1_300_000, '23:03') },
        { n: 4, title: 'The Fourth Story', content: content('FOUR', 1_400_000, '24:04') },
      ],
    },
  );
  s.addStaging();
  s.now = () => new Date(clock);
  s.releases = [release(1), release(2), release(3)];
}
/** The same show with two episodes that have no file. */
function withSpares() {
  fresh({
    1: [
      { n: 1, title: 'The First Story', content: content('ONE', 1_100_000, '21:01') },
      { n: 2, title: 'The Second Story', content: content('TWO', 1_200_000, '22:02') },
      { n: 3, title: 'The Third Story', content: content('OLD', 1_300_000, '23:03') },
      { n: 4, title: 'The Fourth Story', content: content('FOUR', 1_400_000, '24:04') },
      { n: 5, title: 'The Fifth Story' },
      { n: 6, title: 'The Sixth Story' },
    ],
  });
}
beforeEach(async () => {
  for (const table of [episodeFixAttempts, episodeFixRuns, ledgerEvents, fixRequests, notificationOutbox, tickets, appSettings]) await t.db.delete(table);
  await setEpisodeFixEngine({ db: t.db, on: true, actorId: null });
  await setShow(true);
  clock = Date.parse('2026-12-29T12:00:00Z');
  promise = true;
  fresh();
});
afterEach(async () => {
  const runs = await t.db.select().from(episodeFixRuns);
  const attempts = await t.db.select().from(episodeFixAttempts);
  // Every delete that reached Sonarr is on record, by id.
  const recorded = new Set([...attempts.flatMap((a) => a.calls), ...runs.flatMap((r) => r.safeCopy?.calls ?? [])].filter((c) => c.kind.startsWith('delete_')).map((c) => `DELETE /episodefile/${String(c.intent.fileId)}`));
  expect(s.sent.filter((x) => x.what.startsWith('DELETE /episodefile/') && !recorded.has(x.what)).map((x) => x.what)).toEqual([]);
  for (const marked of s.markedAtGrab) expect(marked).toContain(E);
  // A run that has ended either left the Staging Show empty, or says that it did not and keeps it from the next one.
  for (const r of runs.filter((x) => x.finishedAt !== null && x.stagingSeriesId !== null)) {
    const empty = ![...s.disk.keys()].some((p) => p.startsWith('/Hot Show/'));
    if (r.stagingClearedAt === null) expect(r.report).toContain('staging-clear');
    else expect(empty).toBe(true);
  }
});

function deps(o: Partial<EpisodeFixEngineDeps> = {}): EpisodeFixEngineDeps {
  const opts = { apiKey: 'test', retryDelayMs: 0, getRetries: 0, fetchImpl: s.fetch } as const;
  return {
    db: t.db,
    arr: buildArrClientBundle({ sonarr: { ...opts, baseUrl: 'http://sonarr' }, radarr: { ...opts, baseUrl: 'http://radarr' }, lidarr: { ...opts, baseUrl: 'http://lidarr' }, bazarr: { ...opts, baseUrl: 'http://bazarr' } }),
    downloadClients: [s.client],
    owner: 'worker',
    lookAgainMs: 2 ** 31 - 1,
    now: () => new Date(clock),
    sleep: async (ms) => {
      clock += ms;
      s.work();
    },
    ...o,
  };
}
const press = async (episodeId = E) => (await startEpisodeFix({ db: t.db, arr: deps().arr, mediaItemId, episodeId, requesterId: null, clientAddresses: [s.client.address], now: new Date(clock) })).runId;
const read = (runId: string) => readEpisodeFixRun({ db: t.db, runId });
/** The old file whole somewhere, or a whole new one on the episode. */
const safe = () => s.onDisk('OLD').length > 0 || (/^NEW/.test(s.holds(E) ?? '') && s.onDisk(s.holds(E)!).length > 0);
async function pass(o: Partial<EpisodeFixEngineDeps> = {}, mayFail = false) {
  const { passes, failed } = await advanceEpisodeFixRuns(deps(o));
  if (!mayFail) expect(failed).toEqual([]);
  clock += 2 * MIN;
  if (promise) expect(safe()).toBe(true);
  s.work();
  s.round();
  if (promise) expect(safe()).toBe(true);
  return passes;
}
async function toEnd(runId: string, max = 900, mayFail = false) {
  for (let i = 0; i < max; i += 1) {
    s.finish();
    await pass({}, mayFail);
    const rec = await read(runId);
    if (rec.run.finishedAt) return rec;
  }
  throw new Error(`still ${(await read(runId)).run.state}`);
}
/** One step at a time until the run is about to do what `state` does. */
async function before(runId: string, state: string, ready: (rec: Awaited<ReturnType<typeof read>>) => boolean = () => true) {
  for (let i = 0; i < 200; i += 1) {
    const rec = await read(runId);
    if (rec.run.state === state && ready(rec)) return rec;
    if (rec.run.finishedAt) throw new Error(`ended ${rec.run.state}: ${rec.run.outcomeReason}`);
    s.finish();
    await pass({ maxSteps: 1 });
  }
  throw new Error(`never reached ${state}`);
}
const lapse = () => t.db.update(episodeFixRuns).set({ leaseUntil: sql`clock_timestamp()` });
const sent = (what: string) => s.sent.filter((x) => x.what.includes(what));
type Import = { importMode: string; files: Array<{ path: string; seriesId: number; episodeIds: number[]; downloadId?: string; quality: { quality: { name: string } } }> };
const imports = () => sent('ManualImport').map((x) => x.body as Import);
const onStaging = () => [...s.disk.keys()].filter((p) => p.startsWith('/Hot Show/')).sort();
const plan = (episodeId = E) => planEpisodeFix({ db: t.db, arr: deps().arr, mediaItemId, episodeId, clientAddresses: [s.client.address], now: new Date(clock) });
/** E is as it was, and nothing of the run is left anywhere. */
function untouched() {
  expect(s.holds(E)).toBe('OLD');
  expect(s.disk.get(OLD_PATH)?.what).toBe('OLD');
  expect(s.qualityOf(E)).toBe('WEBDL-1080p v1 r0');
  expect(onStaging()).toEqual([]);
  expect(s.jobs).toEqual([]);
}
function replaced(by = 'NEW1') {
  expect(s.holds(E)).toBe(by);
  expect(s.onDisk(by)).toEqual([OLD_PATH]);
  expect(s.onDisk('OLD')).toEqual([]);
  expect(s.qualityOf(E)).toBe('WEBDL-1080p v1 r0');
  expect(onStaging()).toEqual([]);
  expect(s.jobs).toEqual([]);
}

describe('the path of decision 16', () => {
  it('copies the old file first, checks the new one on the staging show, puts it on the episode and deletes the safe copy last', async () => {
    const runId = await press();
    const { run, attempts } = await toEnd(runId);
    expect(run).toMatchObject({ state: 'completed', report: null, ticketId: null, stagingSeriesId: STAGING.id, stagingEpisodeIds: [S1], safeEpisodeIds: [S2], stagingSeasonNumber: null });
    expect(run.stagingClearedAt).not.toBeNull();
    replaced();
    expect(attempts.map((a) => [a.outcome, a.calls.map((c) => c.kind)])).toEqual([['used', ['grab', 'look', 'stage', 'exchange', 'rescan', 'look', 'delete_old', 'title_check', 'subtitles']]]);
    expect(attempts[0]!.calls.every((c) => c.result !== undefined)).toBe(true);
    expect(run.safeCopy).toMatchObject({ from: OLD_PATH, file: { path: S2_PATH, size: 1_300_000 }, calls: [{ kind: 'save', result: { complete: true } }] });
    // In this order: the safe copy, the mark, the grab for S1, the new copy onto S1, the exchange.
    expect(s.sent.map((x) => x.what).filter((w) => /ManualImport|release|bulk|DELETE \/episodefile/.test(w))).toEqual(['POST /command ManualImport', 'PUT /episodefile/bulk', 'POST /release', 'POST /command ManualImport', 'POST /command ManualImport', 'PUT /episodefile/bulk', 'DELETE /episodefile/' + String(attempts[0]!.calls.find((c) => c.kind === 'delete_old')!.intent.fileId), 'PUT /episodefile/bulk']);
    expect(sent('POST /release')[0]!.body).toMatchObject({ seriesId: STAGING.id, episodeIds: [S1], shouldOverride: true });
    const [save, stage, swap] = imports();
    expect(save).toMatchObject({ importMode: 'copy', files: [{ path: OLD_PATH, seriesId: STAGING.id, episodeIds: [S2], quality: { quality: { name: 'WEBDL-1080p' } } }] });
    expect(stage).toMatchObject({ importMode: 'auto', files: [{ seriesId: STAGING.id, episodeIds: [S1], downloadId: attempts[0]!.downloadId }] });
    expect(swap).toMatchObject({ importMode: 'move', files: [{ path: S1_PATH, seriesId: 77, episodeIds: [E], quality: { quality: { name: 'WEBDL-1080p' } } }] });
    expect([save!.files[0]!.downloadId, swap!.files[0]!.downloadId]).toEqual([undefined, undefined]);
  });

  it('is not taken with the switch off: the run ends as it does today, and nothing is sent', async () => {
    await setShow(false);
    const { run, attempts } = await toEnd(await press());
    expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: 'Nothing was downloaded: this show has no spare episode where a new copy could be checked first.', stagingSeriesId: null });
    expect(attempts).toEqual([]);
    expect(s.sent).toEqual([]);
  });

  it('is not taken for a show with an episode that has no file, also when that one cannot be used now', async () => {
    withSpares();
    expect((await plan()).place).toMatchObject({ kind: 'spare' });
    for (const id of [105, 106]) s.ep(id).airDateUtc = new Date(clock).toISOString();
    expect((await plan()).place).toMatchObject({ kind: 'none', because: 'later' });
    for (const id of [105, 106]) s.ep(id).airDateUtc = '2020-01-01T00:00:00Z';
    const { run } = await toEnd(await press());
    expect(run).toMatchObject({ state: 'completed', stagingSeriesId: null, safeCopy: null });
    expect(onStaging()).toEqual([]);
  });

  it('gives a file with two episodes two of each, and puts the new copy on both', async () => {
    fresh({ 1: [{ n: 1, title: 'The First Story', content: content('ONE', 1_100_000, '21:01') }, { n: 3, title: 'The Third Story' }, { n: 4, title: 'The Fourth Story' }] });
    s.put([103, 104], content('OLD', 1_300_000, '46:00'));
    s.releases = [release(2, { title: 'Some.Show.S01E03E04.1080p.WEB-DL-PAIR', content: content('NEW2', 2_000_002, '46:00') })];
    const { run } = await toEnd(await press());
    expect(run).toMatchObject({ state: 'completed', stagingEpisodeIds: [8801, 8802], safeEpisodeIds: [8803, 8804] });
    expect([s.holds(103), s.holds(104)]).toEqual(['NEW2', 'NEW2']);
    expect(s.onDisk('OLD')).toEqual([]);
    expect(onStaging()).toEqual([]);
  });

  it('turns a bad copy away and takes the next release, with the same safe copy', async () => {
    s.releases = [release(1, { content: content('NEW1', 2_000_001, '3:00') }), release(2)];
    const { run, attempts } = await toEnd(await press());
    expect(run.state).toBe('completed');
    expect(attempts.map((a) => a.outcome)).toEqual(['rejected', 'used']);
    expect(run.safeCopy!.calls).toHaveLength(1);
    replaced('NEW2');
  });

  it('takes its own things away when no copy can be used: first the download, the mark last but one, then the safe copy', async () => {
    s.releases = [release(1, { content: content('NEW1', 2_000_001, '3:00') })];
    const { run } = await toEnd(await press());
    expect(run).toMatchObject({ state: 'not_fixed' });
    expect(run.stagingClearedAt).not.toBeNull();
    untouched();
    const order = s.sent.map((x) => x.what);
    expect(order.at(-1)).toMatch(/^DELETE .episodefile/);
  });

  it('says in words what it does next, and what the exchange and the delete are', async () => {
    const runId = await press();
    const said = new Set<string>();
    for (let i = 0; i < 100; i += 1) {
      const rec = await read(runId);
      if (rec.run.finishedAt) break;
      said.add(episodeFixNextStep(rec));
      s.finish();
      await pass({ maxSteps: 1 });
    }
    expect([...said].join('\n')).not.toContain('spare episode\n');
    expect([...said].filter((x) => /^[A-Z]{3}/.test(x))).toEqual([expect.stringContaining('THE EXCHANGE: Sonarr deletes the old file'), expect.stringContaining('THE DELETE: scan both shows')]);
  });
});

/** Stop the worker at the n-th write, before Sonarr has it or right after. Counts the writes when `n` is null. */
function stopAt(n: number | null, after: boolean) {
  const real = s.fetch;
  const seen: string[] = [];
  let hit = () => {};
  const stopped = new Promise<void>((resolve) => (hit = resolve));
  s.fetch = (async (input: unknown, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    if (method === 'GET') return real(input as never, init);
    seen.push(`${method} ${new URL(String(input)).pathname}`);
    if (seen.length !== n) return real(input as never, init);
    if (after) await real(input as never, init);
    s.fetch = real;
    hit();
    return new Promise<Response>(() => {});
  }) as typeof fetch;
  return { seen, stopped };
}

describe('a stop', () => {
  it('of the worker before and after every write loses nothing, and the next pass finishes', async () => {
    const { seen } = stopAt(null, false);
    await toEnd(await press());
    const writes = seen.length;
    expect(writes).toBeGreaterThan(10);
    for (let n = 1; n <= writes; n += 1) {
      for (const after of [false, true]) {
        for (const table of [episodeFixAttempts, episodeFixRuns, fixRequests]) await t.db.delete(table);
        fresh();
        const runId = await press();
        const { stopped } = stopAt(n, after);
        for (let i = 0, dead = false; i < 60 && !dead; i += 1) {
          s.finish();
          dead = await Promise.race([pass().then(() => false), stopped.then(() => true)]);
        }
        // Sonarr goes on alone for a day, with a scan of both shows and its housekeeping.
        s.work();
        for (let i = 0; i < 3; i += 1) s.round();
        s.rescan(77);
        s.rescan(STAGING.id);
        s.housekeeping();
        expect(safe()).toBe(true);
        await lapse();
        const { run } = await toEnd(runId);
        expect([n, after, run.state, run.outcomeReason]).toEqual([n, after, 'completed', expect.stringContaining('Replaced with')]);
        replaced();
      }
    }
  }, 240_000);

  it.each([
    ['the old file is deleted and nothing is there yet', () => (s.stopsEmptied = true)],
    ['the old file is deleted, and Sonarr has not written that down', () => (s.stopsEmptied = 'disk')],
    ['only a part of the new file is copied', () => (s.crash = 'cut')],
    ['the new file is moved and not written down', () => (s.crash = 'unrecorded')],
  ])('of Sonarr inside the exchange, when %s', async (what, stops) => {
    const runId = await press();
    await before(runId, 'exchanging');
    stops();
    await pass({ passMs: 60_000 }, true);
    expect(s.down).toBe(true);
    expect(s.onDisk('OLD')).toEqual([S2_PATH]);
    s.restart();
    const { run } = await toEnd(runId, 900, true);
    if (what.startsWith('only a part')) {
      // The stub has that file at the name of the new one, as on two disks. Sonarr does not write over it and links it, so a person looks.
      expect(run).toMatchObject({ state: 'needs_staff', stagingClearedAt: null });
      expect(run.report).toContain(`THE OLD FILE IS SAFE, on the staging show: ${S2_PATH}`);
      expect(s.disk.get(S2_PATH)?.what).toBe('OLD');
    } else {
      expect(run.state).toBe('completed');
      replaced();
    }
  });

  it('inside the exchange with nobody there leaves both files, and a copy that Sonarr finds alone is left for staff', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    s.stopsEmptied = true;
    await pass({ passMs: 60_000 }, true);
    s.restart();
    s.grab('Some.Show.S01E03.720p-OTHER', content('OTHER', 900, '24:00'), [E], 'other');
    s.finish();
    s.round();
    expect(s.holds(E)).toBe('OTHER');
    expect([s.disk.get(S2_PATH)?.what, s.disk.get(S1_PATH)?.what]).toEqual(['OLD', 'NEW1']);
    const { run } = await toEnd(runId, 900, true);
    expect(run).toMatchObject({ state: 'needs_staff', stagingClearedAt: null });
    expect(s.holds(E)).toBe('OTHER');
    expect(s.onDisk('OLD')).toEqual([S2_PATH]);
  });

  it('while the safe copy is made leaves the episode alone, and a part of a copy is never taken for a whole one', async () => {
    for (const crash of ['cut', 'unrecorded'] as const) {
      for (const table of [episodeFixAttempts, episodeFixRuns, fixRequests]) await t.db.delete(table);
      fresh();
      const runId = await press();
      await before(runId, 'choosing');
      s.crash = crash;
      await pass({ passMs: 60_000 }, true);
      expect([s.holds(E), sent('POST /release')]).toEqual(['OLD', []]);
      s.restart();
      const { run } = await toEnd(runId, 900, true);
      if (crash === 'cut') {
        expect(run).toMatchObject({ state: 'not_fixed', stagingClearedAt: null, outcomeReason: expect.stringContaining('safe copy of the old file is not complete') as string });
        // Nobody can tell the part of our copy from somebody else's file, so it stays there.
        expect([sent('POST /release'), sent('DELETE /episodefile/'), s.holds(E), s.qualityOf(E), onStaging()]).toEqual([[], [], 'OLD', 'WEBDL-1080p v1 r0', [S2_PATH]]);
      } else expect(run.state).toBe('completed');
    }
  });
});

describe.each([['Sonarr knows it', true], ['Sonarr still lists the old file', 'disk']] as const)('the way back from an empty episode, when %s', (_, stops) => {
  /** The exchange empties the episode, and the new file is gone. */
  async function emptied() {
    const runId = await press();
    await before(runId, 'exchanging');
    s.stopsEmptied = stops;
    await pass({ passMs: 60_000 }, true);
    s.restart();
    s.disk.delete(S1_PATH);
    expect(s.onDisk('OLD')).toEqual([S2_PATH]);
    return runId;
  }

  it('puts the safe copy on the episode again when the new file is gone, and ends with everything as it was', async () => {
    const runId = await emptied();
    const { run, attempts } = await toEnd(runId, 900, true);
    expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringContaining('put back from its safe copy') as string });
    expect(attempts[0]!.calls.map((c) => c.kind)).toContain('undo');
    expect(imports().at(-1)).toMatchObject({ importMode: 'copy', files: [{ path: S2_PATH, seriesId: 77, episodeIds: [E] }] });
    expect(run.stagingClearedAt).not.toBeNull();
    untouched();
  });

  it('is taken at once when a person asked the run to stop while the episode is empty', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    s.stopsEmptied = stops;
    await pass({ passMs: 60_000 }, true);
    s.restart();
    await requestEpisodeFixStop({ db: t.db, runId, actorId: null });
    const { run } = await toEnd(runId, 900, true);
    expect(run.state).toBe('stopped');
    untouched();
  });

  it('goes on with both switches off: an empty episode is never left because of them', async () => {
    const runId = await emptied();
    await setShow(false);
    await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
    const { run } = await toEnd(runId, 900, true);
    expect(run.state).toBe('not_fixed');
    untouched();
  });

  it('that does not work three times, each after a longer pause, leaves the safe copy and tells staff where it is', async () => {
    const runId = await emptied();
    s.refuse.add('copy');
    const { run, attempts } = await toEnd(runId, 900, true);
    const at = attempts[0]!.calls.filter((c) => c.kind === 'undo').map((c) => Date.parse(c.at));
    expect(at).toHaveLength(3);
    expect([at[1]! - at[0]! >= MIN, at[2]! - at[1]! >= 5 * MIN]).toEqual([true, true]);
    expect(run).toMatchObject({ state: 'needs_staff', stagingClearedAt: null, outcomeReason: expect.stringContaining('The old file is safe on the staging show') as string });
    expect(s.onDisk('OLD')).toEqual([S2_PATH]);
    expect(run.report!.split('\n')[0]).toBe(`THE OLD FILE IS SAFE, on the staging show: ${S2_PATH} (1300000 bytes). It was ${OLD_PATH}.`);
  });
});

it('never says that the current file is still there when only Sonarr lists it, and the disk does not have it', async () => {
  const runId = await press();
  await before(runId, 'exchanging');
  s.disk.delete(OLD_PATH); // Somebody else, outside Sonarr.
  await requestEpisodeFixStop({ db: t.db, runId, actorId: null });
  const { run } = await toEnd(runId, 900, true);
  expect(run).toMatchObject({ state: 'needs_staff', stagingClearedAt: null, outcomeReason: expect.stringContaining('was not seen on the disk') as string });
  expect(run.report!.split('\n')[0]).toContain(`THE OLD FILE IS SAFE, on the staging show: ${S2_PATH}`);
  expect(run.report).not.toContain('The current file is still there');
  expect(s.onDisk('OLD')).toEqual([S2_PATH]);
});

/** Removed in Sonarr without its files, which is the usual way. */
const showLeavesSonarr = () => {
  const at = s.staging!.path;
  s.staging = null;
  s.records = s.records.filter((x) => !x.path.startsWith(`${at}/`));
  s.episodes = s.episodes.filter((e) => e.seriesId !== STAGING.id);
};
const clearing = (runId: string, o: { apply: boolean; giveUp?: string[] }) => clearStagingShow({ db: t.db, arr: deps().arr, downloadClients: [s.client], runId, now: new Date(clock), ...o });

describe('the disk goes away at the moment of the exchange: Sonarr has deleted the old file and cannot write the new one', () => {
  const DAY = 24 * 60;
  let viewer: string;
  beforeAll(async () => {
    viewer = (await createUser(t.db)).id;
  });
  const away = (on: boolean) => {
    s.folderGone = on;
    if (on) s.refuse.add('copy');
    else s.refuse.delete('copy');
  };
  const calls = async (runId: string) => (await read(runId)).attempts.at(-1)!.calls.filter((c) => c.kind === 'exchange' || c.kind === 'undo').map((c) => c.kind);
  /** The run is at the exchange, and the disk goes with it: for some minutes, or until the test brings it back. */
  async function gone(minutes?: number) {
    await setOnePressFix({ db: t.db, on: true, actorId: null });
    const { runId } = await startEpisodeFix({ db: t.db, arr: deps().arr, mediaItemId, episodeId: E, requesterId: viewer, clientAddresses: [s.client.address], now: new Date(clock) });
    await before(runId, 'exchanging');
    promise = false;
    const real = s.fetch;
    let from = clock;
    const back = (async (input: unknown, init: RequestInit = {}) => {
      if (clock - from >= minutes! * MIN) {
        away(false);
        s.fetch = real;
      }
      return real(input as never, init);
    }) as typeof fetch;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      if (init.method === 'POST' && String(init.body ?? '').includes('ManualImport')) {
        away(true);
        from = clock;
        s.fetch = minutes === undefined ? real : back;
      }
      return real(input as never, init);
    }) as typeof fetch;
    await pass({ passMs: 1_000 }, true);
    return { runId, from };
  }
  const page = async () => (await readOnePressStatus({ db: t.db, arr: deps().arr, mediaItemId, userId: viewer, userIsAdmin: false, now: new Date(clock) })).runs[0]!;

  it.each([['12 seconds', 0.2], ['3 minutes', 3]])('for %s: nothing is sent meanwhile, and then the new file goes on', async (_, minutes) => {
    const { runId, from } = await gone(minutes);
    const { run, attempts } = await toEnd(runId, 900, true);
    expect(run).toMatchObject({ state: 'completed', report: null, ticketId: null });
    const at = attempts[0]!.calls.filter((c) => c.kind === 'exchange' || c.kind === 'undo').map((c) => [c.kind, Date.parse(c.at) >= from + minutes * MIN]);
    expect(at).toEqual([['exchange', false], ['exchange', true]]);
    replaced();
  });

  it('for an hour: staff hear of it once, the viewer reads nothing that is not true, and then the new file goes on', async () => {
    const { runId, from } = await gone();
    const said: string[] = [(await page()).text];
    while (clock - from < 60 * MIN) {
      await pass({ passMs: 1_000 }, true);
      expect([s.holds(E), await calls(runId)]).toEqual([null, ['exchange']]);
      said.push((await page()).text);
      if (clock - from < 45 * MIN) expect((await read(runId)).run.report).toBeNull();
    }
    expect([...new Set(said)]).toEqual(['Swapping it in.', "This takes longer than usual. We're still on it."]);
    const { run } = await read(runId);
    expect(run.report).toContain('THE EPISODE HAS NO FILE just now');
    expect(run.report).toContain(`The safe copy of the old file was put on the staging show: ${S2_PATH} (1300000 bytes)`);
    expect(await listEpisodeFixRunsForAPerson(t.db, new Date(clock))).toMatchObject([{ runId, state: 'exchanging', why: ['overdue'] }]);
    const all = await t.db.select().from(tickets);
    expect(all.map((x) => x.body)).toEqual([expect.stringContaining('This episode has no file just now') as string]);
    expect(all[0]!.body).not.toMatch(/sonarr|staging|safe copy|Hot |\.mkv|bytes/i);
    away(false);
    expect((await toEnd(runId, 900, true)).run.state).toBe('completed');
    expect(await calls(runId)).toEqual(['exchange', 'exchange']);
    expect(await listEpisodeFixRunsForAPerson(t.db, new Date(clock))).toEqual([]);
    replaced();
  });

  it('for three days: staff hear of it once in the first hour, and after two days the run ends with both files where they were', async () => {
    const { runId, from } = await gone();
    let told = 0;
    while (!(await read(runId)).run.finishedAt) {
      await pass({ passMs: 1_000 }, true);
      if (told === 0 && (await read(runId)).run.report !== null) told = clock - from;
      // Looked at every 15 minutes, and after that every two hours, as far as this test goes.
      clock += (told === 0 ? 13 : 118) * MIN;
      if (!(await read(runId)).run.finishedAt) expect((await t.db.select().from(tickets)).length).toBe(told === 0 ? 0 : 1);
      expect(await calls(runId)).toEqual(['exchange']);
    }
    const { run } = await read(runId);
    expect([told >= 45 * MIN && told < 70 * MIN, clock - from > 2 * DAY * MIN, clock - from < 2.2 * DAY * MIN]).toEqual([true, true, true]);
    expect(run).toMatchObject({ state: 'needs_staff', stagingClearedAt: null, outcomeReason: expect.stringContaining('for two days the folder of its show or the one with the safe copy could not be read') as string });
    expect(run.report).toContain(`It is not known whether the safe copy of the old file is still there: ${S2_PATH}`);
    expect((await page()).text).toBe("This one needs a person to finish it. We've told the staff.");
    // Nobody may take an unreadable folder for an empty one.
    showLeavesSonarr();
    await expect(clearing(runId, { apply: true })).rejects.toThrow('The folder of the staging show could not be read: /Hot Show');
    expect(await readStagingShowUser(t.db)).not.toBeNull();
    away(false);
    expect(onStaging()).toEqual([S1_PATH, S2_PATH]);
  });

  it('the new file is lost with it: the old one goes back once the disk is there again', async () => {
    const { runId } = await gone();
    for (let i = 0; i < 5; i += 1) await pass({ passMs: 1_000 }, true);
    s.disk.delete(S1_PATH);
    expect(await calls(runId)).toEqual(['exchange']);
    away(false);
    expect((await toEnd(runId, 900, true)).run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringContaining('put back from its safe copy') as string });
    untouched();
  });

  it('it goes again at each way back: such a try does not count, and the pauses get longer', async () => {
    const { runId } = await gone();
    await pass({ passMs: 1_000 }, true);
    s.disk.delete(S1_PATH);
    away(false);
    const real = s.fetch;
    let times = 0;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      if (init.method === 'POST' && String(init.body ?? '').includes('ManualImport') && (times += 1) <= 4) away(true);
      return real(input as never, init);
    }) as typeof fetch;
    for (let i = 0; i < 100 && times < 5; i += 1) {
      await pass({ passMs: 1_000 }, true);
      await pass({ passMs: 1_000 }, true);
      away(false);
    }
    const { run, attempts } = await toEnd(runId, 900, true);
    expect(run.state).toBe('not_fixed');
    const at = attempts[0]!.calls.filter((c) => c.kind === 'undo').map((c) => Date.parse(c.at));
    expect(at.map((x, i) => (i === 0 ? 0 : (x - at[i - 1]!) / MIN)).map((m, i) => m >= [0, 1, 5, 15, 30][i]!)).toEqual([true, true, true, true, true]);
    untouched();
  });

  it('the staging show is taken out of Sonarr meanwhile: the old file goes back from the folder, and staff clear that', async () => {
    const { runId } = await gone();
    await pass({ passMs: 1_000 }, true);
    showLeavesSonarr();
    away(false);
    const { run } = await toEnd(runId, 900, true);
    expect([run.state, s.holds(E), s.disk.get(OLD_PATH)?.what]).toEqual(['not_fixed', 'OLD', 'OLD']);
    expect(run.stagingClearedAt).toBeNull();
    // Both are of this run, and Sonarr cannot delete them any more.
    expect(await clearing(runId, { apply: true })).toMatchObject({ cleared: false, deletes: [], leaves: [], ownUnlisted: [{ path: S2_PATH, size: 1_300_000 }, { path: S1_PATH }] });
    s.disk.delete(S1_PATH);
    s.disk.delete(S2_PATH);
    expect(await clearing(runId, { apply: true })).toMatchObject({ cleared: true });
  });

  it('Sonarr itself is away for an hour after it has emptied the episode: staff hear that nobody can see it', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    promise = false;
    s.stopsEmptied = true;
    await pass({ passMs: 60_000 }, true);
    for (let i = 0; i < 31; i += 1) await pass({ passMs: 1_000 }, true);
    const { run } = await read(runId);
    expect(run.report).toContain('Nobody can see just now whether the episode has a file');
    expect(run.report).not.toContain('spare episode');
    s.restart();
    expect((await toEnd(runId, 900, true)).run.state).toBe('completed');
  });

  it('a folder that is empty and the one above it is not can be read; with nothing above it either, it cannot', async () => {
    const disk = (at: Record<string, string[]>) => ({ listFolder: async (p: string) => ({ directories: at[p] ?? [], files: [] }) }) as never;
    expect(await folderAnswers(disk({ '/media/tv': ['/media/tv/Other'] }), '/media/tv/Some Show/')).toBe(true);
    expect(await folderAnswers(disk({}), '/media/tv/Some Show')).toBe(false);
  });
});

describe('the staging show leaves Sonarr before a safe copy is on record', () => {
  const free = async (runId: string) => {
    expect(await readStagingShowUser(t.db)).toBeNull();
    await setFixStagingShow({ db: t.db, actorId: null, set: { enabled: false, seriesId: null, tvdbId: null } });
    expect((await closeEpisodeFixRun({ db: t.db, runId, by: 'x', apply: true } as never)).closes).not.toContain('staging_show');
  };
  it('nothing was sent: the run frees the show by itself, and nobody reads of a safe copy', async () => {
    const runId = await press();
    await before(runId, 'choosing');
    showLeavesSonarr();
    const { run } = await toEnd(runId, 900, true);
    expect(run).toMatchObject({ state: 'not_fixed', stagingFolder: STAGING.path, safeCopy: null });
    expect(run.stagingClearedAt).not.toBeNull();
    expect(`${run.outcomeReason} ${run.report}`).not.toMatch(/safe copy|staging-clear/);
    await free(runId);
    untouched();
  });
  it('a copy was asked for and not read back: staff are told what lies in the folder, and clear it once it is empty', async () => {
    const runId = await press();
    await before(runId, 'choosing', ({ run }) => (run.safeCopy?.calls.length ?? 0) > 0);
    showLeavesSonarr();
    const { run } = await toEnd(runId, 900, true);
    expect(run).toMatchObject({ state: 'not_fixed', stagingClearedAt: null, safeCopy: { file: null } });
    await expect(closeEpisodeFixRun({ db: t.db, runId, apply: true } as never)).rejects.toThrow('left something on the staging show, or nobody could look there');
    expect(await clearing(runId, { apply: true })).toMatchObject({ cleared: false, deletes: [], leaves: [], ownUnlisted: [{ path: S2_PATH, size: 1_300_000 }] });
    s.disk.delete(S2_PATH);
    expect(await clearing(runId, { apply: true })).toMatchObject({ cleared: true, episodeHas: { path: OLD_PATH } });
    await free(runId);
    untouched();
  });
});

it('the staging show has left Sonarr and its files stay: the report finds the safe copy on the disk', async () => {
  const runId = await press();
  await before(runId, 'exchanging');
  promise = false;
  s.disk.delete(OLD_PATH);
  s.put([E], content('STRANGER', 5_000, '20:00'));
  showLeavesSonarr();
  const { run } = await toEnd(runId, 900, true);
  expect(run.report!.split('\n')[0]).toBe(`THE OLD FILE IS SAFE, in the folder of the staging show, which is no longer in Sonarr: ${S2_PATH} (1300000 bytes). It was ${OLD_PATH}.`);
  expect(`${run.outcomeReason} ${run.report}`).not.toMatch(/not there any more|is NOT on the staging show/);
});

it('the report of a run past its end names the safe copy, and no spare episode', async () => {
  const runId = await press();
  await before(runId, 'cleaning');
  s.grab('Some.Show.S01E03.720p-THEIRS', content('THEIRS', 9_000, '1:00'), [E], nzo('theirs'));
  await t.db.update(episodeFixRuns).set({ deadlineAt: new Date(clock - 61 * MIN) }).where(eq(episodeFixRuns.id, runId));
  await pass();
  const { run } = await read(runId);
  expect(run.finishedAt).toBeNull();
  expect(run.report).toContain('This Fix should have ended by');
  expect(run.report).toContain(`The safe copy of the old file was put on the staging show: ${S2_PATH} (1300000 bytes)`);
  expect(run.report).not.toMatch(/spare episode|without a place/);
});

it('staging-clear gives up only what is named, and lists every further file', async () => {
  const runId = await press();
  await before(runId, 'exchanging');
  promise = false;
  s.disk.delete(OLD_PATH);
  s.put([E], content('STRANGER', 5_000, '20:00'));
  // Ended by hand, with both of its files there.
  await t.db.update(episodeFixRuns).set({ state: 'needs_staff', finishedAt: new Date(clock), leaseOwner: null, leaseKnows: null, leaseUntil: null }).where(eq(episodeFixRuns.id, runId));
  s.grab('Some.Show.S01E03.720p-THEIRS', content('THEIRS', 9_000, '1:00'), [E], nzo('theirs'));
 
  await expect(clearing(runId, { apply: true })).rejects.toThrow(`name each file: --give-up "${S2_PATH}" --give-up "${S1_PATH}"`);
  await expect(clearing(runId, { apply: true, giveUp: [S2_PATH] })).rejects.toThrow(`This would also delete "${S1_PATH}" (2000001 bytes). Nothing was deleted.`);
  expect(onStaging()).toEqual([S1_PATH, S2_PATH]);
  expect(await clearing(runId, { apply: true, giveUp: [S2_PATH, S1_PATH] })).toMatchObject({ cleared: true });
  s.sent = s.sent.filter((x) => !x.what.startsWith('DELETE /episodefile/'));
});

it("the staging show's switch goes off between the last look and the record of a step: that step is not recorded, so it is not sent", async () => {
  const runId = await press();
  await before(runId, 'grabbing');
  await t.db.update(episodeFixRuns).set({ leaseOwner: 'worker', leaseKnows: 'worker', leaseUntil: sql`clock_timestamp() + interval '1 day'` }).where(eq(episodeFixRuns.id, runId));
  await setShow(false);
  const begin = () => beginEpisodeFixCall({ db: t.db, runId, owner: 'worker', kind: 'grab', intent: {}, forward: true });
  await expect(begin()).rejects.toMatchObject({ code: 'EPISODE_FIX_HELD_BACK' });
  expect((await read(runId)).current!.calls).toEqual([]);
  await setShow(true);
  await begin();
  expect((await read(runId)).current!.calls.map((c) => c.kind)).toEqual(['grab']);
});

describe('a size that is not the exact one', () => {
  const resize = (path: string, size: number, what = s.disk.get(path)!.what) => {
    const c = { ...s.disk.get(path)!, size, what };
    s.disk.set(path, c);
    for (const r of s.records) if (r.path === path) Object.assign(r, { size, what: c });
  };

  it('of the safe copy, when it is read back: nothing is downloaded, and the short copy is left for staff', async () => {
    const runId = await press();
    await before(runId, 'choosing', ({ run }) => (run.safeCopy?.calls.length ?? 0) > 0);
    resize(S2_PATH, 900, 'PART');
    const { run } = await toEnd(runId);
    expect(run).toMatchObject({ state: 'not_fixed', stagingClearedAt: null });
    expect([sent('POST /release'), sent('DELETE /episodefile/')]).toEqual([[], []]);
    expect([s.holds(E), s.qualityOf(E), onStaging()]).toEqual(['OLD', 'WEBDL-1080p v1 r0', [S2_PATH]]);
  });

  it('of the safe copy on the disk alone: Sonarr has the right size written down, and it does not count', async () => {
    const runId = await press();
    await before(runId, 'choosing', ({ run }) => (run.safeCopy?.calls.length ?? 0) > 0);
    s.disk.set(S2_PATH, { ...s.disk.get(S2_PATH)!, size: 900, what: 'PART' });
    const { run } = await toEnd(runId);
    expect(run.state).toBe('not_fixed');
    expect(sent('POST /release')).toEqual([]);
    expect(s.holds(E)).toBe('OLD');
  });

  it.each(['downloading', 'exchanging'])('of the safe copy later on, in %s: the two files are not exchanged', async (state) => {
    const runId = await press();
    await before(runId, state);
    resize(S2_PATH, 1_300_001, 'CHANGED');
    const { run } = await toEnd(runId);
    expect(run).toMatchObject({ state: 'not_fixed', stagingClearedAt: null });
    expect(run.outcomeReason).toContain('safe copy of the old file is not on the staging show any more');
    expect(s.holds(E)).toBe('OLD');
    expect(s.disk.get(OLD_PATH)?.what).toBe('OLD');
    // It is not the run's own any more, so it stays for staff to look at.
    expect(s.disk.get(S2_PATH)?.what).toBe('CHANGED');
  });

  it('of the safe copy on the disk right before the exchange: the episode keeps its file', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    s.disk.set(S2_PATH, { ...s.disk.get(S2_PATH)!, size: 900, what: 'PART' });
    for (let i = 0; i < 20; i += 1) await pass();
    expect(imports()).toHaveLength(2);
    expect(s.holds(E)).toBe('OLD');
    clock += 25 * 60 * MIN;
    expect((await toEnd(runId)).run.state).toBe('not_fixed');
    expect(s.holds(E)).toBe('OLD');
  });

  it('of the new copy on the staging show: it is not put on the episode', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    resize(S1_PATH, 77, 'PART');
    const { run } = await toEnd(runId);
    expect(run).toMatchObject({ state: 'not_fixed', stagingClearedAt: null });
    expect(s.holds(E)).toBe('OLD');
  });

  it('of the new file on the episode: nothing is deleted, and the safe copy stays', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    resize(OLD_PATH, 77, 'PART');
    const { run } = await toEnd(runId);
    expect(run).toMatchObject({ state: 'needs_staff', stagingClearedAt: null });
    expect(s.onDisk('OLD')).toEqual([S2_PATH]);
    expect(sent('DELETE /episodefile/')).toEqual([]);
  });

  it('of the safe copy before the last step: it is not deleted', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    resize(S2_PATH, 77, 'PART');
    const { run } = await toEnd(runId);
    expect(run).toMatchObject({ state: 'needs_staff', stagingClearedAt: null });
    expect(sent('DELETE /episodefile/')).toEqual([]);
    expect(s.holds(E)).toBe('NEW1');
  });

  it('of the new file on the disk right before the last step: Sonarr still lists it, and the safe copy is not deleted', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    expect(s.holds(E)).toBe('NEW1');
    // A scan that reports success and has looked at nothing, and the file is gone from the disk.
    s.refuse.add('scan');
    s.disk.delete(OLD_PATH);
    for (let i = 0; i < 5; i += 1) await pass();
    expect([(await read(runId)).run.state, s.onDisk('OLD')]).toEqual(['cleaning', [S2_PATH]]);
    clock += 25 * 60 * MIN;
    const { run } = await toEnd(runId, 20);
    expect(run).toMatchObject({ state: 'needs_staff', stagingClearedAt: null, outcomeReason: expect.stringContaining('Sonarr to see the new file on the disk') as string });
    expect(run.report!.split('\n')[0]).toContain(`THE OLD FILE IS SAFE, on the staging show: ${S2_PATH}`);
    expect(s.onDisk('OLD')).toEqual([S2_PATH]);
  });

  it('of both files the same: they are not exchanged, because nobody could tell them apart', async () => {
    s.releases = [release(1, { content: content('NEW1', 1_300_000, '25:00') })];
    const { run } = await toEnd(await press());
    expect(run.state).toBe('not_fixed');
    untouched();
  });
});

describe('a file of somebody else', () => {
  const stranger = () => content('STRANGER', 5_000, '20:00');

  it.each([
    ['S1', S1],
    ['S2', S2],
  ])('on %s before the run starts: no run uses the staging show', async (_name, at) => {
    s.put([at], stranger());
    expect((await plan()).place).toMatchObject({ kind: 'none', because: 'staging', why: expect.stringContaining('It is not empty') as string });
  });

  it('on S2, which came before the safe copy was sent: nothing is copied or downloaded', async () => {
    const runId = await press();
    await before(runId, 'choosing');
    s.put([S2], stranger());
    const { run } = await toEnd(runId);
    expect(run).toMatchObject({ state: 'not_fixed', stagingClearedAt: null });
    expect([imports(), sent('POST /release')]).toEqual([[], []]);
    expect(s.disk.get(S2_PATH)?.what).toBe('STRANGER');
    expect(s.holds(E)).toBe('OLD');
  });

  it('on S1, which came after the safe copy: nothing is downloaded, and the file stays', async () => {
    const runId = await press();
    await before(runId, 'grabbing', ({ run }) => run.safeCopy?.file != null);
    s.put([S1], stranger());
    const { run } = await toEnd(runId);
    expect(run).toMatchObject({ state: 'not_fixed', stagingClearedAt: null });
    expect(sent('POST /release')).toEqual([]);
    expect(s.disk.get(S1_PATH)?.what).toBe('STRANGER');
    expect(onStaging()).toEqual([S1_PATH]);
    expect(s.holds(E)).toBe('OLD');
  });

  it('on S1 while the download runs: it stays, and the run ends without our copy', async () => {
    const runId = await press();
    await before(runId, 'downloading');
    s.put([S1], stranger());
    const { run } = await toEnd(runId);
    expect(run).toMatchObject({ state: 'not_fixed', stagingClearedAt: null });
    expect(onStaging()).toEqual([S1_PATH]);
    expect(s.holds(E)).toBe('OLD');
  });

  it.each(['downloading', 'exchanging'])('on E in %s: the safe copy of the old file stays, and staff read where it is', async (state) => {
    const runId = await press();
    await before(runId, state);
    s.disk.delete(OLD_PATH);
    s.put([E], stranger());
    const { run } = await toEnd(runId);
    expect(run).toMatchObject({ state: 'superseded', stagingClearedAt: null });
    expect(run.report).toContain(`THE OLD FILE IS SAFE, on the staging show: ${S2_PATH}`);
    expect(onStaging()).toEqual([S2_PATH]);
    expect(s.holds(E)).toBe('STRANGER');
  });

  it('on E after the exchange: nothing is deleted', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    s.disk.delete(OLD_PATH);
    s.put([E], stranger());
    const { run } = await toEnd(runId);
    expect(run).toMatchObject({ state: 'needs_staff', stagingClearedAt: null });
    expect(onStaging()).toEqual([S2_PATH]);
    expect(sent('DELETE /episodefile/')).toEqual([]);
  });

  it("at the new file's name on the disk: Sonarr deletes the old file and takes nothing in, and the file there is left for staff", async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    s.nameFor = ((real) => (ids: number[], q?: ReturnType<typeof Q>) => (ids[0] === E ? '/tv/Some Show/Season 01/Some Show - S01E03 v2.mkv' : real.call(s, ids, q)))(s.nameFor);
    s.disk.set('/tv/Some Show/Season 01/Some Show - S01E03 v2.mkv', stranger());
    const { run } = await toEnd(runId, 900, true);
    expect(run).toMatchObject({ state: 'needs_staff', stagingClearedAt: null });
    expect(s.onDisk('OLD')).toEqual([S2_PATH]);
  });
});

describe('the switch', () => {
  it.each(['choosing', 'grabbing', 'staging', 'exchanging', 'cleaning'])('turned off in %s: the run waits where it is and says so, and goes on when it is on again', async (state) => {
    const runId = await press();
    await before(runId, state);
    await setShow(false);
    const files = [...s.disk.entries()].map(([p, c]) => [p, c.what]);
    const writes = s.sent.length;
    for (let i = 0; i < 5; i += 1) await pass();
    expect((await read(runId)).run.state).toBe(state);
    expect([...s.disk.entries()].map(([p, c]) => [p, c.what])).toEqual(files);
    expect(s.sent.slice(writes).filter((x) => !/RescanSeries|RefreshMonitoredDownloads/.test(x.what))).toEqual([]);
    expect((await listPausedEpisodeFixRuns(t.db, new Date(clock))).map((r) => r.runId)).toEqual([runId]);
    await setShow(true);
    expect((await toEnd(runId)).run.state).toBe('completed');
    replaced();
  });

  it('turned off before the exchange ends the run at its deadline, and takes everything away', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    await setShow(false);
    clock += 25 * 60 * MIN;
    const { run } = await toEnd(runId);
    expect(run.state).toBe('not_fixed');
    untouched();
  });

  it('off and a run of a spare episode: that one does not wait', async () => {
    await setShow(false);
    withSpares();
    expect((await toEnd(await press())).run).toMatchObject({ state: 'completed', stagingSeriesId: null });
  });
});

describe('one run at a time', () => {
  /** A second show without a free episode is not in the stub: two episodes of one show wait for each other anyway, so the other run is written down. */
  async function otherRun(o: Partial<typeof episodeFixRuns.$inferInsert> = {}) {
    const runId = await press(101);
    await t.db.update(episodeFixRuns).set({ seriesId: 99, stagingSeriesId: STAGING.id, stagingEpisodeIds: [S1], safeEpisodeIds: [S2], leaseOwner: 'x', leaseKnows: 'x', leaseUntil: sql`clock_timestamp() + interval '1 day'`, ...o }).where(eq(episodeFixRuns.id, runId));
    return runId;
  }

  it('waits for a run that uses the staging show, sends nothing meanwhile, and starts when that one has cleared it', async () => {
    const other = await otherRun();
    const [item] = await t.db.insert(mediaItems).values({ arrKind: 'sonarr', arrItemId: 99, tvdbId: 9, title: 'Third Show', sortTitle: 'third show', monitored: true, qualityProfileId: 1, qualityProfileName: 'Any', rootFolder: '/tv' }).returning();
    await t.db.update(episodeFixRuns).set({ mediaItemId: item!.id }).where(eq(episodeFixRuns.id, other));
    expect((await plan()).place).toMatchObject({ kind: 'show', inUseBy: other });
    const runId = await press();
    const passes = [];
    for (let i = 0; i < 4; i += 1) passes.push(...(await pass()));
    expect(passes.map((p) => p.waiting)).toContain('the staging show, which another Fix is using');
    expect(s.sent).toEqual([]);
    await t.db.update(episodeFixRuns).set({ stagingClearedAt: new Date(), finishedAt: new Date(), state: 'completed', leaseOwner: null, leaseKnows: null }).where(eq(episodeFixRuns.id, other));
    expect((await toEnd(runId)).run.state).toBe('completed');
    await t.db.delete(episodeFixRuns).where(eq(episodeFixRuns.id, other));
    await t.db.delete(fixRequests).where(eq(fixRequests.mediaItemId, item!.id));
    await t.db.delete(mediaItems).where(eq(mediaItems.id, item!.id));
  });

  const own = (runId: string) => t.db.update(episodeFixRuns).set({ leaseOwner: 'worker', leaseKnows: 'worker', leaseUntil: sql`clock_timestamp() + interval '1 day'` }).where(eq(episodeFixRuns.id, runId));

  it('the run that took the show between the plan and the save keeps it, and the other one is told who has it', async () => {
    const runId = await press();
    const other = await otherRun();
    await own(runId);
    const take = reserveStagingShow({ db: t.db, runId, owner: 'worker', seriesId: STAGING.id, folder: STAGING.path, stagingEpisodeIds: [S1], safeEpisodeIds: [S2] });
    await expect(take).rejects.toMatchObject({ code: 'STAGING_SHOW_IN_USE', by: { runId: other, open: true } });
    expect((await read(runId)).run).toMatchObject({ state: 'diagnosing', stagingSeriesId: null });
  });

  it('a run that checks its copies on a spare episode cannot take the show after its first release, nor the other way round', async () => {
    withSpares();
    const runId = await press();
    await before(runId, 'downloading');
    await own(runId);
    await expect(reserveStagingShow({ db: t.db, runId, owner: 'worker', seriesId: STAGING.id, folder: STAGING.path, stagingEpisodeIds: [S1], safeEpisodeIds: [S2] })).rejects.toThrow('cannot take the staging show');
    expect((await read(runId)).run.stagingSeriesId).toBeNull();
    await lapse();
    await toEnd(runId);
  });

  it('the database itself refuses a second one, whatever the code says', async () => {
    const runId = await press();
    await otherRun();
    await expect(t.db.update(episodeFixRuns).set({ stagingSeriesId: STAGING.id }).where(eq(episodeFixRuns.id, runId))).rejects.toMatchObject({ constraint: 'episode_fix_runs_staging_show_uq' });
  });

  it('the database refuses a run to an image that does not know this path', async () => {
    const runId = await press();
    await before(runId, 'grabbing');
    await expect(t.db.execute(sql`UPDATE episode_fix_runs SET lease_owner = 'an older image' WHERE id = ${runId}`)).rejects.toMatchObject({ constraint: 'episode_fix_runs_lease_knows' });
    await t.db.execute(sql`UPDATE episode_fix_runs SET lease_owner = NULL WHERE id = ${runId}`);
  });

  it('none starts after one that left its safe copy, until staff have put the episode right and cleared it', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    s.disk.delete(OLD_PATH);
    s.put([E], content('STRANGER', 5_000, '20:00'));
    await toEnd(runId);
    expect(await listEpisodeFixRunsForAPerson(t.db, new Date(clock))).toMatchObject([{ runId, why: ['needs_staff', 'staging_show'] }]);
    expect((await plan(101)).place).toMatchObject({ kind: 'none', because: 'staging', why: expect.stringContaining('staging-clear') as string });
    expect((await readStagingShowUser(t.db))?.run.id).toBe(runId);

    const arr = deps().arr;
    const dry = await clearStagingShow({ db: t.db, arr, downloadClients: [s.client], runId, apply: false });
    expect(dry).toMatchObject({ cleared: false, deletes: [{ path: S2_PATH, size: 1_300_000 }], leaves: [], episodeHas: { path: OLD_PATH, size: 5_000 } });
    expect(onStaging()).toEqual([S2_PATH]);
    promise = false; // From here on the person decides.
    await setEpisodeFixEngine({ db: t.db, on: true, actorId: null });
    const done = await clearStagingShow({ db: t.db, arr, downloadClients: [s.client], runId, apply: true });
    expect(done).toMatchObject({ cleared: true });
    expect(onStaging()).toEqual([]);
    expect(await readStagingShowUser(t.db)).toBeNull();
    expect((await plan(101)).place).toMatchObject({ kind: 'show', inUseBy: null });
    // It is not in this test's records of the run's own deletes.
    s.sent = s.sent.filter((x) => !x.what.startsWith('DELETE /episodefile/'));
  });

  it('staging-clear deletes nothing while the episode has no file, and leaves a file that is not ours', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    s.disk.delete(OLD_PATH);
    s.put([E], content('STRANGER', 5_000, '20:00'));
    await toEnd(runId);
    const arr = deps().arr;
    s.disk.delete(OLD_PATH);
    s.rescan();
    await expect(clearStagingShow({ db: t.db, arr, downloadClients: [s.client], runId, apply: true })).rejects.toThrow('has no file');
    s.put([E], content('STRANGER', 5_000, '20:00'));
    s.put([8805], content('WHOSE', 6_000, '20:00'));
    const left = await clearStagingShow({ db: t.db, arr, downloadClients: [s.client], runId, apply: true });
    expect(left).toMatchObject({ cleared: false, leaves: [{ path: '/Hot Show/Hot Show - S01E05.mkv' }] });
    expect(onStaging()).toEqual(['/Hot Show/Hot Show - S01E05.mkv']);
    s.sent = s.sent.filter((x) => !x.what.startsWith('DELETE /episodefile/'));
  });
});

/**
 * The rule of the owner's coordinator (OpenProject #1646): the safe copy goes only when the episode holds the file it should AND nothing else waits
 * for the episode. On the rig Sonarr took a rival over the old file half a second after the run had let it go and deleted the safe copy.
 */
describe('another download for the episode', () => {
  const TITLE = 'Some.Show.S01E03.720p-THEIRS';
  const theirs = (o: Partial<(typeof s.jobs)[number]> = {}) =>
    void s.jobs.push({ queueId: 70, downloadId: nzo('theirs'), title: TITLE, file: { path: `/dl/theirs/${TITLE}.mkv`, content: content('THEIRS', 9_000, '1:00') }, sizeLeft: 0, state: 'done', agedOut: true, ...o });
  /** Somebody searched in Sonarr: it lists that one, and takes it as soon as it is done and is an upgrade. */
  const grabbed = (reads?: string) => {
    s.grab(TITLE, content('THEIRS', 9_000, '1:00', reads ? { reads } : {}), [E], nzo('theirs'));
    s.finish(TITLE);
  };
  /** Of a worse quality than either file, so Sonarr tries it every minute and never takes it. */
  const stuck = () => grabbed('HDTV-720p');
  const waiting = () => s.jobs.some((j) => j.downloadId === nzo('theirs'));
  /** The client that has this show's downloads. */
  const OURS = TWO_CLIENTS === 'second' ? 2 : 1;
  /** What may be after the safe copy was read back: the old bytes are somewhere, or the checked new file is on the episode and nothing waits for it. */
  const kept = () => s.onDisk('OLD').length > 0 || (/^NEW/.test(s.holds(E) ?? '') && s.onDisk(s.holds(E)!).length > 0 && !waiting());
  const keptItFor = (why: RegExp) => ({ state: 'needs_staff', stagingClearedAt: null, outcomeReason: expect.stringMatching(new RegExp(`The safe copy of the old file was kept \\(${S2_PATH.replaceAll('/', '.')}\\), because ${why.source}`)) as string });

  it.each([true, false])('a stop after every step to the very end, with a rival that arrives there (%s), never loses the old file from the safe copy on', async (rival) => {
    const table: string[] = [];
    for (let n = 1; ; n += 1) {
      for (const each of [episodeFixAttempts, episodeFixRuns, fixRequests]) await t.db.delete(each);
      fresh();
      promise = false;
      const runId = await press();
      for (let i = 0; i < n; i += 1) {
        s.finish();
        await pass({ maxSteps: 1 });
      }
      const at = await read(runId);
      const over = at.run.finishedAt !== null;
      const safeCopy = at.run.safeCopy?.file != null;
      // The checked new file was on the episode, nothing waited for it, and the safe copy was deleted. What comes later comes as on any day.
      const deleted = at.current?.calls.some((c) => c.kind === 'delete_old' && c.result?.gone === true) === true;
      const promised = safeCopy && !deleted && !over;
      if (rival) grabbed();
      // Sonarr goes on alone for an hour.
      for (let i = 0; i < 3; i += 1) {
        s.work();
        s.round();
      }
      if (promised) expect([n, kept()]).toEqual([n, true]);
      for (let i = 0; i < 900 && !(await read(runId)).run.finishedAt; i += 1) {
        // The person who wanted that one removes it after half a day.
        if (i === 400) s.jobs = s.jobs.filter((j) => j.downloadId !== nzo('theirs'));
        s.finish();
        await pass();
        if (promised) expect([n, i, kept()]).toEqual([n, i, true]);
      }
      const { run } = await read(runId);
      table.push(`${n} ${at.run.state}: ${run.state}, on the episode ${s.holds(E)}, the old file ${s.onDisk('OLD').length > 0 ? 'is there' : 'is gone'}`);
      if (!over && rival && !safeCopy) {
        // The same as without a Fix: Sonarr takes an upgrade whenever it comes. The report says that the old file is gone.
        // One that was sent and not read back can be there all the same.
        expect([n, run.state, s.holds(E), s.onDisk('OLD')]).toEqual([n, 'superseded', 'THEIRS', at.run.safeCopy ? [S2_PATH] : []]);
        if (run.stagingSeriesId !== null) expect(run.report).toContain('The old file is not on the episode any more');
      } else if (promised) expect([n, kept()]).toEqual([n, true]);
      else if (rival && !over) {
        // After the delete: the same as on any day after a Fix. If the run was still open, it says that the episode lost the new file.
        expect([n, s.holds(E)]).toEqual([n, 'THEIRS']);
        expect(run.state === 'completed' || /now the episode does not hold the new one/.test(run.outcomeReason!)).toBe(true);
      }
      if (!rival) expect([n, run.state, s.holds(E)]).toEqual([n, 'completed', 'NEW1']);
      if (over) break;
    }
    expect(table.length).toBeGreaterThan(12);
  }, 400_000);

  it('only the client knows it, before the safe copy: the run waits, and writes nothing', async () => {
    const runId = await press();
    await before(runId, 'choosing');
    theirs({ doneAt: new Date(clock - 60 * MIN) });
    for (let i = 0; i < 20; i += 1) expect((await pass())?.[0]?.waiting).toContain(nzo('theirs'));
    expect(s.sent).toEqual([]);
    s.jobs = [];
    expect((await toEnd(runId)).run.state).toBe('completed');
    replaced();
  });

  it('a client that does not answer before the safe copy: nothing is copied, and the run goes on when it is back', async () => {
    const runId = await press();
    await before(runId, 'choosing');
    s.appHears.set(OURS, 'nothing');
    for (let i = 0; i < 5; i += 1) await pass();
    expect([(await read(runId)).run.state, imports()]).toEqual(['choosing', []]);
    s.appHears.clear();
    expect((await toEnd(runId)).run.state).toBe('completed');
  });

  /** A run that ends without a new copy, one step before it takes the mark off. */
  async function ending() {
    const runId = await press();
    await before(runId, 'downloading');
    await requestEpisodeFixStop({ db: t.db, runId, actorId: null });
    await before(runId, 'downloading', ({ run }) => run.ending !== null);
    return runId;
  }
  /** Right after Sonarr has answered the write that takes the mark off: the safe copy goes in the very same step. */
  const afterTheMark = (then: () => void) => {
    const real = s.fetch;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      const answer = await real(input as never, init);
      if (init.method === 'PUT') {
        s.fetch = real;
        then();
      }
      return answer;
    }) as typeof fetch;
  };

  it.each<[string, () => void]>([
    ['Sonarr has it in its queue', () => grabbed()],
    ['only the client knows it', () => theirs()],
    ['it is stuck for good', stuck],
  ])('waits at the end of a run: the mark goes, the safe copy stays, and staff read why (%s)', async (_, comes) => {
    const runId = await ending();
    comes();
    // It is written down before the mark comes off: a worker that stops right after that leaves no doubt.
    const real = s.fetch;
    let known: unknown = 'the mark was not taken off';
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      if (init.method === 'PUT') known = (await read(runId)).run.ending?.keepsSafeCopy;
      return real(input as never, init);
    }) as typeof fetch;
    const { run } = await toEnd(runId);
    s.fetch = real;
    expect(known).toContain('another download was waiting');
    expect(run).toMatchObject(keptItFor(/another download was waiting for the episode: "Some.Show.S01E03.720p-THEIRS"/));
    expect(s.onDisk('OLD')).toContain(S2_PATH);
    expect(s.sent.filter((x) => x.what.startsWith('DELETE /episodefile/'))).toEqual([]);
    expect(run.keepMark!.calls.at(-1)).toMatchObject({ kind: 'unmark', result: { off: true } });
    expect(run.report).toContain(`staging-clear --run ${runId}`);
  });

  it('comes after the mark is off and before the delete: the safe copy stays', async () => {
    const runId = await ending();
    afterTheMark(() => theirs());
    const { run } = await toEnd(runId);
    expect(run).toMatchObject(keptItFor(/another download was waiting/));
    expect(s.onDisk('OLD')).toContain(S2_PATH);
  });

  it('is imported between the last look at the lists and the delete: the episode is read after them, and the safe copy stays', async () => {
    const runId = await ending();
    const real = s.fetch;
    let off = false;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      const answer = await real(input as never, init);
      if (init.method === 'PUT') off = true;
      else if (off && new URL(String(input)).pathname.endsWith('/history/series')) {
        s.fetch = real;
        off = false;
        grabbed();
        s.round();
      }
      return answer;
    }) as typeof fetch;
    const { run } = await toEnd(runId);
    expect(s.holds(E)).toBe('THEIRS');
    expect(run).toMatchObject({ state: 'superseded', stagingClearedAt: null });
    expect(s.onDisk('OLD')).toEqual([S2_PATH]);
    expect(run.report).toContain(`THE OLD FILE IS SAFE, on the staging show: ${S2_PATH}`);
  });

  it('a client does not answer at that moment: it is asked to the end of the pass, and the safe copy stays', async () => {
    const runId = await ending();
    afterTheMark(() => void s.appHears.set(OURS, 'nothing'));
    const { run } = await toEnd(runId);
    expect(run).toMatchObject(keptItFor(/SABnzbd\S* did not answer, so nobody knows/));
    expect(s.onDisk('OLD')).toContain(S2_PATH);
    expect(s.qualityOf(E)).toBe('WEBDL-1080p v1 r0');
    await expect(clearStagingShow({ db: t.db, arr: deps().arr, downloadClients: [s.client], runId, apply: true, now: new Date(clock) })).rejects.toThrow('did not answer');
  });

  it('it is the other client that has it, or that does not answer: the same', async () => {
    for (const comes of [() => theirs({ client: 3 - OURS }), () => void s.appHears.set(3 - OURS, 'nothing')]) {
      for (const table of [episodeFixAttempts, episodeFixRuns, fixRequests]) await t.db.delete(table);
      fresh();
      const runId = (await startEpisodeFix({ db: t.db, arr: deps().arr, mediaItemId, episodeId: E, requesterId: null, clientAddresses: [s.first.address, s.second.address], now: new Date(clock) })).runId;
      for (let i = 0; i < 50 && (await read(runId)).run.state !== 'downloading'; i += 1) await pass({ downloadClients: [s.first, s.second], maxSteps: 1 });
      await requestEpisodeFixStop({ db: t.db, runId, actorId: null });
      comes();
      for (let i = 0; i < 100 && !(await read(runId)).run.finishedAt; i += 1) await pass({ downloadClients: [s.first, s.second] });
      expect((await read(runId)).run).toMatchObject({ state: 'needs_staff', stagingClearedAt: null });
      expect(s.onDisk('OLD')).toContain(S2_PATH);
    }
  });

  it('a client that answers again within the pass does not keep it', async () => {
    const runId = await ending();
    let naps = 0;
    afterTheMark(() => void s.appHears.set(OURS, 'nothing'));
    for (let i = 0; i < 20 && !(await read(runId)).run.finishedAt; i += 1) {
      await pass({
        sleep: async (ms) => {
          clock += ms;
          s.work();
          if (s.appHears.size > 0 && (naps += 1) === 3) s.appHears.clear();
        },
      });
    }
    expect([naps, (await read(runId)).run.state]).toEqual([3, 'stopped']);
    untouched();
  });

  it('a client that does not answer before the mark is off: the run waits with the mark on the old file, and ends when it is back', async () => {
    const runId = await ending();
    s.appHears.set(OURS, 'nothing');
    for (let i = 0; i < 20; i += 1) await pass();
    expect((await read(runId)).run.finishedAt).toBeNull();
    expect([s.qualityOf(E), s.onDisk('OLD').length]).toEqual(['Bluray-2160p Remux v99 r99', 2]);
    s.appHears.clear();
    expect((await toEnd(runId)).run.finishedAt).not.toBeNull();
    expect(s.holds(E)).toBe('OLD');
  });

  /** The run's own download is in the client again, under its own id. Sonarr has not imported it from there. */
  const again = (id: string) => {
    s.history = s.history.filter((h) => !(h.downloadId === id && h.eventType === 'downloadFolderImported'));
    s.jobs.push({ queueId: 77, downloadId: id, title: release(1).title, file: { path: '/dl/again/x.mkv', content: content('AGAIN', 2_000_001, '25:00') }, sizeLeft: 0, state: 'done', agedOut: true });
  };
  it("the run's own download comes back, at the end: the safe copy stays", async () => {
    const runId = await ending();
    const id = (await read(runId)).attempts[0]!.downloadId!;
    afterTheMark(() => again(id));
    const { run } = await toEnd(runId);
    expect(run).toMatchObject(keptItFor(new RegExp(`a download of a Fix was waiting for the episode \\(${id}\\)`)));
    expect(s.onDisk('OLD')).toContain(S2_PATH);
  });
  it("the run's own download comes back, after the exchange: the safe copy stays for as long as it is there", async () => {
    const runId = await press();
    const { attempts } = await before(runId, 'cleaning');
    again(attempts[0]!.downloadId!);
    for (let i = 0; i < 5; i += 1) await pass();
    expect((await pass())?.[0]?.waiting).toContain(`a download of a Fix for this episode to go (${attempts[0]!.downloadId!})`);
    expect(s.onDisk('OLD')).toEqual([S2_PATH]);
    s.jobs = [];
    expect((await toEnd(runId)).run.state).toBe('completed');
  });
  it('the same release a second time, at the end: the safe copy stays', async () => {
    const runId = await ending();
    theirs({ title: release(1).title });
    const { run } = await toEnd(runId);
    expect(run.state).toBe('needs_staff');
    expect(s.onDisk('OLD')).toContain(S2_PATH);
  });

  it.each<[string, () => void, string]>([
    ['is stuck for good', stuck, 'another download that may be for the episode to go: "Some.Show.S01E03.720p-THEIRS"'],
    ['only a client knows', () => theirs(), 'another download that may be for the episode to go: "Some.Show.S01E03.720p-THEIRS"'],
    ['cannot be ruled out, because a client does not answer', () => void s.appHears.set(OURS, 'nothing'), `an answer of SABnzbd${OURS === 2 ? '-Fast' : ''}: another download for the episode may be there`],
  ])('after the exchange, one that %s: the safe copy waits 24 hours, and then staff have both files', async (_, comes, why) => {
    const runId = await press();
    await before(runId, 'cleaning');
    comes();
    const from = clock;
    for (let i = 0; i < 10; i += 1) expect((await pass())?.[0]?.waiting).toContain(why);
    clock = from + 23 * 60 * MIN;
    await pass();
    expect((await read(runId)).run).toMatchObject({ state: 'cleaning', finishedAt: null });
    clock = from + 24 * 60 * MIN + 1;
    const { run } = await toEnd(runId, 10);
    expect(run).toMatchObject({ state: 'needs_staff', stagingClearedAt: null, outcomeReason: expect.stringContaining(`The safe copy of the old file was not deleted in 24 hours.`) as string });
    expect(run.outcomeReason).toContain(why);
    expect([s.holds(E), s.onDisk('OLD')]).toEqual(['NEW1', [S2_PATH]]);
    expect(s.sent.filter((x) => x.what.startsWith('DELETE /episodefile/'))).toEqual([]);
  });

  describe('a pack of which Sonarr has imported the other episodes, and not this one', () => {
    const PACK = 'Some.Show.S01E02-E03.720p.WEB-DL-PACK';
    /** Sent for by hand, 30 minutes ago, and done. Sonarr lists it, and refuses this episode while the file there has the mark. */
    const pack = () => {
      const at = clock - 30 * MIN;
      for (const id of [102, E]) s.event('grabbed', PACK, nzo('theirs'), id, {}, at);
      s.event('downloadFolderImported', PACK, nzo('theirs'), 102, {}, at + 5 * MIN);
      theirs({ title: PACK, file: { path: '/dl/pack/Some.Show.S01E03.mkv', content: content('THEIRS', 9_000, '1:00', { reads: 'Bluray-1080p' }) }, agedOut: false });
    };
    const hiccups: Array<[string, () => void]> = [
      ['Sonarr has just started', () => s.restart()],
      ['Sonarr could not read its client', () => void s.clientsDown.add(OURS)],
    ];
    it.each(hiccups)('after the exchange, and its queue does not list the pack for a minute (%s): the safe copy stays', async (_, happens) => {
      const runId = await press();
      await before(runId, 'cleaning');
      pack();
      for (let i = 0; i < 4; i += 1) await pass();
      happens();
      const { passes } = await advanceEpisodeFixRuns(deps());
      expect(passes[0]?.waiting).toContain(nzo('theirs'));
      expect([s.holds(E), s.onDisk('OLD'), sent('DELETE /episodefile/')]).toEqual(['NEW1', [S2_PATH], []]);
      s.clientsDown.clear();
      for (let i = 0; i < 3; i += 1) await pass();
      expect([s.holds(E), s.onDisk('OLD')]).toEqual(['NEW1', [S2_PATH]]);
    });
    it.each(hiccups)('at the end of a run without a new copy (%s): the safe copy stays', async (_, happens) => {
      const runId = await ending();
      pack();
      happens();
      const { passes } = await advanceEpisodeFixRuns(deps());
      expect(passes).toHaveLength(1);
      s.clientsDown.clear();
      const { run } = await toEnd(runId);
      expect(run).toMatchObject(keptItFor(/another download was waiting for the episode: "Some.Show.S01E02-E03/));
      expect(s.onDisk('OLD')).toContain(S2_PATH);
    });

    describe('as a torrent, in a client that only Sonarr can read', () => {
      const HASH = 'A'.repeat(40);
      it('marked as failed on the history page, and Sonarr starts again: the safe copy stays, and staging-clear keeps it too', async () => {
        const runId = await press();
        await before(runId, 'cleaning');
        torrent();
        for (let i = 0; i < 3; i += 1) await pass();
        for (const id of [102, E]) s.event('downloadFailed', PACK, HASH, id, { message: 'Manually marked as failed' });
        for (let i = 0; i < 8; i += 1) await pass();
        s.restart();
        expect((await advanceEpisodeFixRuns(deps())).passes[0]?.waiting).toContain(`(${HASH}) in qBittorrent. Sonarr's history says failed, and that alone does not stop its import`);
        expect(s.onDisk('OLD')).toContain(S2_PATH);
        clock += 24 * 60 * MIN;
        for (let i = 0; i < 4 && !(await read(runId)).run.finishedAt; i += 1) await pass();
        expect((await read(runId)).run.state).toBe('needs_staff');
        s.restart();
        await expect(clearStagingShow({ db: t.db, arr: deps().arr, downloadClients: [s.client], runId, apply: true, now: new Date(clock) })).rejects.toThrow(`(${HASH}) in qBittorrent - Sonarr's history says failed`);
        expect(s.onDisk('OLD')).toContain(S2_PATH);
      });
      const torrent = () => {
        s.clients.push({ id: 3, name: 'qBittorrent', implementation: 'QBittorrent', enable: true, protocol: 'torrent', priority: 1, host: 'qb.downloads', port: 8080, tags: [], category: 'tv' });
        const at = clock - 30 * MIN;
        for (const id of [102, E]) s.event('grabbed', PACK, HASH, id, { downloadClientName: 'qBittorrent' }, at);
        s.event('downloadFolderImported', PACK, HASH, 102, {}, at + 5 * MIN);
        theirs({ downloadId: HASH, title: PACK, client: 3, file: { path: '/dl/pack/Some.Show.S01E03.mkv', content: content('THEIRS', 9_000, '1:00', { reads: 'Bluray-1080p' }) }, agedOut: false });
        s.alsoQueued.push({ downloadId: HASH, episodeId: E, seasonNumber: 1 });
      };
      it('Sonarr fails to read that client once, and its health page is clean: the safe copy stays', async () => {
        const runId = await press();
        await before(runId, 'cleaning');
        s.startedAt = new Date(clock - 600 * MIN).toISOString();
        torrent();
        for (let i = 0; i < 3; i += 1) await pass();
        s.clientsDown.add(3);
        for (let i = 0; i < 3; i += 1) expect((await advanceEpisodeFixRuns(deps())).passes[0]?.waiting).toContain(`(${HASH}) in qBittorrent. Nothing lists it any more`);
        expect([s.holds(E), s.onDisk('OLD'), sent('DELETE /episodefile/')]).toEqual(['NEW1', [S2_PATH], []]);
      });
      it('and somebody takes it out by hand: after 24 hours staff have both files, and staging-clear names it too', async () => {
        const runId = await press();
        await before(runId, 'cleaning');
        torrent();
        for (let i = 0; i < 3; i += 1) await pass();
        s.jobs = s.jobs.filter((j) => j.downloadId !== HASH);
        for (let i = 0; i < 3; i += 1) await pass();
        clock += 24 * 60 * MIN;
        for (let i = 0; i < 6 && !(await read(runId)).run.finishedAt; i += 1) await pass();
        expect((await read(runId)).run).toMatchObject({ state: 'needs_staff', outcomeReason: expect.stringContaining(HASH) as string });
        expect([s.holds(E), s.onDisk('OLD')]).toEqual(['NEW1', [S2_PATH]]);
        const clear = await clearStagingShow({ db: t.db, arr: deps().arr, downloadClients: [s.client], runId, apply: false, now: new Date(clock) });
        expect(clear.waiting).toMatchObject([{ id: HASH, unread: true }]);
        await expect(clearStagingShow({ db: t.db, arr: deps().arr, downloadClients: [s.client], runId, apply: true, now: new Date(clock) })).rejects.toThrow(`(${HASH}) in qBittorrent - nobody can tell whether this one is still there`);
      });
      it('seen before the safe copy was made, and lost since: it still counts before the exchange', async () => {
        await press();
        torrent();
        Object.assign(s.jobs.at(-1)!, { state: 'downloading', sizeLeft: 9 });
        for (let i = 0; i < 3; i += 1) expect((await pass())[0]?.waiting).toContain('downloading now: Some.Show.S01E02-E03');
        // Sonarr loses the torrents, and the grab is from yesterday: only the run's own record knows it.
        s.jobs = s.jobs.filter((j) => j.downloadId !== HASH);
        clock += 20 * 60 * MIN;
        for (let i = 0; i < 3; i += 1) expect((await pass())[0]?.waiting).toContain(HASH);
        expect([imports(), s.holds(E)]).toEqual([[], 'OLD']);
      });
    });
  });

  describe('right before the exchange, which deletes the old file on the episode', () => {
    it('only a client knows one: nothing is exchanged before it is gone', async () => {
      const runId = await press();
      await before(runId, 'exchanging');
      const n = imports().length;
      theirs();
      for (let i = 0; i < 4; i += 1) expect((await pass())[0]?.waiting).toBe(`another download that may be for the episode to go: "${TITLE}" (${nzo('theirs')}) in SABnzbd${TWO_CLIENTS === 'second' ? '-Fast' : ''}`);
      expect([imports().length, s.holds(E), (await read(runId)).run.state]).toEqual([n, 'OLD', 'exchanging']);
      s.jobs = s.jobs.filter((j) => j.downloadId !== nzo('theirs'));
      expect((await toEnd(runId)).run.state).toBe('completed');
    });
    it('a client does not answer: nothing is exchanged before it does', async () => {
      const runId = await press();
      await before(runId, 'exchanging');
      const n = imports().length;
      const silent = { downloadClients: [s.client, { address: (TWO_CLIENTS === 'second' ? s.first : s.second).address, remove: async () => undefined, jobs: async () => Promise.reject(new TypeError('fetch failed')) }] };
      for (let i = 0; i < 3; i += 1) expect((await pass(silent))[0]?.waiting).toContain('an answer of ');
      expect([imports().length, s.holds(E)]).toEqual([n, 'OLD']);
      expect((await toEnd(runId)).run.state).toBe('completed');
    });
    it('one that never goes: after 24 hours the run ends with the old file on the episode, and the safe copy stays while it waits', async () => {
      const runId = await press();
      await before(runId, 'exchanging');
      theirs({ state: 'downloading', sizeLeft: 9 });
      await pass();
      clock += 24 * 60 * MIN;
      for (let i = 0; i < 40 && !(await read(runId)).run.finishedAt; i += 1) await pass();
      const { run } = await read(runId);
      expect(run).toMatchObject(keptItFor(/another download was waiting for the episode/));
      expect([s.holds(E), s.onDisk('OLD').includes(S2_PATH)]).toEqual(['OLD', true]);
    });
  });

  it('is imported while the lists are read before the last delete: the safe copy stays', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    promise = false;
    // The client list is the last one read before the delete. By then the download is on none of them, and on the episode.
    const real = s.fetch;
    let scanned = false;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      const answer = await real(input as never, init);
      scanned ||= s.commands.some((c) => c.name === 'RescanSeries');
      if (scanned && new URL(String(input)).pathname.endsWith('/downloadclient') && s.holds(E) === 'NEW1') {
        s.disk.delete(s.onDisk('NEW1')[0]!);
        s.put([E], content('THEIRS', 9_000, '1:00'));
      }
      return answer;
    }) as typeof fetch;
    const { run } = await toEnd(runId);
    s.fetch = real;
    expect(run).toMatchObject({ state: 'needs_staff', stagingClearedAt: null, outcomeReason: expect.stringContaining('Nothing was deleted.') as string });
    expect([sent('DELETE /episodefile/'), s.onDisk('OLD')]).toEqual([[], [S2_PATH]]);
  });
  it('the new file leaves the disk while the lists are read before the last delete: Sonarr still lists it, and the safe copy stays', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    promise = false;
    const real = s.fetch;
    let scanned = false;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      const answer = await real(input as never, init);
      scanned ||= s.commands.some((c) => c.name === 'RescanSeries');
      if (scanned && new URL(String(input)).pathname.endsWith('/downloadclient')) {
        s.refuse.add('scan');
        for (const at of s.onDisk('NEW1')) s.disk.delete(at);
      }
      return answer;
    }) as typeof fetch;
    for (let i = 0; i < 5; i += 1) await pass();
    s.fetch = real;
    expect([(await read(runId)).run.state, sent('DELETE /episodefile/'), s.onDisk('OLD')]).toEqual(['cleaning', [], [S2_PATH]]);
  });
  it("a scan of the episode's show that fails before the last delete: the safe copy stays", async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    const real = s.fetch;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      for (const c of s.commands) if (c.name === 'RescanSeries' && (c.body as { seriesId?: number } | undefined)?.seriesId === 77 && c.status === 'completed') Object.assign(c, { status: 'failed' });
      return real(input as never, init);
    }) as typeof fetch;
    for (let i = 0; i < 5; i += 1) await pass();
    expect([(await read(runId)).run.state, s.onDisk('OLD')]).toEqual(['cleaning', [S2_PATH]]);
    s.fetch = real;
    expect((await toEnd(runId)).run.state).toBe('completed');
  });
  it('the safe copy changes in the last look before the exchange: the two files are not exchanged', async () => {
    const runId = await press();
    await before(runId, 'exchanging');
    const real = s.fetch;
    s.fetch = (async (input: unknown, init: RequestInit = {}) => {
      // The schedule is read between the first look and the last one.
      if (new URL(String(input)).pathname.endsWith('/system/task')) {
        const f = s.records.find((x) => x.path === S2_PATH);
        if (f) Object.assign(f, { size: 1_300_001, what: { ...f.what, size: 1_300_001 } });
        s.disk.set(S2_PATH, { ...s.disk.get(S2_PATH)!, size: 1_300_001, what: 'CHANGED' });
      }
      return real(input as never, init);
    }) as typeof fetch;
    const { run } = await toEnd(runId);
    s.fetch = real;
    expect([run.state, s.holds(E), imports().filter((x) => x.importMode === 'move')]).toEqual(['not_fixed', 'OLD', []]);
  });
  it('somebody starts to monitor the staging show after the diagnosis: no safe copy is made', async () => {
    const runId = await press();
    await before(runId, 'choosing', ({ run }) => run.stagingSeriesId !== null);
    s.staging!.monitored = true;
    const { run } = await toEnd(runId);
    expect(run).toMatchObject({ state: 'not_fixed', outcomeReason: expect.stringContaining('the staging show cannot be used') as string });
    expect(imports()).toEqual([]);
    untouched();
  });
  it('a file without a record lies in the folder of the staging show at the end: the show is not free for the next run', async () => {
    const runId = await press();
    await before(runId, 'cleaning', ({ current }) => current?.calls.some((c) => c.kind === 'delete_old' && c.result?.gone === true) === true);
    s.disk.set('/Hot Show/stray.mkv', content('STRAY', 7_000, '1:00'));
    const { run } = await toEnd(runId);
    expect(run).toMatchObject({ state: 'completed', stagingClearedAt: null, outcomeReason: expect.stringContaining('The staging show is not empty') as string });
  });
  it('a smaller file that somebody put at the place of a safe copy which never came: it is not ours, and stays', async () => {
    const runId = await press();
    await before(runId, 'choosing', ({ run }) => run.stagingSeriesId !== null);
    s.refuse.add('copy');
    await before(runId, 'choosing', ({ run }) => (run.safeCopy?.calls.length ?? 0) > 0);
    s.put([S2], content('WHOSE', 5_000, '20:00'));
    const { run } = await toEnd(runId);
    expect(run).toMatchObject({ state: 'not_fixed', stagingClearedAt: null });
    expect([sent('DELETE /episodefile/'), onStaging()]).toEqual([[], [S2_PATH]]);
  });
  it('a worker that stood still for longer than its lease sends nothing of what it has written down', async () => {
    const runId = await press();
    await before(runId, 'cleaning');
    let at = 0;
    for (let i = 0; i < 4; i += 1) await pass({ ticks: () => (at += 6 * MIN) }, true);
    expect([sent('DELETE /episodefile/'), s.onDisk('OLD')]).toEqual([[], [S2_PATH]]);
    expect((await toEnd(runId)).run.state).toBe('completed');
    replaced();
  });

  describe('a report is from the run record or from a read, never from what was meant to happen', () => {
    it('the safe copy was deleted and then another file came onto the episode: it does not say that nothing was deleted', async () => {
      const runId = await press();
      await before(runId, 'cleaning');
      promise = false;
      for (let i = 0; i < 30; i += 1) {
        const dead = s.kill('DELETE /episodefile', true);
        const r = await Promise.race([dead.then(() => 'killed'), advanceEpisodeFixRuns(deps()).then(() => 'passed')]);
        clock += 2 * MIN;
        s.work();
        if (r === 'killed') break;
      }
      expect(s.onDisk('OLD')).toEqual([]);
      s.disk.delete(OLD_PATH);
      s.put([E], content('STRANGER', 5_000, '20:00'));
      await lapse();
      const { run } = await toEnd(runId);
      expect(run.state).toBe('needs_staff');
      expect(`${run.outcomeReason} ${run.report}`).not.toContain('Nothing was deleted');
      expect(run.outcomeReason).toContain('Before that this run had asked Sonarr to delete the safe copy.');
    });
    /** Sonarr has no show 77 any more. */
    const showLeaves = () => {
      const real = s.fetch;
      s.fetch = (async (input: unknown, init: RequestInit = {}) => {
        const u = new URL(String(input));
        if (/\/series\/77$/.test(u.pathname) || u.searchParams.get('seriesId') === '77') return new Response('{"message":"NotFound"}', { status: 404, headers: { 'content-type': 'application/json' } });
        return real(input as never, init);
      }) as typeof fetch;
      return () => void (s.fetch = real);
    };
    it('the show leaves Sonarr after the safe copy was deleted: it does not say that the copy is there', async () => {
      const runId = await press();
      await before(runId, 'cleaning', ({ current }) => current?.calls.some((c) => c.kind === 'delete_old' && c.result?.gone === true) === true);
      showLeaves();
      const { run } = await toEnd(runId, 900, true);
      expect(run.report).toContain(`The safe copy of the old file was deleted by this run: ${S2_PATH}`);
      expect(run.report).not.toContain('is on the staging show:');
    });
    it('the staging show cannot be read at the end: it says that, and not that something is there', async () => {
      const runId = await ending();
      const real = s.fetch;
      let off = false;
      s.fetch = (async (input: unknown, init: RequestInit = {}) => {
        const answer = await real(input as never, init);
        off ||= init.method === 'DELETE';
        // Only the last read of the run looks at the folder of the show itself.
        if (off && new URL(String(input)).searchParams.get('path')?.startsWith('/Hot Show')) return new Response('{"message":"no"}', { status: 500, headers: { 'content-type': 'application/json' } });
        return answer;
      }) as typeof fetch;
      const { run } = await toEnd(runId, 900, true);
      s.fetch = real;
      expect(run.stagingClearedAt).toBeNull();
      expect(run.outcomeReason).toContain('Whether the staging show is empty could not be read');
      expect(`${run.outcomeReason} ${run.report}`).not.toContain('The staging show is not empty');
    });
    it.each(['show', 'episode'] as const)('staging-clear when the %s is no longer in Sonarr: it names the file, and deletes it only when staff name it', async (what) => {
      const runId = await ending();
      theirs();
      await toEnd(runId);
      promise = false;
      if (what === 'show') showLeaves();
      else s.episodes = s.episodes.filter((e) => e.id !== E);
      const clear = (o: { apply: boolean; giveUp?: string[] }) => clearStagingShow({ db: t.db, arr: deps().arr, downloadClients: [s.client], runId, now: new Date(clock), ...o });
      expect(await clear({ apply: false })).toMatchObject({ gone: what, episodeHas: null, deletes: [{ path: S2_PATH, size: 1_300_000 }] });
      await expect(clear({ apply: true })).rejects.toThrow(`The ${what} is no longer in Sonarr, so nobody can say whether another copy of the file exists. This may be the last one: ${S2_PATH} (1300000 bytes). Nothing was deleted.`);
      expect(onStaging()).toEqual([S2_PATH]);
      expect(await clear({ apply: true, giveUp: [S2_PATH] })).toMatchObject({ cleared: true });
      expect([onStaging(), await readStagingShowUser(t.db)]).toEqual([[], null]);
      s.sent = s.sent.filter((x) => !x.what.startsWith('DELETE /episodefile/'));
    });
    it('staging-clear when the show is no longer in Sonarr and a person has taken the file away: the show is free again', async () => {
      const runId = await ending();
      theirs();
      await toEnd(runId);
      showLeaves();
      promise = false;
      s.disk.delete(S2_PATH);
      s.rescan(STAGING.id);
      expect(await clearStagingShow({ db: t.db, arr: deps().arr, downloadClients: [s.client], runId, apply: true })).toMatchObject({ gone: 'show', cleared: true });
    });

    it('the safe copy was asked for and not read back yet: it does not say that there is none', async () => {
      const runId = await press();
      await before(runId, 'choosing', ({ run }) => (run.safeCopy?.calls.length ?? 0) > 0);
      promise = false;
      s.disk.delete(OLD_PATH);
      s.put([E], content('THEIRS', 9_000, '1:00'));
      const { run } = await toEnd(runId);
      expect(run.report).toContain('This run had asked Sonarr for a safe copy of it, and never read a complete one back.');
      expect(run.report).not.toContain('had made no safe copy');
    });
    it('the run had asked Sonarr to delete the safe copy: it does not say that it did not', async () => {
      const runId = await ending();
      promise = false;
      // It is sent, and the episode gets another file before the run reads again.
      const real = s.fetch;
      s.fetch = (async (input: unknown, init: RequestInit = {}) => {
        const answer = await real(input as never, init);
        if (init.method === 'DELETE' && onStaging().length === 0) {
          s.disk.delete(OLD_PATH);
          s.put([E], content('THEIRS', 9_000, '1:00'));
        }
        return answer;
      }) as typeof fetch;
      const { run } = await toEnd(runId);
      s.fetch = real;
      expect(run.state).toBe('superseded');
      expect(run.report).toContain('This run had asked Sonarr to delete it.');
      expect(run.report).not.toContain('did not delete it');
    });
  });

  /** A run that kept its safe copy, and nothing waits any more. */
  const left = async () => {
    const runId = await ending();
    theirs();
    const rec = await toEnd(runId);
    s.jobs = [];
    return { rec, clear: (apply = true) => clearStagingShow({ db: t.db, arr: deps().arr, downloadClients: [s.client], runId, now: new Date(clock), apply }) };
  };
  it("staging-clear names the Fix's own download when it is there again, and deletes nothing", async () => {
    const { rec, clear } = await left();
    const id = rec.attempts[0]!.downloadId!;
    again(id);
    expect(await clear(false)).toMatchObject({ waiting: [], ofFixes: [id] });
    await expect(clear()).rejects.toThrow(`A download of a Fix for this episode is there again, and Sonarr can still replace its file with it: ${id}.`);
    expect(onStaging()).toEqual([S2_PATH]);
  });
  it('staging-clear deletes nothing while Sonarr works on the files of one of the two shows', async () => {
    const { clear } = await left();
    for (const seriesId of [77, STAGING.id]) {
      const was = s.commands;
      s.commands = [...was, { id: 9_999, name: 'RescanSeries', commandName: 'RescanSeries', status: 'started', body: { seriesId } } as never];
      await expect(clear()).rejects.toThrow('Sonarr is at work on the files');
      s.commands = was;
    }
    expect(onStaging()).toEqual([S2_PATH]);
  });
  it('staging-clear deletes nothing while Sonarr lists a file on the episode that is not on the disk', async () => {
    const { clear } = await left();
    s.disk.delete(OLD_PATH);
    await expect(clear()).rejects.toThrow('it is not on the disk');
    expect(s.onDisk('OLD')).toEqual([S2_PATH]);
  });
  it('staging-clear leaves a file at the place of the safe copy that has another size', async () => {
    const { clear } = await left();
    const f = s.records.find((x) => x.path === S2_PATH)!;
    Object.assign(f, { size: 1_300_001, what: { ...f.what, size: 1_300_001 } });
    s.disk.set(S2_PATH, { ...s.disk.get(S2_PATH)!, size: 1_300_001 });
    expect(await clear()).toMatchObject({ deletes: [], leaves: [{ path: S2_PATH, size: 1_300_001 }], cleared: false });
    expect(onStaging()).toEqual([S2_PATH]);
  });

  it('staging-clear refuses while it waits or a client does not answer, and deletes the safe copy only when staff name it', async () => {
    const runId = await ending();
    theirs();
    await toEnd(runId);
    const arr = deps().arr;
    const clear = (o: { apply: boolean; giveUp?: string[] }) => clearStagingShow({ db: t.db, arr, downloadClients: [s.client], runId, now: new Date(clock), ...o });
    expect(await clear({ apply: false })).toMatchObject({ waiting: [{ title: TITLE, from: 'client' }], deletes: [{ path: S2_PATH }] });
    await expect(clear({ apply: true })).rejects.toThrow(`--give-up "${S2_PATH}"`);
    await expect(clear({ apply: true, giveUp: [OLD_PATH] })).rejects.toThrow(`This run has no file at ${OLD_PATH} that could be deleted`);
    s.appHears.set(OURS, 'nothing');
    // The run has seen it, and a client that does not answer says nothing about it.
    await expect(clear({ apply: true })).rejects.toThrow('nobody can tell whether this one is still there');
    s.appHears.clear();
    expect(s.onDisk('OLD')).toContain(S2_PATH);
    const jobs = s.jobs;
    s.jobs = [];
    expect(await clear({ apply: false })).toMatchObject({ waiting: [] });
    s.jobs = jobs;
    expect(await clear({ apply: true, giveUp: [S2_PATH] })).toMatchObject({ cleared: true });
    expect(onStaging()).toEqual([]);
    s.sent = s.sent.filter((x) => !x.what.startsWith('DELETE /episodefile/'));
  });
});

describe('the staging show is read before each run', () => {
  const problems = async () => (await readStagingShow(deps().arr.read.sonarr, await getFixStagingShow(t.db))).problems.join(' ');
  it.each<[string, () => void, string]>([
    ['it is monitored', () => (s.staging!.monitored = true), 'It is monitored'],
    ['new seasons would be', () => (s.staging!.monitorNewItems = 'all'), 'monitor its new seasons'],
    ['it has season folders', () => (s.staging!.seasonFolder = true), 'season folders'],
    ['it is another show', () => (s.staging!.tvdbId = 3), 'was named'],
    ['it lies in the library', () => (s.staging!.path = '/tv/Hot Show'), 'inside the library'],
    ['it lies somewhere else', () => (s.staging!.path = '/other/Hot Show'), 'not beside'],
    ['it has too few episodes', () => (s.episodes = s.episodes.filter((e) => e.id !== 8803 && e.id !== 8806)), 'four episodes in a row'],
    ['there is a file without a record', () => s.disk.set('/Hot Show/x.mkv', content('X', 1, null)), 'Its folder is not empty'],
    ['it is gone', () => (s.staging = null), 'no show with the id 88'],
  ])('and no run starts when %s', async (_name, change, why) => {
    expect(await problems()).toBe('');
    change();
    expect(await problems()).toContain(why);
    expect((await plan()).place).toMatchObject({ kind: 'none', because: 'staging' });
    const { run } = await toEnd(await press());
    expect(run).toMatchObject({ state: 'not_fixed', stagingSeriesId: null });
    expect(imports()).toEqual([]);
  });

  it('and it is not fit while a download for it is in the queue', async () => {
    s.grab('Who.Knows.1080p', content('W', 1, null), [8804], 'w');
    s.alsoQueued.push({ downloadId: 'w', seriesId: STAGING.id, episodeId: 8804 });
    expect(await problems()).toContain('A download for it');
  });

  it('and one that leaves Sonarr in the middle ends the run with the old file on the episode', async () => {
    const runId = await press();
    await before(runId, 'downloading');
    s.staging = null;
    const { run } = await toEnd(runId, 900, true);
    expect(run).toMatchObject({ state: 'not_fixed', stagingClearedAt: null });
    expect(s.holds(E)).toBe('OLD');
    expect(s.jobs).toEqual([]);
  });
});

describe('the button', () => {
  const seerr: SeerrRequestReader = { getRequests: async () => ({ pageInfo: { pages: 1, pageSize: 100, results: 0, page: 1 }, results: [] }) as never };
  let viewer: string;
  beforeAll(async () => {
    viewer = (await createUser(t.db)).id;
  });
  beforeEach(() => setOnePressFix({ db: t.db, on: true, actorId: null }));
  const pressed = (episodeId = E) => pressOnePressFix({ db: t.db, arr: deps().arr, seerr, clientAddresses: [s.client.address], mediaItemId, episodeId, requesterId: viewer, now: new Date(clock) });

  it('starts such a Fix, and the viewer reads the same words as for any other', async () => {
    const r = await pressed();
    expect(r.outcome).toBe('started');
    await before(r.runId!, 'checking');
    const shown = await readOnePressStatus({ db: t.db, arr: deps().arr, mediaItemId, userId: viewer, userIsAdmin: false, now: new Date(clock) });
    expect(shown.runs).toHaveLength(1);
    expect(JSON.stringify([r, shown])).not.toMatch(/staging|safe copy|Hot /i);
    expect((await toEnd(r.runId!)).run.state).toBe('completed');
    replaced();
  });

  it('says "try again later" when something is left on the staging show: no run and nothing sent, and after a day staff have one ticket', async () => {
    s.disk.set('/Hot Show/left-by-somebody.mkv', content('X', 5, null));
    expect(await pressed()).toEqual({ outcome: 'refused', why: 'later', runId: null, text: "We can't fix this one right now. Your current copy is still there. Try again later." });
    expect(await t.db.select().from(episodeFixRuns)).toEqual([]);
    expect(await t.db.select().from(tickets)).toEqual([]);
    expect(s.sent).toEqual([]);
    // A day later staff get the one ticket of every such case, and an admin reads what is in the way.
    clock += 25 * 60 * MIN;
    expect(await pressed()).toMatchObject({ why: 'later' });
    const [ticket, ...more] = await t.db.select().from(tickets);
    expect([more.length, ticket!.body]).toEqual([0, expect.stringContaining('An earlier Fix may have left something there') as string]);
    expect(await listTryLater(t.db)).toMatchObject([{ mediaItemId, why: expect.stringContaining('the staging show cannot be used') as string }]);
  });
});
