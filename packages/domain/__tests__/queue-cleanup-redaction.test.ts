// DESIGN-046 D-10, DESIGN-049 D-01 — the queue janitor stores and logs what a service says about a download. A service
// can quote an indexer's address with its key. The row and the log line hold no key; the class, the decision and the
// search are made on the text as it came. Every key here is made up.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { appSettings, arrQueueCleanupActions } from '@hnet/db';
import { bootMigratedDb, type TestDb } from './helpers';
import { FIX_RUN_DONE_REASON, FIX_RUN_HOLD_REASON, FIX_RUN_KEPT_REASON, FIX_RUN_WAIT_REASON } from '../src/episode-fix-holds';
import { classifyLazyLibrarian, type QueueCleanupSourceItem } from '../src/queue-cleanup-sources';
import {
  ARR_QUEUE_CLEANUP_CONFIG_DEFAULT,
  QUEUE_CLEANUP_LOOP_LOG,
  evaluateQueueCleanup,
  readableRow,
  type ArrQueueCleanupConfig,
  type QueueCleanupInstanceClient,
  type QueueCleanupQueueItem,
} from '../src/queue-cleanup';

const KEY = 'FAKEKEY0123456789';
const LINK = `http://indexer.test/getnzb?id=7&apikey=${KEY}`;
const CLEAN = 'http://indexer.test/getnzb?id=7&apikey=REDACTED';
const NOW = new Date('2026-10-02T07:25:00Z');

function queued(o: Partial<QueueCleanupQueueItem> & { queueItemId: number }): QueueCleanupQueueItem {
  return {
    downloadId: `dl-${o.queueItemId}`, title: null, addedAt: new Date('2026-09-01T00:00:00Z'), status: 'failed',
    trackedDownloadStatus: 'error', trackedDownloadState: 'importFailed', errorMessage: null, statusMessages: null, ...o,
  };
}

function arrClient(items: QueueCleanupQueueItem[] = []) {
  const calls = { removed: [] as number[], searched: [] as number[] };
  const client: QueueCleanupInstanceClient = {
    getQueueAll: async () => items,
    deleteQueueItem: async (item) => void calls.removed.push(item.queueItemId),
    processMonitoredDownloads: async () => undefined,
    monitoredTargets: async (its) => its,
    searchTargets: async (its) => void calls.searched.push(...its.map((i) => i.queueItemId)),
  };
  return { client, calls };
}

function config(): ArrQueueCleanupConfig {
  const c = structuredClone(ARR_QUEUE_CLEANUP_CONFIG_DEFAULT);
  c.modes.sonarr.bad_release = 'enforce';
  return c;
}

describe('the queue janitor keeps no key of an indexer', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await bootMigratedDb();
  }, 240_000);
  afterAll(async () => {
    await t.stop();
  });
  beforeEach(async () => {
    await t.db.delete(arrQueueCleanupActions);
    await t.db.delete(appSettings);
  });
  const rows = () => t.db.select().from(arrQueueCleanupActions);

  it('a queue text and a title with a key: the row has neither, and the removal and the search are the same', async () => {
    const run = async (text: string, title: string) => {
      await t.db.delete(arrQueueCleanupActions);
      const sonarr = arrClient([
        queued({ queueItemId: 1, targetId: 101, title, errorMessage: text }),
        queued({ queueItemId: 2, targetId: 102, title, trackedDownloadStatus: 'warning', status: 'completed', trackedDownloadState: 'importPending', statusMessages: [{ title, messages: [text] }] }),
      ]);
      await evaluateQueueCleanup({
        db: t.db, clients: { sonarr: sonarr.client, radarr: arrClient().client, lidarr: arrClient().client }, config: config(), now: NOW,
      });
      return { calls: sonarr.calls, rows: (await rows()).sort((a, b) => a.queueItemId! - b.queueItemId!) };
    };
    const keyed = await run(`Failed to fetch ${LINK}`, LINK);
    expect(keyed.calls).toEqual({ removed: [1], searched: [1] });
    expect(keyed.rows.map((r) => [r.actionClass, r.action, r.reason, r.title])).toEqual([
      ['bad_release', 'blocklisted_searched', `Failed to fetch ${CLEAN}`, CLEAN],
      ['unknown', 'none', `Failed to fetch ${CLEAN}`, CLEAN],
    ]);
    const plain = await run('Failed to fetch the file', 'Some.Show.S01E01.1080p-FAKE');
    expect(plain.calls).toEqual(keyed.calls);
    expect(plain.rows.map((r) => [r.actionClass, r.action, r.outcome])).toEqual(keyed.rows.map((r) => [r.actionClass, r.action, r.outcome]));
  });

  it('the message of a failed download from the history, too', async () => {
    const sonarr = arrClient();
    const searched: number[] = [];
    sonarr.client.failedDownloads = {
      redownloadFailed: async () => false,
      failedSince: async () => [{
        historyId: 1, downloadId: 'dl-9', title: LINK, failedAt: new Date('2026-10-02T04:00:00Z'), message: `Aborted ${LINK}`,
        targetId: 109, parentId: 9, regrabbed: false,
      }],
      monitored: async (fs) => fs,
      search: async (fs) => void searched.push(...fs.map((f) => f.targetId)),
    };
    await evaluateQueueCleanup({
      db: t.db, clients: { sonarr: sonarr.client, radarr: arrClient().client, lidarr: arrClient().client }, config: config(), now: NOW,
    });
    expect(searched).toEqual([109]);
    expect((await rows()).map((r) => [r.title, r.reason])).toEqual([[CLEAN, `Aborted ${CLEAN}`]]);
  });

  it('a row of a suite source, and the line in the log', async () => {
    const item: QueueCleanupSourceItem = {
      queueItemId: null, itemRef: 'b1/ebook', downloadId: null, title: LINK, addedAt: null, targetId: null,
      actionClass: 'fail_loop', reason: `Got an error from ${LINK}`, attempts: 9, removable: false,
    };
    const lines: Array<[string, Record<string, unknown> | undefined]> = [];
    await evaluateQueueCleanup({
      db: t.db,
      clients: {
        sonarr: arrClient().client, radarr: arrClient().client, lidarr: arrClient().client,
        lazylibrarian: { instance: 'lazylibrarian', observe: async () => [item], act: async () => ({ searched: [] }), retryImports: async () => undefined },
      },
      config: config(), now: NOW,
      logger: { info: (m, meta) => lines.push([m, meta]), warn: (m, meta) => lines.push([m, meta]) },
    });
    expect((await rows()).map((r) => [r.title, r.reason])).toEqual([[CLEAN, `Got an error from ${CLEAN}`]]);
    expect(lines.find(([m]) => m === QUEUE_CLEANUP_LOOP_LOG)![1]).toMatchObject({ title: CLEAN, reason: `Got an error from ${CLEAN}`, attempts: 9 });
    expect(JSON.stringify(lines)).not.toContain(KEY);
  });

  it('a SABnzbd job that is named after its address', () => {
    const [item] = classifyLazyLibrarian({
      history: [], books: new Map(), sabQueue: [], sabJobs: [],
      leftovers: [{
        slot: { nzoId: 'nzo-1', name: LINK, status: 'Completed', category: 'lazylibrarian', storage: '/x/1', failMessage: null, completedAt: null },
        libraryCopies: [],
      }],
    });
    expect(item!.title).toBe(CLEAN);
  });

  it('a row with ordinary texts is stored as it is; the fixed reasons a later pass looks for never change', () => {
    const row = {
      instance: 'sonarr' as const, queueItemId: 1, downloadId: 'd', title: 'The.Token.S01E02.1080p.WEB-DL-FAKE', targetId: 1,
      actionClass: 'unknown' as const, mode: 'census' as const, action: 'none' as const, outcome: 'observed' as const, error: null, createdAt: NOW,
    };
    for (const reason of [null, FIX_RUN_HOLD_REASON, FIX_RUN_WAIT_REASON, FIX_RUN_DONE_REASON, FIX_RUN_KEPT_REASON, 'Not an upgrade for existing episode file(s)']) {
      expect(readableRow({ ...row, reason })).toEqual({ ...row, reason });
    }
    expect(readableRow({ ...row, reason: `${'x'.repeat(490)} token=a` }).reason).toHaveLength(500);
  });
});
