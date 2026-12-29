// DESIGN-055 D-16 (OpenProject #1562) — the `episode-fix` sync mode and the tool's view of a run: off means nothing happens,
// Sonarr being down is a run that waits, and an error of our own fails the job. The engine's rules are tested in
// @hnet/domain (episode-fix-engine.test.ts).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { syncRuns } from '@hnet/db';
import { buildArrClientBundle, readEpisodeFixRun, requestEpisodeFixStop, setEpisodeFixEngine, startEpisodeFixRun, upsertMediaItemsBatch } from '@hnet/domain';
import { runSync } from '../src/orchestrator';
import { formatFixRun } from '../src/scripts/repair-guide';
import { bootMigratedDb, type TestDb } from './helpers';

let t: TestDb;
let runId: string;
let asked: string[];
let answer: () => Promise<Response>;

const run = () => {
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
  return runSync({ mode: 'episode-fix', clients: {}, db: t.db, episodeFix: { arr, seerr: null, downloadClient: null, owner: 'worker' } });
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
  it('does nothing while the engine is off, which is the default', async () => {
    const report = await run();
    expect(report).toMatchObject({ mode: 'episode-fix', episodeFix: { off: true, passes: [], failed: [] }, totalFailure: false, sources: [] });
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
  await requestEpisodeFixStop({ db: t.db, runId, actorId: null });
  const text = formatFixRun(await readEpisodeFixRun({ db: t.db, runId }), false);
  expect(text).toContain('S01E03 · Three: diagnosing');
  expect(text).toContain('The engine is off');
  expect(text).toContain('A stop was asked for.');
  expect(text).toContain('/tv/a.mkv (1000 bytes, id 30)');
});
