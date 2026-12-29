// OP1559 / DESIGN-005 D-15, D-19 and DESIGN-055 D-02, D-09, D-15 — an episode Fix that must not harm a repair already
// under way, end to end: router → domain → embedded Postgres 16 → fetch-stubbed Sonarr (ADR-010, offline).
//   • it reads the queue before it writes: a copy on its way, or a queue that cannot be read, writes nothing;
//   • it marks failed only the download that put the current file there, never merely the newest one, and never twice;
//   • a subtitle request and a file repair of one episode do not hold each other up;
//   • a refusal names no internal id, and only a Fix that was recorded says so.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import * as schema from '@hnet/db/schema';
import {
  allRemediesOff,
  completeFixRequests,
  createFixRequest,
  createRepairRequest,
  ingestLedgerEvents,
  recordFixAction,
  resetReleaseSearchState,
  setRepairGuideRemedies,
} from '@hnet/domain';
import { bootMigratedDb, caller, createUser, makeCtx, seedMediaItem, sessionUser, wireShape, type TestDb } from './helpers';
import { episodeJson, grabHistoryJson, historyPage, importHistoryJson, stubArrBundle, type ArrStubRoute } from './arr-stubs';

let tdb: TestDb;
beforeAll(async () => {
  tdb = await bootMigratedDb();
}, 120_000);
afterAll(async () => {
  await tdb.stop();
});

const GUARDS_ON = { ...allRemediesOff(), replacement_preview: true, season_guard: true } as const;
beforeEach(async () => {
  await setRepairGuideRemedies({ db: tdb.db, remedies: allRemediesOff(), actorId: null });
  resetReleaseSearchState();
});

let nextSeries = 88_000;
const SERIES = JSON.parse(readFileSync(new URL('../../arr/__fixtures__/sonarr.series-byid.json', import.meta.url), 'utf8')) as Record<string, unknown>;
const OLD = 501; // the grab the file came from
const NEWEST = 502; // a later grab of the same episode
const NEWEST_DOWNLOAD = `dl-${NEWEST}`;

const queueRecord = (series: number, episode: number, overrides: Record<string, unknown> = {}) => ({
  id: 1,
  seriesId: series,
  episodeId: episode,
  seasonNumber: 1,
  downloadId: NEWEST_DOWNLOAD,
  title: 'Show.S01E01.1080p.WEB-DL-NEW',
  status: 'downloading',
  trackedDownloadState: 'downloading',
  trackedDownloadStatus: 'ok',
  size: 100,
  sizeleft: 40,
  ...overrides,
});

/** One episode on disk from OLD, with a later grab NEWEST. Every history route tells the same story. */
async function episode(input: {
  queue?: (series: number, ep: number) => unknown[];
  queueStatus?: number;
  history?: (series: number, ep: number, fileId: number) => Array<Record<string, unknown>>;
  episode?: Record<string, unknown>;
  routes?: ArrStubRoute[];
} = {}) {
  const series = (nextSeries += 100);
  const ep = series + 1;
  const fileId = ep * 10;
  const history =
    input.history?.(series, ep, fileId) ??
    [
      grabHistoryJson(OLD, '2026-07-01T10:00:00Z', { episodeId: ep, seriesId: series }),
      importHistoryJson(OLD + 100, '2026-07-01T11:00:00Z', { episodeId: ep, fileId, downloadId: `dl-${OLD}` }),
      grabHistoryJson(NEWEST, '2026-08-01T10:00:00Z', { episodeId: ep, seriesId: series }),
    ];
  const member = await createUser(tdb.db);
  const item = await seedMediaItem(tdb.db, 'sonarr', { title: `Show ${series}`, arrItemId: series });
  const stub = stubArrBundle([
    ...(input.routes ?? []),
    { path: '/api/v3/episode', body: [episodeJson(ep, 1, 1, { seriesId: series, ...input.episode })] },
    { path: '/api/v3/queue', status: input.queueStatus ?? 200, body: historyPage(input.queue?.(series, ep) ?? []) },
    { path: '/api/v3/history/series', body: history },
    {
      path: '/api/v3/history',
      body: historyPage(history.filter((h) => h.eventType === 'grabbed').sort((a, b) => String(b.date).localeCompare(String(a.date)))),
    },
    { path: '/api/v3/episodefile', body: [{ id: fileId, seriesId: series, seasonNumber: 1, relativePath: 'Show - S01E01.mkv', size: 1 }] },
    { method: 'POST', path: /^\/api\/v3\/history\/failed\/\d+$/, body: {} },
    { method: 'DELETE', path: /^\/api\/v3\/episodefile\/\d+$/, body: {} },
    { method: 'POST', path: '/api/v3/command', status: 201, body: { id: 9001, name: 'EpisodeSearch' } },
  ]);
  const api = caller(makeCtx(tdb.db, sessionUser(member), stub.bundle));
  const target = { mediaItemId: item.id, scope: 'episode' as const, targetChildId: ep };
  return {
    api,
    stub,
    item,
    member,
    target,
    ep,
    writes: () => stub.calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.url.pathname.replace('/api/v3', '')}`),
    fixes: () => tdb.db.select().from(schema.fixRequests).where(eq(schema.fixRequests.mediaItemId, item.id)),
  };
}

const ON_ITS_WAY = 'A new copy of this episode is already on its way, so nothing was changed. If it is still wrong once the new copy is in, use Fix again.';

describe.each([
  { guards: 'on', remedies: GUARDS_ON },
  { guards: 'off', remedies: allRemediesOff() },
])('an episode Fix with the guards $guards', ({ guards, remedies }) => {
  beforeEach(async () => {
    await setRepairGuideRemedies({ db: tdb.db, remedies, actorId: null });
  });

  it.each(['wont_play_corrupt', 'wrong_version_quality', 'wrong_content'] as const)(
    'writes nothing for %s while a copy is on its way, and says so',
    async (reason) => {
      const t = await episode({ queue: (s, e) => [queueRecord(s, e)] });
      const err = await t.api.fix.create({ ...t.target, reason }).catch((e: unknown) => e);
      expect(wireShape(err, 'fix.create')).toMatchObject({ message: ON_ITS_WAY, data: { appCode: 'FIX_REFUSED' } });
      if (guards === 'on') {
        const preview = await t.api.fix.preview({ ...t.target, reason }).catch((e: unknown) => e);
        expect(wireShape(preview, 'fix.preview')).toMatchObject({ message: ON_ITS_WAY, data: { appCode: 'FIX_REFUSED' } });
      }
      expect(t.writes()).toEqual([]);
      expect(await t.fixes()).toEqual([]);
    },
  );

  it('sees a copy that turns up while the Fix is being planned, and writes nothing (OP1559 M2)', async () => {
    let reads = 0;
    const t = await episode({
      routes: [
        {
          path: '/api/v3/queue',
          // Empty when the Fix starts; the copy is there by the time it would write.
          body: () => historyPage((reads += 1) === 1 ? [] : [queueRecord(nextSeries, nextSeries + 1)]),
        },
      ],
    });
    const err = await t.api.fix.create({ ...t.target, reason: 'wont_play_corrupt' }).catch((e: unknown) => e);
    expect(wireShape(err, 'fix.create')).toMatchObject({ message: ON_ITS_WAY, data: { appCode: 'FIX_REFUSED' } });
    expect(t.writes()).toEqual([]);
    expect(await t.fixes()).toEqual([]);
  });

  it('treats a finished download about to be added as a copy on its way (OP1559 M3)', async () => {
    const t = await episode({
      queue: (s, e) => [queueRecord(s, e, { status: 'completed', trackedDownloadState: 'importPending', trackedDownloadStatus: 'ok', sizeleft: 0 })],
    });
    const err = await t.api.fix.create({ ...t.target, reason: 'wont_play_corrupt' }).catch((e: unknown) => e);
    expect(wireShape(err, 'fix.create')).toMatchObject({ message: ON_ITS_WAY });
    expect(t.writes()).toEqual([]);
  });

  it.each(['paused', 'warning'])('says a %s download has stopped, for staff, and writes nothing (OP1559 M3)', async (status) => {
    const t = await episode({ queue: (s, e) => [queueRecord(s, e, { status })] });
    const err = await t.api.fix.create({ ...t.target, reason: 'wont_play_corrupt' }).catch((e: unknown) => e);
    expect(wireShape(err, 'fix.create')).toMatchObject({
      message: 'A new copy of this episode was found, but its download has stopped, so nothing was changed. Staff can get it going again.',
      data: { appCode: 'FIX_REFUSED', refusal: 'download_stopped' },
    });
    if (guards === 'on') {
      const preview = await t.api.fix.preview({ ...t.target, reason: 'wont_play_corrupt' }).catch((e: unknown) => e);
      expect(wireShape(preview, 'fix.preview').data).toMatchObject({ appCode: 'FIX_REFUSED', refusal: 'download_stopped' });
    }
    expect(t.writes()).toEqual([]);
    expect(await t.fixes()).toEqual([]);
  });

  it('does not wait for a copy of another episode', async () => {
    const t = await episode({ queue: (s, e) => [queueRecord(s, e + 1)] });
    await t.api.fix.create({ ...t.target, reason: 'wont_play_corrupt' });
    expect(t.writes()).toEqual([`POST /history/failed/${OLD}`, 'POST /command']);
  });

  it('writes nothing when the queue cannot be read', async () => {
    const t = await episode({ queueStatus: 500 });
    const err = await t.api.fix.create({ ...t.target, reason: 'wont_play_corrupt' }).catch((e: unknown) => e);
    expect(wireShape(err, 'fix.create').data).toMatchObject({ code: 'BAD_GATEWAY', appCode: 'ARR_UPSTREAM_UNAVAILABLE' });
    expect(t.writes()).toEqual([]);
    expect(await t.fixes()).toEqual([]);
  });

  it('marks the download the file came from, not the newer one whose import is blocked', async () => {
    const t = await episode({
      queue: (s, e) => [queueRecord(s, e, { status: 'completed', trackedDownloadState: 'importBlocked', trackedDownloadStatus: 'warning', sizeleft: 0 })],
    });
    const result = await t.api.fix.create({ ...t.target, reason: 'wont_play_corrupt' });
    expect(result).toMatchObject({ pathTaken: 'blocklist_search', grabBlocked: true, fileRemoved: false });
    expect(t.writes()).toEqual([`POST /history/failed/${OLD}`, 'POST /command']);
  });

  it.each([
    {
      why: 'no import record names the file',
      history: (s: number, e: number) => [
        grabHistoryJson(OLD, '2026-07-01T10:00:00Z', { episodeId: e, seriesId: s }),
        importHistoryJson(601, '2026-07-01T11:00:00Z', { episodeId: e, fileId: 1, downloadId: `dl-${OLD}` }),
      ],
    },
    {
      why: 'the file was imported by hand',
      history: (s: number, e: number, fileId: number) => [
        grabHistoryJson(OLD, '2026-07-01T10:00:00Z', { episodeId: e, seriesId: s }),
        importHistoryJson(601, '2026-07-01T11:00:00Z', { episodeId: e, fileId, downloadId: null }),
      ],
    },
  ])('marks nothing and removes nothing when $why: it only searches', async ({ history }) => {
    const t = await episode({ history });
    const result = await t.api.fix.create({ ...t.target, reason: 'wont_play_corrupt' });
    expect(result).toMatchObject({ pathTaken: 'blocklist_search', grabBlocked: false, fileRemoved: false });
    expect(t.writes()).toEqual(['POST /command']);
    const [row] = await t.fixes();
    expect(row!.actionsTaken).toContainEqual(expect.objectContaining({ step: 'resolve_grab', grabHistoryId: null, hadFile: true }));
    expect(row!.actionsTaken).toContainEqual(
      expect.objectContaining({ step: 'mark_failed', skipped: true, note: expect.stringContaining('could not be identified') }),
    );
  });

  it('marks nothing for an episode with no file, and searches', async () => {
    const t = await episode({ episode: { hasFile: false, episodeFileId: 0 } });
    const result = await t.api.fix.create({ ...t.target, reason: 'wont_play_corrupt' });
    expect(result).toMatchObject({ grabBlocked: false, fileRemoved: false });
    expect(t.writes()).toEqual(['POST /command']);
  });

  it('does not mark a download that is already marked failed', async () => {
    const t = await episode({
      history: (s, e, fileId) => [
        grabHistoryJson(OLD, '2026-07-01T10:00:00Z', { episodeId: e, seriesId: s }),
        importHistoryJson(601, '2026-07-01T11:00:00Z', { episodeId: e, fileId, downloadId: `dl-${OLD}` }),
        { ...grabHistoryJson(602, '2026-07-02T10:00:00Z', { episodeId: e, seriesId: s, downloadId: `dl-${OLD}` }), eventType: 'downloadFailed' },
      ],
    });
    await t.api.fix.create({ ...t.target, reason: 'wont_play_corrupt' });
    expect(t.writes()).toEqual(['POST /command']);
    const [row] = await t.fixes();
    expect(row!.actionsTaken).toContainEqual(expect.objectContaining({ step: 'mark_failed', skipped: true, note: expect.stringContaining('already marked failed') }));
  });

  it('marks a download again when it was grabbed again after it failed', async () => {
    const t = await episode({
      history: (s, e, fileId) => [
        { ...grabHistoryJson(600, '2026-06-02T10:00:00Z', { episodeId: e, seriesId: s, downloadId: `dl-${OLD}` }), eventType: 'downloadFailed' },
        grabHistoryJson(OLD, '2026-07-01T10:00:00Z', { episodeId: e, seriesId: s }),
        importHistoryJson(601, '2026-07-01T11:00:00Z', { episodeId: e, fileId, downloadId: `dl-${OLD}` }),
      ],
    });
    await t.api.fix.create({ ...t.target, reason: 'wont_play_corrupt' });
    expect(t.writes()).toEqual([`POST /history/failed/${OLD}`, 'POST /command']);
  });

  it('still removes the file of an episode with no download record at all', async () => {
    const t = await episode({
      history: () => [],
      routes: [
        {
          path: '/api/v3/release',
          body: [{ guid: 'g', indexerId: 1, title: 'Show.S01E01.1080p.WEB-DL-NEW', releaseGroup: 'NEW', approved: true, rejections: [], seasonNumber: 1, episodeNumbers: [1], size: 2 }],
        },
      ],
    });
    const result = await t.api.fix.create({ ...t.target, reason: 'wont_play_corrupt' });
    expect(result).toMatchObject({ pathTaken: 'delete_search', grabBlocked: false, fileRemoved: true });
    expect(t.writes()).toEqual([`DELETE /episodefile/${t.ep * 10}`, 'POST /command']);
  });

  it('is not held up by a subtitle request on the episode, but is by another file repair, in plain words', async () => {
    const t = await episode();
    await createFixRequest({ db: tdb.db, requesterId: t.member.id, ...t.target, targetArrChildId: t.ep, reason: 'missing_subtitles' });
    await t.api.fix.create({ ...t.target, reason: 'wont_play_corrupt' });
    expect(t.writes()).toEqual([`POST /history/failed/${OLD}`, 'POST /command']);

    const err = await t.api.fix.create({ ...t.target, reason: 'wrong_version_quality' }).catch((e: unknown) => e);
    const shape = wireShape(err, 'fix.create');
    expect(shape.data.appCode).toBe('FIX_ALREADY_OPEN');
    expect(shape.message).toBe('A fix for this episode is already open.');
  });

  it('says a Fix that stopped after it was recorded was recorded', async () => {
    const t = await episode({ routes: [{ method: 'POST', path: '/api/v3/command', status: 503, body: {} }] });
    const err = await t.api.fix.create({ ...t.target, reason: 'wont_play_corrupt' }).catch((e: unknown) => e);
    expect(wireShape(err, 'fix.create').data).toMatchObject({ code: 'BAD_GATEWAY', appCode: 'FIX_RECORDED_FAILED' });
    expect(await t.fixes()).toMatchObject([{ status: 'failed' }]);
  });
});

describe.each([
  { guards: 'on', remedies: GUARDS_ON },
  { guards: 'season guard only', remedies: { ...allRemediesOff(), season_guard: true } },
  { guards: 'off', remedies: allRemediesOff() },
])("an episode whose own download still holds another episode's copy, guards $guards (OP1572)", ({ guards, remedies }) => {
  beforeEach(async () => {
    await setRepairGuideRemedies({ db: tdb.db, remedies, actorId: null });
  });
  type Rec = Record<string, unknown>;
  const PACK = 'Show.S01E01E02.1080p.WEB-DL-OLD';
  const DONE: Rec = { status: 'completed', sizeleft: 0 };
  const OTHER = { guid: 'g', indexerId: 1, title: 'Show.S01E01.1080p.WEB-DL-NEW', releaseGroup: 'NEW', approved: true, rejections: [], seasonNumber: 1, episodeNumbers: [1], size: 2 };
  const SAME = { ...OTHER, title: PACK, releaseGroup: 'OLD', episodeNumbers: [1, 2] };
  const STUCK: Rec = { ...DONE, trackedDownloadState: 'importBlocked', trackedDownloadStatus: 'warning' };

  /** Episode 1 is on disk from a download of both; `other` is what the queue says of episode 2's half. */
  const shared = (o: {
    other: Rec | Rec[]; reads?: (n: number) => boolean; releases?: unknown[]; oneFile?: boolean; second?: Rec; redownload?: boolean; commandStatus?: (n: number) => number;
  }) => {
    let commands = 0;
    let reads = 0;
    return episode({
      history: (s, e, fileId) => [
        ...[e, e + 1].map((id, i) => grabHistoryJson(OLD + i, '2026-07-01T10:00:00Z', { episodeId: id, seriesId: s, downloadId: 'dl-pack', sourceTitle: PACK })),
        importHistoryJson(601, '2026-07-01T11:00:00Z', { episodeId: e, fileId, downloadId: 'dl-pack' }),
      ],
      routes: [
        {
          path: '/api/v3/episode',
          body: () => [1, 2].map((n) => episodeJson(nextSeries + n, 1, n, {
            seriesId: nextSeries, ...(n === 1 || o.oneFile ? { episodeFileId: (nextSeries + 1) * 10 } : { hasFile: false, episodeFileId: 0, ...o.second }),
          })),
        },
        {
          path: '/api/v3/queue',
          body: () => historyPage((o.reads ?? (() => true))((reads += 1)) ? [o.other].flat().map((r, i) => queueRecord(nextSeries, nextSeries + 2, { id: i + 1, downloadId: 'dl-pack', title: PACK, ...r })) : []),
        },
        { path: '/api/v3/release', body: o.releases ?? [OTHER] },
        {
          path: '/api/v3/manualimport',
          body: () => [{
            id: 1, path: '/d/x.mkv', relativePath: 'x.mkv', name: 'x', size: 1, series: { id: nextSeries, title: 'Show' }, seasonNumber: 1,
            episodes: [{ id: nextSeries + 2, seriesId: nextSeries, seasonNumber: 1, episodeNumber: 2, title: 'E2' }], downloadId: 'dl-pack',
            quality: { quality: { id: 3, name: 'WEBDL-1080p' }, revision: { version: 1 } }, languages: [], rejections: [{ reason: 'Password protected', type: 'permanent' }],
          }],
        },
        { path: /^\/api\/v3\/series\/\d+$/, body: () => ({ ...SERIES, id: nextSeries, title: 'Show', year: 2020 }) },
        { method: 'DELETE', path: /^\/api\/v3\/queue\/\d+$/, body: {} },
        ...(o.redownload ? [{ path: '/api/v3/config/downloadclient', body: { autoRedownloadFailed: true, autoRedownloadFailedFromInteractiveSearch: true } }] : []),
        // `n` counts the search commands.
        ...(o.commandStatus ? [{ method: 'POST', path: '/api/v3/command', get status() { return o.commandStatus!((commands += 1)); }, body: { id: 9001, name: 'EpisodeSearch' } }] : []),
      ],
    });
  };
  const second = (t: { ep: number }) => ({ episodeId: t.ep + 1, label: expect.stringMatching(/^S01E02/) });
  const searches = (t: Awaited<ReturnType<typeof episode>>) =>
    t.stub.callsFor('POST', '/api/v3/command').map((c) => (c.body as { episodeIds: number[] }).episodeIds.map((id) => id - t.ep + 1));
  const fix = (t: Awaited<ReturnType<typeof episode>>) => t.api.fix.create({ ...t.target, reason: 'wont_play_corrupt' });

  it.each([
    { what: 'on its way', other: {} },
    { what: 'stopped', other: { status: 'paused' } },
    { what: 'stuck in one record and on its way in another', other: [STUCK, {}] },
    { what: 'stopped in one record and stuck in another', other: [{ status: 'paused' }, STUCK] },
    { what: 'on its way in a record that names no episode', other: { episodeId: null } },
    { what: 'stopped in a record that names no episode', other: { status: 'paused', episodeId: null } },
  ])('$what: replaces only the bad file, leaves the download alone, and records why', async ({ other }) => {
    const t = await shared({ other });
    if (guards !== 'off') {
      const { plan } = await t.api.fix.preview({ ...t.target, reason: 'wont_play_corrupt' });
      expect(plan).toMatchObject({ kind: 'delete', insteadOfPack: false, packCost: [], packQueued: ['episodeId' in other ? 'another episode' : expect.stringMatching(/^S01E02/)] });
    }
    expect(await fix(t)).toMatchObject({ status: 'search_triggered', pathTaken: 'delete_search', grabBlocked: false, fileRemoved: true });
    expect(t.writes()).toEqual([`DELETE /episodefile/${t.ep * 10}`, 'POST /command']);
    expect(t.stub.callsFor('POST', '/api/v3/command')[0]!.body).toEqual({ name: 'EpisodeSearch', episodeIds: [t.ep] });
    const [row] = await t.fixes();
    expect(row!.actionsTaken).toContainEqual(expect.objectContaining({ step: 'resolve_grab', grabHistoryId: OLD }));
    expect(row!.actionsTaken).toContainEqual(
      expect.objectContaining({ step: 'mark_failed', skipped: true, episodes: [expect.any(String)], note: expect.stringContaining('still in the download queue') }),
    );
  });

  it('sees a copy the queue shows only just before the Fix would write', async () => {
    // Every reading up to the last one before the row finds nothing.
    let last = 0;
    const probe = await shared({ other: {}, reads: (n) => ((last = n), false) });
    await fix(probe);
    expect(probe.writes()).toEqual([`POST /history/failed/${OLD}`, 'POST /command']);
    const before = last;
    const t = await shared({ other: {}, reads: (n) => n >= before });
    await fix(t);
    expect(t.writes()).toEqual([`DELETE /episodefile/${t.ep * 10}`, 'POST /command']);
  });

  it.each([
    { what: 'the same release again', releases: [SAME, OTHER], refusal: 'same_release' },
    { what: 'nothing', releases: [{ ...OTHER, approved: false, rejections: ['Release in queue is of equal or higher preference: WEBDL-1080p'] }], refusal: 'no_replacement' },
  ])('changes nothing when Sonarr would take $what: staff', async ({ releases, refusal }) => {
    const t = await shared({ other: {}, releases });
    if (guards !== 'off') {
      expect((await t.api.fix.preview({ ...t.target, reason: 'wont_play_corrupt' })).plan).toMatchObject({ kind: 'delete', replacement: { verdict: refusal } });
    }
    const err = await fix(t).catch((e: unknown) => e);
    const shape = wireShape(err, 'fix.create');
    expect(shape.data).toMatchObject({ appCode: 'FIX_REFUSED', refusal });
    expect(shape.message).toMatch(/nothing was changed\. Staff can /);
    expect(t.writes()).toEqual([]);
    expect(await t.fixes()).toEqual([]);
  });

  it('changes nothing when the bad file holds the other episode too: staff', async () => {
    const t = await shared({ other: {}, oneFile: true });
    const err = await fix(t).catch((e: unknown) => e);
    expect(wireShape(err, 'fix.create').data).toMatchObject({ appCode: 'FIX_REFUSED', refusal: 'nothing_safe' });
    expect(t.writes()).toEqual([]);
    expect(await t.fixes()).toEqual([]);
  });

  it.each([
    { what: 'has a file from elsewhere', second: { hasFile: true, episodeFileId: 7 }, other: STUCK },
    { what: 'has another copy on its way', second: {}, other: [STUCK, { downloadId: 'dl-other' }] },
    { what: 'is in the same file', oneFile: true, other: STUCK },
    { what: 'its record does not name', other: { ...STUCK, episodeId: null } },
    { what: 'Sonarr does not list', other: { ...STUCK, episodeId: 7 } },
  ])('a stuck copy of an episode that $what does not count: marks and searches as before', async ({ what: _what, ...o }) => {
    const t = await shared(o);
    // With the season guard, another episode on disk from the same download still needs the person's word, as before.
    const result = await t.api.fix.create({ ...t.target, reason: 'wont_play_corrupt', blockWholePack: true });
    expect(result).toMatchObject({ pathTaken: 'blocklist_search', grabBlocked: true, fileRemoved: false });
    expect(result).not.toHaveProperty('alsoSearched');
    expect(t.writes()).toEqual([`POST /history/failed/${OLD}`, 'POST /command']);
    expect(searches(t)).toEqual([[1]]);
  });

  it('a stuck copy of a missing episode: marks the download and searches for that episode too, by a search of its own', async () => {
    const t = await shared({ other: [STUCK, { ...STUCK, id: 9 }] });
    if (guards !== 'off') {
      expect((await t.api.fix.preview({ ...t.target, reason: 'wont_play_corrupt' })).plan).toMatchObject({ kind: 'blocklist', packStuck: [{ ...second(t), search: true }] });
    }
    expect(await fix(t)).toMatchObject({
      status: 'search_triggered', pathTaken: 'blocklist_search', grabBlocked: true, fileRemoved: false, alsoSearched: [second(t).label],
    });
    // The asked episode's search goes first and stays the one the Fix follows.
    expect(t.writes()).toEqual([`POST /history/failed/${OLD}`, 'POST /command', 'POST /command']);
    expect(searches(t)).toEqual([[1], [2]]);
    const [row] = await t.fixes();
    expect(row!.targetArrChildId).toBe(t.ep);
    expect(row!.actionsTaken.filter((a) => a.step === 'trigger_search')).toHaveLength(1);
    // On record from the start, before the search: no one-press Fix takes that episode (DESIGN-055 D-16).
    expect(row!.actionsTaken[0]).toMatchObject({ step: 'created', alsoSearches: [second(t).episodeId] });
    expect(row!.actionsTaken).toContainEqual(expect.objectContaining({ step: 'search_others', ok: true, episodes: [second(t)] }));
    // Which download it was, so that Force Search on the other episode can remove it.
    expect(row!.actionsTaken).toContainEqual(expect.objectContaining({ step: 'mark_failed', ok: true, downloadId: 'dl-pack' }));
  });

  it('Force Search on the other episode then removes the download, instead of sending it to staff', async () => {
    await setRepairGuideRemedies({ db: tdb.db, remedies: { ...remedies, import_check: true }, actorId: null });
    const t = await shared({ other: [{ ...STUCK, id: 8, episodeId: undefined }, STUCK] });
    await fix(t);
    const asked = { ...t.target, targetChildId: t.ep + 1 };
    const plan = await t.api.fix.searchPlan(asked);
    expect(plan).toMatchObject({ state: 'remove_and_search' });
    expect(await t.api.fix.forceSearch({ ...asked, planDigest: plan.digest })).toMatchObject({ outcome: 'removed_and_searched' });
    expect(t.writes().slice(3)).toEqual(['DELETE /queue/2', 'POST /command']);
    expect(await t.fixes()).toMatchObject([{ status: 'search_triggered' }]);
  });

  it("the other episode's import does not complete the Fix", async () => {
    const t = await shared({ other: STUCK });
    await fix(t);
    await ingestLedgerEvents({
      db: tdb.db, source: 'sonarr',
      events: [{
        mediaItemId: t.item.id, eventType: 'imported', source: 'sonarr', occurredAt: new Date(Date.now() + 1000), sourceEventId: `imp-${t.ep}`,
        payload: { episodeId: t.ep + 1, seriesId: t.ep - 1, arrInstanceId: 'main', rawEventType: 'downloadFolderImported', downloadClient: 'sab', downloadId: 'x', episodeFileId: 5, size: 5 },
      }],
    });
    await completeFixRequests({ db: tdb.db, sonarr: t.stub.bundle.read.sonarr });
    await completeFixRequests({ db: tdb.db });
    expect(await t.fixes()).toMatchObject([{ status: 'search_triggered' }]);
  });

  it.each([
    { what: 'not monitored', second: { monitored: false } },
    { what: 'not aired', second: { airDateUtc: '2999-01-01T00:00:00Z' } },
  ])('a stuck copy of a missing episode that is $what: named in the record, not searched', async ({ second: over }) => {
    const t = await shared({ other: STUCK, second: over });
    const result = await fix(t);
    expect(result).toMatchObject({ packNotSearched: [second(t).label] });
    expect(result).not.toHaveProperty('alsoSearched');
    expect(searches(t)).toEqual([[1]]);
    const [row] = await t.fixes();
    expect(row!.actionsTaken).toContainEqual(expect.objectContaining({ step: 'search_others', skipped: true, notSearched: [second(t)] }));
  });

  it('sees a stuck copy the queue shows only just before the Fix would write', async () => {
    let last = 0;
    await fix(await shared({ other: STUCK, reads: (n) => ((last = n), false) }));
    const before = last;
    const t = await shared({ other: STUCK, reads: (n) => n >= before });
    expect(await fix(t)).toMatchObject({ grabBlocked: true, alsoSearched: [second(t).label] });
    expect(searches(t)).toEqual([[1], [2]]);
  });

  it("leaves both searches to Sonarr when it searches by itself after the mark, and still names the other one", async () => {
    const t = await shared({ other: STUCK, redownload: true });
    expect(await fix(t)).toMatchObject({ grabBlocked: true, alsoSearched: [second(t).label] });
    expect(t.writes()).toEqual([`POST /history/failed/${OLD}`]);
    const [row] = await t.fixes();
    expect(row!.actionsTaken).toContainEqual(expect.objectContaining({ step: 'search_others', skipped: true, searchedBy: 'sonarr', episodes: [second(t)] }));
  });

  it.each([
    { what: "the other episode's search", fails: 2, status: 'search_triggered' },
    { what: "the asked episode's search", fails: 1, status: 'failed' },
  ])('records what was sent when $what fails', async ({ fails, status }) => {
    const t = await shared({ other: STUCK, commandStatus: (n) => (n === fails ? 503 : 201) });
    const result = await fix(t).catch((e: unknown) => e);
    if (fails === 2) {
      expect(result).toMatchObject({ status, notAlsoSearched: [second(t).label] });
      expect(result).not.toHaveProperty('alsoSearched');
    } else expect(wireShape(result, 'fix.create').data).toMatchObject({ appCode: 'FIX_RECORDED_FAILED' });
    // Each is tried, whatever became of the other: the mark is behind both.
    expect(searches(t)).toEqual([[1], [2]]);
    const [row] = await t.fixes();
    expect(row!.status).toBe(status);
    expect(row!.actionsTaken).toContainEqual(expect.objectContaining({ step: 'search_others', ok: fails !== 2, episodes: [second(t)] }));
  });

  it.each(['Fix', 'repair'])('leaves the download to staff while another open %s waits for that missing episode', async (kind) => {
    const t = await shared({ other: STUCK });
    const other = await createUser(tdb.db);
    if (kind === 'Fix') {
      await createFixRequest({ db: tdb.db, requesterId: other.id, mediaItemId: t.item.id, scope: 'episode', targetArrChildId: t.ep + 1, reason: 'wont_play_corrupt' });
    } else {
      await createRepairRequest({
        db: tdb.db, requesterId: other.id, mediaItemId: t.item.id, kind: 'release_pick', scope: 'episode', seasonNumber: 1, targetChildIds: [t.ep + 1], targetLabel: 'S01E02', reason: null, preview: {},
      });
    }
    const before = (await t.fixes()).length;
    const errors = [await fix(t).catch((e: unknown) => e)];
    if (guards !== 'off') errors.push(await t.api.fix.preview({ ...t.target, reason: 'wont_play_corrupt' }).catch((e: unknown) => e));
    for (const err of errors) {
      expect(wireShape(err, 'fix.create')).toMatchObject({
        message: expect.stringMatching(/also holds S01E02.*, which is being repaired, so nothing was changed\. Staff can take a look\.$/),
        data: { appCode: 'FIX_REFUSED', refusal: 'nothing_safe' },
      });
    }
    expect(t.writes()).toEqual([]);
    expect(await t.fixes()).toHaveLength(before);
  });

  it('still marks the download when the other half has failed: nothing of it is coming', async () => {
    const t = await shared({ other: { status: 'failed', trackedDownloadState: 'failed', trackedDownloadStatus: 'error' } });
    expect(await fix(t)).toMatchObject({ pathTaken: 'blocklist_search', grabBlocked: true, fileRemoved: false });
    expect(t.writes()).toEqual([`POST /history/failed/${OLD}`, 'POST /command']);
  });
});

describe('an episode from a pack (OP1559 L6)', () => {
  /** Two episodes on disk from one download; `failed` adds Sonarr's record that it is already blocked. */
  const pack = (failed: boolean) =>
    episode({
      history: (s, e, fileId) =>
        [e, e + 1].flatMap((id, i) => [
          grabHistoryJson(OLD + i, '2026-07-01T10:00:00Z', { episodeId: id, seriesId: s, downloadId: 'dl-pack' }),
          importHistoryJson(601 + i, '2026-07-01T11:00:00Z', { episodeId: id, fileId: fileId + i, downloadId: 'dl-pack' }),
          ...(failed
            ? [{ ...grabHistoryJson(610 + i, '2026-07-02T10:00:00Z', { episodeId: id, seriesId: s, downloadId: 'dl-pack' }), eventType: 'downloadFailed' }]
            : []),
        ]),
      routes: [
        {
          path: '/api/v3/episode',
          body: () => [1, 2].map((n) => episodeJson(nextSeries + n, 1, n, { seriesId: nextSeries, episodeFileId: (nextSeries + 1) * 10 + n - 1 })),
        },
        {
          path: '/api/v3/release',
          body: [{ guid: 'g', indexerId: 1, title: 'Show.S01E01.1080p.WEB-DL-NEW', releaseGroup: 'NEW', approved: true, rejections: [], seasonNumber: 1, episodeNumbers: [1], size: 2 }],
        },
      ],
    });
  const preview = async (t: Awaited<ReturnType<typeof episode>>, replaceFile = false) =>
    (await t.api.fix.preview({ ...t.target, reason: 'wont_play_corrupt', ...(replaceFile ? { replaceFile } : {}) })).plan;
  beforeEach(async () => {
    await setRepairGuideRemedies({ db: tdb.db, remedies: GUARDS_ON, actorId: null });
  });

  it('offers to block the pack while it is not blocked', async () => {
    const t = await pack(false);
    expect(await preview(t)).toMatchObject({ kind: 'blocklist', packCost: [{ episodeId: t.ep + 1 }] });
    expect(await preview(t, true)).toMatchObject({ kind: 'delete', packCost: [{ episodeId: t.ep + 1 }] });
  });

  it('never offers to block a pack that is already blocked; replacing just this file still works', async () => {
    const t = await pack(true);
    expect(await preview(t)).toMatchObject({ kind: 'blocklist', grab: null, grabState: 'already_failed', packCost: [] });
    const replace = await preview(t, true);
    expect(replace).toMatchObject({ kind: 'delete', insteadOfPack: true, packCost: [] });
    await t.api.fix.create({ ...t.target, reason: 'wont_play_corrupt', replaceFile: true });
    expect(t.writes()).toEqual([`DELETE /episodefile/${t.ep * 10}`, 'POST /command']);
  });
});

describe('subtitles and file repairs of one episode (DESIGN-005 D-19)', () => {
  const open = (t: Awaited<ReturnType<typeof episode>>, reason: 'missing_subtitles' | 'wont_play_corrupt') =>
    createFixRequest({ db: tdb.db, requesterId: t.member.id, mediaItemId: t.item.id, scope: 'episode', targetArrChildId: t.ep, reason });
  const repair = (t: Awaited<ReturnType<typeof episode>>) =>
    createRepairRequest({
      db: tdb.db,
      requesterId: t.member.id,
      mediaItemId: t.item.id,
      kind: 'release_pick',
      scope: 'episode',
      seasonNumber: 1,
      targetChildIds: [t.ep],
      preview: {},
    });

  it('a file repair does not hold up a subtitle request; a second subtitle request waits', async () => {
    const t = await episode();
    await open(t, 'wont_play_corrupt');
    await open(t, 'missing_subtitles');
    await expect(open(t, 'missing_subtitles')).rejects.toMatchObject({ code: 'FIX_ALREADY_OPEN' });
  });

  it('a Repair Request and a subtitle request do not hold each other up', async () => {
    const first = await episode();
    await open(first, 'missing_subtitles');
    await expect(repair(first)).resolves.toMatchObject({ repairRequestId: expect.any(String) });
    const second = await episode();
    await repair(second);
    await expect(open(second, 'missing_subtitles')).resolves.toMatchObject({ status: 'pending' });
    await expect(open(second, 'wont_play_corrupt')).rejects.toThrow(/^A repair for this episode is already open\.$/);
  });

  it('Force Search searches an episode whose subtitles are being looked for, instead of sending it to staff', async () => {
    await setRepairGuideRemedies({ db: tdb.db, remedies: { ...allRemediesOff(), import_check: true }, actorId: null });
    const t = await episode();
    const { fixRequestId } = await open(t, 'missing_subtitles');
    await recordFixAction({ db: tdb.db, fixRequestId, transition: 'actioned', pathTaken: 'bazarr_subtitle' });
    expect(await t.api.fix.searchPlan(t.target)).toMatchObject({ state: 'search' });
    await expect(t.api.fix.forceSearch(t.target)).resolves.toMatchObject({ outcome: 'searched' });
  });
});

describe("Force Search while the person's own Fix of the episode is open (OP1559 N1, N5)", () => {
  type Rec = Record<string, unknown>;
  const HEALTHY: Rec = {};
  const ADDING: Rec = { status: 'completed', trackedDownloadState: 'importPending', trackedDownloadStatus: 'ok', sizeleft: 0 };
  const STUCK: Rec = { status: 'completed', trackedDownloadState: 'importPending', trackedDownloadStatus: 'warning', sizeleft: 0 };

  /** The episode with an ordinary Fix that has searched, and a queue the test moves on. */
  async function openFix() {
    await setRepairGuideRemedies({ db: tdb.db, remedies: { ...allRemediesOff(), import_check: true }, actorId: null });
    const now: { queue: Rec[] } = { queue: [] };
    const route: ArrStubRoute = {
      path: '/api/v3/queue',
      body: () => historyPage(now.queue.map((r) => queueRecord(nextSeries, nextSeries + 1, r))),
    };
    const t = await episode({ routes: [route] });
    const { fixRequestId } = await createFixRequest({
      db: tdb.db,
      requesterId: t.member.id,
      mediaItemId: t.item.id,
      scope: 'episode',
      targetArrChildId: t.ep,
      reason: 'wont_play_corrupt',
    });
    await recordFixAction({ db: tdb.db, fixRequestId, transition: 'actioned', pathTaken: 'blocklist_search' });
    await recordFixAction({ db: tdb.db, fixRequestId, transition: 'search_triggered' });
    return { t, now, route, plan: () => t.api.fix.searchPlan(t.target) };
  }

  it.each([
    { what: 'a moving download', record: HEALTHY, state: 'on_its_way' },
    { what: 'a stalled download', record: { status: 'warning' }, state: 'stopped' },
    { what: 'a paused download', record: { status: 'paused' }, state: 'stopped' },
    { what: 'a finished download about to be added', record: ADDING, state: 'on_its_way' },
  ])('reads $what as $state, and a press writes nothing', async ({ record, state }) => {
    const { t, now, plan } = await openFix();
    now.queue = [record];
    expect(await plan()).toMatchObject({ state, activeRequest: true, download: { downloadId: NEWEST_DOWNLOAD } });
    expect(await t.api.fix.forceSearch(t.target)).toMatchObject({ outcome: state, download: { downloadId: NEWEST_DOWNLOAD } });
    expect(t.writes()).toEqual([]);
  });

  it('still sends a download that is really stuck or failed to staff', async () => {
    const { t, now, plan } = await openFix();
    for (const record of [STUCK, { trackedDownloadState: 'failedPending' }, { trackedDownloadStatus: 'error' }]) {
      now.queue = [record];
      expect(await plan()).toMatchObject({ state: 'staff', activeRequest: true, download: { downloadId: NEWEST_DOWNLOAD } });
    }
    expect(t.writes()).toEqual([]);
  });

  it('a moving copy wins over a stopped one, and a stopped one over a stuck one', async () => {
    const { now, plan } = await openFix();
    now.queue = [{ ...STUCK, id: 1, downloadId: 'dl-stuck' }, { id: 2, status: 'paused', downloadId: 'dl-paused' }];
    expect(await plan()).toMatchObject({ state: 'stopped', download: { downloadId: 'dl-paused' } });
    now.queue.push({ id: 3, downloadId: 'dl-moving' });
    expect(await plan()).toMatchObject({ state: 'on_its_way', download: { downloadId: 'dl-moving' } });
  });

  it('an empty queue is never called a stuck download, and starts no second search', async () => {
    const { t, plan } = await openFix();
    expect(await plan()).toMatchObject({ state: 'staff', activeRequest: true, download: null });
    const err = await t.api.fix.forceSearch(t.target).catch((e: unknown) => e);
    expect(wireShape(err, 'fix.forceSearch')).toMatchObject({
      message: 'A repair of this is still open, and no download for it is in the queue. Staff can check what happened to it.',
      data: { appCode: 'FIX_REFUSED' },
    });
    expect(t.writes()).toEqual([]);
  });

  it('read again: moving, then being added, then gone from the queue', async () => {
    const { now, plan } = await openFix();
    const seen: Array<[string, string | null]> = [];
    for (const queue of [[HEALTHY], [ADDING], []]) {
      now.queue = queue;
      const p = await plan();
      seen.push([p.state, p.download?.title ?? null]);
    }
    const title = 'Show.S01E01.1080p.WEB-DL-NEW';
    expect(seen).toEqual([['on_its_way', title], ['on_its_way', title], ['staff', null]]);
  });

  it('read again: moving, then stalled, then moving once staff get it going; a failed read is an error, never a state', async () => {
    const { now, route, plan } = await openFix();
    now.queue = [HEALTHY];
    expect((await plan()).state).toBe('on_its_way');
    now.queue = [{ status: 'warning' }];
    expect((await plan()).state).toBe('stopped');
    route.status = 500;
    await expect(plan()).rejects.toMatchObject({ code: 'BAD_GATEWAY' });
    route.status = 200;
    now.queue = [HEALTHY];
    expect((await plan()).state).toBe('on_its_way');
  });
});
