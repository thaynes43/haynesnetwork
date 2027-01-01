// DESIGN-055 D-16 (OpenProject #1562) — the `episode-fix` sync mode and the tool's view of a run: off means nothing happens,
// Sonarr being down is a run that waits, and an error of our own fails the job. The engine's rules are tested in
// @hnet/domain (episode-fix-engine.test.ts).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { syncRuns } from '@hnet/db';
import { buildArrClientBundle, claimEpisodeFixRun, finishEpisodeFixRun, readEpisodeFixRun, closeEpisodeFixRun, releaseEpisodeFixLease, requestEpisodeFixStop, setEpisodeFixEngine, startEpisodeFixRun, upsertMediaItemsBatch } from '@hnet/domain';
import { createConsoleLogger } from '../src/logger';
import { runSync } from '../src/orchestrator';
import { formatFixRun } from '../src/scripts/repair-guide';
import { bootMigratedDb, type TestDb } from './helpers';

let t: TestDb;
let runId: string;
let asked: string[];
let answer: () => Promise<Response>;

const NOWHERE = { apiKey: 'test', baseUrl: 'http://nowhere' };
const run = (logger?: { info: () => void; warn: (...a: unknown[]) => void; error: () => void }) => {
  const o = {
    apiKey: 'test',
    retryDelayMs: 0,
    getRetries: 0,
    fetchImpl: (async (url: unknown) => {
      asked.push(String(url));
      return answer();
    }) as typeof fetch,
  };
  const at = (name: string) => ({ ...o, baseUrl: `http://${name}` });
  const arr = buildArrClientBundle({ sonarr: at('sonarr'), radarr: at('radarr'), lidarr: at('lidarr'), bazarr: at('bazarr') });
  return runSync({ mode: 'episode-fix', clients: {}, db: t.db, ...(logger ? { logger } : {}), episodeFix: { arr, seerr: null, downloadClients: [{ address: { host: 'sab', port: 80 }, jobs: async () => [], remove: async () => {} }], owner: 'worker' } });
};

beforeAll(async () => {
  t = await bootMigratedDb();
  await upsertMediaItemsBatch({
    db: t.db,
    arrKind: 'sonarr',
    items: [{ arrItemId: 77, tvdbId: 1, title: 'Some Show', sortTitle: 'some show', monitored: true, qualityProfileId: 1, qualityProfileName: 'Any', rootFolder: '/tv' }],
  });
  const mediaItemId = (await t.db.query.mediaItems.findMany())[0]!.id;
  ({ runId } = await startEpisodeFixRun({ db: t.db, mediaItemId, requesterId: null, seriesId: 77, seasonNumber: 1, episodeId: 3, episodeIds: [3], oldFile: { id: 30, path: '/tv/a.mkv', size: 1000 }, label: 'S01E03 · Three' }));
}, 240_000);
afterAll(async () => {
  await t?.stop();
});
beforeEach(() => {
  asked = [];
  answer = async () => new Response('starting', { status: 503 });
});

describe('runSync, episode-fix mode', () => {
  it('while the engine is off, which is the default, only warns about the run that waits', async () => {
    const warn = vi.fn();
    const report = await run({ info: () => {}, warn, error: () => {} });
    expect(report).toMatchObject({ mode: 'episode-fix', episodeFix: { off: true, passes: [{ runId, waiting: 'the engine is off' }], failed: [], paused: [{ runId }] }, totalFailure: false, sources: [] });
    expect(warn.mock.calls).toEqual([[expect.stringContaining('paused') as string, expect.objectContaining({ runId, state: 'diagnosing' })]]);
    expect(asked).toEqual([]);
    expect(await t.db.select().from(syncRuns)).toEqual([]);
  });

  it('keeps a run waiting while Sonarr is down, which is no failure of the job', async () => {
    await setEpisodeFixEngine({ db: t.db, on: true, actorId: null });
    const report = await run();
    expect(report.totalFailure).toBe(false);
    expect(report.episodeFix!.passes).toMatchObject([{ runId, state: 'diagnosing', ended: false }]);
    expect(asked.length).toBeGreaterThan(0);
  });

  it('fails the job when a pass breaks off on an error of our own, and needs its clients', async () => {
    await setEpisodeFixEngine({ db: t.db, on: true, actorId: null });
    answer = async () => {
      throw new Error('a bug');
    };
    expect(await run()).toMatchObject({ totalFailure: true, episodeFix: { failed: [{ runId }] } });
    await expect(runSync({ mode: 'episode-fix', clients: {}, db: t.db })).rejects.toThrow('requires its clients');
  });
});

it('shows a run in plain lines', async () => {
  expect(formatFixRun(await readEpisodeFixRun({ db: t.db, runId }), 'the engine is off')).toContain('PAUSED: the engine is off');
  // With a worker on it, the stop is the worker's to carry out.
  expect(await claimEpisodeFixRun({ db: t.db, owner: 'test' })).toBe(runId);
  await requestEpisodeFixStop({ db: t.db, runId, actorId: null });
  await releaseEpisodeFixLease({ db: t.db, runId, owner: 'test' });
  const text = formatFixRun(await readEpisodeFixRun({ db: t.db, runId }), 'the engine is off');
  expect(text).toContain('S01E03 · Three: diagnosing');
  expect(text).toContain('The engine is off. This run still goes on');
  expect(text).toContain('A stop was asked for.');
  expect(text).toContain('The old file: /tv/a.mkv (1000 bytes, Sonarr file 30)');
  expect(text).toContain("NEXT STEP: take the run's own download and copy out, and end");
});

it('shows the download client, the job and the next step, with the paths as they are', async () => {
  const rec = await readEpisodeFixRun({ db: t.db, runId });
  const attempt = {
    attemptNo: 1,
    releaseTitle: 'Some.Show.S01E03-NEW',
    outcome: null,
    outcomeReason: null,
    downloadId: '2bfe0b03-d7a8-4058-a4b4-bc27513e0958',
    stagedPath: '/tv/Some Show/S01E05.mkv',
    stagedSize: 2000,
    calls: [{ id: 'grab-1', kind: 'grab', at: '2026-12-29T12:00:00Z', intent: { client: { id: 1, name: 'SABnzbd' } }, result: { ok: true } }, { id: 'remove_job-2', kind: 'remove_job', at: '2026-12-29T13:00:00Z', intent: {}, result: { gone: true, folder: '/dl/Some.Show' } }],
  } as unknown as (typeof rec.attempts)[number];
  const text = formatFixRun({ ...rec, run: { ...rec.run, stopRequestedAt: null, state: 'exchanging' }, attempts: [attempt], current: attempt }, null);
  expect(text).toContain('NEXT STEP: THE EXCHANGE');
  expect(text).toContain('Its download: job 2bfe0b03-d7a8-4058-a4b4-bc27513e0958 in SABnzbd (client 1 in Sonarr)');
  expect(text).toContain('The copy on the spare episode: /tv/Some Show/S01E05.mkv (2000 bytes)');
  expect(text).toContain('Left on the download disk: /dl/Some.Show.');
});

it('warns about a run that is still open an hour after its end, on every pass, and writes its report', async () => {
  await setEpisodeFixEngine({ db: t.db, on: true, actorId: null });
  await upsertMediaItemsBatch({
    db: t.db,
    arrKind: 'sonarr',
    items: [{ arrItemId: 78, tvdbId: 2, title: 'Old Show', sortTitle: 'old show', monitored: true, qualityProfileId: 1, qualityProfileName: 'Any', rootFolder: '/tv' }],
  });
  const mediaItemId = (await t.db.query.mediaItems.findMany()).find((m) => m.arrItemId === 78)!.id;
  const old = await startEpisodeFixRun({ db: t.db, mediaItemId, requesterId: null, seriesId: 78, seasonNumber: 1, episodeId: 4, episodeIds: [4], oldFile: { id: 40, path: '/tv/b.mkv', size: 1000 }, label: 'S01E04 · Four', now: new Date(Date.now() - 26 * 3_600_000) });
  const warn = vi.fn();
  const error = vi.fn();
  await run({ info: () => {}, warn, error });
  await run({ info: () => {}, warn, error });
  // The text and the fields that haynes-ops lokirule.yaml reads (decision 15): one line on each start.
  const needsPerson = ['[episode-fix] needs_person', { runId: old.runId, show: 'Old Show', episode: 'S01E04 · Four', state: 'diagnosing', why: 'overdue', since: expect.any(String) as string }];
  expect(error.mock.calls).toEqual([needsPerson, needsPerson]);
  const line = [expect.stringContaining('past its end') as string, expect.objectContaining({ runId: old.runId })];
  expect(warn.mock.calls).toEqual([line, line]);
  expect((await readEpisodeFixRun({ db: t.db, runId: old.runId })).run.report).toContain('is still open');
});

it('writes a line that an alert can match, one JSON object with plain fields, and none once staff have closed the run', async () => {
  const mediaItemId = (await t.db.query.mediaItems.findMany()).find((m) => m.arrItemId === 78)!.id;
  // Every run that is still open here ends as if nothing was wrong; the new one ends half way.
  const end = async (state: 'stopped' | 'needs_staff') => {
    for (let id = await claimEpisodeFixRun({ db: t.db, owner: 'test' }); id; id = await claimEpisodeFixRun({ db: t.db, owner: 'test' })) await finishEpisodeFixRun({ db: t.db, runId: id, owner: 'test', state, reason: 'as the test says', report: null });
  };
  await end('stopped');
  const { runId: half } = await startEpisodeFixRun({ db: t.db, mediaItemId, requesterId: null, seriesId: 79, seasonNumber: 1, episodeId: 5, episodeIds: [5], oldFile: { id: 50, path: '/tv/c.mkv', size: 1000 }, label: 'S01E05 · Five' });
  await end('needs_staff');
  await setEpisodeFixEngine({ db: t.db, on: false, actorId: null });
  const text = async () => {
    const lines: string[] = [];
    const write = vi.spyOn(console, 'error').mockImplementation((l: string) => void lines.push(l));
    const log = vi.spyOn(console, 'log').mockImplementation((l: string) => void lines.push(l));
    await runSync({ mode: 'episode-fix', clients: {}, db: t.db, logger: createConsoleLogger(), episodeFix: { arr: buildArrClientBundle({ sonarr: NOWHERE, radarr: NOWHERE, lidarr: NOWHERE, bazarr: NOWHERE }), seerr: null, downloadClients: [{ address: { host: 'sab', port: 80 }, jobs: async () => [], remove: async () => {} }], owner: 'worker' } });
    write.mockRestore();
    log.mockRestore();
    return lines.filter((l) => l.includes('needs_person'));
  };
  const [line, ...more] = await text();
  expect(more).toEqual([]);
  expect(JSON.parse(line!)).toEqual({ level: 'error', time: expect.any(String) as string, msg: '[episode-fix] needs_person', runId: half, show: 'Old Show', episode: 'S01E05 · Five', state: 'needs_staff', why: 'needs_staff', since: expect.any(String) as string });
  const rec = await readEpisodeFixRun({ db: t.db, runId: half });
  expect(formatFixRun(rec, 'the engine is off')).toContain(`NEEDS A PERSON: the run stopped half way. Look at both files, put right what is wrong, then: fix-close --run ${half}`);
  expect(await closeEpisodeFixRun({ db: t.db, runId: half, apply: true })).toEqual({ closes: ['needs_staff'] });
  expect(await text()).toEqual([]);
  expect(formatFixRun(await readEpisodeFixRun({ db: t.db, runId: half }), 'the engine is off')).toContain('Staff closed it at ');
});
