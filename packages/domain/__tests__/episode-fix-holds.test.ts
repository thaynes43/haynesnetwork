// DESIGN-055 D-16 (OpenProject #1562) — a held download belongs to its Fix Run: the queue janitor (importable, have_better,
// bad_release, the D-24 retry), Activity and the Title Check leave it alone. Every case runs the same reads with no run
// first, so a pass also proves that nothing changes without one.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  arrQueueCleanupActions,
  episodeFixAttempts,
  episodeFixRuns,
  fixRequests,
  titleChecks,
  type EpisodeFixState,
} from '@hnet/db';
import type { SonarrHistoryRecord, SonarrImportHistoryRecord, SonarrQueueRecord } from '@hnet/arr';
import { buildArrActivityAdapter } from '../src/activity/arr-adapter';
import {
  FIX_RUN_HOLD_REASON,
  isHeldByFixRun,
  readFixRunDownloads,
} from '../src/episode-fix-holds';
import type { SonarrImportCheck } from '../src/import-check';
import {
  ARR_QUEUE_CLEANUP_CONFIG_DEFAULT,
  evaluateQueueCleanup,
  type ArrQueueCleanupConfig,
  type QueueCleanupFailedDownload,
  type QueueCleanupInstanceClient,
  type QueueCleanupQueueItem,
} from '../src/queue-cleanup';
import { runTitleCheck } from '../src/title-check';
import { upsertMediaItemsBatch } from '../src/index';
import { bootMigratedDb, type TestDb } from './helpers';

const SERIES = 77;
const E = 7703;
const P = 7705;
const OURS = '2bfe0b03-d7a8-4058-a4b4-bc27513e0958';
const RELEASE = 'Some.Show.S01E03.1080p.WEB-DL.H.264-GRP';
const NOW = new Date('2026-12-29T12:00:00Z');

let t: TestDb;
let mediaItemId: string;

beforeAll(async () => {
  t = await bootMigratedDb();
  await upsertMediaItemsBatch({
    db: t.db,
    arrKind: 'sonarr',
    items: [
      { arrItemId: SERIES, tvdbId: 1, title: 'Some Show', sortTitle: 'some show', monitored: true, qualityProfileId: 1, qualityProfileName: 'Any', rootFolder: '/tv' },
    ],
  });
  mediaItemId = (await t.db.query.mediaItems.findMany())[0]!.id;
}, 240_000);
afterAll(async () => {
  await t?.stop();
});
beforeEach(async () => {
  await t.db.delete(episodeFixAttempts);
  await t.db.delete(episodeFixRuns);
  await t.db.delete(fixRequests);
  await t.db.delete(arrQueueCleanupActions);
  await t.db.delete(titleChecks);
});

/** A Fix Run that grabbed RELEASE for P. */
async function run(state: EpisodeFixState = 'downloading', downloadId: string | null = OURS) {
  const [fix] = await t.db
    .insert(fixRequests)
    .values({ mediaItemId, targetScope: 'episode', targetArrChildId: E, reason: 'auto', pathTaken: 'checked_swap', status: 'actioned' })
    .returning();
  const [row] = await t.db
    .insert(episodeFixRuns)
    .values({
      fixRequestId: fix!.id,
      mediaItemId,
      seriesId: SERIES,
      seasonNumber: 1,
      leadEpisodeId: E,
      episodeIds: [E],
      stagingEpisodeIds: [P],
      state,
      deadlineAt: NOW,
      finishedAt: ['completed', 'not_fixed'].includes(state) ? NOW : null,
    })
    .returning();
  await t.db.insert(episodeFixAttempts).values({
    runId: row!.id,
    attemptNo: 1,
    guid: 'g',
    indexerId: 1,
    releaseTitle: RELEASE,
    normalizedTitle: 'x',
    grabbed: true,
    downloadId,
  });
}

/** Our finished download as Sonarr lists it: under E, waiting for import. */
const queueItem = (o: Partial<QueueCleanupQueueItem> = {}): QueueCleanupQueueItem => ({
  queueItemId: 1,
  downloadId: OURS,
  title: RELEASE,
  addedAt: null,
  status: 'completed',
  trackedDownloadStatus: 'warning',
  trackedDownloadState: 'importPending',
  errorMessage: null,
  targetId: E,
  parentId: SERIES,
  statusMessages: [{ title: RELEASE, messages: ['Episode 1x03 was not found in the grabbed release: ' + RELEASE] }],
  ...o,
});

const ENFORCED: ArrQueueCleanupConfig = {
  ...structuredClone(ARR_QUEUE_CLEANUP_CONFIG_DEFAULT),
  minItemAgeHours: 0,
  modes: {
    ...structuredClone(ARR_QUEUE_CLEANUP_CONFIG_DEFAULT.modes),
    sonarr: { have_better: 'enforce', retry_import: 'enforce', bad_release: 'enforce', importable: 'enforce' },
  },
};

/** One enforced janitor pass over Sonarr; returns what it did to Sonarr and the rows it wrote. */
async function janitor(items: QueueCleanupQueueItem[], failures: QueueCleanupFailedDownload[] = []) {
  await t.db.delete(arrQueueCleanupActions);
  const did: string[] = [];
  const client = (queue: QueueCleanupQueueItem[], failed: QueueCleanupFailedDownload[] = []): QueueCleanupInstanceClient =>
    ({
      getQueueAll: async () => queue,
      deleteQueueItem: async (i: QueueCleanupQueueItem) => void did.push(`remove ${i.downloadId}`),
      processMonitoredDownloads: async () => void did.push('retry all'),
      monitoredTargets: async (qis: QueueCleanupQueueItem[]) => qis,
      searchTargets: async (qis: QueueCleanupQueueItem[]) => void did.push(`search ${qis.map((q) => q.targetId)}`),
      importCheck: async (qis: QueueCleanupQueueItem[]) => {
        did.push(`check ${qis[0]!.downloadId}`);
        return { verdict: 'importable', reason: 'title_agrees', downloadId: qis[0]!.downloadId, files: [{}], targets: [] } as unknown as SonarrImportCheck;
      },
      manualImport: async (c: SonarrImportCheck) => void did.push(`import ${c.downloadId}`),
      failedDownloads: {
        redownloadFailed: async () => false,
        failedSince: async () => failed,
        monitored: async (fs: QueueCleanupFailedDownload[]) => fs,
        search: async (fs: QueueCleanupFailedDownload[]) => void did.push(`search ${fs.map((f) => f.targetId)}`),
      },
    }) as unknown as QueueCleanupInstanceClient;
  await evaluateQueueCleanup({
    db: t.db,
    clients: { sonarr: client(items, failures), radarr: client([]), lidarr: client([]) },
    config: ENFORCED,
    now: NOW,
  });
  const rows = await t.db.select().from(arrQueueCleanupActions);
  return { did, rows: rows.map((r) => ({ downloadId: r.downloadId, action: r.action, reason: r.reason })) };
}

const HELD_ROW = { downloadId: OURS, action: 'none', reason: FIX_RUN_HOLD_REASON };

describe('the queue janitor', () => {
  const classes: Array<[string, QueueCleanupQueueItem, string[]]> = [
    ['importable', queueItem(), [`check ${OURS}`, `import ${OURS}`]],
    [
      'have_better',
      queueItem({ statusMessages: [{ title: RELEASE, messages: ['Not an upgrade for existing episode file(s)'] }] }),
      [`remove ${OURS}`],
    ],
    [
      'bad_release',
      queueItem({ trackedDownloadStatus: 'error', trackedDownloadState: 'importFailed', statusMessages: [{ title: RELEASE, messages: ['Unable to parse the release title'] }] }),
      [`remove ${OURS}`, `search ${E}`],
    ],
  ];
  it.each(classes)('leaves a held %s download to its run, and acts on it with no open run', async (_class, held, acts) => {
    expect((await janitor([held])).did).toEqual(acts);

    await run();
    const { did, rows } = await janitor([held]);
    expect(did).toEqual([]);
    expect(rows).toEqual([HELD_ROW]);

    // Another download of the same episode is still the janitor's.
    const other = { ...held, queueItemId: 2, downloadId: 'someone-elses', title: 'Some.Show.S01E03.720p.WEB-DL-OTHER' };
    expect((await janitor([held, other])).did).toEqual(acts.map((a) => a.replace(OURS, 'someone-elses')));
  });

  it('acts on the download again once the run has ended', async () => {
    await run('not_fixed');
    expect((await janitor([queueItem()])).did).toEqual([`check ${OURS}`, `import ${OURS}`]);
    // So is a later download that is stuck on what was the Staging Episode.
    const onP = queueItem({ downloadId: 'later', title: 'Some.Show.S01E05.1080p.WEB-DL.H.264-GRP', targetId: P });
    expect((await janitor([onP])).did).toEqual(['check later', 'import later']);
  });

  it('holds by release name while the grab has no download id yet', async () => {
    await run('grabbing', null);
    expect((await janitor([queueItem()])).did).toEqual([]);
  });

  const failure: QueueCleanupFailedDownload = {
    historyId: 9,
    downloadId: OURS,
    title: RELEASE,
    failedAt: new Date(NOW.getTime() - 60_000),
    message: 'Aborted, cannot be completed',
    targetId: P,
    parentId: SERIES,
    regrabbed: false,
  };
  it.each(['downloading', 'completed'] as const)(
    'never searches for the Staging Episode after a failed download of a run (%s)',
    async (state) => {
      expect((await janitor([], [failure])).did).toEqual([`search ${P}`]);
      await run(state);
      const { did, rows } = await janitor([], [failure]);
      expect(did).toEqual([]);
      expect(rows).toEqual([HELD_ROW]);
      expect((await janitor([], [{ ...failure, downloadId: 'someone-elses' }])).did).toEqual([`search ${P}`]);
    },
  );
});

describe('Activity', () => {
  const none = { getQueueAll: async () => [], getHistory: async () => ({ records: [] }) };
  const record = { id: 1, ...queueItem(), seriesId: SERIES, episodeId: E } as unknown as SonarrQueueRecord;
  const staged = {
    id: 5,
    eventType: 'downloadFolderImported',
    date: NOW.toISOString(),
    seriesId: SERIES,
    episodeId: P,
    downloadId: OURS,
    sourceTitle: RELEASE,
  } as unknown as SonarrHistoryRecord;
  const list = (queue: SonarrQueueRecord[], history: SonarrHistoryRecord[]) =>
    buildArrActivityAdapter(
      { radarr: none, lidarr: none, sonarr: { getQueueAll: async () => queue, getHistory: async () => ({ records: history }) } },
      { now: () => NOW, fixRunDownloads: (downloadIds) => readFixRunDownloads({ db: t.db, downloadIds }) },
    )
      .list()
      .then((items) => items.map((i) => `${i.id} ${i.stage}`).sort());

  it('hides a held download and its staging import, and shows both with no run', async () => {
    const both = [`arr:sonarr:${SERIES}:${E} failed`, `arr:sonarr:${SERIES}:${P} completed`];
    expect(await list([record], [staged])).toEqual(both);
    await run();
    expect(await list([record], [staged])).toEqual([]);
    // A real import of E, or another download of it, still shows.
    expect(await list([{ ...record, downloadId: 'other' }], [])).toEqual([both[0]]);
    expect(await list([], [{ ...staged, episodeId: E }])).toEqual([`arr:sonarr:${SERIES}:${E} completed`]);
  });

  it('still hides the staging import after the run has ended', async () => {
    await run('completed');
    expect(await list([], [staged])).toEqual([]);
    // Only that download: a later one of the same episode shows.
    expect(await list([], [{ ...staged, downloadId: 'later' }])).toEqual([`arr:sonarr:${SERIES}:${P} completed`]);
    expect(await list([{ ...record, episodeId: P, downloadId: 'later' }], [])).toEqual([`arr:sonarr:${SERIES}:${P} failed`]);
  });
});

describe('the Title Check', () => {
  const imported = {
    id: 5,
    eventType: 'downloadFolderImported',
    date: new Date(NOW.getTime() - 60_000).toISOString(),
    seriesId: SERIES,
    episodeId: P,
    sourceTitle: 'Some.Show.S01E05.The.Third.Story.1080p.WEB-DL.H.264-GRP',
    downloadId: OURS,
    fileId: 900,
    droppedPath: null,
    importedPath: null,
    releaseGroup: 'GRP',
  } satisfies SonarrImportHistoryRecord;
  const sonarr = {
    getImportHistorySince: async () => [imported],
    listEpisodes: async () => [
      { id: E, seasonNumber: 1, episodeNumber: 3, title: 'The Third Story', episodeFileId: 0 },
      { id: P, seasonNumber: 1, episodeNumber: 5, title: 'Something Else', episodeFileId: 900 },
    ],
  };

  it('does not flag the Staging Episode, and flags the same import with no run', async () => {
    expect(await runTitleCheck({ db: t.db, sonarr, now: NOW })).toMatchObject({ files: 1, flagsOpened: 1 });
    await t.db.delete(titleChecks);
    await run();
    expect(await runTitleCheck({ db: t.db, sonarr, now: NOW })).toMatchObject({ files: 0, flagsOpened: 0 });
  });

  it('flags a later mislabelled import on the same episode, after the run has ended', async () => {
    await run('completed');
    const later = { ...sonarr, getImportHistorySince: async () => [{ ...imported, downloadId: 'later' }] };
    expect(await runTitleCheck({ db: t.db, sonarr: later, now: NOW })).toMatchObject({ files: 1, flagsOpened: 1 });
  });
});

describe('isHeldByFixRun', () => {
  const download = { runId: 'r', open: true, current: true, seriesId: SERIES, episodeIds: [E], stagingEpisodeIds: [P], downloadId: OURS, releaseTitle: RELEASE };
  it('matches by download id and series, not by name, once the id is known', () => {
    expect(isHeldByFixRun([download], { downloadId: OURS, seriesId: SERIES, title: null })).toBe(true);
    expect(isHeldByFixRun([download], { downloadId: 'other', seriesId: SERIES, title: RELEASE })).toBe(false);
    expect(isHeldByFixRun([download], { downloadId: OURS, seriesId: 78, title: RELEASE })).toBe(false);
    expect(isHeldByFixRun([{ ...download, open: false }], { downloadId: OURS, seriesId: SERIES })).toBe(false);
  });
  it('matches by name only for the release the run is at now, while its id is unknown', () => {
    const record = { downloadId: 'someone', seriesId: SERIES, title: RELEASE };
    expect(isHeldByFixRun([{ ...download, downloadId: null }], record)).toBe(true);
    expect(isHeldByFixRun([{ ...download, downloadId: null, current: false }], record)).toBe(false);
  });
  it('reads which release that is', async () => {
    await run('downloading', null);
    expect((await readFixRunDownloads({ db: t.db })).map((d) => d.current)).toEqual([true]);
    await t.db.update(episodeFixAttempts).set({ outcome: 'failed', outcomeReason: 'x' });
    expect((await readFixRunDownloads({ db: t.db })).map((d) => [d.open, d.current])).toEqual([[true, false]]);
  });
});
