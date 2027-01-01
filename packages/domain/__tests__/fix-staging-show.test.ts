// DESIGN-055 D-16 decision 16 (OpenProject #1646) — which show is the Staging Show, and that no list of this app has it.
import { readdirSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { appSettings, episodeFixAttempts, episodeFixRuns, fixRequests, mediaItems, permissionAudit } from '@hnet/db';
import { getFixStagingShow, leaveOutStagingShow, placesOnStagingShow, setFixStagingShow, startEpisodeFixRun, upsertMediaItemsBatch, type FixStagingShowSetting } from '../src/index';
import { bootMigratedDb, type TestDb } from './helpers';

let t: TestDb;
beforeAll(async () => {
  t = await bootMigratedDb();
}, 240_000);
afterAll(async () => {
  await t?.stop();
});
beforeEach(async () => {
  for (const table of [episodeFixAttempts, episodeFixRuns, fixRequests, permissionAudit, mediaItems, appSettings]) await t.db.delete(table);
});
const set = (x: Partial<FixStagingShowSetting>) => setFixStagingShow({ db: t.db, set: x, actorId: null });

describe('the setting', () => {
  it('is off and names nothing until staff say so, and each change is audited', async () => {
    expect(await getFixStagingShow(t.db)).toEqual({ enabled: false, seriesId: null, tvdbId: null });
    expect(await leaveOutStagingShow(t.db)()).toBeNull();
    await set({ tvdbId: 75713 });
    // Named before it is in Sonarr, and off: it is left out of every list from here on.
    expect(await leaveOutStagingShow(t.db)()).toEqual({ seriesId: null, tvdbId: 75713 });
    await expect(set({ enabled: true })).rejects.toThrow('both its Sonarr id and its TVDB id');
    await set({ seriesId: 2000 });
    await set({ enabled: true });
    expect(await getFixStagingShow(t.db)).toEqual({ enabled: true, seriesId: 2000, tvdbId: 75713 });
    expect((await t.db.select().from(permissionAudit)).filter((a) => JSON.stringify(a.detail).includes('fix_staging_show'))).toHaveLength(3);
  });

  it('reads anything that is not whole as off', async () => {
    for (const value of [{ enabled: true }, { enabled: true, seriesId: 1, tvdbId: '2' }, { enabled: true, seriesId: -1, tvdbId: 2 }]) {
      await t.db.delete(appSettings);
      await t.db.insert(appSettings).values({ key: 'fix_staging_show', value });
      expect((await getFixStagingShow(t.db)).enabled).toBe(false);
    }
  });

  it('never names a show of the library, by either id', async () => {
    await upsertMediaItemsBatch({ db: t.db, arrKind: 'sonarr', items: [{ arrItemId: 77, tvdbId: 1, title: 'Some Show', sortTitle: 'some show', monitored: true, qualityProfileId: 1, qualityProfileName: 'Any', rootFolder: '/tv' }] });
    await expect(set({ tvdbId: 1 })).rejects.toThrow('"Some Show" is a show of this library');
    await expect(set({ tvdbId: 5, seriesId: 77 })).rejects.toThrow('"Some Show" is a show of this library');
    await set({ tvdbId: 5, seriesId: 88 });
  });

  it('cannot name another show while a run uses this one or has left something on it, and can always be switched off', async () => {
    await upsertMediaItemsBatch({ db: t.db, arrKind: 'sonarr', items: [{ arrItemId: 77, tvdbId: 1, title: 'Some Show', sortTitle: 'some show', monitored: true, qualityProfileId: 1, qualityProfileName: 'Any', rootFolder: '/tv' }] });
    const [item] = await t.db.select().from(mediaItems);
    await set({ tvdbId: 5, seriesId: 88, enabled: true });
    await startEpisodeFixRun({ db: t.db, mediaItemId: item!.id, seriesId: 77, seasonNumber: 1, episodeId: 3, episodeIds: [3], label: 'S01E03', requesterId: null, oldFile: { id: 1, path: '/tv/a.mkv', size: 5 } });
    await t.db.update(episodeFixRuns).set({ stagingSeriesId: 88 });
    await expect(set({ tvdbId: 6, seriesId: 89 })).rejects.toThrow('uses this one');
    await t.db.update(episodeFixRuns).set({ finishedAt: new Date(), state: 'needs_staff' });
    await expect(set({ tvdbId: null, seriesId: null, enabled: false })).rejects.toThrow('has left something');
    await set({ enabled: false });
    await t.db.update(episodeFixRuns).set({ stagingClearedAt: new Date() });
    await set({ tvdbId: null, seriesId: null });
  });
});

describe('its episodes', () => {
  const eps = (...at: Array<[number, number]>) => at.map(([seasonNumber, episodeNumber]) => ({ id: seasonNumber * 100 + episodeNumber, seriesId: 88, seasonNumber, episodeNumber, title: 'x', hasFile: false, monitored: false }));
  const ids = (p: ReturnType<typeof placesOnStagingShow>) => p && [p.staging.map((e) => e.id), p.safe.map((e) => e.id)];
  it('are twice as many as the file has, in a row in one season, and never a special', () => {
    expect(ids(placesOnStagingShow(eps([0, 1], [0, 2], [1, 1], [1, 2], [1, 3]), 1))).toEqual([[101], [102]]);
    expect(ids(placesOnStagingShow(eps([1, 1], [1, 2], [1, 4], [2, 1], [2, 2], [2, 3], [2, 4]), 2))).toEqual([[201, 202], [203, 204]]);
    expect(placesOnStagingShow(eps([1, 1], [1, 2], [1, 4]), 2)).toBeNull();
  });
});

it('every client of the whole of Sonarr leaves the staging show out, or is one of these', () => {
  const root = new URL('../../', import.meta.url);
  const files = readdirSync(root).flatMap((pkg) => {
    try {
      return (readdirSync(new URL(`${pkg}/src/`, root), { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')).map((f) => `${pkg}/src/${f}`);
    } catch {
      return [];
    }
  });
  const made = files.flatMap((f) => (readFileSync(new URL(f, root), 'utf8').match(/new SonarrClient\([^\n]*/g) ?? []).filter((line) => !line.includes('leaveOut')).map(() => f));
  // Each of these reads shows by their id only, or, in title-exclusion, has to know every show that Sonarr has. `arr-clients` gets it from its caller.
  expect([...new Set(made)].sort()).toEqual(['arr/src/read.ts', 'domain/src/arr-clients.ts', 'domain/src/mislabel-block.ts', 'domain/src/release-block.ts', 'domain/src/seerr-issue-writes.ts', 'domain/src/seerr-issues.ts', 'domain/src/title-exclusion.ts']);
  const users = files.filter((f) => f !== 'arr/src/read.ts' && readFileSync(new URL(f, root), 'utf8').includes('arrReadClientsFromEnv('));
  expect(users).toEqual([]);
  const whole = files.filter((f) => readFileSync(new URL(f, root), 'utf8').includes('wholeSonarr: true'));
  expect(whole).toEqual(['domain/src/episode-fix-worker.ts']);
});
