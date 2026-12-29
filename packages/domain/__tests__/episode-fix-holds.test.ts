// DESIGN-055 D-16 (OpenProject #1562) — a held download belongs to its Fix Run: the queue janitor (importable, have_better,
// bad_release, the D-24 retry), Activity and the Title Check leave it alone. Every case runs the same reads with no run
// first, so a pass also proves that nothing changes without one.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isNull } from 'drizzle-orm';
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
  FIX_RUN_DONE_REASON,
  FIX_RUN_KEPT_REASON,
  FIX_RUN_WAIT_REASON,
  isHeldByFixRun,
  readFixRunDownloads,
} from '../src/episode-fix-holds';
import type { SonarrImportCheck } from '../src/import-check';
import {
  ARR_QUEUE_CLEANUP_CONFIG_DEFAULT,
  buildQueueCleanupClients,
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
  checkedFiles = [{}];
  onDisk = new Set();
  farReads = { asked: 0, fail: false };
  keepRows = false;
});

/** The run ends. */
const end = (at = NOW, state: EpisodeFixState = 'not_fixed') => t.db.update(episodeFixRuns).set({ state, finishedAt: at });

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
      createdAt: new Date(NOW.getTime() - 3_600_000),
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

/** The files the stand-in Import Check answers with. */
let checkedFiles: Array<{ episodeIds?: number[] }> = [{}];
/** The episodes that have a file. Null: Sonarr does not say. */
let onDisk: Set<number> | null = new Set<number>();
/** Reads of the failed downloads that go back further than two days. */
let farReads = { asked: 0, fail: false };
/** Leave the rows of earlier passes in place. */
let keepRows = false;

/** One enforced janitor pass over Sonarr; returns what it did to Sonarr and the rows it wrote. */
async function janitor(items: QueueCleanupQueueItem[], failures: QueueCleanupFailedDownload[] = [], now = NOW) {
  if (!keepRows) await t.db.delete(arrQueueCleanupActions);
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
        return { verdict: 'importable', reason: 'title_agrees', downloadId: qis[0]!.downloadId, files: checkedFiles, targets: [] } as unknown as SonarrImportCheck;
      },
      manualImport: async (c: SonarrImportCheck) => void did.push(`import ${c.downloadId}`),
      episodesWithFile: async () => onDisk ?? Promise.reject(new Error('away')),
      failedDownloads: {
        redownloadFailed: async () => false,
        failedSince: async (since: Date) => {
          if (now.getTime() - since.getTime() > 48 * 3_600_000) {
            farReads.asked += 1;
            if (farReads.fail) throw new Error('timed out');
          }
          return failed.filter((f) => f.failedAt >= since).map(({ grabbedHistory: g, ...f }) => (g && Date.parse(g.date) >= since.getTime() ? { ...f, grabbedHistory: g } : f));
        },
        monitored: async (fs: QueueCleanupFailedDownload[]) => fs.filter((f) => !(f.onlyIfMissing && onDisk?.has(f.targetId))),
        search: async (fs: QueueCleanupFailedDownload[]) => void did.push(`search ${fs.map((f) => f.targetId)}`),
      },
    }) as unknown as QueueCleanupInstanceClient;
  await evaluateQueueCleanup({
    db: t.db,
    clients: { sonarr: client(items, failures), radarr: client([]), lidarr: client([]) },
    config: ENFORCED,
    now,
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

    // Another download of the same episode waits too, for as long as the run is open.
    const other = { ...held, queueItemId: 2, downloadId: 'someone-elses', title: 'Some.Show.S01E03.720p.WEB-DL-OTHER' };
    expect(await janitor([held, other])).toEqual({ did: [], rows: [HELD_ROW, { downloadId: 'someone-elses', action: 'none', reason: FIX_RUN_WAIT_REASON }] });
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
      const theirs = await janitor([], [{ ...failure, downloadId: 'someone-elses' }]);
      expect(theirs.did).toEqual(state === 'completed' ? [`search ${P}`] : []);
      if (state !== 'completed') expect(theirs.rows).toEqual([{ downloadId: 'someone-elses', action: 'none', reason: FIX_RUN_WAIT_REASON }]);
    },
  );
});

describe('a download of somebody else that names a held episode (edge cases of #1562)', () => {
  const bad = (o: Partial<QueueCleanupQueueItem> = {}) =>
    queueItem({
      downloadId: 'theirs', title: 'Some.Show.S01.PACK', trackedDownloadStatus: 'error', trackedDownloadState: 'importFailed',
      statusMessages: [{ title: 'Some.Show.S01.PACK', messages: ['Unable to parse the release title'] }], ...o,
    });
  const failure = (o: Partial<QueueCleanupFailedDownload> = {}): QueueCleanupFailedDownload => ({
    historyId: 9, downloadId: 'theirs', title: 'Some.Show.S01.PACK', failedAt: new Date(NOW.getTime() - 60_000), message: 'Aborted, cannot be completed',
    targetId: E, parentId: SERIES, regrabbed: false, ...o,
  });
  const NEXT = 7704;

  it.each([['the episode', E], ['the spare episode', P]])('waits whole, also for its other episodes, when it names %s', async (_, held) => {
    const pack = [bad({ queueItemId: 1, targetId: held }), bad({ queueItemId: 2, targetId: NEXT })];
    expect((await janitor(pack)).did).toEqual(['remove theirs', `search ${held},${NEXT}`]);
    await run();
    const { did, rows } = await janitor(pack);
    expect(did).toEqual([]);
    expect(rows).toEqual(pack.map(() => ({ downloadId: 'theirs', action: 'none', reason: FIX_RUN_WAIT_REASON })));
    // Another show, and another episode of this one, are not held up.
    expect((await janitor([bad({ targetId: E, parentId: 78 })])).did).toEqual(['remove theirs', `search ${E}`]);
    expect((await janitor([bad({ targetId: NEXT })])).did).toEqual(['remove theirs', `search ${NEXT}`]);
    await end();
    expect((await janitor(pack)).did).toEqual(['remove theirs', `search ${held},${NEXT}`]);
  });

  it('is not imported when only its file, not its record, is for a held episode', async () => {
    const neighbour = queueItem({ downloadId: 'double', targetId: NEXT });
    checkedFiles = [{ episodeIds: [NEXT, P] }];
    expect((await janitor([neighbour])).did).toEqual(['check double', 'import double']);
    await run();
    const { did, rows } = await janitor([neighbour]);
    expect(did).toEqual(['check double']);
    expect(rows).toEqual([{ downloadId: 'double', action: 'none', reason: FIX_RUN_WAIT_REASON }]);
    checkedFiles = [{ episodeIds: [NEXT] }];
    expect((await janitor([neighbour])).did).toEqual(['check double', 'import double']);
  });

  it('does not count its waiting hours as tries to import it', async () => {
    const stuck = queueItem({ downloadId: 'theirs', statusMessages: [], targetId: E });
    await run();
    keepRows = true;
    for (let h = 8; h > 0; h -= 1) expect((await janitor([stuck], [], new Date(NOW.getTime() - h * 3_600_000))).did).toEqual([]);
    await end();
    expect((await janitor([stuck])).did).toEqual(['retry all']);
  });

  it('that failed waits episode by episode, uses up no try, and is searched once the run has ended', async () => {
    await run();
    keepRows = true;
    const pack = [failure(), failure({ historyId: 10, targetId: NEXT })];
    expect((await janitor([], pack)).did).toEqual([`search ${NEXT}`]);
    expect((await janitor([], pack)).did).toEqual([]);
    expect((await janitor([], pack)).did).toEqual([]);
    await end();
    expect((await janitor([], pack)).did).toEqual([`search ${E}`]);
    expect((await janitor([], pack)).did).toEqual([]);
  });

  it('that failed is not forgotten when the run was open for longer than the retry looks back', async () => {
    const later = (h: number) => new Date(NOW.getTime() + h * 3_600_000);
    const old = failure({ historyId: 11, targetId: NEXT, downloadId: 'old one' });
    await run();
    keepRows = true;
    expect((await janitor([], [failure(), old])).did).toEqual([`search ${NEXT}`]);
    await end(later(29));
    // A failure of an episode that no run held stays as old as it is.
    expect((await janitor([], [failure(), failure({ historyId: 12, targetId: NEXT, downloadId: 'never seen' })], later(30))).did).toEqual([`search ${E}`]);
  });

  it.each([['before', -90 * 60_000], ['during', -60_000]])('that failed %s a run which replaced the file is closed without a search, with the reason', async (_, ago) => {
    await run('exchanging');
    keepRows = true;
    onDisk!.add(E);
    const pack = [failure({ failedAt: new Date(NOW.getTime() + ago) }), failure({ historyId: 10, targetId: P })];
    expect((await janitor([], pack)).did).toEqual([]);
    await end(NOW, 'completed');
    const { did, rows } = await janitor([], pack);
    // The spare episode has no copy of the run's any more, so its failure is searched as after any other ending.
    expect(did).toEqual([`search ${P}`]);
    expect(rows.filter((r) => r.reason === FIX_RUN_DONE_REASON)).toEqual([{ downloadId: 'theirs', action: 'none', reason: FIX_RUN_DONE_REASON }]);
    expect((await janitor([], pack)).did).toEqual([]);
    // A download that fails after the run is one like any other.
    const later = new Date(NOW.getTime() + 3_600_000);
    const sentAt = (at: number) => ({ grabbedHistory: { id: 1, downloadId: 'new', title: 'x', date: new Date(at).toISOString() } });
    const newer = failure({ downloadId: 'new', failedAt: new Date(later.getTime() - 60_000), ...sentAt(NOW.getTime() + 60_000) });
    expect((await janitor([], [newer], later)).did).toEqual([`search ${E}`]);
    // One that was still coming in when the run ended is not.
    const running = failure({ ...newer, downloadId: 'running', ...sentAt(NOW.getTime() - 60_000) });
    expect(await janitor([], [running], later)).toMatchObject({ did: [], rows: expect.arrayContaining([{ downloadId: 'running', action: 'none', reason: FIX_RUN_DONE_REASON }]) as unknown });
  });

  describe('that was still coming in when the run ended, and failed later', () => {
    const HOUR = 3_600_000;
    const show = (o: { hasFile?: boolean } = {}) => [{ id: E, season: 1, hasFile: true }, { id: P, season: 1, ...o }];
    const story = (grabbed: number, ...on: number[]) => ({
      queue: false,
      history: on.flatMap((episodeId) => [{ eventType: 'grabbed', downloadId: 'theirs', episodeId, at: -grabbed * HOUR }, { eventType: 'downloadFailed', downloadId: 'theirs', episodeId, at: -0.1 * HOUR }]),
    });
    const ended = async (state: EpisodeFixState, hoursAgo: number) => {
      await run('exchanging');
      await t.db.update(episodeFixRuns).set({ createdAt: new Date(NOW.getTime() - (hoursAgo + 1) * HOUR) });
      await end(new Date(NOW.getTime() - hoursAgo * HOUR), state);
    };
    // The run ended 2 hours ago, or longer ago than the retry looks back. So did the grab.
    it.each([[2, 3], [2, 40], [30, 40], [30, 31]])('is not searched for the replaced episode, only for the empty spare one: ended %i hours ago, sent for %i hours ago', async (hours, grabbed) => {
      await ended('completed', hours);
      expect((await realJanitor(show(), story(grabbed, E, P))).sent).toEqual([`episodes ${P}`]);
      expect((await t.db.select().from(arrQueueCleanupActions)).find((r) => r.targetId === E)).toMatchObject({ action: 'none', reason: FIX_RUN_DONE_REASON });
      expect((await realJanitor(show({ hasFile: true }), story(grabbed, E, P))).sent).toEqual([]);
    });
    it.each([[2, 3], [30, 40]])('is searched for the spare episode only while that is empty, after an ending with staff: %i, %i', async (hours, grabbed) => {
      await ended('needs_staff', hours);
      expect((await realJanitor(show({ hasFile: true }), story(grabbed, P))).sent).toEqual([]);
      expect((await realJanitor(show(), story(grabbed, P))).sent).toEqual([`episodes ${P}`]);
    });
    it.each([[2, 1], [30, 29], [30, 3]])('is one like any other when it was sent for after that: %i, %i', async (hours, grabbed) => {
      await ended('completed', hours);
      expect((await realJanitor(show({ hasFile: true }), story(grabbed, E, P))).sent).toEqual([`episodes ${E},${P}`]);
    });
    it.each([[2, 3], [30, 40]])('is searched for the replaced episode too when that has no file any more: %i, %i', async (hours, grabbed) => {
      await ended('completed', hours);
      expect((await realJanitor([{ id: E, season: 1 }, { id: P, season: 1 }], story(grabbed, E, P))).sent).toEqual([`episodes ${E},${P}`]);
    });
    it('waits for the next pass when Sonarr does not say whether it has one', async () => {
      await ended('completed', 2);
      keepRows = true;
      const ofE = failure({ grabbedHistory: { id: 1, downloadId: 'theirs', title: 'x', date: new Date(NOW.getTime() - 3 * HOUR).toISOString() } });
      onDisk = null;
      expect(await janitor([], [ofE, failure({ downloadId: 'another', targetId: NEXT })])).toMatchObject({ did: [`search ${NEXT}`], rows: [{ downloadId: 'another' }] });
      onDisk = new Set([E]);
      expect((await janitor([], [ofE])).rows).toContainEqual({ downloadId: 'theirs', action: 'none', reason: FIX_RUN_DONE_REASON });
    });

    const longAgo = (o: Partial<QueueCleanupFailedDownload> = {}) => failure({ grabbedHistory: { id: 1, downloadId: 'theirs', title: 'x', date: new Date(NOW.getTime() - 80 * HOUR).toISOString() }, ...o });
    it('does not stop the retry of the others when the longer read fails, and counts as sent for before the end', async () => {
      await ended('completed', 72);
      onDisk!.add(E);
      farReads.fail = true;
      const { did, rows } = await janitor([], [longAgo(), failure({ downloadId: 'another', targetId: NEXT })]);
      expect([did, farReads.asked]).toEqual([[`search ${NEXT}`], 1]);
      expect(rows).toContainEqual({ downloadId: 'theirs', action: 'none', reason: FIX_RUN_DONE_REASON });
    });
    it('is read for that far back only until it has its row, and never when it is still queued or was removed by hand', async () => {
      await ended('completed', 72);
      onDisk!.add(E);
      keepRows = true;
      await janitor([], [longAgo()]);
      expect(farReads.asked).toBe(1);
      await janitor([], [longAgo()]);
      await janitor([], [longAgo({ downloadId: 'by hand', message: 'Manually marked as failed' })]);
      await janitor([queueItem({ downloadId: 'queued', targetId: NEXT })], [longAgo({ downloadId: 'queued' })]);
      expect(farReads.asked).toBe(1);
    });
  });

  /** The janitor's own client for Sonarr, over a show with these episodes. */
  async function realJanitor(
    episodes: Array<{ id: number; season: number; hasFile?: boolean; monitored?: boolean }>,
    o: { queue?: boolean; history?: Array<{ eventType: string; downloadId: string; episodeId: number; at: number; data?: Record<string, string> }> } = {},
  ) {
    const sent: string[] = [];
    const command = (what: string) => (sent.push(what), Promise.resolve({ id: 1, name: 'x', status: 'queued' }));
    const none = { getQueueAll: async () => [], getHistorySince: async () => [], getDownloadClientConfig: async () => ({ autoRedownloadFailed: false }) };
    const record = { ...bad(), id: 1, seriesId: SERIES, episodeId: null };
    const clients = buildQueueCleanupClients({
      read: {
        sonarr: {
          ...none,
          getQueueAll: async () => (o.queue === false ? [] : [record]),
          getHistorySince: async (since: Date, type: string) =>
            (o.history ?? []).filter((h) => h.eventType === type && NOW.getTime() + h.at >= since.getTime()).map((h, i) => ({ id: i + 1, seriesId: SERIES, sourceTitle: h.downloadId, date: new Date(NOW.getTime() + h.at).toISOString(), data: {}, ...h })),
          getSeriesById: async () => ({ id: SERIES, monitored: true }),
          getSeasonMonitoring: async () => [...new Set(episodes.map((e) => e.season))].map((seasonNumber) => ({ seasonNumber, monitored: true })),
          listEpisodes: async () =>
            episodes.map((e) => ({ id: e.id, seasonNumber: e.season, episodeNumber: e.id % 100, title: 'x', hasFile: e.hasFile ?? false, monitored: e.monitored ?? true, airDateUtc: '2020-01-01T00:00:00Z' })),
        },
        radarr: none,
        lidarr: none,
      },
      write: {
        sonarr: {
          deleteQueueItem: async () => void sent.push('remove'),
          searchSeries: (id: number) => command(`show ${id}`),
          searchSeason: (id: number, season: number) => command(`season ${season} of ${id}`),
          searchEpisodes: (ids: number[]) => command(`episodes ${ids}`),
        },
        radarr: {},
        lidarr: {},
      },
    } as unknown as Parameters<typeof buildQueueCleanupClients>[0]);
    if (!keepRows) await t.db.delete(arrQueueCleanupActions);
    await evaluateQueueCleanup({ db: t.db, clients, config: ENFORCED, now: NOW });
    const rows = await t.db.select().from(arrQueueCleanupActions);
    return { sent, actions: rows.map((r) => `${r.action} ${r.outcome}`) };
  }

  it('that names no episode is removed, and the show is then searched without the held ones', async () => {
    const show = [
      { id: 7701, season: 1, hasFile: true }, { id: E, season: 1 }, { id: NEXT, season: 1 }, { id: P, season: 1 }, { id: 7706, season: 1, monitored: false },
      { id: 7801, season: 2 },
    ];
    expect(await realJanitor(show)).toEqual({ sent: ['remove', `show ${SERIES}`], actions: ['blocklisted_searched done'] });
    await run();
    expect(await realJanitor(show)).toEqual({ sent: ['remove', `episodes ${NEXT}`, `season 2 of ${SERIES}`], actions: ['blocklisted_searched done', 'none observed', 'none observed'] });
    // Nothing else is wanted: nothing is searched, and the record does not say so.
    expect(await realJanitor(show.filter((e) => e.id !== NEXT && e.season === 1))).toEqual({ sent: ['remove'], actions: ['removed_blocklisted done', 'none observed', 'none observed'] });
  });

  const heldOnes = (o: { hasFile?: boolean; monitored?: boolean } = {}) => [{ id: E, season: 1, hasFile: true }, { id: NEXT, season: 1, hasFile: true }, { id: P, season: 1, ...o }];
  it('and the held ones are searched once the run has ended, those that are still missing and monitored', async () => {
    await run();
    keepRows = true;
    await realJanitor(heldOnes());
    // For as long as the run is open nothing more happens.
    expect((await realJanitor(heldOnes(), { queue: false })).sent).toEqual([]);
    await end();
    expect((await realJanitor(heldOnes(), { queue: false })).sent).toEqual([`episodes ${P}`]);
    expect((await realJanitor(heldOnes(), { queue: false })).sent).toEqual([]);
  });
  it.each([['has a file by then', { hasFile: true }], ['is not monitored', { monitored: false }]])('but not one that %s', async (_, how) => {
    await run();
    keepRows = true;
    await realJanitor(heldOnes(how));
    await end();
    expect((await realJanitor(heldOnes(how), { queue: false })).sent).toEqual([]);
  });

  it.each([
    ['its removal by the janitor, which says nothing of the episode', [{ eventType: 'downloadFailed', downloadId: 'theirs', episodeId: P, at: -60_000, data: { message: 'Manually marked as failed' } }], [`episodes ${P}`]],
    ['a failure, and that somebody sent for it again', [{ eventType: 'downloadFailed', downloadId: 'theirs', episodeId: P, at: -120_000 }, { eventType: 'grabbed', downloadId: 'another', episodeId: P, at: -60_000 }], []],
  ])("with what Sonarr's history has of that download: %s", async (_, history, sent) => {
    await run();
    keepRows = true;
    await realJanitor(heldOnes());
    await end();
    expect((await realJanitor(heldOnes(), { queue: false, history })).sent).toEqual(sent);
  });

  it('and only what was left out while this very run was open', async () => {
    const hours = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
    // Another run, on other episodes, was open for far longer.
    await run();
    await t.db.update(episodeFixRuns).set({ leadEpisodeId: 7701, episodeIds: [7701], stagingEpisodeIds: [7706], state: 'not_fixed', createdAt: hours(30), finishedAt: hours(0) });
    await run();
    await t.db.update(episodeFixRuns).set({ state: 'not_fixed', createdAt: hours(3), finishedAt: hours(1) }).where(isNull(episodeFixRuns.finishedAt));
    keepRows = true;
    const leftOutAt = (h: number) =>
      t.db.insert(arrQueueCleanupActions).values({ instance: 'sonarr', queueItemId: null, downloadId: `at ${h}`, title: 'x', targetId: P, actionClass: 'bad_release', mode: 'enforce', action: 'none', outcome: 'observed', reason: FIX_RUN_WAIT_REASON, createdAt: hours(h) });
    await leftOutAt(5);
    await leftOutAt(0.5);
    expect((await realJanitor(heldOnes(), { queue: false })).sent).toEqual([]);
    await leftOutAt(2);
    expect((await realJanitor(heldOnes(), { queue: false })).sent).toEqual([`episodes ${P}`]);
  });

  describe('after a run that left the old file on the spare episode for staff', () => {
    const before = new Date(NOW.getTime() - 90 * 60_000);
    const after = new Date(NOW.getTime() + 60_000);
    const later = new Date(NOW.getTime() + 3_600_000);

    it('a failure that waited is searched only while the spare episode is empty', async () => {
      const waited = [failure({ targetId: P, failedAt: before })];
      await run('exchanging');
      expect((await janitor([], waited)).did).toEqual([]);
      await end(NOW, 'needs_staff');
      onDisk!.add(P);
      expect((await janitor([], waited)).did).toEqual([]);
      onDisk!.clear();
      expect((await janitor([], waited)).did).toEqual([`search ${P}`]);
      // One from after the end, as always.
      onDisk!.add(P);
      expect((await janitor([], [failure({ targetId: P, failedAt: later, grabbedHistory: { id: 1, downloadId: 'theirs', title: 'x', date: after.toISOString() } })], later)).did).toEqual([`search ${P}`]);
    });

    it('a broken download that waited in the queue is removed, and the same goes for its search', async () => {
      await run('exchanging');
      await end(NOW, 'needs_staff');
      const pack = [bad({ targetId: P, addedAt: before }), bad({ queueItemId: 2, targetId: NEXT, addedAt: before })];
      onDisk!.add(P);
      expect((await janitor(pack)).did).toEqual(['remove theirs', `search ${NEXT}`]);
      onDisk!.clear();
      expect((await janitor(pack)).did).toEqual(['remove theirs', `search ${P},${NEXT}`]);
      onDisk!.add(P);
      expect((await janitor([bad({ targetId: P, addedAt: after })], [], later)).did).toEqual(['remove theirs', `search ${P}`]);
    });

    const kept = { downloadId: 'theirs', action: 'none', reason: FIX_RUN_KEPT_REASON };
    it('nothing that waited is imported onto it for as long as it has a file', async () => {
      await run('exchanging');
      await end(NOW, 'needs_staff');
      const waited = queueItem({ downloadId: 'theirs', targetId: P, addedAt: before });
      onDisk!.add(P);
      expect(await janitor([waited])).toEqual({ did: ['check theirs'], rows: [kept] });
      expect((await janitor([{ ...waited, addedAt: after }], [], later)).did).toEqual(['check theirs', 'import theirs']);
      // When that cannot be read, it counts as filled.
      onDisk = null;
      expect(await janitor([waited])).toEqual({ did: ['check theirs'], rows: [kept] });
      // Staff have emptied it, days later.
      onDisk = new Set();
      expect((await janitor([waited], [], new Date(NOW.getTime() + 72 * 3_600_000))).did).toEqual(['check theirs', 'import theirs']);
    });

    it('nor is one that is stuck tried again, and its hours of waiting are no tries', async () => {
      await run('exchanging');
      await end(NOW, 'needs_staff');
      const stuck = queueItem({ downloadId: 'theirs', statusMessages: [], targetId: P, addedAt: before });
      onDisk!.add(P);
      keepRows = true;
      for (let h = 1; h < 9; h += 1) expect((await janitor([stuck], [], new Date(NOW.getTime() + h * 3_600_000))).did).toEqual([]);
      onDisk!.clear();
      expect((await janitor([stuck], [], new Date(NOW.getTime() + 9 * 3_600_000))).did).toEqual(['retry all']);
    });
  });

  describe('that is still in the queue after a run which replaced the file', () => {
    const before = new Date(NOW.getTime() - 30 * 60_000);
    const after = new Date(NOW.getTime() + 60_000);
    const later = new Date(NOW.getTime() + 3_600_000);
    const DONE = { downloadId: 'theirs', action: 'removed_blocklisted', reason: FIX_RUN_DONE_REASON };
    beforeEach(async () => {
      await run('exchanging');
      await end(NOW, 'completed');
      onDisk!.add(E);
    });

    it('is one like any other once that episode has no file any more', async () => {
      onDisk!.clear();
      expect((await janitor([bad({ targetId: E, addedAt: before })])).did).toEqual(['remove theirs', `search ${E}`]);
      expect((await janitor([queueItem({ downloadId: 'theirs', targetId: E, addedAt: before })])).did).toEqual(['check theirs', 'import theirs']);
      expect((await janitor([queueItem({ downloadId: 'theirs', statusMessages: [], targetId: E, addedAt: before })])).did).toEqual(['retry all']);
    });

    it.each([['completed', E, FIX_RUN_DONE_REASON], ['needs_staff', P, FIX_RUN_KEPT_REASON]] as const)('waits whole, and is never removed for it, when a stuck pack names it: %s', async (state, targetId, reason) => {
      await end(NOW, state);
      onDisk!.add(P);
      keepRows = true;
      const pack = [NEXT, targetId].map((id, i) => queueItem({ queueItemId: i + 1, downloadId: 'theirs', statusMessages: [], targetId: id, addedAt: before }));
      for (let h = 1; h < 9; h += 1) expect((await janitor(pack, [], new Date(NOW.getTime() + h * 3_600_000))).did).toEqual([]);
      const rows = await t.db.select().from(arrQueueCleanupActions);
      expect([...new Set(rows.map((x) => `${x.action} ${x.reason}`))]).toEqual([`none ${reason}`]);
    });

    it('is removed when it is broken, and only its other episodes are searched', async () => {
      const pack = [bad({ targetId: E, addedAt: before }), bad({ queueItemId: 2, targetId: NEXT, addedAt: before })];
      const { did, rows } = await janitor(pack);
      expect(did).toEqual(['remove theirs', `search ${NEXT}`]);
      expect(rows[0]).toEqual(DONE);
      expect(rows[1]).toMatchObject({ action: 'blocklisted_searched' });
      expect(rows[1]!.reason).not.toBe(FIX_RUN_DONE_REASON);
      expect(await janitor([pack[0]!])).toEqual({ did: ['remove theirs'], rows: [DONE] });
      // One that came after the end is one like any other.
      expect((await janitor(pack.map((i) => ({ ...i, addedAt: after })), [], later)).did).toEqual(['remove theirs', `search ${E},${NEXT}`]);
    });

    it('also after two tries of the janitor, because no third search follows', async () => {
      keepRows = true;
      for (const downloadId of ['first', 'second']) {
        await t.db.insert(arrQueueCleanupActions).values({ instance: 'sonarr', queueItemId: 1, downloadId, title: 'x', targetId: E, actionClass: 'bad_release', mode: 'enforce', action: 'blocklisted_searched', outcome: 'done', createdAt: before });
      }
      expect((await janitor([bad({ targetId: E, addedAt: before })])).did).toEqual(['remove theirs']);
      expect((await janitor([bad({ targetId: E, addedAt: after })], [], later)).did).toEqual([]);
    });

    it.each([['its record', E, [{}]], ['only its file', NEXT, [{ episodeIds: [NEXT, E] }]]])('is not imported when %s is for that episode', async (_, targetId, files) => {
      checkedFiles = files;
      const waited = queueItem({ downloadId: 'theirs', targetId, addedAt: before });
      expect(await janitor([waited])).toEqual({ did: ['check theirs'], rows: [{ downloadId: 'theirs', action: 'none', reason: FIX_RUN_DONE_REASON }] });
      // Nor days later, when the run is out of the retry's sight.
      expect((await janitor([waited], [], new Date(NOW.getTime() + 72 * 3_600_000))).did).toEqual(['check theirs']);
      expect((await janitor([{ ...waited, addedAt: after }], [], later)).did).toEqual(['check theirs', 'import theirs']);
    });

    it('nor is Sonarr told to try its import again', async () => {
      const stuck = queueItem({ downloadId: 'theirs', statusMessages: [], targetId: E, addedAt: before });
      expect(await janitor([stuck])).toEqual({ did: [], rows: [{ downloadId: 'theirs', action: 'none', reason: FIX_RUN_DONE_REASON }] });
      expect((await janitor([{ ...stuck, addedAt: after }], [], later)).did).toEqual(['retry all']);
      // However often it is seen: a pass in which it only waits is no try that failed.
      keepRows = true;
      for (let h = 1; h < 9; h += 1) expect((await janitor([stuck], [], new Date(NOW.getTime() + h * 3_600_000))).did).toEqual([]);
    });

    it('and a search of the whole show leaves that episode out', async () => {
      const show = [{ id: E, season: 1, hasFile: true }, { id: NEXT, season: 1 }, { id: 7801, season: 2 }];
      expect(await realJanitor(show)).toEqual({ sent: ['remove', `episodes ${NEXT}`, `season 2 of ${SERIES}`], actions: ['blocklisted_searched done'] });
    });
  });

  it("that failed on the spare episode is searched after the run, although the run's own grab came later", async () => {
    await run();
    keepRows = true;
    const history = [
      { eventType: 'downloadFailed', downloadId: 'theirs', episodeId: P, at: -30 * 60_000 },
      { eventType: 'grabbed', downloadId: OURS, episodeId: P, at: -20 * 60_000 },
    ];
    expect((await realJanitor(heldOnes(), { queue: false, history })).sent).toEqual([]);
    await end();
    expect((await realJanitor(heldOnes(), { queue: false, history })).sent).toEqual([`episodes ${P}`]);
  });
  it('but not when somebody else sent for it again', async () => {
    await run();
    await end();
    const history = [
      { eventType: 'downloadFailed', downloadId: 'theirs', episodeId: P, at: -30 * 60_000 },
      { eventType: 'grabbed', downloadId: 'another', episodeId: P, at: -20 * 60_000 },
    ];
    expect((await realJanitor(heldOnes(), { queue: false, history })).sent).toEqual([]);
  });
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
