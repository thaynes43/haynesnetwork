// ADR-109 C-04, C-05 / DESIGN-055 D-02, D-07 (PLAN-077 P2, issue #597 Part 1) — queue-aware Force Search over the
// embedded Postgres harness and a stub *arr (ADR-010, no Docker). Case B (AC-41): Force Search on a missing episode
// whose finished download is blocked imports it and sends no search. Also: a download on its way sends nothing; a failed
// download is removed with blocklist (skipRedownload) and searched once; a plan that changed is refused; an import needs
// the confirmed plan; the remedy off and the bulk search keep today's search; the Repair Request lifecycle and budget.
import { readFileSync } from 'node:fs';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fixRequests, ledgerEvents, repairRequests, watchCarries } from '@hnet/db/schema';
import {
  FixPlanChangedError,
  FixRefusedError,
  buildArrClientBundle,
  completeFixRequests,
  createFixRequest,
  planForceSearch,
  recordFixAction,
  runForceSearch,
  setRepairGuideRemedies,
  upsertMediaItemsBatch,
  type ArrClientBundle,
} from '../src/index';
import { bootMigratedDb, createUser, type TestDb } from './helpers';

const arrFixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../arr/__fixtures__/${name}.json`, import.meta.url), 'utf8'));
const seasons = JSON.parse(
  readFileSync(new URL('./fixtures/title-evidence-seasons.json', import.meta.url), 'utf8'),
) as Record<string, { seriesId: number; episodes: Array<{ id: number; seasonNumber: number; episodeNumber: number; title: string }> }>;
const paper = seasons['The Paper (2025) S2']!;

const FILE = 'The_Paper_2025_S02E06_125_Years_Young_2160p_PCOK_WEB-DL_DDP5_1_Atmos_DV_HDR_H_265-FLUX.mkv';
const RELEASE = 'The Paper 2025 S02E06 125 Years Young 2160p PCOK WEB-DL DDP5 1 Atmos DV HDR H 265-FLUX';
const FOLDER_MSG =
  'Episodes 2x07, 2x08, 2x09, 2x10 were unexpected considering the The_Paper_2025_S02E06_125_Years_Young folder name';
const QUALITY = { quality: { id: 19, name: 'WEBDL-2160p', source: 'web', resolution: 2160 }, revision: { version: 1, real: 0, isRepack: false } };

interface Call {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
}

/** A small stateful Sonarr + Radarr: queue, manual import, the ManualImport command, the episode list. */
function stubArr() {
  const state = {
    queue: [] as Array<Record<string, unknown>>,
    radarrQueue: [] as Array<Record<string, unknown>>,
    candidates: [] as Array<Record<string, unknown>>,
    hasFile: new Set<number>(),
    missing: new Set<number>([85215]),
    commandStatus: 'completed',
    history: [] as Array<Record<string, unknown>>,
    /** The status an EpisodeSearch for these episodes answers with. */
    searchStatus: (_ids: number[]) => 201,
    calls: [] as Call[],
  };
  const json = (body: unknown, status = 200) =>
    new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const page = (records: unknown[]) => ({ page: 1, pageSize: 200, totalRecords: records.length, records });
  const fetchImpl = (async (input: unknown, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    state.calls.push({ method, path: url.pathname, query: url.searchParams, body });
    const sonarr = url.host.startsWith('sonarr');
    const p = url.pathname;
    if (method === 'GET' && p === '/api/v3/queue') return json(page(sonarr ? state.queue : state.radarrQueue));
    if (method === 'GET' && p === '/api/v3/episode') {
      return json(
        paper.episodes.map((e) => {
          const hasFile = state.hasFile.has(e.id) || !state.missing.has(e.id);
          return { ...e, seriesId: 864, hasFile, monitored: true, ...(hasFile ? { episodeFileId: 9000 + e.episodeNumber } : {}) };
        }),
      );
    }
    if (method === 'GET' && p === '/api/v3/episodefile') {
      return json(
        paper.episodes.map((e) => ({
          id: 9000 + e.episodeNumber,
          seriesId: 864,
          seasonNumber: 2,
          relativePath: `Season 2/The Paper (2025) - S02E0${e.episodeNumber}.mkv`,
          quality: { quality: { id: 7, name: 'Bluray-1080p', resolution: 1080 }, revision: { version: 1 } },
          size: 800_000_000,
        })),
      );
    }
    if (method === 'GET' && p === '/api/v3/series/864') {
      return json({ ...(arrFixture('sonarr.series-byid') as Record<string, unknown>), id: 864, title: 'The Paper (2025)', year: 2025 });
    }
    if (method === 'GET' && p === '/api/v3/history/series') return json(state.history);
    if (method === 'GET' && p === '/api/v3/manualimport') return json(state.candidates);
    if (method === 'POST' && p === '/api/v3/command') {
      const name = (body as { name: string }).name;
      if (name === 'ManualImport') {
        for (const f of (body as { files: Array<{ episodeIds: number[] }> }).files) for (const id of f.episodeIds) state.hasFile.add(id);
        state.queue = [];
      }
      if (name === 'EpisodeSearch') return json({ id: 78, name }, state.searchStatus((body as { episodeIds: number[] }).episodeIds));
      return json({ id: 77, name });
    }
    if (method === 'GET' && p === '/api/v3/command/77') return json({ id: 77, name: 'ManualImport', status: state.commandStatus });
    if (method === 'DELETE' && p.startsWith('/api/v3/queue/')) {
      state.queue = [];
      return json(undefined);
    }
    return json({ message: `no stub for ${method} ${p}` }, 404);
  }) as typeof fetch;
  const opts = { apiKey: 'k', retryDelayMs: 0, fetchImpl } as const;
  const bundle: ArrClientBundle = buildArrClientBundle({
    sonarr: { baseUrl: 'http://sonarr.test:8989', ...opts },
    radarr: { baseUrl: 'http://radarr.test:7878', ...opts },
    lidarr: { baseUrl: 'http://lidarr.test:8686', ...opts },
    bazarr: { baseUrl: 'http://bazarr.test:6767', ...opts },
  });
  return { state, bundle, commands: () => state.calls.filter((c) => c.method === 'POST' && c.path === '/api/v3/command').map((c) => (c.body as { name: string }).name) };
}

function blockedRecord(o: Record<string, unknown> = {}) {
  return {
    id: 4401, seriesId: 864, episodeId: 85215, seasonNumber: 2, downloadId: 'SABnzbd_nzo_paper', title: RELEASE,
    status: 'completed', trackedDownloadStatus: 'warning', trackedDownloadState: 'importPending', size: 2.8e9, sizeleft: 0,
    added: '2026-09-09T00:00:00Z', statusMessages: [{ title: RELEASE, messages: [FOLDER_MSG] }], ...o,
  };
}

function paperCandidate(o: Record<string, unknown> = {}) {
  return {
    id: 1, path: `/downloads/tv/${RELEASE}/${FILE}`, relativePath: FILE, folderName: RELEASE, name: FILE.replace(/\.mkv$/, ''),
    size: 2.8e9, series: { id: 864, title: 'The Paper (2025)', year: 2025 }, seasonNumber: 2,
    episodes: [{ id: 85215, seriesId: 864, seasonNumber: 2, episodeNumber: 6, title: '125 Years Young', hasFile: false }],
    releaseGroup: 'FLUX', quality: QUALITY, languages: [{ id: 1, name: 'English' }], indexerFlags: 0,
    releaseType: 'singleEpisode', downloadId: 'SABnzbd_nzo_paper', rejections: [{ reason: FOLDER_MSG, type: 'permanent' }], ...o,
  };
}

describe('queue-aware Force Search (DESIGN-055 D-07)', () => {
  let t: TestDb;
  let memberId: string;
  let paperItemId: string;
  const target = () => ({ mediaItemId: paperItemId, scope: 'episode' as const, targetChildId: 85215 });
  const WAIT = { timeoutMs: 50, intervalMs: 5 };

  beforeAll(async () => {
    t = await bootMigratedDb();
    memberId = (await createUser(t.db, { email: 'paper@example.com', displayName: 'Paper Reader' })).id;
    await upsertMediaItemsBatch({
      db: t.db,
      arrKind: 'sonarr',
      items: [{ arrItemId: 864, tvdbId: 425007, title: 'The Paper (2025)', sortTitle: 'paper 2025', monitored: true, qualityProfileId: 1, qualityProfileName: 'Any', rootFolder: '/tv' }],
    });
    const [row] = await t.db.query.mediaItems.findMany({ where: (m, { eq: e }) => e(m.arrItemId, 864) });
    paperItemId = row!.id;
  }, 240_000);

  afterAll(async () => {
    await t.stop();
  });

  beforeEach(async () => {
    await setRepairGuideRemedies({ db: t.db, remedies: { import_check: true }, actorId: null });
    await t.db.delete(repairRequests).where(eq(repairRequests.mediaItemId, paperItemId));
  });

  it('Case B (AC-41): a blocked finished download is imported and no search is sent', async () => {
    const arr = stubArr();
    arr.state.queue = [blockedRecord()];
    arr.state.candidates = [paperCandidate()];
    const plan = await planForceSearch({ db: t.db, arr: arr.bundle, ...target() });
    expect(plan).toMatchObject({
      queueAware: true,
      state: 'import',
      targetLabel: 'S02E06 · 125 Years Young',
      check: { verdict: 'importable', title: { verdict: 'agrees' }, file: { fileName: FILE, targetIds: [85215] } },
    });
    // The plan is read-only: no command, no row.
    expect(arr.commands()).toEqual([]);
    expect(await t.db.select().from(repairRequests).where(eq(repairRequests.mediaItemId, paperItemId))).toEqual([]);

    const result = await runForceSearch({
      db: t.db, arr: arr.bundle, requesterId: memberId, ...target(), confirm: { digest: plan.digest }, commandWait: WAIT,
    });
    expect(result).toMatchObject({ outcome: 'imported', eventId: null, commandName: 'ManualImport' });
    expect(arr.commands()).toEqual(['ManualImport']);
    const command = arr.state.calls.find((c) => c.method === 'POST')!.body as { importMode: string; files: unknown[] };
    expect(command).toMatchObject({ importMode: 'auto', files: [{ seriesId: 864, episodeIds: [85215], downloadId: 'SABnzbd_nzo_paper' }] });

    const [repair] = await t.db.select().from(repairRequests).where(eq(repairRequests.id, result.repairRequestId!));
    expect(repair).toMatchObject({ kind: 'import_download', scope: 'episode', seasonNumber: 2, targetChildIds: [85215], status: 'completed' });
    expect(repair!.completedAt).not.toBeNull();
    expect(repair!.actionsTaken.map((a) => a.step)).toEqual(['created', 'manual_import', 'read_back']);
    const events = await t.db
      .select({ type: ledgerEvents.eventType })
      .from(ledgerEvents)
      .where(and(eq(ledgerEvents.mediaItemId, paperItemId)));
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(['repair_requested', 'repair_completed']));
    expect(events.map((e) => e.type)).not.toContain('search_requested');
  });

  // OP1571: the copy was on its way when the season Fix left its episode out, and got stuck afterwards.
  it('imports the stuck copy of an episode an open season Fix left out, and leaves that Fix alone', async () => {
    const arr = stubArr();
    arr.state.queue = [blockedRecord()];
    arr.state.candidates = [paperCandidate()];
    const { fixRequestId } = await createFixRequest({
      db: t.db, requesterId: memberId, mediaItemId: paperItemId, scope: 'season', seasonNumber: 2, reason: 'wont_play_corrupt', leftOutEpisodeIds: [85215],
    });
    const status = async () => (await t.db.select().from(fixRequests).where(eq(fixRequests.id, fixRequestId)))[0]!.status;
    try {
      const asked = { db: t.db, arr: arr.bundle, requesterId: memberId, ...target() };
      // Until the Fix acts, it holds the whole season.
      expect(await planForceSearch(asked)).toMatchObject({ state: 'staff', activeRequest: true });
      await recordFixAction({
        db: t.db, fixRequestId, transition: 'actioned', pathTaken: 'blocklist_search',
        actions: [{ step: 'left_out', at: new Date().toISOString(), ok: true, episodes: [{ episodeId: 85215, label: 'S02E06', state: 'on_its_way' }] }],
      });
      await recordFixAction({ db: t.db, fixRequestId, transition: 'search_triggered' });
      const plan = await planForceSearch(asked);
      expect(plan).toMatchObject({ state: 'import' });
      const result = await runForceSearch({ ...asked, confirm: { digest: plan.digest }, commandWait: WAIT });
      expect(result).toMatchObject({ outcome: 'imported' });
      expect(arr.commands()).toEqual(['ManualImport']);
      await t.db.insert(ledgerEvents).values({ mediaItemId: paperItemId, eventType: 'imported', source: 'sonarr', occurredAt: new Date(Date.now() + 1000), payload: { episodeId: 85215 } });
      expect((await completeFixRequests({ db: t.db })).completed).toEqual([]);
      expect(await status()).toBe('search_triggered');
      // An episode the Fix did act on is still the Fix's.
      arr.state.queue = [blockedRecord({ episodeId: 85214 })];
      expect(await planForceSearch({ ...asked, targetChildId: 85214 })).toMatchObject({ state: 'staff', activeRequest: true });
    } finally {
      await t.db.update(fixRequests).set({ status: 'closed_manually' }).where(eq(fixRequests.id, fixRequestId));
    }
  });

  // OP1571: a removal or an import acts on the whole download, so every episode in it counts, not only the one asked for.
  const E4 = 85213;
  const E5 = 85214;
  const E6 = 85215;
  const E8 = 85217;
  const DOUBLE = 'The.Paper.2025.S02E05E06.1080p.WEB.H264-GRP';
  const FAILED = { status: 'failed', trackedDownloadStatus: 'error', trackedDownloadState: 'failed', statusMessages: [] };
  const DEFECT = [{ reason: 'Password protected', type: 'permanent' }];
  const both = (o: Record<string, unknown> = {}) => [blockedRecord(o), blockedRecord({ id: 4402, episodeId: E5, ...o })];
  /** One file; Sonarr maps it to these episodes. */
  const oneFile = (ids: number[], reason = FOLDER_MSG) => [
    paperCandidate({
      path: `/downloads/tv/${DOUBLE}/${DOUBLE}.mkv`, relativePath: `${DOUBLE}.mkv`, folderName: DOUBLE, name: DOUBLE,
      episodes: ids.map((id) => ({ id, seriesId: 864, seasonNumber: 2, episodeNumber: id - 85209, title: 'T', hasFile: false })),
      rejections: [{ reason, type: 'permanent' }],
    }),
  ];

  // OP1572: the same for an episode with a Fix of its own.
  describe('a download that also holds an episode with an open Fix of its own', () => {
    const ask = (arr: ReturnType<typeof stubArr>) => ({ db: t.db, arr: arr.bundle, requesterId: memberId, requesterIsAdmin: true, ...target() });
    /** An episode's open Fix that has searched, while `run` runs. */
    async function withFix(
      o: { episodeId?: number; requesterId?: string | null; reason?: 'wont_play_corrupt' | 'missing_subtitles' | 'wrong_content'; slot?: number[] },
      run: (fixRequestId: string) => Promise<void>,
    ) {
      const { fixRequestId } = await createFixRequest({
        db: t.db, requesterId: o.requesterId === undefined ? memberId : o.requesterId, requesterIsAdmin: true, mediaItemId: paperItemId,
        scope: 'episode', targetArrChildId: o.episodeId ?? E5, reason: o.reason ?? 'wont_play_corrupt',
      });
      const [carry] = o.slot
        ? await t.db.insert(watchCarries).values({
            kind: 'wrong_content', mediaItemId: paperItemId, seriesId: 864, status: 'verified', takenAt: new Date(),
            detail: { fixRequestId, wrongContentDeletion: { version: 1, files: o.slot.map((id) => ({ episodeIds: [id] })) } },
          }).returning()
        : [];
      try {
        await t.db.update(fixRequests).set({ status: 'search_triggered' }).where(eq(fixRequests.id, fixRequestId));
        await run(fixRequestId);
      } finally {
        await t.db.update(fixRequests).set({ status: 'closed_manually' }).where(eq(fixRequests.id, fixRequestId));
        if (carry) await t.db.delete(watchCarries).where(eq(watchCarries.id, carry.id));
      }
    }

    it.each([
      { what: 'a failed download with a record for each', queue: both(FAILED), candidates: [], state: 'remove_and_search' },
      { what: 'a failed download whose other record names no episode', queue: [blockedRecord(FAILED), blockedRecord({ id: 4402, episodeId: null, ...FAILED })], candidates: [], state: 'remove_and_search' },
      { what: 'a defective download with a record for each', queue: both(), candidates: [paperCandidate({ rejections: DEFECT })], state: 'remove_and_search' },
      { what: 'a sample for both, with one record', queue: [blockedRecord()], candidates: oneFile([E5, E6], 'Sample'), state: 'remove_and_search' },
      { what: 'one good file for both', queue: both({ title: DOUBLE }), candidates: oneFile([E5, E6]), state: 'import' },
    ])('$what goes to staff, and a press writes nothing', async ({ queue, candidates, state }) => {
      const arr = stubArr();
      Object.assign(arr.state, { queue, candidates });
      const before = await planForceSearch(ask(arr));
      expect(before).toMatchObject({ state });
      const other = await createUser(t.db);
      for (const requesterId of [memberId, other.id, null]) {
        await withFix({ requesterId }, async () => {
          const plan = await planForceSearch(ask(arr));
          expect(plan).toMatchObject({ state: 'staff', otherRepair: true, removeWhy: null, ontoChoices: [] });
          // The asked episode has no repair of its own (OP1572 L2).
          expect(plan).not.toHaveProperty('activeRequest');
          await expect(runForceSearch({ ...ask(arr), confirm: { digest: before.digest } })).rejects.toBeInstanceOf(FixPlanChangedError);
          await expect(runForceSearch({ ...ask(arr), confirm: { digest: plan.digest } })).rejects.toBeInstanceOf(FixRefusedError);
        });
      }
      expect(arr.state.calls.filter((c) => c.method !== 'GET')).toEqual([]);
      // Once that Fix is closed, the press works again.
      expect(await planForceSearch(ask(arr))).toMatchObject({ state });
    });

    it('counts every episode a wrong-content replacement waits for, not only the one it was opened on', async () => {
      const arr = stubArr();
      arr.state.queue = both(FAILED);
      await withFix({ episodeId: E4, requesterId: null, reason: 'wrong_content' }, async () => {
        expect(await planForceSearch(ask(arr))).toMatchObject({ state: 'remove_and_search' });
      });
      await withFix({ episodeId: E4, requesterId: null, reason: 'wrong_content', slot: [E4, E5] }, async () => {
        expect(await planForceSearch(ask(arr))).toMatchObject({ state: 'staff', otherRepair: true });
      });
    });

    it('is not held by a subtitle request, or by a Fix of an episode that is not in it', async () => {
      const arr = stubArr();
      arr.state.queue = both(FAILED);
      await withFix({ reason: 'missing_subtitles' }, async () => {
        expect(await planForceSearch(ask(arr))).toMatchObject({ state: 'remove_and_search' });
      });
      await withFix({ episodeId: E4 }, async () => {
        const plan = await planForceSearch(ask(arr));
        expect(await runForceSearch({ ...ask(arr), confirm: { digest: plan.digest } })).toMatchObject({ outcome: 'removed_and_searched' });
      });
    });

    it("leaves the asked episode's own Fix as it was: that Fix answers a press, and the staff view does not count it", async () => {
      const arr = stubArr();
      arr.state.queue = both(FAILED);
      await withFix({ episodeId: E6 }, async () => {
        expect(await planForceSearch(ask(arr))).toMatchObject({ state: 'staff', activeRequest: true });
        // Activity's row and the in-cluster tool ask for no person.
        expect(await planForceSearch({ db: t.db, arr: arr.bundle, ...target() })).toMatchObject({ state: 'remove_and_search' });
      });
    });

    it('imports one file of it while the Fix waits for the other', async () => {
      const arr = stubArr();
      Object.assign(arr.state, { queue: both(), candidates: [paperCandidate()] });
      await withFix({}, async () => {
        const plan = await planForceSearch(ask(arr));
        expect(plan).toMatchObject({ state: 'import' });
        expect(await runForceSearch({ ...ask(arr), confirm: { digest: plan.digest }, commandWait: WAIT })).toMatchObject({ outcome: 'imported' });
        expect(arr.commands()).toEqual(['ManualImport']);
      });
    });
  });

  // OP1572: a Fix marked this download as failed, which leaves it in Sonarr's queue. The Fix waits for a new copy, not for it.
  describe('a download an open Fix marked as failed itself', () => {
    const P = 'SABnzbd_nzo_paper';
    // Someone else than the other tests' reader, whose hourly budget they count.
    let requesterId: string;
    beforeAll(async () => {
      requesterId = (await createUser(t.db)).id;
    });
    afterEach(async () => {
      await t.db.delete(ledgerEvents).where(and(eq(ledgerEvents.mediaItemId, paperItemId), eq(ledgerEvents.source, 'sonarr')));
    });
    const ask = (arr: ReturnType<typeof stubArr>) => ({ db: t.db, arr: arr.bundle, requesterId, requesterIsAdmin: true, ...target() });
    const at = () => new Date().toISOString();
    const MARK = (o: Record<string, unknown> = {}) => ({ step: 'mark_failed', at: at(), ok: true, status: 200, downloadId: P, ...o });
    const SEARCHED = () => ({ step: 'trigger_search', at: at(), ok: true, commandId: 9, commandName: 'EpisodeSearch' });
    const UNPROVED = () => ({ step: 'observe_episode_search', at: at(), ok: false, outcome: 'no_confirmed_download' });
    const searches = (arr: ReturnType<typeof stubArr>) =>
      arr.state.calls.filter((c) => c.path === '/api/v3/command' && c.method === 'POST').map((c) => (c.body as { episodeIds: number[] }).episodeIds);
    const removals = (arr: ReturnType<typeof stubArr>) => arr.state.calls.filter((c) => c.method === 'DELETE').map((c) => c.path);

    async function withFix(
      o: { season?: boolean; episodeId?: number; reason?: 'wont_play_corrupt' | 'wrong_language'; path?: 'blocklist_search' | 'delete_search'; actions: Array<Record<string, unknown>> },
      run: (row: () => Promise<typeof fixRequests.$inferSelect>) => Promise<void>,
    ) {
      const { fixRequestId } = await createFixRequest({
        db: t.db, requesterId: null, requesterIsAdmin: true, mediaItemId: paperItemId, reason: o.reason ?? 'wont_play_corrupt',
        ...(o.season ? { scope: 'season' as const, seasonNumber: 2 } : { scope: 'episode' as const, targetArrChildId: o.episodeId ?? E5 }),
      });
      try {
        await t.db.update(fixRequests).set({ status: 'search_triggered', pathTaken: o.path ?? 'blocklist_search', actionsTaken: o.actions as never }).where(eq(fixRequests.id, fixRequestId));
        await run(async () => (await t.db.select().from(fixRequests).where(eq(fixRequests.id, fixRequestId)))[0]!);
      } finally {
        await t.db.update(fixRequests).set({ status: 'closed_manually' }).where(eq(fixRequests.id, fixRequestId));
      }
    }
    const press = async (arr: ReturnType<typeof stubArr>) => {
      const plan = await planForceSearch(ask(arr));
      expect(plan).toMatchObject({ state: 'remove_and_search' });
      expect(plan).not.toHaveProperty('otherRepair');
      return runForceSearch({ ...ask(arr), confirm: { digest: plan.digest } });
    };

    it.each([
      { what: 'a failed download', queue: both(FAILED), candidates: [] },
      { what: 'a stuck, defective one', queue: both(), candidates: [paperCandidate({ rejections: DEFECT })] },
    ])('is removed ($what), and the episode its Fix still waits for is searched for again', async ({ queue, candidates }) => {
      const arr = stubArr();
      Object.assign(arr.state, { queue, candidates });
      await withFix({ actions: [MARK(), SEARCHED(), UNPROVED()] }, async (row) => {
        const result = await press(arr);
        expect(result).toMatchObject({ outcome: 'removed_and_searched' });
        expect(removals(arr)).toEqual(['/api/v3/queue/4401']);
        // The asked episode first, each by a command of its own.
        expect(searches(arr)).toEqual([[E6], [E5]]);
        const fix = await row();
        expect(fix.status).toBe('search_triggered');
        expect(fix.actionsTaken.at(-1)).toMatchObject({ step: 'search_again', ok: true, episodeIds: [E5], downloadId: P, commandId: 78, eventId: result.eventId });
        // Planned in the audited event, before any call.
        const [event] = await t.db.select().from(ledgerEvents).where(eq(ledgerEvents.id, result.eventId!));
        expect(event!.payload).toMatchObject({ queueRemoval: { downloadId: P, alsoSearch: [{ fixRequestId: fix.id, episodeIds: [E5] }] } });

        // The Fix is completed by what that search brings.
        const since = Date.now();
        const grabbed = { id: 900, seriesId: 864, episodeId: E5, eventType: 'grabbed', downloadId: 'dl-new', sourceTitle: 'N', date: new Date(since + 1000).toISOString(), data: { releaseSource: 'UserInvokedSearch' } };
        await t.db.insert(ledgerEvents).values([
          { mediaItemId: paperItemId, eventType: 'download_failed', source: 'sonarr', occurredAt: new Date(since + 500), payload: { episodeId: E5, seriesId: 864, arrInstanceId: 'main', rawEventType: 'downloadFailed', downloadId: P } },
        ]);
        const sonarr = {
          getCommand: async () => { throw new Error('gone'); }, listCommands: async () => [],
          getEpisodeGrabHistory: async () => ({ page: 1, pageSize: 10, totalRecords: 1, records: [grabbed] }),
          listEpisodes: async () => [{ id: E5, seriesId: 864, hasFile: true, episodeFileId: 5151 }],
          listEpisodeFileReleases: async () => [{ id: 5151, seriesId: 864, size: 42, dateAdded: new Date(since + 2000).toISOString() }],
        } as never;
        // The removal's own "download failed" record leaves the Fix as it is.
        await completeFixRequests({ db: t.db, sonarr });
        expect((await row()).status).toBe('search_triggered');
        await t.db.insert(ledgerEvents).values({
          mediaItemId: paperItemId, eventType: 'imported', source: 'sonarr', occurredAt: new Date(since + 2000),
          payload: { episodeId: E5, seriesId: 864, arrInstanceId: 'main', rawEventType: 'downloadFolderImported', downloadClient: 'sab', downloadId: 'dl-new', episodeFileId: 5151, size: 42 },
        });
        await completeFixRequests({ db: t.db, sonarr });
        expect((await row()).status).toBe('completed');
      });
    });

    const grab = (o: Record<string, unknown> = {}) => ({ id: 901, seriesId: 864, episodeId: E5, eventType: 'grabbed', downloadId: 'dl-new', sourceTitle: 'N', date: new Date(Date.now() + 1000).toISOString(), data: {}, ...o });
    it.each([
      { what: 'its search brought a download', actions: () => [MARK(), SEARCHED(), { step: 'observe_episode_search', at: at(), ok: true, outcome: 'grabbed', downloadId: 'dl-new', grabbedAt: at(), grabHistoryId: 5 }] },
      { what: 'the result of its own search is still being read', actions: () => [MARK(), SEARCHED()] },
      { what: 'Sonarr grabbed a new copy since it was opened', actions: () => [MARK(), SEARCHED(), UNPROVED()], history: () => [grab()] },
      { what: 'it is a Language Replace that sent its release', reason: 'wrong_language' as const, path: 'delete_search' as const, actions: () => [MARK(), { step: 'language_grab', at: at(), ok: true, title: 'L' }] },
    ])('is removed without another search for that episode when $what', async ({ actions, history, reason, path }) => {
      const arr = stubArr();
      Object.assign(arr.state, { queue: both(FAILED), history: history?.() ?? [] });
      await withFix({ actions: actions(), reason, path }, async (row) => {
        const before = await row();
        expect(await press(arr)).toMatchObject({ outcome: 'removed_and_searched' });
        expect(searches(arr)).toEqual([[E6]]);
        expect(await row()).toEqual(before);
      });
    });

    it.each([
      { what: 'a grab since then that failed', actions: () => [MARK(), SEARCHED(), UNPROVED()], history: () => [grab(), grab({ id: 902, eventType: 'downloadFailed' })] },
      { what: "Sonarr's own search after the mark", actions: () => [MARK(), { step: 'trigger_search', at: at(), ok: true, skipped: true, searchedBy: 'sonarr' }] },
      { what: 'a Language Replace that fell back to a search', reason: 'wrong_language' as const, path: 'delete_search' as const, actions: () => [MARK(), { step: 'language_grab', at: at(), ok: false }, SEARCHED(), UNPROVED()] },
    ])('is searched for again after $what', async ({ actions, history, reason, path }) => {
      const arr = stubArr();
      Object.assign(arr.state, { queue: both(FAILED), history: history?.() ?? [] });
      await withFix({ actions: actions(), reason, path }, async () => {
        await press(arr);
        expect(searches(arr)).toEqual([[E6], [E5]]);
      });
    });

    it('does the same for a season Fix: its own episodes in the download, not those it left out or did not choose', async () => {
      const arr = stubArr();
      arr.state.queue = [...both(FAILED), blockedRecord({ id: 4403, episodeId: E4, ...FAILED }), blockedRecord({ id: 4404, episodeId: E8, ...FAILED })];
      const left = { step: 'left_out', at: at(), ok: true, episodes: [{ episodeId: E4, label: 'S02E04', state: 'on_its_way' }] };
      await withFix({ season: true, actions: [MARK({ episodeIds: [E5] }), left, { step: 'trigger_search', at: at(), ok: true, commandId: 9, commandName: 'SeasonSearch' }] }, async (row) => {
        // The file it is fixing is still the Fix's own to answer for.
        expect(await planForceSearch({ ...ask(arr), targetChildId: E5 })).toMatchObject({ state: 'staff', activeRequest: true });
        await press(arr);
        expect(searches(arr)).toEqual([[E6], [E5]]);
        expect((await row()).status).toBe('search_triggered');
      });
      // One that marked another download, or none on record: as before.
      arr.state.queue = both(FAILED);
      await withFix({ season: true, actions: [MARK({ downloadId: 'dl-else', episodeIds: [E5] })] }, async () => {
        expect(await planForceSearch(ask(arr))).toMatchObject({ state: 'staff', activeRequest: true });
      });
    });

    it('still goes to staff when the Fix did not record the download, marked another one, or another Fix waits too', async () => {
      const arr = stubArr();
      arr.state.queue = both(FAILED);
      for (const mark of [MARK({ downloadId: undefined }), MARK({ downloadId: 'dl-else' }), MARK({ ok: false }), MARK({ skipped: true })]) {
        await withFix({ actions: [mark, SEARCHED()] }, async () => {
          expect(await planForceSearch(ask(arr))).toMatchObject({ state: 'staff', otherRepair: true });
        });
      }
      arr.state.queue.push(blockedRecord({ id: 4403, episodeId: E4, ...FAILED }));
      await withFix({ actions: [MARK(), SEARCHED()] }, async () => {
        await withFix({ episodeId: E4, actions: [SEARCHED()] }, async () => {
          expect(await planForceSearch(ask(arr))).toMatchObject({ state: 'staff', otherRepair: true });
        });
      });
      expect(arr.state.calls.filter((c) => c.method !== 'GET')).toEqual([]);
    });

    it('is not imported onto the episode the Fix marked it for', async () => {
      const arr = stubArr();
      Object.assign(arr.state, { queue: both({ title: DOUBLE }), candidates: oneFile([E5, E6]) });
      await withFix({ actions: [MARK(), SEARCHED()] }, async () => {
        expect(await planForceSearch(ask(arr))).toMatchObject({ state: 'staff', otherRepair: true });
      });
    });

    it.each([{ what: 'asked', fails: E6 }, { what: 'other', fails: E5 }])('sends each search whatever became of the other: the $what one fails', async ({ fails }) => {
      const arr = stubArr();
      Object.assign(arr.state, { queue: both(FAILED), searchStatus: (ids: number[]) => (ids.includes(fails) ? 503 : 201) });
      await withFix({ actions: [MARK(), SEARCHED(), UNPROVED()] }, async (row) => {
        const outcome = await press(arr).catch((e: unknown) => e);
        if (fails === E6) expect(outcome).toMatchObject({ code: 'ARR_UPSTREAM_UNAVAILABLE' });
        else expect(outcome).toMatchObject({ outcome: 'removed_and_searched' });
        expect(searches(arr)).toEqual([[E6], [E5]]);
        const fix = await row();
        expect(fix.status).toBe('search_triggered');
        expect(fix.actionsTaken.at(-1)).toMatchObject({ step: 'search_again', ok: fails === E6 });
      });
    });
  });

  // OP1572 (L6): an import takes one file, a removal the whole download.
  describe('what an import and a removal of one download each touch', () => {
    async function withSeasonFix(seasonNumber: number, run: () => Promise<void>) {
      const { fixRequestId } = await createFixRequest({
        db: t.db, requesterId: memberId, requesterIsAdmin: true, mediaItemId: paperItemId, scope: 'season', seasonNumber, reason: 'wont_play_corrupt',
      });
      try {
        await run();
      } finally {
        await t.db.update(fixRequests).set({ status: 'closed_manually' }).where(eq(fixRequests.id, fixRequestId));
      }
    }
    const ask = (arr: ReturnType<typeof stubArr>) => ({ db: t.db, arr: arr.bundle, requesterId: memberId, requesterIsAdmin: true, ...target() });

    it('a pack over two seasons: its file is imported beside a season Fix on the other season, but the pack is not removed', async () => {
      const arr = stubArr();
      arr.state.queue = [blockedRecord(), blockedRecord({ id: 4402, episodeId: 9101, seasonNumber: 1 })];
      const otherFile = paperCandidate({ id: 2, path: '/downloads/tv/x/The.Paper.S01E01.mkv', relativePath: 'The.Paper.S01E01.mkv', name: 'The.Paper.S01E01', seasonNumber: 1, episodes: [{ id: 9101, seriesId: 864, seasonNumber: 1, episodeNumber: 1, title: 'P', hasFile: false }] });
      await withSeasonFix(1, async () => {
        arr.state.candidates = [paperCandidate({ rejections: DEFECT }), otherFile];
        expect(await planForceSearch(ask(arr))).toMatchObject({ state: 'staff', otherRepair: true });
        arr.state.candidates = [paperCandidate(), otherFile];
        const plan = await planForceSearch(ask(arr));
        expect(plan).toMatchObject({ state: 'import', check: { file: { targetIds: [E6] } } });
        expect(await runForceSearch({ ...ask(arr), confirm: { digest: plan.digest }, commandWait: WAIT })).toMatchObject({ outcome: 'imported' });
      });
      expect(arr.commands()).toEqual(['ManualImport']);
    });

    it('"import onto" is judged by the episodes it offers', async () => {
      const arr = stubArr();
      const named = paper.episodes.find((e) => e.id === E8)!;
      const name = `The.Paper.2025.S02E06.${named.title.replace(/[^A-Za-z0-9]+/g, '.')}.2160p.WEB-DL-FLUX`;
      arr.state.missing.add(E8);
      arr.state.queue = [blockedRecord({ title: name }), blockedRecord({ id: 4402, episodeId: 9101, seasonNumber: 1, title: name })];
      arr.state.candidates = [paperCandidate({ path: `/downloads/tv/${name}/${name}.mkv`, relativePath: `${name}.mkv`, folderName: name, name })];
      const offered = { state: 'import_onto', ontoChoices: [{ episodeId: E8, suggested: true }, { episodeId: E6, grabTarget: true }] };
      expect(await planForceSearch(ask(arr))).toMatchObject(offered);
      // The other season's episode in the download is not touched by it.
      await withSeasonFix(1, async () => {
        expect(await planForceSearch(ask(arr))).toMatchObject(offered);
      });
      // A Fix that covers an offered episode is.
      await withSeasonFix(2, async () => {
        expect(await planForceSearch({ ...ask(arr), requesterId: undefined })).toMatchObject({ state: 'staff', activeRequest: true, ontoChoices: [] });
      });
      const { fixRequestId } = await createFixRequest({
        db: t.db, requesterId: memberId, requesterIsAdmin: true, mediaItemId: paperItemId, scope: 'episode', targetArrChildId: E8, reason: 'wont_play_corrupt',
      });
      try {
        expect(await planForceSearch(ask(arr))).toMatchObject({ state: 'staff', otherRepair: true, ontoChoices: [] });
      } finally {
        await t.db.update(fixRequests).set({ status: 'closed_manually' }).where(eq(fixRequests.id, fixRequestId));
      }
    });
  });

  describe('a download that also holds an episode an open season Fix acts on', () => {
    const cases = [
      { what: 'a failed download with a record for each', queue: both(FAILED), candidates: [], state: 'remove_and_search' },
      { what: 'a failed download whose other record names no episode', queue: [blockedRecord(FAILED), blockedRecord({ id: 4402, episodeId: null, seasonNumber: null, ...FAILED })], candidates: [], state: 'remove_and_search' },
      { what: 'a defective download with a record for each', queue: both(), candidates: [paperCandidate({ rejections: [{ reason: 'Password protected', type: 'permanent' }] })], state: 'remove_and_search' },
      { what: 'a sample for both, with one record', queue: [blockedRecord()], candidates: oneFile([E5, E6], 'Sample'), state: 'remove_and_search' },
      { what: 'one good file for both', queue: both({ title: DOUBLE }), candidates: oneFile([E5, E6]), state: 'import' },
    ];

    it.each(cases)('$what goes to staff, and a press writes nothing', async ({ queue, candidates, state }) => {
      const arr = stubArr();
      Object.assign(arr.state, { queue, candidates });
      const { fixRequestId } = await createFixRequest({
        db: t.db, requesterId: memberId, requesterIsAdmin: true, mediaItemId: paperItemId, scope: 'season', seasonNumber: 2, reason: 'wont_play_corrupt', leftOutEpisodeIds: [E5, E6],
      });
      const leaveOut = (ids: number[]) =>
        t.db.update(fixRequests).set({
          status: 'search_triggered',
          actionsTaken: [{ step: 'left_out', at: new Date().toISOString(), ok: true, episodes: ids.map((episodeId) => ({ episodeId, label: 'E', state: 'on_its_way' })) }],
        }).where(eq(fixRequests.id, fixRequestId));
      try {
        const asked = { db: t.db, arr: arr.bundle, requesterId: memberId, requesterIsAdmin: true, ...target() };
        // Every episode in it left out: the Fix has no part in this download.
        if (!queue.some((r) => r.episodeId === null)) {
          await leaveOut([E5, E6]);
          expect(await planForceSearch(asked)).toMatchObject({ state });
        }
        const before = await planForceSearch(asked);
        await leaveOut([E6]);
        const plan = await planForceSearch(asked);
        expect(plan).toMatchObject({ state: 'staff', otherRepair: true, removeWhy: null, ontoChoices: [], download: { downloadId: 'SABnzbd_nzo_paper' } });
        if (before.state !== 'staff') {
          await expect(runForceSearch({ ...asked, confirm: { digest: before.digest } })).rejects.toBeInstanceOf(FixPlanChangedError);
        }
        await expect(runForceSearch({ ...asked, confirm: { digest: plan.digest } })).rejects.toThrow('This download also holds an episode that is being repaired, so staff need to look at it.');
        expect(arr.state.calls.filter((c) => c.method !== 'GET')).toEqual([]);
        // A Fix of another season holds none of it.
        if (!queue.some((r) => r.episodeId === null)) {
          await t.db.update(fixRequests).set({ targetSeason: 1 }).where(eq(fixRequests.id, fixRequestId));
          expect(await planForceSearch(asked)).toMatchObject({ state });
        }
      } finally {
        await t.db.update(fixRequests).set({ status: 'closed_manually' }).where(eq(fixRequests.id, fixRequestId));
      }
    });
  });

  it('an import over a file on disk names that file as gone afterwards (D-01 preview contract)', async () => {
    const arr = stubArr();
    arr.state.queue = [blockedRecord()];
    arr.state.candidates = [paperCandidate()];
    const missing = await planForceSearch({ db: t.db, arr: arr.bundle, ...target() });
    expect(missing.replaces).toEqual([]);
    arr.state.hasFile.add(85215);
    const upgrade = await planForceSearch({ db: t.db, arr: arr.bundle, ...target() });
    expect(upgrade).toMatchObject({
      state: 'import',
      replaces: [{ targetId: 85215, fileName: 'Season 2/The Paper (2025) - S02E06.mkv', qualityName: 'Bluray-1080p', sizeBytes: 800_000_000 }],
    });
    // A plan that now replaces a file is a different plan: the earlier confirm is refused.
    expect(upgrade.digest).not.toBe(missing.digest);
    await expect(
      runForceSearch({ db: t.db, arr: arr.bundle, requesterId: memberId, ...target(), confirm: { digest: missing.digest } }),
    ).rejects.toBeInstanceOf(FixPlanChangedError);
    expect(arr.commands()).toEqual([]);
  });

  it('an import that is still running answers `importing` and leaves the repair actioned', async () => {
    const arr = stubArr();
    arr.state.queue = [blockedRecord()];
    arr.state.candidates = [paperCandidate()];
    arr.state.commandStatus = 'started';
    const plan = await planForceSearch({ db: t.db, arr: arr.bundle, ...target() });
    const result = await runForceSearch({
      db: t.db, arr: arr.bundle, requesterId: memberId, ...target(), confirm: { digest: plan.digest }, commandWait: WAIT,
    });
    expect(result.outcome).toBe('importing');
    const [repair] = await t.db.select().from(repairRequests).where(eq(repairRequests.id, result.repairRequestId!));
    expect(repair!.status).toBe('actioned');
  });

  it('an import needs the plan the person saw: no digest is refused, a changed plan is refused', async () => {
    const arr = stubArr();
    arr.state.queue = [blockedRecord()];
    arr.state.candidates = [paperCandidate()];
    await expect(runForceSearch({ db: t.db, arr: arr.bundle, requesterId: memberId, ...target() })).rejects.toBeInstanceOf(
      FixRefusedError,
    );
    await expect(
      runForceSearch({ db: t.db, arr: arr.bundle, requesterId: memberId, ...target(), confirm: { digest: 'stale' } }),
    ).rejects.toBeInstanceOf(FixPlanChangedError);
    expect(arr.commands()).toEqual([]);
  });

  it('a download on its way sends nothing and costs nothing', async () => {
    const arr = stubArr();
    arr.state.queue = [blockedRecord({ status: 'downloading', trackedDownloadStatus: 'ok', trackedDownloadState: 'downloading', sizeleft: 1.4e9, statusMessages: [] })];
    const plan = await planForceSearch({ db: t.db, arr: arr.bundle, ...target() });
    expect(plan).toMatchObject({ state: 'on_its_way', download: { progress: 0.5 } });
    const result = await runForceSearch({ db: t.db, arr: arr.bundle, requesterId: memberId, ...target() });
    expect(result).toMatchObject({ outcome: 'on_its_way', eventId: null, repairRequestId: null });
    // OP1559: the answer carries the download, so "Search again" can show it.
    expect(result.download).toEqual(plan.download);
    expect(arr.commands()).toEqual([]);
  });

  it('a finished download about to be added is on its way, not stuck (OP1559 M3)', async () => {
    const arr = stubArr();
    arr.state.queue = [blockedRecord({ trackedDownloadStatus: 'ok', statusMessages: [] })];
    expect(await planForceSearch({ db: t.db, arr: arr.bundle, ...target() })).toMatchObject({ state: 'on_its_way', check: null });
    expect(await runForceSearch({ db: t.db, arr: arr.bundle, requesterId: memberId, ...target() })).toMatchObject({ outcome: 'on_its_way' });
    expect(arr.commands()).toEqual([]);
  });

  it.each(['paused', 'warning'])('a %s download has stopped: the press shows it and writes nothing (OP1559 M3)', async (status) => {
    const arr = stubArr();
    const stopped = blockedRecord({ status, trackedDownloadStatus: 'ok', trackedDownloadState: 'downloading', sizeleft: 1.4e9, statusMessages: [], errorMessage: 'The download is stalled with no connections' });
    // A failed download beside it is not removed either.
    arr.state.queue = [stopped, blockedRecord({ id: 4402, downloadId: 'dl-failed', status: 'failed', trackedDownloadStatus: 'error', trackedDownloadState: 'failed' })];
    const plan = await planForceSearch({ db: t.db, arr: arr.bundle, ...target() });
    expect(plan).toMatchObject({ state: 'stopped', download: { downloadId: 'SABnzbd_nzo_paper', status } });
    const result = await runForceSearch({ db: t.db, arr: arr.bundle, requesterId: memberId, ...target() });
    expect(result).toMatchObject({ outcome: 'stopped', eventId: null, repairRequestId: null, commandName: null });
    expect(result.download).toEqual(plan.download);
    expect(arr.state.calls.every((c) => c.method === 'GET')).toBe(true);
    // Another copy still moving wins: that one is on its way.
    arr.state.queue = [stopped, blockedRecord({ id: 4403, downloadId: 'dl-moving', status: 'downloading', trackedDownloadStatus: 'ok', trackedDownloadState: 'downloading', sizeleft: 1 })];
    expect(await planForceSearch({ db: t.db, arr: arr.bundle, ...target() })).toMatchObject({ state: 'on_its_way', download: { downloadId: 'dl-moving' } });
  });

  it('a failed download is removed with blocklist (skipRedownload) and searched once, audited first', async () => {
    const arr = stubArr();
    arr.state.queue = [blockedRecord({ status: 'failed', trackedDownloadStatus: 'error', trackedDownloadState: 'failed', statusMessages: [] })];
    const plan = await planForceSearch({ db: t.db, arr: arr.bundle, ...target() });
    expect(plan).toMatchObject({ state: 'remove_and_search', removeWhy: 'failed' });
    const result = await runForceSearch({
      db: t.db, arr: arr.bundle, requesterId: memberId, ...target(), confirm: { digest: plan.digest },
    });
    expect(result.outcome).toBe('removed_and_searched');
    const removal = arr.state.calls.find((c) => c.method === 'DELETE')!;
    expect(removal.path).toBe('/api/v3/queue/4401');
    expect(Object.fromEntries(removal.query)).toEqual({ removeFromClient: 'true', blocklist: 'true', skipRedownload: 'true' });
    expect(arr.commands()).toEqual(['EpisodeSearch']);
    const [event] = await t.db.select().from(ledgerEvents).where(eq(ledgerEvents.id, result.eventId!));
    expect(event!.payload).toMatchObject({ queueRemoval: { downloadId: 'SABnzbd_nzo_paper', why: 'failed' } });
  });

  it('what Sonarr says about the download is shown without the key of an indexer', async () => {
    const arr = stubArr();
    const bad = 'Failed to fetch http://indexer.test/dl?id=7&apikey=FAKEKEY0123456789';
    arr.state.queue = [blockedRecord({ errorMessage: bad, title: 'http://indexer.test/dl?id=7&apikey=FAKEKEY0123456789' })];
    arr.state.candidates = [paperCandidate({ rejections: [{ reason: bad, type: 'permanent' }] })];
    const plan = await planForceSearch({ db: t.db, arr: arr.bundle, ...target() });
    expect(plan.download!.messages).toContain('Failed to fetch http://indexer.test/dl?id=7&apikey=REDACTED');
    expect(plan.download!.title).toBe('http://indexer.test/dl?id=7&apikey=REDACTED');
    expect(plan.check!.detail).toBe('Failed to fetch http://indexer.test/dl?id=7&apikey=REDACTED');
    expect(JSON.stringify(plan)).not.toContain('FAKEKEY');
  });

  it('a packed download is for staff: refused, nothing sent', async () => {
    const arr = stubArr();
    arr.state.queue = [blockedRecord({ statusMessages: [{ title: RELEASE, messages: ['Found archive file, might need to be extracted'] }] })];
    const plan = await planForceSearch({ db: t.db, arr: arr.bundle, ...target() });
    expect(plan).toMatchObject({ state: 'staff', check: { verdict: 'archive' } });
    await expect(
      runForceSearch({ db: t.db, arr: arr.bundle, requesterId: memberId, ...target(), confirm: { digest: plan.digest } }),
    ).rejects.toBeInstanceOf(FixRefusedError);
    expect(arr.commands()).toEqual([]);
  });

  it('nothing queued searches as today; the remedy off and the bulk search never read the queue', async () => {
    const arr = stubArr();
    const plan = await planForceSearch({ db: t.db, arr: arr.bundle, ...target() });
    expect(plan).toMatchObject({ queueAware: true, state: 'search' });
    expect((await runForceSearch({ db: t.db, arr: arr.bundle, requesterId: memberId, ...target(), confirm: { digest: plan.digest } })).outcome).toBe('searched');

    await setRepairGuideRemedies({ db: t.db, remedies: { import_check: false }, actorId: null });
    const off = stubArr();
    off.state.queue = [blockedRecord()];
    expect(await planForceSearch({ db: t.db, arr: off.bundle, ...target() })).toMatchObject({ queueAware: false, state: 'search' });
    expect((await runForceSearch({ db: t.db, arr: off.bundle, requesterId: memberId, ...target() })).outcome).toBe('searched');
    expect(off.state.calls.some((c) => c.path === '/api/v3/queue' || c.path === '/api/v3/manualimport')).toBe(false);
    // The in-cluster tool previews as if the remedy were on; a press never does.
    off.state.candidates = [paperCandidate()];
    expect(await planForceSearch({ db: t.db, arr: off.bundle, ...target(), importCheckOn: true })).toMatchObject({ queueAware: true, state: 'import' });

    await setRepairGuideRemedies({ db: t.db, remedies: { import_check: true }, actorId: null });
    const bulk = stubArr();
    bulk.state.queue = [blockedRecord()];
    expect((await runForceSearch({ db: t.db, arr: bulk.bundle, requesterId: memberId, ...target(), searchOnly: true })).outcome).toBe('searched');
    expect(bulk.state.calls.some((c) => c.path === '/api/v3/manualimport')).toBe(false);
  });
});
