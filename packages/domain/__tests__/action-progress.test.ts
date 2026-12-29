// PLAN-015 / ADR-028 — the Action Feedback phase-derivation matrix + the two projectors.
// Part 1 is a pure, DB-free sweep of (row status | queue record | ledger milestones | windows)
// → phase, incl. the pct math, the found-nothing window, the stalled threshold, error states,
// and the roll-up least-advanced aggregation. Part 2 wires computeFixProgress /
// computeSearchProgress against embedded PG16 + a fetch-stubbed queue (ADR-010, no live APIs):
// own-fix vs admin auth, a non-existent fixId, fail-closed on a queue read error.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { fixRequests, ledgerEvents, mediaItems } from '@hnet/db/schema';
import type { FixActionEntry, FixReason } from '@hnet/db';
import {
  ArrUpstreamError,
  FixAlreadyOpenError,
  FOUND_NOTHING_WINDOW_MS,
  NotFoundError,
  STALLED_THRESHOLD_MS,
  allRemediesOff,
  buildArrClientBundle,
  captureEpisodeFixSearch,
  closeFixManually,
  completeFixRequests,
  computeFixProgress,
  computeSearchProgress,
  createFixRequest,
  createRepairRequest,
  derivePhaseForTarget,
  expireStaleFixRequests,
  ingestLedgerEvents,
  phaseFromQueueRecord,
  recordFixAction,
  recordRepairTransition,
  recordSearchRequest,
  rollupHeadlinePhase,
  savedEpisodeFixSearchEnd,
  setRepairGuideRemedies,
  upsertMediaItemsBatch,
  type ActionPhase,
  type ArrClientBundle,
  type NormalizedQueueRecord,
} from '../src/index';
import { bootMigratedDb, createUser, type TestDb } from './helpers';

// ---------------------------------------------------------------------------
// Part 1 — pure derivation matrix (no DB, no *arr).
// ---------------------------------------------------------------------------

const qrec = (o: Partial<NormalizedQueueRecord> = {}): NormalizedQueueRecord => ({
  status: 'downloading',
  trackedDownloadStatus: 'ok',
  trackedDownloadState: 'downloading',
  size: 1000,
  sizeleft: 500,
  estimatedCompletionTime: null,
  message: null,
  childId: null,
  seasonNumber: null,
  ...o,
});

const now = new Date('2026-07-07T12:00:00Z');
const minsAgo = (m: number) => new Date(now.getTime() - m * 60_000);

describe('phaseFromQueueRecord — one live queue record → phase', () => {
  const cases: [Partial<NormalizedQueueRecord>, ActionPhase][] = [
    [{ status: 'queued', trackedDownloadState: 'downloading' }, 'queued'],
    [{ status: 'delay' }, 'queued'],
    [{ status: 'paused' }, 'queued'],
    [{ status: 'downloading', trackedDownloadState: 'downloading' }, 'downloading'],
    [{ status: 'completed', trackedDownloadState: 'importPending' }, 'importing'],
    [{ status: 'completed', trackedDownloadState: 'importing' }, 'importing'],
    [{ trackedDownloadState: 'imported' }, 'completed'],
    // Import needs manual attention → stalled (recoverable), not failed.
    [{ status: 'completed', trackedDownloadStatus: 'warning', trackedDownloadState: 'importBlocked' }, 'stalled'],
    [{ trackedDownloadState: 'importFailed' }, 'stalled'],
    // A hard tracked-download error is stalled immediately (ADR-028 D3).
    [{ trackedDownloadStatus: 'error', trackedDownloadState: 'downloading' }, 'stalled'],
    // A transient client warning with no import/download signal keeps moving (queued).
    [{ status: 'warning', trackedDownloadStatus: 'warning', trackedDownloadState: '' }, 'queued'],
    // Definitive download failure.
    [{ status: 'failed', trackedDownloadState: 'failed' }, 'failed'],
    [{ trackedDownloadState: 'failedPending' }, 'failed'],
  ];
  it.each(cases)('%o → %s', (rec, expected) => {
    expect(phaseFromQueueRecord(qrec(rec)).phase).toBe(expected);
  });
});

describe('derivePhaseForTarget — the full (status × queue × history × window) matrix', () => {
  const base = { now, anchorAt: minsAgo(2) };

  it('no queue, no grab, within the found-nothing window → searching', () => {
    expect(derivePhaseForTarget({ ...base, queueRecords: [] }).phase).toBe('searching');
  });

  it('no queue, no grab, past the found-nothing window → nothing_found (never stuck)', () => {
    const anchorAt = new Date(now.getTime() - FOUND_NOTHING_WINDOW_MS - 60_000);
    expect(derivePhaseForTarget({ now, anchorAt, queueRecords: [] }).phase).toBe('nothing_found');
  });

  it('grabbed but not yet in the queue → grabbed', () => {
    const r = derivePhaseForTarget({ ...base, queueRecords: [], hasGrabbed: true, lastActivityAt: minsAgo(1) });
    expect(r.phase).toBe('grabbed');
  });

  it('grabbed but silent past the stalled threshold → stalled', () => {
    const lastActivityAt = new Date(now.getTime() - STALLED_THRESHOLD_MS - 60_000);
    const r = derivePhaseForTarget({ now, anchorAt: lastActivityAt, queueRecords: [], hasGrabbed: true, lastActivityAt });
    expect(r.phase).toBe('stalled');
  });

  it('downloading → downloading with pct from size/sizeleft', () => {
    const r = derivePhaseForTarget({ ...base, queueRecords: [qrec({ size: 1000, sizeleft: 250 })] });
    expect(r.phase).toBe('downloading');
    expect(r.progressPct).toBe(75);
  });

  it('downloading → etaSeconds from estimatedCompletionTime', () => {
    const eta = new Date(now.getTime() + 90_000).toISOString();
    const r = derivePhaseForTarget({
      ...base,
      queueRecords: [qrec({ size: 1000, sizeleft: 300, estimatedCompletionTime: eta })],
    });
    expect(r.etaSeconds).toBe(90);
  });

  it('importing (trackedDownloadState) → importing', () => {
    const r = derivePhaseForTarget({ ...base, queueRecords: [qrec({ status: 'completed', trackedDownloadState: 'importing' })] });
    expect(r.phase).toBe('importing');
  });

  it('a matching imported milestone → completed (pct 100), even before the cron flips the row', () => {
    const r = derivePhaseForTarget({ ...base, queueRecords: [], hasImported: true });
    expect(r.phase).toBe('completed');
    expect(r.progressPct).toBe(100);
  });

  it('the durable fix row status is authority: rowTerminal completed/failed win', () => {
    expect(derivePhaseForTarget({ ...base, rowTerminal: 'completed', queueRecords: [] }).phase).toBe('completed');
    expect(derivePhaseForTarget({ ...base, rowTerminal: 'failed', queueRecords: [qrec()] }).phase).toBe('failed');
  });

  it('a download_failed milestone with an empty queue → failed', () => {
    const r = derivePhaseForTarget({ ...base, queueRecords: [], hasDownloadFailed: true });
    expect(r.phase).toBe('failed');
  });

  it('trackedDownloadStatus error on a live record → stalled with the reason message', () => {
    const r = derivePhaseForTarget({
      ...base,
      queueRecords: [qrec({ trackedDownloadStatus: 'error', message: 'no files found' })],
    });
    expect(r.phase).toBe('stalled');
    expect(r.message).toBe('no files found');
  });

  it('a bazarr_subtitle fix rests at searching and never derives nothing_found/stalled', () => {
    const anchorAt = new Date(now.getTime() - STALLED_THRESHOLD_MS - 60_000); // long past both windows
    const r = derivePhaseForTarget({ now, anchorAt, isSubtitle: true, queueRecords: [] });
    expect(r.phase).toBe('searching');
  });
});

describe('rollupHeadlinePhase — least-advanced non-terminal, else best terminal', () => {
  it('picks the least-advanced non-terminal child', () => {
    expect(rollupHeadlinePhase(['downloading', 'importing', 'queued'])).toBe('queued');
    expect(rollupHeadlinePhase(['searching', 'completed'])).toBe('searching');
    expect(rollupHeadlinePhase(['downloading', 'completed', 'nothing_found'])).toBe('downloading');
  });
  it('all terminal → completed if any imported, else stalled, else nothing_found', () => {
    expect(rollupHeadlinePhase(['completed', 'nothing_found'])).toBe('completed');
    expect(rollupHeadlinePhase(['nothing_found', 'stalled'])).toBe('stalled');
    expect(rollupHeadlinePhase(['nothing_found', 'nothing_found'])).toBe('nothing_found');
  });
  it('empty → nothing_found', () => {
    expect(rollupHeadlinePhase([])).toBe('nothing_found');
  });
});

// ---------------------------------------------------------------------------
// Part 2 — the two projectors over embedded PG16 + a fetch-stubbed queue.
// ---------------------------------------------------------------------------

interface StubRoute {
  method?: string;
  path: string | RegExp;
  status?: number;
  body?: unknown | ((url: URL, signal?: AbortSignal | null) => unknown);
}

function stubBundle(routes: StubRoute[]): ArrClientBundle {
  const fetchImpl = (async (input: unknown, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const route = routes.find(
      (r) =>
        (r.method ?? 'GET') === method &&
        (typeof r.path === 'string' ? url.pathname === r.path : r.path.test(url.pathname)),
    );
    if (!route) {
      return new Response(JSON.stringify({ message: `no stub for ${method} ${url.pathname}` }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    }
    const body = typeof route.body === 'function' ? await route.body(url, init.signal) : route.body;
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status: route.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  const opts = { apiKey: 'test-key', retryDelayMs: 0, fetchImpl } as const;
  return buildArrClientBundle({
    sonarr: { baseUrl: 'http://sonarr.test:8989', ...opts },
    radarr: { baseUrl: 'http://radarr.test:7878', ...opts },
    lidarr: { baseUrl: 'http://lidarr.test:8686', ...opts },
    bazarr: { baseUrl: 'http://bazarr.test:6767', ...opts },
  });
}

const queuePage = (records: unknown[]) => ({
  page: 1,
  pageSize: 200,
  sortKey: 'timeleft',
  sortDirection: 'ascending',
  totalRecords: records.length,
  records,
});

/** A minimal sonarr queue record for the stub. */
function sonarrQueueRec(o: Record<string, unknown>) {
  return {
    id: 1,
    status: 'downloading',
    trackedDownloadStatus: 'ok',
    trackedDownloadState: 'downloading',
    size: 1000,
    sizeleft: 400,
    seriesId: 900,
    ...o,
  };
}

function episodeJson(id: number, seasonNumber: number, episodeNumber: number, hasFile = true) {
  return {
    id,
    seriesId: 900,
    seasonNumber,
    episodeNumber,
    title: `Chapter ${episodeNumber}`,
    airDateUtc: '2021-03-02T01:00:00Z',
    hasFile,
    monitored: true,
    ...(hasFile ? { episodeFileId: id * 10 } : {}),
  };
}

describe('computeFixProgress / computeSearchProgress (projectors)', () => {
  let t: TestDb;
  let memberId: string;
  let otherId: string;
  let adminId: string;
  let sonarrItemId: string;

  beforeAll(async () => {
    t = await bootMigratedDb();
    memberId = (await createUser(t.db, { email: 'ap-member@example.com' })).id;
    otherId = (await createUser(t.db, { email: 'ap-other@example.com' })).id;
    // Any user id — the admin READ path is driven by the requesterIsAdmin flag, not the row's role.
    adminId = (await createUser(t.db, { email: 'ap-admin@example.com' })).id;
    await upsertMediaItemsBatch({
      db: t.db,
      arrKind: 'sonarr',
      items: [
        {
          arrItemId: 900,
          tvdbId: 900900,
          title: 'Progress Show',
          sortTitle: 'progress show',
          monitored: true,
          qualityProfileId: 1,
          qualityProfileName: 'Any',
          rootFolder: '/tv',
        },
      ],
    });
    const [item] = await t.db.select().from(mediaItems).where(eq(mediaItems.arrItemId, 900));
    sonarrItemId = item!.id;
  }, 120_000);

  afterAll(async () => {
    await t?.stop();
  });

  async function openFix(requesterId: string, targetArrChildId: number): Promise<string> {
    const { fixRequestId } = await createFixRequest({
      db: t.db,
      requesterId,
      requesterIsAdmin: true, // bypass the shared hourly budget in this fixture (ownership is by requesterId)
      mediaItemId: sonarrItemId,
      targetArrChildId,
      targetLabel: `S01E0${targetArrChildId % 10}`,
      reason: 'wont_play_corrupt',
    });
    await recordFixAction({ db: t.db, fixRequestId, transition: 'actioned', pathTaken: 'blocklist_search' });
    await recordFixAction({ db: t.db, fixRequestId, transition: 'search_triggered' });
    return fixRequestId;
  }

  async function openOtherFix(
    episodeId: number,
    commandId: number,
    delegated = false,
    reason: FixReason = 'other',
    receipt: FixActionEntry | null = null,
    resolved: Partial<FixActionEntry> = { hadFile: true },
  ) {
    const { fixRequestId } = await createFixRequest({
      db: t.db,
      requesterId: memberId,
      requesterIsAdmin: true,
      mediaItemId: sonarrItemId,
      targetArrChildId: episodeId,
      reason,
      ...(reason === 'other' ? { reasonText: 'The copy is wrong' } : {}),
    });
    const queuedAt = Math.floor(Date.now() / 1000) * 1000;
    const requestedAt = new Date(queuedAt + 815).toISOString();
    const endedAt = queuedAt + 1000;
    const command = {
      id: commandId,
      name: 'EpisodeSearch',
      trigger: 'manual',
      body: { episodeIds: [episodeId] },
      queued: new Date(queuedAt).toISOString().replace('.000Z', 'Z'),
      started: new Date(queuedAt).toISOString().replace('.000Z', 'Z'),
      ended: new Date(endedAt).toISOString().replace('.000Z', 'Z'),
      status: 'completed',
      result: 'unknown',
      message: null,
    };
    await recordFixAction({ db: t.db, fixRequestId, transition: 'actioned', pathTaken: 'blocklist_search',
      actions: [{ step: 'resolve_grab', ok: true, at: requestedAt, ...resolved }] });
    await recordFixAction({
      db: t.db,
      fixRequestId,
      transition: 'search_triggered',
      actions: [receipt ?? { step: 'trigger_search', ok: true, at: requestedAt,
        ...(delegated ? { skipped: true, searchedBy: 'sonarr' } : { commandName: 'EpisodeSearch', commandId, requestedAt }),
      }],
    });
    const history = (id: number, releaseSource: string, downloadId: string, overrides: Record<string, unknown> = {}) => ({
      id,
      episodeId,
      seriesId: 900,
      eventType: 'grabbed',
      date: new Date(queuedAt + 930).toISOString(),
      downloadId,
      data: { releaseSource },
      ...overrides,
    });
    const importEvent = (sourceEventId: string, overrides: Record<string, unknown> = {}, occurredAt = new Date(endedAt + 1000)) => ({
      mediaItemId: sonarrItemId,
      source: 'sonarr' as const,
      eventType: 'imported' as const,
      sourceEventId,
      occurredAt,
      payload: { arrInstanceId: 'main', rawEventType: 'downloadFolderImported', seriesId: 900, episodeId, downloadId: 'replacement', downloadClient: 'SABnzbd', episodeFileId: 77, size: 1024, ...overrides },
    });
    return { fixRequestId, command, commandPath: `/api/v3/command/${commandId}`, history, importEvent, endedAt };
  }

  it('keeps a finished Other search with an empty stored message open and ignores a concurrent interactive grab', async () => {
    const fix = await openOtherFix(91101, 579794);
    const arr = stubBundle([
      { path: fix.commandPath, body: fix.command },
      { path: '/api/v3/history', body: queuePage([
        fix.history(1, 'InteractiveSearch', 'interactive'),
        fix.history(2, 'UserInvokedSearch', 'other-episode', { episodeId: 91102 }),
        fix.history(3, 'UserInvokedSearch', 'old', { date: '2024-01-01T00:00:00Z' }),
      ]) },
    ]);
    const progress = (asOf: Date) => computeFixProgress({ db: t.db, arr, fixRequestId: fix.fixRequestId, requesterId: memberId, asOf });
    const settledAt = new Date(fix.endedAt + 12_000);
    const outcome = {
      phase: 'stalled',
      label: 'Not confirmed',
      message:
        'Sonarr finished searching, but did not confirm whether a download started. A new copy may still arrive, so check back later.',
      retryAllowed: false,
    };
    expect(await progress(new Date(fix.endedAt + 1000))).toEqual({ phase: 'checking' });
    expect(await progress(settledAt)).toEqual({ ...outcome, awaitingSync: true });
    const rows = () => t.db.select().from(fixRequests).where(eq(fixRequests.id, fix.fixRequestId));
    expect((await rows())[0]!.status).toBe('search_triggered');

    await ingestLedgerEvents({ db: t.db, source: 'sonarr', events: [fix.importEvent('interactive-import', { downloadId: 'interactive' })] });
    expect((await completeFixRequests({ db: t.db })).completed).toEqual([]);
    const complete = () => completeFixRequests({ db: t.db, sonarr: arr.read.sonarr, asOf: settledAt });
    expect((await complete()).completed).toEqual([]);
    expect((await complete()).completed).toEqual([]);
    const [row] = await rows();
    expect(row).toMatchObject({ status: 'search_triggered', completedEventId: null });
    expect(row!.actionsTaken.filter((entry) => entry.step === 'observe_episode_search')).toMatchObject([
      { outcome: 'no_confirmed_download', commandId: 579794, note: outcome.message },
    ]);
    // Saved, and the episode stays held: staff are the way on (OP1559 P2).
    expect(await progress(settledAt)).toEqual({ ...outcome, askStaff: true });
  });

  // OP1559 (Ghosts S06E03): the same search under any search-based reason settles the same way, and lets go of the target.
  it.each([
    ['wont_play_corrupt', 91111, 688074],
    ['wrong_version_quality', 91112, 635230],
    ['wrong_language', 91113, 635231],
  ] as const)('settles a %s search that downloaded nothing and releases the open Fix', async (reason, episodeId, commandId) => {
    const fix = await openOtherFix(episodeId, commandId, false, reason);
    const arr = stubBundle([
      { path: fix.commandPath, body: { ...fix.command, message: 'Episode search completed. 0 reports downloaded.' } },
      { path: '/api/v3/queue', body: queuePage([]) },
      { path: '/api/v3/history', body: queuePage([]) },
    ]);
    const asOf = new Date(fix.endedAt + 1000);
    const progress = () => computeFixProgress({ db: t.db, arr, fixRequestId: fix.fixRequestId, requesterId: memberId, asOf });
    const outcome = {
      phase: 'nothing_found',
      label: 'No download',
      message: 'This episode was not fixed. Sonarr searched and did not start a download. Your current file was not changed.',
      retryAllowed: true,
    };
    expect(await progress()).toEqual({ ...outcome, awaitingSync: true, retryAllowed: false });
    expect((await completeFixRequests({ db: t.db, sonarr: arr.read.sonarr, asOf })).completed).toEqual([]);
    const [row] = await t.db.select().from(fixRequests).where(eq(fixRequests.id, fix.fixRequestId));
    expect(row).toMatchObject({ status: 'failed', completedEventId: null });
    expect(row!.actionsTaken.at(-1)).toMatchObject({ step: 'observe_episode_search', outcome: 'no_download', commandId });
    expect(await progress()).toEqual(outcome);
    // The lock is free: the same person can report the same episode again at once.
    await expect(openFix(memberId, episodeId)).resolves.toEqual(expect.any(String));
  });

  // OP1559 — a proved end releases the episode and offers a retry; an unproved one does neither until the 48-hour sweep.
  const NOT_FIXED = 'This episode was not fixed. ';
  const RETRY = 'If the episode is still wrong, search again or report it again.';
  const SWEPT = `Nothing was confirmed in 48 hours, so this fix was closed. ${RETRY}`;
  const CLOSED = `This fix was closed before a new copy was confirmed. ${RETRY}`;
  it.each([
    { outcome: 'no_download', phase: 'nothing_found', proved: true, text: `${NOT_FIXED}Sonarr searched and did not start a download. Your current file was not changed.` },
    { outcome: 'search_failed', phase: 'failed', proved: true, text: `${NOT_FIXED}Sonarr could not finish the search. Your current file was not changed.` },
    { outcome: 'no_confirmed_download', phase: 'stalled', proved: false, text: 'Sonarr finished searching, but did not confirm whether a download started. A new copy may still arrive, so check back later.' },
    { outcome: 'unconfirmed', phase: 'stalled', proved: false, text: 'Sonarr did not confirm how this search ended. A new copy may still arrive, so check back later.' },
    { outcome: 'delegated_unconfirmed', phase: 'stalled', proved: false, text: 'Sonarr runs this search itself and has not confirmed a new copy. One may still arrive, so check back later.' },
  ] as const)('$outcome: text, retry and whether the episode can be reported again', async ({ outcome, phase, proved, text }) => {
    const episodeId = 91121 + ['no_download', 'search_failed', 'no_confirmed_download', 'unconfirmed', 'delegated_unconfirmed'].indexOf(outcome);
    const fix = await openOtherFix(episodeId, 700_000 + episodeId, outcome === 'delegated_unconfirmed', 'wont_play_corrupt');
    const command = {
      no_download: { ...fix.command, message: 'Episode search completed. 0 reports downloaded.' },
      search_failed: { ...fix.command, status: 'failed' },
      no_confirmed_download: fix.command,
    }[outcome as string];
    const arr = stubBundle([
      ...(command ? [{ path: fix.commandPath, body: command }] : []),
      { path: '/api/v3/history', body: queuePage([]) },
    ]);
    const late = outcome === 'unconfirmed' || outcome === 'delegated_unconfirmed';
    const asOf = new Date(fix.endedAt + (late ? 16 * 60_000 : 12_000));
    const progress = () => computeFixProgress({ db: t.db, arr, fixRequestId: fix.fixRequestId, requesterId: memberId, asOf });
    const again = () => openFix(otherId, episodeId);

    // While the search is still open, nobody can start a second one.
    await expect(again()).rejects.toBeInstanceOf(FixAlreadyOpenError);
    await completeFixRequests({ db: t.db, sonarr: arr.read.sonarr, asOf });
    await completeFixRequests({ db: t.db, sonarr: arr.read.sonarr, asOf });
    expect(await progress()).toMatchObject({ phase, message: text, retryAllowed: proved });
    expect(await progress()).not.toHaveProperty('awaitingSync');
    const [row] = await t.db.select().from(fixRequests).where(eq(fixRequests.id, fix.fixRequestId));
    expect(row!.status).toBe(proved ? 'failed' : 'search_triggered');
    expect(row!.actionsTaken.filter((a) => a.step === 'observe_episode_search')).toMatchObject([{ outcome, note: text }]);
    if (!proved) {
      await expect(again()).rejects.toBeInstanceOf(FixAlreadyOpenError);
      await expireStaleFixRequests({ db: t.db, asOf: new Date(Date.now() + 49 * 60 * 60_000) });
      // The sweep let go of the episode, so the page stops asking the viewer to wait.
      expect(await progress()).toEqual({ phase: 'stalled', label: 'Not confirmed', message: SWEPT, retryAllowed: true });
    }
    await expect(again()).resolves.toEqual(expect.any(String));
    const failures = (await t.db.select().from(ledgerEvents).where(eq(ledgerEvents.eventType, 'fix_failed')))
      .filter((event) => event.payload.fixRequestId === fix.fixRequestId);
    expect(failures).toMatchObject([{ payload: { reason: outcome, message: proved ? text : SWEPT } }]);
  });

  it('drops the wait-for-it text once a Fix with an unproved end is closed by hand, was closed by an older version, or completed', async () => {
    const fix = await openOtherFix(91132, 791132, true, 'wont_play_corrupt');
    const arr = stubBundle([]);
    const progress = () => computeFixProgress({ db: t.db, arr, fixRequestId: fix.fixRequestId, requesterId: memberId });
    await completeFixRequests({ db: t.db, sonarr: arr.read.sonarr, asOf: new Date(Date.now() + 16 * 60_000) });
    expect(await progress()).toMatchObject({ retryAllowed: false });
    await closeFixManually({ db: t.db, fixRequestId: fix.fixRequestId, actorId: memberId });
    const closed = { phase: 'stalled', label: 'Not confirmed', message: CLOSED, retryAllowed: true };
    expect(await progress()).toEqual(closed);
    await expect(openFix(otherId, 91132)).resolves.toEqual(expect.any(String));

    // Before OP1559 the same end settled "Something else" to failed.
    const [row] = await t.db.select().from(fixRequests).where(eq(fixRequests.id, fix.fixRequestId));
    expect(savedEpisodeFixSearchEnd(row!.actionsTaken, 'failed')).toEqual(closed);
    expect(savedEpisodeFixSearchEnd(row!.actionsTaken, 'completed')).toBeNull();
  });

  it.each([
    { case: 'its own search, whose count was lost', delegated: false, source: 'UserInvokedSearch' },
    { case: 'the search Redownload Failed ran', delegated: true, source: 'Search' },
  ])('completes a held Fix when $case brings a new current file, and on nothing else', async ({ delegated, source }) => {
    const episodeId = delegated ? 91134 : 91133;
    const fix = await openOtherFix(episodeId, 700_000 + episodeId, delegated, 'wont_play_corrupt');
    let episodeFileId = 76;
    let addedAt = '2024-01-01T00:00:00Z';
    const arr = stubBundle([
      { path: fix.commandPath, body: fix.command },
      { path: '/api/v3/history', body: queuePage([
        fix.history(1, source, 'replacement'),
        fix.history(2, 'InteractiveSearch', 'by-hand'),
        fix.history(3, 'Rss', 'feed'),
        fix.history(4, source, 'before-the-fix', { date: '2024-01-01T00:00:00Z' }),
      ]) },
      { path: '/api/v3/episode', body: () => [{ ...episodeJson(episodeId, 1, 7), episodeFileId }] },
      { path: '/api/v3/episodefile', body: () => [{ id: 77, seriesId: 900, size: 1024, dateAdded: addedAt }] },
    ]);
    const asOf = new Date(fix.endedAt + 16 * 60_000);
    const complete = async () => (await completeFixRequests({ db: t.db, sonarr: arr.read.sonarr, asOf })).completed;
    const progress = () => computeFixProgress({ db: t.db, arr, fixRequestId: fix.fixRequestId, requesterId: memberId, asOf });
    expect(await complete()).toEqual([]);
    expect(await progress()).toMatchObject({ phase: 'stalled', label: 'Not confirmed', retryAllowed: false });

    // Each of these is the newest import when it is checked, and the episode's current file is a new one.
    episodeFileId = 77;
    addedAt = new Date(fix.endedAt + 500).toISOString();
    let at = fix.endedAt + 1000;
    const imported = (id: string, overrides: Record<string, unknown>) =>
      ingestLedgerEvents({ db: t.db, source: 'sonarr', events: [fix.importEvent(`${episodeId}-${id}`, overrides, new Date((at += 1000)))] });
    for (const [id, overrides] of [
      ['untracked', { downloadClient: null }],
      ['adjacent', { episodeId: 91101 }],
      ['by-hand', { downloadId: 'by-hand' }],
      ['feed', { downloadId: 'feed' }],
      ['before', { downloadId: 'before-the-fix' }],
      ['unknown', { downloadId: 'no-grab-on-record' }],
    ] as const) {
      await imported(id, overrides);
      expect(await complete(), id).toEqual([]);
    }

    await imported('replacement', {});
    episodeFileId = 78; // Another file took the slot.
    expect(await complete()).toEqual([]);
    episodeFileId = 77;
    addedAt = '2024-01-01T00:00:00Z'; // The file was already in the library.
    expect(await complete()).toEqual([]);
    addedAt = new Date(fix.endedAt + 500).toISOString();
    expect(await complete()).toMatchObject([{ fixRequestId: fix.fixRequestId }]);
    expect(await progress()).toEqual({ phase: 'completed', progressPct: 100 });
  });

  it('completes in the run that records the unproved end when the replacement is already in', async () => {
    const fix = await openOtherFix(91135, 791135, false, 'wrong_version_quality');
    const { sonarr } = stubBundle([
      { path: '/api/v3/history', body: queuePage([fix.history(1, 'UserInvokedSearch', 'replacement')]) },
      { path: '/api/v3/episode', body: [{ ...episodeJson(91135, 1, 7), episodeFileId: 77 }] },
      { path: '/api/v3/episodefile', body: [{ id: 77, seriesId: 900, size: 1024, dateAdded: new Date(fix.endedAt + 500).toISOString() }] },
    ]).read;
    await ingestLedgerEvents({ db: t.db, source: 'sonarr', events: [fix.importEvent('91135-replacement')] });
    const { completed } = await completeFixRequests({ db: t.db, sonarr, asOf: new Date(fix.endedAt + 16 * 60_000) });
    expect(completed).toMatchObject([{ fixRequestId: fix.fixRequestId }]);
  });

  it('holds a Language Replace whose grab got no clear answer, even when its fallback search found nothing', async () => {
    const title = 'Show.S01E07.ENGLISH.1080p-GRP';
    const fix = await openOtherFix(91136, 791136, false, 'wrong_language', null, { step: 'language_grab', ok: false, uncertain: true, title });
    const arr = stubBundle([
      { path: fix.commandPath, body: { ...fix.command, message: 'Episode search completed. 0 reports downloaded.' } },
      { path: '/api/v3/history', body: queuePage([
        fix.history(1, 'InteractiveSearch', 'by-hand', { sourceTitle: 'Another.Release-GRP' }),
        fix.history(2, 'InteractiveSearch', 'replacement', { sourceTitle: title }),
      ]) },
      { path: '/api/v3/episode', body: [{ ...episodeJson(91136, 1, 7), episodeFileId: 77 }] },
      { path: '/api/v3/episodefile', body: [{ id: 77, seriesId: 900, size: 1024, dateAdded: new Date(fix.endedAt + 500).toISOString() }] },
    ]);
    const asOf = new Date(fix.endedAt + 12_000);
    const complete = async () => (await completeFixRequests({ db: t.db, sonarr: arr.read.sonarr, asOf })).completed;
    await complete();
    expect(await computeFixProgress({ db: t.db, arr, fixRequestId: fix.fixRequestId, requesterId: memberId, asOf })).toMatchObject({
      phase: 'stalled', label: 'Not confirmed', message: expect.stringContaining('check back later'), retryAllowed: false,
    });
    await ingestLedgerEvents({ db: t.db, source: 'sonarr', events: [fix.importEvent('91136-by-hand', { downloadId: 'by-hand' })] });
    expect(await complete()).toEqual([]);
    await ingestLedgerEvents({ db: t.db, source: 'sonarr', events: [fix.importEvent('91136-replacement', {}, new Date(fix.endedAt + 2000))] });
    expect(await complete()).toMatchObject([{ fixRequestId: fix.fixRequestId }]);
  });

  it('offers the retry only once the end is saved, and says nothing about a file the episode did not have', async () => {
    const fix = await openOtherFix(91137, 791137, false, 'wont_play_corrupt', null, { hadFile: false });
    const arr = stubBundle([
      { path: fix.commandPath, body: { ...fix.command, message: 'Episode search completed. 0 reports downloaded.' } },
    ]);
    const progress = () => computeFixProgress({ db: t.db, arr, fixRequestId: fix.fixRequestId, requesterId: memberId });
    const message = 'This episode was not fixed. Sonarr searched and did not start a download.';
    expect(await progress()).toMatchObject({ phase: 'nothing_found', message, awaitingSync: true, retryAllowed: false });
    await completeFixRequests({ db: t.db, sonarr: arr.read.sonarr });
    expect(await progress()).toMatchObject({ phase: 'nothing_found', message, retryAllowed: true });
  });

  it('says what happened to the file when the Fix removed it', async () => {
    const fix = await openOtherFix(91131, 791131, false, 'wont_play_corrupt');
    const [row] = await t.db.select().from(fixRequests).where(eq(fixRequests.id, fix.fixRequestId));
    const at = new Date().toISOString();
    const end = (removal: Partial<FixActionEntry>) =>
      savedEpisodeFixSearchEnd([
        ...row!.actionsTaken,
        { step: 'delete_file', ok: true, at, ...removal },
        { step: 'observe_episode_search', ok: false, at, outcome: 'no_download' },
      ], 'failed')!.message;
    expect(end({})).toMatch(/did not start a download\. The old file was removed, so the episode is missing for now\.$/);
    expect(end({ skipped: true })).toMatch(/did not start a download\.$/);
    await expireStaleFixRequests({ db: t.db, asOf: new Date(Date.now() + 49 * 60 * 60_000) });
  });

  it('offers no retry an open request can only refuse, and points to staff instead (OP1559 P2)', async () => {
    const late = new Date(Date.now() + 16 * 60_000);
    const episodeOf = (id: number, seasonNumber: number) => ({ id, seriesId: 900, seasonNumber, episodeNumber: 1, title: 'E', hasFile: true, monitored: true, episodeFileId: 1 });
    const empty = stubBundle([
      { path: '/api/v3/queue', body: queuePage([]) },
      { path: '/api/v3/history', body: queuePage([]) },
      { path: '/api/v3/episode', body: [episodeOf(91151, 7), episodeOf(91152, 8)] },
    ]);
    // A Fix whose search is not observed: its row stays open after the found-nothing window.
    const plain = await openFix(memberId, 91151);
    const fixProgress = (fixRequestId: string, arr = empty) =>
      computeFixProgress({ db: t.db, arr, fixRequestId, requesterId: memberId, asOf: late });
    const oldSearch = (episodeId: number) =>
      t.db.insert(ledgerEvents).values({
        mediaItemId: sonarrItemId,
        eventType: 'search_requested',
        source: 'app',
        occurredAt: new Date(Date.now() - FOUND_NOTHING_WINDOW_MS - 5 * 60_000),
        requestedByUserId: memberId,
        payload: { scope: 'episode', targetArrChildId: episodeId, seasonNumber: null, arrKind: 'sonarr' },
      });
    const searchProgress = (episodeId: number) =>
      computeSearchProgress({ db: t.db, arr: empty, mediaItemId: sonarrItemId, scope: 'episode', targetChildId: episodeId, requesterId: memberId });
    await oldSearch(91151);
    await oldSearch(91152);

    // Without the queue-aware Force Search nothing refuses the retry.
    await setRepairGuideRemedies({ db: t.db, remedies: allRemediesOff(), actorId: null });
    expect(await fixProgress(plain)).toEqual({ phase: 'nothing_found' });
    expect(await searchProgress(91151)).toEqual({ phase: 'nothing_found' });

    await setRepairGuideRemedies({ db: t.db, remedies: { ...allRemediesOff(), import_check: true }, actorId: null });
    try {
      expect(await fixProgress(plain)).toEqual({ phase: 'nothing_found', retryAllowed: false, askStaff: true });
      expect(await searchProgress(91151)).toEqual({ phase: 'nothing_found', retryAllowed: false, askStaff: true });
      // Nothing is open on the other episode, so its retry works.
      expect(await searchProgress(91152)).toEqual({ phase: 'nothing_found' });
      // A subtitle request holds up no search.
      await createFixRequest({ db: t.db, requesterId: memberId, requesterIsAdmin: true, mediaItemId: sonarrItemId, targetArrChildId: 91152, reason: 'missing_subtitles' });
      expect(await searchProgress(91152)).toEqual({ phase: 'nothing_found' });
      // Once the Fix is closed the episode is free.
      await closeFixManually({ db: t.db, fixRequestId: plain, actorId: memberId });
      expect(await searchProgress(91151)).toEqual({ phase: 'nothing_found' });
      // A season's own Fix holds every episode of that season, and no other.
      const season = await createFixRequest({ db: t.db, requesterId: memberId, requesterIsAdmin: true, mediaItemId: sonarrItemId, scope: 'season', seasonNumber: 7, reason: 'wont_play_corrupt' });
      expect(await searchProgress(91151)).toEqual({ phase: 'nothing_found', retryAllowed: false, askStaff: true });
      expect(await searchProgress(91152)).toEqual({ phase: 'nothing_found' });
      // Not one it left out: Force Search works on that episode (OP1571).
      await recordFixAction({
        db: t.db, fixRequestId: season.fixRequestId, transition: 'actioned', pathTaken: 'blocklist_search',
        actions: [{ step: 'left_out', at: new Date().toISOString(), ok: true, episodes: [{ episodeId: 91151, label: 'S07E01', state: 'on_its_way' }] }],
      });
      expect(await searchProgress(91151)).toEqual({ phase: 'nothing_found' });
      await closeFixManually({ db: t.db, fixRequestId: season.fixRequestId, actorId: memberId });

      // A Release Pick and a staff replacement keep Force Search: it can still add their finished download.
      const pick = await createRepairRequest({ db: t.db, requesterId: memberId, mediaItemId: sonarrItemId, kind: 'release_pick', scope: 'episode', seasonNumber: 7, targetChildIds: [91151], targetLabel: 'S07E01', preview: {} });
      expect(await searchProgress(91151)).toEqual({ phase: 'nothing_found' });
      await recordRepairTransition({ db: t.db, repairRequestId: pick.repairRequestId, transition: 'failed' });
      const replace = await createFixRequest({ db: t.db, requesterId: memberId, requesterIsAdmin: true, mediaItemId: sonarrItemId, targetArrChildId: 91151, reason: 'wrong_content' });
      expect(await searchProgress(91151)).toMatchObject({ askStaff: true });
      await t.db
        .update(fixRequests)
        .set({ actionsTaken: [{ step: 'wrong_content_replace', ok: true, at: new Date().toISOString() }] })
        .where(eq(fixRequests.id, replace.fixRequestId));
      expect(await searchProgress(91151)).toEqual({ phase: 'nothing_found' });
      await closeFixManually({ db: t.db, fixRequestId: replace.fixRequestId, actorId: memberId });
    } finally {
      await setRepairGuideRemedies({ db: t.db, remedies: allRemediesOff(), actorId: null });
    }
  });

  it('leaves a Language Replace grab and a wrong-content Fix on their own lifecycles', async () => {
    const language = await openOtherFix(91114, 579811, false, 'wrong_language', { step: 'language_grab', ok: true, at: new Date().toISOString(), title: 'A release' });
    const content = await openOtherFix(91115, 579812, false, 'wrong_content');
    const sonarr = stubBundle([
      { path: content.commandPath, body: { ...content.command, message: 'Episode search completed. 0 reports downloaded.' } },
    ]).read.sonarr;
    await completeFixRequests({ db: t.db, sonarr, asOf: new Date(Date.now() + 16 * 60_000) });
    for (const { fixRequestId } of [language, content]) {
      const [row] = await t.db.select().from(fixRequests).where(eq(fixRequests.id, fixRequestId));
      expect(row!.status).toBe('search_triggered');
    }
    await ingestLedgerEvents({ db: t.db, source: 'sonarr', events: [language.importEvent('language-import', { downloadId: 'any' })] });
    expect((await completeFixRequests({ db: t.db, sonarr })).completed).toMatchObject([{ fixRequestId: language.fixRequestId }]);
    await expireStaleFixRequests({ db: t.db, asOf: new Date(Date.now() + 49 * 60 * 60_000) });
  });

  it('tracks only the command-window download and completes only its tracked native import on the exact episode', async () => {
    const fix = await openOtherFix(91102, 579795);
    const command = { ...fix.command, message: 'Episode search completed. 1 reports downloaded.' };
    let downloads = [sonarrQueueRec({ episodeId: 91102, downloadId: 'unrelated' })];
    let episodeFileId = 76;
    let landedSize = 1;
    let addedAt = '2024-01-01T00:00:00Z';
    const arr = stubBundle([
      { path: fix.commandPath, body: command },
      { path: '/api/v3/command', body: [command] },
      { path: '/api/v3/history', body: queuePage([fix.history(4, 'UserInvokedSearch', 'replacement')]) },
      { path: '/api/v3/queue', body: () => queuePage(downloads) },
      { path: '/api/v3/episode', body: () => [{ ...episodeJson(91102, 1, 7), episodeFileId }] },
      { path: '/api/v3/episodefile', body: () => [{ id: 77, seriesId: 900, size: landedSize, dateAdded: addedAt }] },
    ]);
    const complete = () => completeFixRequests({ db: t.db, sonarr: arr.read.sonarr });
    const progress = () => computeFixProgress({ db: t.db, arr, fixRequestId: fix.fixRequestId, requesterId: memberId });
    expect((await progress()).phase).toBe('grabbed');
    downloads = [sonarrQueueRec({ episodeId: 91102, downloadId: 'replacement', sizeleft: 380 })];
    expect(await progress()).toMatchObject({ phase: 'downloading', progressPct: 62 });
    downloads = [sonarrQueueRec({ episodeId: 91102, downloadId: 'replacement', trackedDownloadState: 'imported' })];
    expect((await progress()).phase).toBe('importing');
    // Stuck: only staff can move it on. Failed: the next sync settles the Fix, so nobody is asked (OP1559 P2).
    downloads = [sonarrQueueRec({ episodeId: 91102, downloadId: 'replacement', trackedDownloadState: 'importBlocked' })];
    expect(await progress()).toMatchObject({ phase: 'stalled', retryAllowed: false, askStaff: true });
    downloads = [sonarrQueueRec({ episodeId: 91102, downloadId: 'replacement', trackedDownloadState: 'failed' })];
    expect(await progress()).toMatchObject({ phase: 'failed', retryAllowed: false });
    expect(await progress()).not.toHaveProperty('askStaff');
    downloads = [];

    await ingestLedgerEvents({ db: t.db, source: 'sonarr', events: [
      fix.importEvent('manual-import', { downloadClient: null }),
      fix.importEvent('adjacent-import', { episodeId: 91101 }),
      fix.importEvent('wrong-series-import', { seriesId: 901 }),
      fix.importEvent('other-download-import', { downloadId: 'unrelated' }),
      fix.importEvent('prior-import', {}, new Date(fix.endedAt - 130)),
    ] });
    expect((await complete()).completed).toEqual([]);
    const [bound] = await t.db.select().from(fixRequests).where(eq(fixRequests.id, fix.fixRequestId));
    expect(bound!.actionsTaken.at(-1)).toMatchObject({ outcome: 'grabbed', grabHistoryId: 4, downloadId: 'replacement' });

    await ingestLedgerEvents({ db: t.db, source: 'sonarr', events: [fix.importEvent('replacement-import')] });
    expect((await complete()).completed).toEqual([]);
    episodeFileId = 77;
    expect((await complete()).completed).toEqual([]);
    landedSize = 1024;
    expect((await complete()).completed).toEqual([]);
    addedAt = new Date(fix.endedAt + 500).toISOString();
    expect((await complete()).completed).toMatchObject([{ fixRequestId: fix.fixRequestId }]);
    expect(await progress()).toEqual({ phase: 'completed', progressPct: 100 });
  });

  it('distinguishes active, failed, ambiguous and unavailable command observations', async () => {
    const fix = await openOtherFix(91103, 579796);
    const progress = (routes: StubRoute[]) => computeFixProgress({ db: t.db, arr: stubBundle(routes), fixRequestId: fix.fixRequestId, requesterId: memberId });
    expect(await progress([])).toEqual({ phase: 'checking' });
    expect(await progress([{ path: fix.commandPath, body: { ...fix.command, status: 'started' } }])).toEqual({ phase: 'searching' });
    expect(await progress([{ path: fix.commandPath, body: { ...fix.command, status: 'failed' } }])).toMatchObject({ phase: 'failed', label: 'Search failed' });
    expect(await progress([{ path: fix.commandPath, body: { ...fix.command, message: 'Episode search completed. 0 reports downloaded.' } }])).toMatchObject({ phase: 'nothing_found', label: 'No download' });
    expect(await progress([{ path: fix.commandPath, body: { ...fix.command, queued: '2024-01-01T00:00:00Z', body: { episodeIds: [91104] } } }])).toEqual({ phase: 'checking' });

    const noCount: StubRoute[] = [
      { path: fix.commandPath, body: fix.command },
      { path: '/api/v3/history', body: queuePage([fix.history(5, 'UserInvokedSearch', 'first')]) },
    ];
    expect(await progress(noCount)).toEqual({ phase: 'checking' });
    const command = { ...fix.command, message: 'Episode search completed. 1 reports downloaded.' };
    const broadSearch = { ...fix.command, id: 579797, name: 'SeriesSearch', body: { seriesId: 900 } };
    const ambiguous: StubRoute[] = [
      { path: fix.commandPath, body: command },
      noCount[1]!,
      { path: '/api/v3/command', body: [command, broadSearch] },
    ];
    expect(await progress(ambiguous)).toEqual({ phase: 'checking' });
    await completeFixRequests({ db: t.db, sonarr: stubBundle(ambiguous).read.sonarr, asOf: new Date(Date.now() + 16 * 60_000) });
    expect(await progress([])).toMatchObject({ phase: 'stalled', label: 'Not confirmed', retryAllowed: false });
  });

  it('keeps a Redownload Failed search delegated and closes without guessing a replacement', async () => {
    const fix = await openOtherFix(91104, 579799, true);
    const arr = stubBundle([]);
    const progress = () => computeFixProgress({ db: t.db, arr, fixRequestId: fix.fixRequestId, requesterId: memberId });
    expect(await progress()).toMatchObject({ phase: 'checking', label: 'Search left to Sonarr' });
    await completeFixRequests({ db: t.db, sonarr: arr.read.sonarr, asOf: new Date(Date.now() + 16 * 60_000) });
    expect(await progress()).toMatchObject({ phase: 'stalled', message: 'Sonarr runs this search itself and has not confirmed a new copy. One may still arrive, so check back later.', retryAllowed: false });
  });

  it('captures a slow successful search before Sonarr discards the explicit grab count', async () => {
    const fix = await openOtherFix(91107, 579807);
    const beganAt = Date.now();
    let now = beganAt;
    const readTimes: number[] = [];
    const complete = { ...fix.command, ended: new Date(beganAt + 74_000).toISOString(), message: 'Episode search completed. 1 reports downloaded.' };
    const arr = stubBundle([
      { path: fix.commandPath, body: () => {
        const elapsed = now - beganAt;
        readTimes.push(elapsed);
        return elapsed < 74_000 ? { ...fix.command, status: 'started' } : complete;
      } },
      { path: '/api/v3/command', body: [complete] },
      { path: '/api/v3/history', body: queuePage([
        fix.history(91, 'UserInvokedSearch', 'slow-replacement', { date: new Date(beganAt + 73_000).toISOString() }),
      ]) },
    ]);
    await captureEpisodeFixSearch({
      db: t.db,
      fixRequestId: fix.fixRequestId,
      sonarr: arr.read.sonarr,
      onReadError: () => { throw new Error('unexpected read failure'); },
      clock: { now: () => now, wait: async (ms) => { now += ms; } },
    });
    const [bound] = await t.db.select().from(fixRequests).where(eq(fixRequests.id, fix.fixRequestId));
    expect(bound!.actionsTaken.at(-1)).toMatchObject({ outcome: 'grabbed', downloadId: 'slow-replacement' });
    expect(readTimes).toEqual([1000, 8000, 30_000, 75_000]);
    await expireStaleFixRequests({ db: t.db, asOf: new Date(beganAt + 49 * 60 * 60_000) });
  });

  it('drops a late result from a timed-out read, then captures the next scheduled observation', async () => {
    const fix = await openOtherFix(91108, 579808);
    const beganAt = Date.now();
    let now = beganAt;
    const readTimes: number[] = [];
    const errors: Array<{ operation: string; name: string }> = [];
    const command = {
      ...fix.command,
      ended: new Date(beganAt + 7000).toISOString(),
      message: 'Episode search completed. 1 reports downloaded.',
    };
    let activeReads = 0;
    let highestActiveReads = 0;
    const arr = stubBundle([
      { path: fix.commandPath, body: async (_url: URL, signal?: AbortSignal | null) => {
        readTimes.push(now - beganAt);
        activeReads++;
        highestActiveReads = Math.max(activeReads, highestActiveReads);
        try {
          if (readTimes.length > 1) return command;
          if (!signal) throw new Error('Expected a read deadline');
          await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
          // Simulate a response racing cancellation. This wrong result must never be persisted.
          return { ...command, message: 'Episode search completed. 0 reports downloaded.' };
        } finally {
          activeReads--;
        }
      } },
      { path: '/api/v3/command', body: [command] },
      { path: '/api/v3/history', body: queuePage([
        fix.history(92, 'UserInvokedSearch', 'after-timeout', { date: new Date(beganAt + 6000).toISOString() }),
      ]) },
    ]);
    await captureEpisodeFixSearch({
      db: t.db,
      fixRequestId: fix.fixRequestId,
      sonarr: arr.read.sonarr,
      onReadError: (operation, error) => { errors.push({ operation, name: (error as Error).name }); },
      clock: { now: () => now, wait: async (ms) => { now += ms; } },
    });
    const [row] = await t.db.select().from(fixRequests).where(eq(fixRequests.id, fix.fixRequestId));
    expect(row!.status).toBe('search_triggered');
    expect(row!.actionsTaken.filter((action) => action.step === 'observe_episode_search')).toMatchObject([
      { outcome: 'grabbed', downloadId: 'after-timeout' },
    ]);
    expect(errors).toEqual([{ operation: 'command observation', name: 'TimeoutError' }]);
    expect(readTimes).toEqual([1000, 8000]);
    expect(highestActiveReads).toBe(1);
    await expireStaleFixRequests({ db: t.db, asOf: new Date(beganAt + 49 * 60 * 60_000) });
  }, 10_000);

  it.each([['replacement', 'failed', 'Download failed'], ['unrelated', 'stalled', 'Import unconfirmed']])(
    'settles a bound download using its own failure or the verified-import deadline (%s)',
    async (downloadId, phase, label) => {
      const episodeId = downloadId === 'replacement' ? 91105 : 91106;
      const fix = await openOtherFix(episodeId, 579800);
      const command = { ...fix.command, message: 'Episode search completed. 1 reports downloaded.' };
      const arr = stubBundle([
        { path: fix.commandPath, body: command },
        { path: '/api/v3/command', body: [command] },
        { path: '/api/v3/history', body: queuePage([fix.history(8, 'UserInvokedSearch', 'replacement')]) },
      ]);
      await ingestLedgerEvents({ db: t.db, source: 'sonarr', events: [{
        ...fix.importEvent(`failed-${episodeId}`, { rawEventType: 'downloadFailed', downloadId }),
        eventType: 'download_failed',
      }] });
      expect((await completeFixRequests({ db: t.db, sonarr: arr.read.sonarr })).completed).toEqual([]);
      if (downloadId === 'unrelated') {
        expect(await expireStaleFixRequests({ db: t.db, asOf: new Date(Date.now() + 49 * 60 * 60_000) })).toEqual({
          timedOut: expect.arrayContaining([{ fixRequestId: fix.fixRequestId }]),
        });
      }
      const progress = await computeFixProgress({ db: t.db, arr, fixRequestId: fix.fixRequestId, requesterId: memberId });
      expect(progress).toMatchObject({ phase, label, retryAllowed: false });
      // Both released the episode: the download failed, or the 48-hour sweep closed the Fix.
      await expect(openFix(memberId, episodeId)).resolves.toEqual(expect.any(String));
    },
  );

  it('derives downloading + pct from the live queue for an episode fix', async () => {
    const fixId = await openFix(memberId, 91001);
    const arr = stubBundle([
      { path: '/api/v3/queue', body: queuePage([sonarrQueueRec({ episodeId: 91001, size: 1000, sizeleft: 200 })]) },
    ]);
    const progress = await computeFixProgress({ db: t.db, arr, fixRequestId: fixId, requesterId: memberId });
    expect(progress.phase).toBe('downloading');
    expect(progress.progressPct).toBe(80);
  });

  // ADR-028 close-on-import hole (the live 300: Rise of an Empire case): after the import completes
  // the *arr clears the queue record, but the grabbed/imported ledger milestones lag by up to one
  // sync interval. In that window (empty queue + no in-window milestone), the phase must NOT regress
  // to `searching`/`nothing_found` — the live grab history proves a replacement WAS pulled.
  it('does not regress to searching after a real grab+import (radarr, queue cleared, milestone not yet synced)', async () => {
    await upsertMediaItemsBatch({
      db: t.db,
      arrKind: 'radarr',
      items: [
        {
          arrItemId: 9355,
          tmdbId: 191862,
          title: '300: Rise of an Empire',
          sortTitle: '300 rise of an empire',
          monitored: true,
          qualityProfileId: 1,
          qualityProfileName: 'Any',
          rootFolder: '/movies',
        },
      ],
    });
    const [radarrItem] = await t.db.select().from(mediaItems).where(eq(mediaItems.arrItemId, 9355));
    const { fixRequestId } = await createFixRequest({
      db: t.db,
      requesterId: memberId,
      requesterIsAdmin: true,
      mediaItemId: radarrItem!.id,
      reason: 'other',
      reasonText: 'TEST',
    });
    await recordFixAction({ db: t.db, fixRequestId, transition: 'actioned', pathTaken: 'delete_search' });
    await recordFixAction({ db: t.db, fixRequestId, transition: 'search_triggered' });

    // Grab dated after the fix anchor, still live in the *arr history — but not yet ingested to the ledger.
    const grabDate = new Date(Date.now() + 1000).toISOString();
    const grabHistory = [{ id: 1275, eventType: 'grabbed', date: grabDate, movieId: 9355 }];

    // With the grab visible in the *arr history, the phase holds at `grabbed` (forward), not searching.
    const withGrab = stubBundle([
      { path: '/api/v3/queue', body: queuePage([]) },
      { path: '/api/v3/history/movie', body: grabHistory },
    ]);
    const progress = await computeFixProgress({
      db: t.db,
      arr: withGrab,
      fixRequestId,
      requesterId: memberId,
    });
    expect(progress.phase).toBe('grabbed');

    // Control: with NO grab in the *arr history either, it honestly reads `searching` (inside the window).
    const noGrab = stubBundle([
      { path: '/api/v3/queue', body: queuePage([]) },
      { path: '/api/v3/history/movie', body: [] },
    ]);
    const control = await computeFixProgress({
      db: t.db,
      arr: noGrab,
      fixRequestId,
      requesterId: memberId,
    });
    expect(control.phase).toBe('searching');
  });

  it('own-fix or admin may read; a different member gets NOT_FOUND (no leak)', async () => {
    const fixId = await openFix(memberId, 91002);
    const arr = stubBundle([{ path: '/api/v3/queue', body: queuePage([]) }]);
    // owner
    await expect(
      computeFixProgress({ db: t.db, arr, fixRequestId: fixId, requesterId: memberId }),
    ).resolves.toBeDefined();
    // admin
    await expect(
      computeFixProgress({ db: t.db, arr, fixRequestId: fixId, requesterId: adminId, requesterIsAdmin: true }),
    ).resolves.toBeDefined();
    // a different, non-admin member
    await expect(
      computeFixProgress({ db: t.db, arr, fixRequestId: fixId, requesterId: otherId }),
    ).rejects.toThrow(NotFoundError);
  });

  it('a non-existent fixId → NotFoundError', async () => {
    const arr = stubBundle([{ path: '/api/v3/queue', body: queuePage([]) }]);
    await expect(
      computeFixProgress({
        db: t.db,
        arr,
        fixRequestId: '00000000-0000-4000-8000-0000000000ff',
        requesterId: memberId,
      }),
    ).rejects.toThrow(NotFoundError);
  });

  it('a queue read failure fails closed (ArrUpstreamError) — never a false terminal', async () => {
    const fixId = await openFix(memberId, 91003);
    const arr = stubBundle([{ path: '/api/v3/queue', status: 500, body: { message: 'boom' } }]);
    await expect(
      computeFixProgress({ db: t.db, arr, fixRequestId: fixId, requesterId: memberId }),
    ).rejects.toThrow(ArrUpstreamError);
    // The read wrote nothing: the fix row is untouched at search_triggered.
    const [row] = await t.db.select().from(fixRequests).where(eq(fixRequests.id, fixId));
    expect(row!.status).toBe('search_triggered');
  });

  it('completed once the replacement import lands (before any row flip)', async () => {
    const fixId = await openFix(memberId, 91004);
    await ingestLedgerEvents({
      db: t.db,
      source: 'sonarr',
      events: [
        {
          mediaItemId: sonarrItemId,
          eventType: 'imported',
          source: 'sonarr',
          sourceEventId: 'imp-91004',
          occurredAt: new Date(),
          payload: { rawEventType: 'downloadFolderImported', episodeId: 91004 },
        },
      ],
    });
    const arr = stubBundle([{ path: '/api/v3/queue', body: queuePage([]) }]);
    const progress = await computeFixProgress({ db: t.db, arr, fixRequestId: fixId, requesterId: memberId });
    expect(progress.phase).toBe('completed');
  });

  it('season roll-up: per-child episode phases + least-advanced headline', async () => {
    // Episodes other tests here left with an open Fix are in season 1 (an unknown season would refuse this one, OP1563).
    const open = await t.db.select({ id: fixRequests.targetArrChildId }).from(fixRequests).where(eq(fixRequests.mediaItemId, sonarrItemId));
    const { fixRequestId } = await createFixRequest({
      db: t.db,
      requesterId: memberId,
      requesterIsAdmin: true, // bypass the shared hourly budget in this fixture
      mediaItemId: sonarrItemId,
      scope: 'season',
      seasonNumber: 5,
      episodeSeasons: new Map(open.flatMap((f) => (f.id === null ? [] : [[f.id, 1] as const]))),
      targetLabel: 'Season 5',
      reason: 'wrong_version_quality',
    });
    await recordFixAction({ db: t.db, fixRequestId, transition: 'actioned', pathTaken: 'blocklist_search' });
    await recordFixAction({ db: t.db, fixRequestId, transition: 'search_triggered' });

    const arr = stubBundle([
      {
        path: '/api/v3/episode',
        body: [episodeJson(95001, 5, 1), episodeJson(95002, 5, 2), episodeJson(95003, 5, 3), episodeJson(94001, 4, 1)],
      },
      {
        path: '/api/v3/queue',
        body: queuePage([
          sonarrQueueRec({ id: 1, episodeId: 95001, seasonNumber: 5, size: 1000, sizeleft: 100, status: 'downloading', trackedDownloadState: 'downloading' }),
          sonarrQueueRec({ id: 2, episodeId: 95002, seasonNumber: 5, status: 'completed', trackedDownloadState: 'importing', size: 1000, sizeleft: 0 }),
          // 95003 has no queue record → searching (within window)
        ]),
      },
    ]);
    const progress = await computeFixProgress({ db: t.db, arr, fixRequestId, requesterId: memberId });
    expect(progress.perChild).toBeDefined();
    const byChild = Object.fromEntries(progress.perChild!.map((c) => [c.childId, c.phase]));
    expect(byChild[95001]).toBe('downloading');
    expect(byChild[95002]).toBe('importing');
    expect(byChild[95003]).toBe('searching');
    // Headline = least-advanced non-terminal child (searching).
    expect(progress.phase).toBe('searching');
  });

  it.each([
    ['a key it quotes goes', 'URL Fetching failed; http://indexer.test/getnzb?id=7&apikey=FAKEKEY0123456789', 'URL Fetching failed; http://indexer.test/getnzb?id=7&apikey=REDACTED'],
    ['ordinary text stays', 'The Token: A Story S01E01: no files found are eligible for import', 'The Token: A Story S01E01: no files found are eligible for import'],
  ])('shows the text of the *arr queue: %s', async (_name, text, shown) => {
    await recordSearchRequest({ db: t.db, requesterId: memberId, requesterIsAdmin: true, mediaItemId: sonarrItemId, scope: 'episode', targetArrChildId: 96011, targetLabel: 'S01E11' });
    for (const said of [{ errorMessage: text }, { statusMessages: [{ title: 'x', messages: [text] }] }, { statusMessages: [{ title: text, messages: [] }] }]) {
      const arr = stubBundle([{ path: '/api/v3/queue', body: queuePage([sonarrQueueRec({ episodeId: 96011, trackedDownloadStatus: 'error', ...said })]) }]);
      const progress = await computeSearchProgress({ db: t.db, arr, mediaItemId: sonarrItemId, scope: 'episode', targetChildId: 96011, requesterId: memberId });
      expect(progress).toMatchObject({ phase: 'stalled', message: shown });
    }
  });

  it('computeSearchProgress keys off the latest search_requested event (own/admin auth)', async () => {
    await recordSearchRequest({
      db: t.db,
      requesterId: memberId,
      requesterIsAdmin: true, // bypass the shared hourly budget in this fixture
      mediaItemId: sonarrItemId,
      scope: 'episode',
      targetArrChildId: 96001,
      targetLabel: 'S01E01',
    });
    const arr = stubBundle([
      { path: '/api/v3/queue', body: queuePage([sonarrQueueRec({ episodeId: 96001, size: 1000, sizeleft: 500 })]) },
    ]);
    const progress = await computeSearchProgress({
      db: t.db,
      arr,
      mediaItemId: sonarrItemId,
      scope: 'episode',
      targetChildId: 96001,
      requesterId: memberId,
    });
    expect(progress.phase).toBe('downloading');
    expect(progress.progressPct).toBe(50);

    // A different member cannot read another's force search (NOT_FOUND).
    await expect(
      computeSearchProgress({
        db: t.db,
        arr,
        mediaItemId: sonarrItemId,
        scope: 'episode',
        targetChildId: 96001,
        requesterId: otherId,
      }),
    ).rejects.toThrow(NotFoundError);
  });

  it('computeSearchProgress: no search on record for the grain → NotFoundError', async () => {
    const arr = stubBundle([{ path: '/api/v3/queue', body: queuePage([]) }]);
    await expect(
      computeSearchProgress({
        db: t.db,
        arr,
        mediaItemId: sonarrItemId,
        scope: 'episode',
        targetChildId: 99999,
        requesterId: memberId,
      }),
    ).rejects.toThrow(NotFoundError);
  });

  it('computeSearchProgress: an old search past the found-nothing window → nothing_found', async () => {
    // Insert an old search_requested event directly (occurredAt beyond the window).
    await t.db.insert(ledgerEvents).values({
      mediaItemId: sonarrItemId,
      eventType: 'search_requested',
      source: 'app',
      occurredAt: new Date(Date.now() - FOUND_NOTHING_WINDOW_MS - 5 * 60_000),
      requestedByUserId: memberId,
      payload: { scope: 'episode', targetArrChildId: 97001, seasonNumber: null, arrKind: 'sonarr' },
    });
    const arr = stubBundle([{ path: '/api/v3/queue', body: queuePage([]) }]);
    const progress = await computeSearchProgress({
      db: t.db,
      arr,
      mediaItemId: sonarrItemId,
      scope: 'episode',
      targetChildId: 97001,
      requesterId: memberId,
    });
    expect(progress.phase).toBe('nothing_found');
  });
});
