// A numbered Release Pick remains owned by its authenticated caller when Sonarr tracks the completed file elsewhere.
// Router -> common domain writer -> Postgres 16 + bounded fetch stub. One worker; no load or looped tests.
import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fixRequests, ledgerEvents, repairRequests } from '@hnet/db';
import {
  buildArrClientBundle,
  createFixRequest,
  createRepairRequest,
  recordFixAction,
  recordRepairTransition,
  setRepairGuideRemedies,
} from '@hnet/domain';
import {
  seedOverlappingOwnedRemapForTest,
  seedVerifiedOwnedCarryForTest,
} from '../../domain/__tests__/fixtures/owned-import-parents';
import {
  bootMigratedDb,
  caller,
  createUser,
  makeCtx,
  seedMediaItem,
  sessionUser,
  type TestDb,
} from './helpers';

const QUALITY = {
  quality: { id: 3, name: 'WEBDL-1080p', source: 'web', resolution: 1080 },
  revision: { version: 1, real: 0, isRepack: false },
};
const POKE =
  "Pokemon S03E12 Don't touch that 'dile 1080p JC WEB-DL x264 (AAC 2.0) [Hin+Tel+Tam+Eng]-T0Bi";
const MICKEY =
  'Mickey.Mouse..MixedUp.Adventures.S01E01E02.Mickeys.Wild.Tire..Sittin.Kitty.MULTI.1080p.DSNP.WEB-DL.AAC2.0.x264-AndreMor';
const seriesFixture = JSON.parse(
  readFileSync(new URL('../../arr/__fixtures__/sonarr.series-byid.json', import.meta.url), 'utf8'),
);

let nextFixtureSeriesId = 6000;
function ownedArr(mickey = false) {
  const seriesId = ++nextFixtureSeriesId;
  const title = mickey ? MICKEY : POKE;
  const targetIds = mickey ? [37181, 37182] : [49199];
  const rawIds = mickey ? [37181, 37182, 37183, 37184] : [49210];
  const downloadId = `consumer-${seriesId}`;
  const episode = (id: number, episodeNumber: number, name: string, episodeFileId = 0) => ({
    id,
    seriesId,
    seasonNumber: mickey ? 1 : 3,
    episodeNumber,
    title: name,
    hasFile: episodeFileId > 0,
    episodeFileId,
    monitored: true,
  });
  const episodes = mickey
    ? [
        episode(37181, 1, "Mickey's Wild Tire!"),
        episode(37182, 2, "Sittin' Kitty"),
        episode(37183, 3, 'Mickey Goes Fishing', 24800),
        episode(37184, 4, 'Goofy Gas', 24800),
      ]
    : [episode(49199, 1, "Don't Touch That 'Dile"), episode(49210, 12, 'The Whistle Stop', 33229)];
  const state = {
    // The deleted original is absent from the live file list, but its identity remains in the carry's deletion plan.
    originalFile: {
      id: mickey ? 24799 : 33228,
      name: 'removed-wrong-story-source.mkv',
      size: 1_108_994_733,
    },
    episodes,
    files: [
      {
        id: mickey ? 24800 : 33229,
        seriesId,
        relativePath: 'protected-old-content.mkv',
        size: 1_108_994_733,
      },
    ],
    history: targetIds.map((episodeId, i) => ({
      id: 66760 + i,
      eventType: 'grabbed',
      episodeId,
      downloadId,
      sourceTitle: title,
      date: new Date(Date.now() + 1000).toISOString(),
      data: {} as Record<string, string>,
    })),
    candidate: {
      id: 42,
      path: `/downloads/${title}/${title}.mkv`,
      downloadId,
      size: 1_563_438_952,
      folderName: title,
      series: { id: seriesId, year: mickey ? 2017 : 1997 },
      seasonNumber: mickey ? 1 : 3,
      episodes: episodes.filter((e) => rawIds.includes(e.id)),
      quality: QUALITY,
      languages: [{ id: 1, name: 'English' }],
      releaseGroup: mickey ? 'AndreMor' : 'T0Bi',
      indexerFlags: 0,
      releaseType: mickey ? 'multiEpisode' : 'singleEpisode',
      rejections: [
        {
          type: 'permanent',
          reason: mickey
            ? 'Not a Custom Format upgrade for existing episode file(s).'
            : "Episode 3x12 was not found in the grabbed release: Pokemon S03E12 Don't touch that 'dile",
        },
      ],
    },
    evaluationRejections: [] as Array<{ type: string; reason: string }>,
    complete: true,
    queueStatus: 'completed',
    queueTrackedState: 'importPending',
    queueTrackedStatus: 'warning',
    /** The episodes Sonarr's queue puts the download on. */
    queueEpisodeIds: rawIds,
    queueForgotten: false,
    /** Other downloads in the queue, beside the owned one. */
    otherQueue: [] as Array<Record<string, unknown>>,
    writes: [] as Array<{ path: string; body: unknown; query: Record<string, string> }>,
  };
  const json = (v: unknown, status = 200) =>
    new Response(JSON.stringify(v), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  const fetchImpl = (async (input: unknown, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    if (method === 'GET') {
      if (url.pathname.endsWith('/history/series')) return json(state.history);
      if (url.pathname.endsWith('/episodefile'))
        return json(state.files.map((f) => ({ ...f, quality: QUALITY, mediaInfo: {} })));
      if (url.pathname.endsWith('/episode')) return json(state.episodes);
      if (url.pathname.endsWith(`/series/${seriesId}`))
        return json({ ...seriesFixture, id: seriesId, year: mickey ? 2017 : 1997 });
      if (url.pathname.endsWith('/manualimport')) return json([state.candidate]);
      if (url.pathname.endsWith('/queue'))
        return json({
          page: 1,
          pageSize: 200,
          totalRecords: (state.queueForgotten ? 0 : state.queueEpisodeIds.length) + state.otherQueue.length,
          records: (state.queueForgotten ? [] : state.queueEpisodeIds).map<Record<string, unknown>>((episodeId, i) => ({
            id: 1000 + i,
            seriesId,
            episodeId,
            downloadId,
            title,
            status: state.queueStatus,
            trackedDownloadState: state.queueTrackedState,
            trackedDownloadStatus: state.queueTrackedStatus,
            statusMessages: [],
          })).concat(state.otherQueue),
        });
      if (url.pathname.endsWith('/command/77'))
        return json({
          id: 77,
          name: 'ManualImport',
          status: state.complete ? 'completed' : 'started',
        });
    }
    if (method === 'DELETE' && url.pathname.startsWith('/api/v3/queue/')) {
      state.writes.push({ path: url.pathname, body, query: Object.fromEntries(url.searchParams) });
      state.queueForgotten = true;
      return new Response(null, { status: 204 });
    }
    if (method === 'POST') {
      state.writes.push({ path: url.pathname, body, query: Object.fromEntries(url.searchParams) });
      if (url.pathname.endsWith('/manualimport')) {
        const file = body[0] as { episodeIds: number[] };
        return json([
          {
            ...state.candidate,
            ...file,
            episodes: state.episodes.filter((e) => file.episodeIds.includes(e.id)),
            rejections: state.evaluationRejections,
          },
        ]);
      }
      if (url.pathname.endsWith('/command')) {
        if (state.complete) {
          for (const file of body.files as Array<{ episodeIds: number[] }>)
            for (const id of file.episodeIds) {
              const e = state.episodes.find((x) => x.id === id)!;
              e.hasFile = true;
              e.episodeFileId = 90001;
              state.history.push({
                id: 90001 + id,
                eventType: 'downloadFolderImported',
                episodeId: id,
                downloadId,
                sourceTitle: title,
                date: new Date().toISOString(),
                data: { fileId: '90001' },
              });
            }
          state.files.push({
            id: 90001,
            seriesId,
            relativePath: 'correct-new-content.mkv',
            size: 1_563_438_952,
          });
        }
        return json({ id: 77, name: 'ManualImport' });
      }
    }
    return json({ message: 'Unexpected endpoint' }, 404);
  }) as typeof fetch;
  const opts = { apiKey: 'test', fetchImpl, retryDelayMs: 0 };
  const arr = buildArrClientBundle({
    sonarr: { ...opts, baseUrl: 'http://sonarr.test:8989' },
    radarr: { ...opts, baseUrl: 'http://radarr.test:7878' },
    lidarr: { ...opts, baseUrl: 'http://lidarr.test:8686' },
    bazarr: { ...opts, baseUrl: 'http://bazarr.test:6767' },
  });
  return { state, arr, seriesId, title, targetIds };
}

describe('authenticated parent-owned Force Search continuation', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await bootMigratedDb();
  }, 120_000);
  afterAll(async () => {
    await t?.stop();
  });
  beforeEach(async () => {
    await setRepairGuideRemedies({ db: t.db, remedies: { import_check: true }, actorId: null });
  });
  const repairRows = (mediaItemId: string) =>
    t.db.select().from(repairRequests).where(eq(repairRequests.mediaItemId, mediaItemId));
  async function setup(
    mickey = false,
    staffFix = false,
    ordinaryParent?: 'wrong_language' | 'wont_play_corrupt' | 'import_download',
  ) {
    const s = ownedArr(mickey);
    const user = await createUser(t.db, { admin: staffFix });
    const item = await seedMediaItem(t.db, 'sonarr', {
      arrItemId: s.seriesId,
      title: 'Owned import fixture',
    });
    let parentId: string;
    if (staffFix || ordinaryParent === 'wrong_language' || ordinaryParent === 'wont_play_corrupt') {
      const parent = await createFixRequest({
        db: t.db,
        mediaItemId: item.id,
        requesterId: staffFix ? null : user.id,
        reason:
          ordinaryParent === 'wrong_language' || ordinaryParent === 'wont_play_corrupt'
            ? ordinaryParent
            : 'wrong_content',
        scope: 'episode',
        targetArrChildId: s.targetIds[0],
      });
      parentId = parent.fixRequestId;
      await recordFixAction({
        db: t.db,
        fixRequestId: parentId,
        transition: 'actioned',
        pathTaken: 'delete_search',
        actions: [
          ...(staffFix ? [{ step: 'wrong_content_replace', at: new Date().toISOString() }] : []),
          { step: 'release_grab', at: new Date().toISOString(), ok: true, release: s.title },
        ],
      });
      await recordFixAction({ db: t.db, fixRequestId: parentId, transition: 'search_triggered' });
      if (staffFix)
        await seedVerifiedOwnedCarryForTest({
          testDb: t.db,
          mediaItemId: item.id,
          seriesId: s.seriesId,
          fixRequestId: parentId,
          title: s.title,
          episodeIds: s.targetIds,
          originalFile: s.state.originalFile,
        });
    } else {
      const parent = await createRepairRequest({
        db: t.db,
        mediaItemId: item.id,
        requesterId: user.id,
        kind: ordinaryParent === 'import_download' ? 'import_download' : 'release_pick',
        scope: 'episode',
        seasonNumber: mickey ? 1 : 3,
        targetChildIds: s.targetIds,
        preview:
          ordinaryParent === 'import_download'
            ? { download: { title: s.title, downloadId: s.state.candidate.downloadId } }
            : { title: s.title },
      });
      parentId = parent.repairRequestId;
      await recordRepairTransition({
        db: t.db,
        repairRequestId: parentId,
        transition: 'actioned',
        actions: [
          {
            step: ordinaryParent === 'import_download' ? 'manual_import' : 'grab',
            at: new Date().toISOString(),
            ok: true,
            title: s.title,
          },
        ],
      });
    }
    for (const grab of s.state.history) grab.date = new Date().toISOString();
    return {
      ...s,
      user,
      item,
      parentId,
      api: caller(makeCtx(t.db, sessionUser(user), s.arr)),
      target: { mediaItemId: item.id, scope: 'episode' as const, targetChildId: s.targetIds[0]! },
    };
  }

  it('finds a wrong-number queue through authenticated ownership and continues the same Release Pick', async () => {
    const s = await setup();
    const plan = await s.api.fix.searchPlan(s.target);
    expect(plan).toMatchObject({
      state: 'import',
      needsTargetCheck: false,
      intendedImportTargetIds: [49199],
      check: { verdict: 'importable', title: { verdict: 'agrees' } },
      replaces: [],
    });
    expect(JSON.stringify(plan)).not.toContain('/downloads/');
    expect(JSON.stringify(plan)).not.toContain(s.parentId);
    expect(s.state.writes).toEqual([]);
    const result = await s.api.fix.forceSearch({ ...s.target, planDigest: plan.digest });
    expect(result).toMatchObject({
      outcome: 'imported',
      repairRequestId: s.parentId,
      fixRequestId: null,
      eventId: null,
    });
    expect(s.state.writes.map((w) => w.path)).toEqual([
      '/api/v3/manualimport',
      '/api/v3/command',
      '/api/v3/queue/1000',
    ]);
    expect(s.state.writes[1]!.body).toMatchObject({
      name: 'ManualImport',
      files: [{ episodeIds: [49199] }],
    });
    expect(s.state.writes[2]!.query).toEqual({
      removeFromClient: 'false',
      blocklist: 'false',
      skipRedownload: 'true',
    });
    expect(s.state.episodes.find((e) => e.id === 49210)!.episodeFileId).toBe(33229);
    const rows = await t.db
      .select()
      .from(repairRequests)
      .where(eq(repairRequests.mediaItemId, s.item.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: s.parentId, kind: 'release_pick', status: 'actioned' });
    const intent = rows[0]!.actionsTaken.find((a) => a.step === 'owned_import_intent')!;
    expect(intent.evidence).toContain(`Authenticated user ${s.user.id} confirmed`);
    expect(String(intent.evidence)).not.toMatch(/physical|audio.*verified/i);
    const events = await t.db
      .select()
      .from(ledgerEvents)
      .where(eq(ledgerEvents.mediaItemId, s.item.id));
    expect(events.some((e) => e.eventType === 'search_requested')).toBe(false);
  });

  it('keeps raw quality refusal truthful, shows separate whole intended coverage and preserves fresh hard reasons', async () => {
    const s = await setup(true);
    const plan = await s.api.fix.searchPlan(s.target);
    expect(plan).toMatchObject({
      state: 'import',
      needsTargetCheck: true,
      intendedImportTargetIds: [37181, 37182],
      check: {
        verdict: 'not_importable',
        reason: 'have_better',
        detail: s.state.candidate.rejections[0]!.reason,
      },
    });
    s.state.evaluationRejections = [
      { type: 'permanent', reason: 'Not a Custom Format upgrade for existing episode file(s).' },
    ];
    await expect(
      s.api.fix.forceSearch({ ...s.target, planDigest: plan.digest }),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(s.state.writes.map((w) => w.path)).toEqual(['/api/v3/manualimport']);
    expect(s.state.episodes.map((e) => e.episodeFileId)).toEqual([0, 0, 24800, 24800]);
    expect(await repairRows(s.item.id)).toHaveLength(1);
  });

  it('refuses stale source identity and an attempt to slice or redirect an owned whole file', async () => {
    const s = await setup(true);
    const plan = await s.api.fix.searchPlan(s.target);
    await expect(
      s.api.fix.forceSearch({ ...s.target, planDigest: plan.digest, ontoEpisodeId: 37181 }),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    s.state.candidate.size += 1;
    await expect(
      s.api.fix.forceSearch({ ...s.target, planDigest: plan.digest }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(s.state.writes).toEqual([]);
    expect(await repairRows(s.item.id)).toHaveLength(1);
  });

  it('cannot use injected owner/admin/parent fields to continue another user request', async () => {
    const s = await setup();
    const other = await createUser(t.db);
    const api = caller(makeCtx(t.db, sessionUser(other), s.arr));
    const injected = {
      ...s.target,
      requesterId: s.user.id,
      requesterIsAdmin: true,
      parentId: s.parentId,
    };
    const plan = await api.fix.searchPlan(injected);
    expect(plan).toMatchObject({ state: 'staff', activeRequest: true });
    expect(JSON.stringify(plan)).not.toContain(s.parentId);
    expect(JSON.stringify(plan)).not.toContain(s.user.id);
    await expect(
      api.fix.forceSearch({ ...injected, planDigest: plan.digest }),
    ).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    expect(s.state.writes).toEqual([]);
    expect(await repairRows(s.item.id)).toHaveLength(1);
  });

  it('keeps another overlapping parent blocked instead of opening a parallel import', async () => {
    const s = await setup();
    await seedOverlappingOwnedRemapForTest({
      testDb: t.db,
      mediaItemId: s.item.id,
      requesterId: s.user.id,
      seasonNumber: 3,
      episodeIds: [49199],
    });
    const plan = await s.api.fix.searchPlan(s.target);
    expect(plan).toMatchObject({ state: 'staff', activeRequest: true });
    await expect(
      s.api.fix.forceSearch({ ...s.target, planDigest: plan.digest }),
    ).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    expect(s.state.writes).toEqual([]);
    expect(await repairRows(s.item.id)).toHaveLength(2);
  });

  it('observes a recorded import intent without sending another command or pretending the parent completed', async () => {
    const s = await setup();
    s.state.complete = false;
    const first = await s.api.fix.searchPlan(s.target);
    expect(await s.api.fix.forceSearch({ ...s.target, planDigest: first.digest })).toMatchObject({
      outcome: 'importing',
      repairRequestId: s.parentId,
    });
    const next = await s.api.fix.searchPlan(s.target);
    expect(next).toMatchObject({ state: 'on_its_way', intendedImportTargetIds: [49199] });
    expect(await s.api.fix.forceSearch({ ...s.target, planDigest: next.digest })).toMatchObject({
      outcome: 'on_its_way',
      repairRequestId: s.parentId,
    });
    expect(s.state.writes).toHaveLength(2);
    expect((await repairRows(s.item.id))[0]!.status).toBe('actioned');
  });

  it('shows an owned wrong-number download still in progress as on its way, with no search or parallel repair', async () => {
    const s = await setup();
    s.state.queueStatus = 'downloading';
    s.state.queueTrackedState = 'downloading';
    const plan = await s.api.fix.searchPlan(s.target);
    expect(plan).toMatchObject({ state: 'on_its_way', intendedImportTargetIds: [49199] });
    expect(await s.api.fix.forceSearch({ ...s.target, planDigest: plan.digest })).toMatchObject({
      outcome: 'on_its_way',
      repairRequestId: s.parentId,
      fixRequestId: null,
      commandName: null,
    });
    expect(s.state.writes).toEqual([]);
    expect(await repairRows(s.item.id)).toHaveLength(1);
    const events = await t.db
      .select()
      .from(ledgerEvents)
      .where(eq(ledgerEvents.mediaItemId, s.item.id));
    expect(events.some((e) => e.eventType === 'search_requested')).toBe(false);
  });

  it('returns an existing staff Fix ID separately for an authenticated admin, never as a Repair Request ID', async () => {
    const s = await setup(false, true);
    const plan = await s.api.fix.searchPlan(s.target);
    expect(await s.api.fix.forceSearch({ ...s.target, planDigest: plan.digest })).toMatchObject({
      outcome: 'imported',
      repairRequestId: null,
      fixRequestId: s.parentId,
    });
    expect(await repairRows(s.item.id)).toEqual([]);
    expect(
      (await t.db.select().from(fixRequests).where(eq(fixRequests.mediaItemId, s.item.id)))[0]!
        .status,
    ).toBe('search_triggered');
  });

  it.each(['wrong_language', 'wont_play_corrupt'] as const)(
    'observes an ordinary %s Fix download without granting another operation',
    async (reason) => {
      const s = await setup(false, false, reason);
      s.state.queueStatus = 'downloading';
      s.state.queueTrackedState = 'downloading';
      const plan = await s.api.fix.searchPlan(s.target);
      expect(plan).toMatchObject({
        state: 'on_its_way',
        activeRequest: true,
        download: { status: 'downloading' },
      });
      expect(JSON.stringify(plan)).not.toContain(s.parentId);
      expect(await s.api.fix.forceSearch({ ...s.target, planDigest: plan.digest })).toMatchObject({
        outcome: 'on_its_way',
        repairRequestId: null,
        fixRequestId: null,
        commandName: null,
      });
      expect(s.state.writes).toEqual([]);
      expect(await repairRows(s.item.id)).toEqual([]);
      expect(
        (await t.db.select().from(fixRequests).where(eq(fixRequests.mediaItemId, s.item.id)))[0]!
          .status,
      ).toBe('search_triggered');
    },
  );

  it('reopens an ordinary actioned Import Check while its completed download is still importing', async () => {
    const s = await setup(false, false, 'import_download');
    s.state.queueTrackedState = 'importing';
    const plan = await s.api.fix.searchPlan(s.target);
    expect(plan).toMatchObject({
      state: 'on_its_way',
      activeRequest: true,
      download: { trackedState: 'importing' },
    });
    expect(await s.api.fix.forceSearch({ ...s.target, planDigest: plan.digest })).toMatchObject({
      outcome: 'on_its_way',
      repairRequestId: null,
    });
    expect(s.state.writes).toEqual([]);
    expect(await repairRows(s.item.id)).toHaveLength(1);
    expect((await repairRows(s.item.id))[0]!.status).toBe('actioned');
  });

  it('shows another owner queued download as running without revealing their identity or granting their continuation', async () => {
    const s = await setup();
    s.state.queueStatus = 'queued';
    s.state.queueTrackedState = 'downloading';
    const other = await createUser(t.db);
    const api = caller(makeCtx(t.db, sessionUser(other), s.arr));
    const plan = await api.fix.searchPlan(s.target);
    expect(plan).toMatchObject({ state: 'on_its_way', activeRequest: true });
    expect(JSON.stringify(plan)).not.toContain(s.parentId);
    expect(JSON.stringify(plan)).not.toContain(s.user.id);
    expect(await api.fix.forceSearch({ ...s.target, planDigest: plan.digest })).toMatchObject({
      outcome: 'on_its_way',
      repairRequestId: null,
      fixRequestId: null,
    });
    expect(s.state.writes).toEqual([]);
    expect(await repairRows(s.item.id)).toHaveLength(1);
  });

  it('shows a queued Release Pick before grab history arrives without an unguarded search', async () => {
    const s = await setup();
    s.state.history = [];
    s.state.queueStatus = 'queued';
    s.state.queueTrackedState = 'downloading';
    const plan = await s.api.fix.searchPlan(s.target);
    expect(plan).toMatchObject({ state: 'on_its_way', activeRequest: true });
    expect(await s.api.fix.forceSearch({ ...s.target, planDigest: plan.digest })).toMatchObject({
      outcome: 'on_its_way',
      repairRequestId: null,
    });
    expect(s.state.writes).toEqual([]);
    expect(await repairRows(s.item.id)).toHaveLength(1);
  });

  it('shows staff guidance while an open Release Pick has neither a queue record nor grab history', async () => {
    const s = await setup();
    s.state.history = [];
    s.state.queueForgotten = true;
    const plan = await s.api.fix.searchPlan(s.target);
    expect(plan).toMatchObject({ state: 'staff', activeRequest: true, download: null });
    await expect(
      s.api.fix.forceSearch({ ...s.target, planDigest: plan.digest }),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(s.state.writes).toEqual([]);
    const events = await t.db
      .select()
      .from(ledgerEvents)
      .where(eq(ledgerEvents.mediaItemId, s.item.id));
    expect(events.some((e) => e.eventType === 'search_requested')).toBe(false);
  });

  it.each(['paused', 'warning'])('says an owned download that is %s has stopped, with no write (OP1559 N1)', async (status) => {
    const s = await setup();
    s.state.queueStatus = status;
    s.state.queueTrackedState = 'downloading';
    const plan = await s.api.fix.searchPlan(s.target);
    expect(plan).toMatchObject({ state: 'stopped', download: { status } });
    expect(await s.api.fix.forceSearch({ ...s.target, planDigest: plan.digest })).toMatchObject({
      outcome: 'stopped',
      repairRequestId: s.parentId,
    });
    expect(s.state.writes).toEqual([]);
  });

  it('leaves a finished owned download to Sonarr when nothing is wrong and it is on its own episode (OP1559 N1)', async () => {
    const s = await setup();
    s.state.queueTrackedStatus = 'ok';
    s.state.queueEpisodeIds = [49199];
    const plan = await s.api.fix.searchPlan(s.target);
    expect(plan).toMatchObject({ state: 'on_its_way', intendedImportTargetIds: [49199] });
    expect(await s.api.fix.forceSearch({ ...s.target, planDigest: plan.digest })).toMatchObject({ outcome: 'on_its_way' });
    expect(s.state.writes).toEqual([]);
    // Sonarr has it on another episode: it would be added there, so the owned import is still offered.
    s.state.queueEpisodeIds = [49210];
    expect(await s.api.fix.searchPlan(s.target)).toMatchObject({ state: 'import' });
  });

  it('an owned download that failed goes to staff with its name, not to an error (OP1559 N1)', async () => {
    const s = await setup();
    s.state.queueStatus = 'failed';
    s.state.queueTrackedState = 'failedPending';
    expect(await s.api.fix.searchPlan(s.target)).toMatchObject({ state: 'staff', activeRequest: true, download: { title: s.title } });
    await expect(s.api.fix.forceSearch(s.target)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(s.state.writes).toEqual([]);
  });

  it('an owned download that left the queue is read as gone, not as an error (OP1559 N1)', async () => {
    const s = await setup();
    s.state.queueForgotten = true;
    expect(await s.api.fix.searchPlan(s.target)).toMatchObject({ state: 'staff', activeRequest: true, download: null });
    const e = s.state.episodes.find((x) => x.id === 49199)!;
    e.hasFile = true;
    e.episodeFileId = 90001;
    expect(await s.api.fix.searchPlan(s.target)).toMatchObject({ state: 'has_file' });
    await expect(s.api.fix.forceSearch(s.target)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(s.state.writes).toEqual([]);
  });

  describe.each([
    { owner: 'a Release Pick', staffFix: false },
    { owner: 'a staff replacement', staffFix: true },
  ])('$owner whose own download failed while another copy is there (OP1559 P1)', ({ staffFix }) => {
    const other = (s: Awaited<ReturnType<typeof setup>>, o: Record<string, unknown> = {}) => ({
      id: 2000,
      seriesId: s.seriesId,
      episodeId: s.targetIds[0],
      downloadId: 'another-copy',
      title: 'Another.Copy.1080p.WEB-DL',
      status: 'downloading',
      trackedDownloadState: 'downloading',
      trackedDownloadStatus: 'ok',
      statusMessages: [],
      ...o,
    });
    const fail = (s: Awaited<ReturnType<typeof setup>>, record: 'gone' | 'still queued') => {
      if (record === 'gone') s.state.queueForgotten = true;
      else Object.assign(s.state, { queueStatus: 'failed', queueTrackedState: 'failedPending' });
    };

    it.each([
      { record: 'gone', copy: {}, state: 'on_its_way' },
      { record: 'still queued', copy: {}, state: 'on_its_way' },
      { record: 'gone', copy: { status: 'paused' }, state: 'stopped' },
      { record: 'still queued', copy: { status: 'paused' }, state: 'stopped' },
    ] as const)('its record $record, the other copy $copy: $state, and a press writes nothing', async ({ record, copy, state }) => {
      const s = await setup(false, staffFix);
      fail(s, record);
      s.state.otherQueue = [other(s, copy)];
      const plan = await s.api.fix.searchPlan(s.target);
      expect(plan).toMatchObject({ state, activeRequest: true, download: { downloadId: 'another-copy' } });
      expect(await s.api.fix.forceSearch({ ...s.target, planDigest: plan.digest })).toMatchObject({
        outcome: state,
        download: { downloadId: 'another-copy' },
      });
      expect(s.state.writes).toEqual([]);
    });

    it.each(['gone', 'still queued'] as const)(
      'its record %s, the other copy finished but stuck: staff, never an import or a search',
      async (record) => {
        const s = await setup(false, staffFix);
        fail(s, record);
        s.state.otherQueue = [
          other(s, { status: 'completed', trackedDownloadState: 'importBlocked', trackedDownloadStatus: 'warning' }),
        ];
        const plan = await s.api.fix.searchPlan(s.target);
        expect(plan).toMatchObject({ state: 'staff', activeRequest: true, download: { downloadId: 'another-copy' } });
        await expect(s.api.fix.forceSearch({ ...s.target, planDigest: plan.digest })).rejects.toMatchObject({
          code: 'PRECONDITION_FAILED',
        });
        expect(s.state.writes).toEqual([]);
      },
    );

    it('right after a normal import, says the episode has its file now (OP1559 P3)', async () => {
      const s = await setup(false, staffFix);
      s.state.queueEpisodeIds = [49199];
      s.state.queueTrackedStatus = 'ok';
      s.state.queueTrackedState = 'imported';
      Object.assign(s.state.episodes.find((e) => e.id === 49199)!, { hasFile: true, episodeFileId: 90001 });
      s.state.files.push({ id: 90001, seriesId: s.seriesId, relativePath: 'new.mkv', size: 1 });
      for (const forgotten of [false, true]) {
        s.state.queueForgotten = forgotten;
        const plan = await s.api.fix.searchPlan(s.target);
        expect(plan).toMatchObject({ state: 'has_file', check: null });
        await expect(s.api.fix.forceSearch({ ...s.target, planDigest: plan.digest })).rejects.toMatchObject({
          message: 'This episode has its file now, so nothing was searched or changed.',
        });
      }
      expect(s.state.writes).toEqual([]);
    });
  });
});
