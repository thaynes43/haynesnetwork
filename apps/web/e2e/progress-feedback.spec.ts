// ADR-028 / DESIGN-005 D-20/D-21 / PLAN-015 end to end — the live *arr action
// feedback: a fix walks searching → queued → downloading (meter + ETA) → importing →
// completed as the scriptable stub queue advances; the item's action slot LOCKS
// (chip in place of the Fix button, no reflow) while the fix is in flight and
// re-arms on the terminal; My Fixes rows go live; a Force Search that finds nothing
// lands the honest nothing_found terminal with a working retry; a season roll-up
// cascades per-child phases. All admin (bypasses the shared fix/search hourly
// budget, keeping this file order-independent), and every fix it opens is CLOSED
// via the real completeFixRequests matcher (ingest-import.ts) so no forever-open
// row leaks into later specs.
//
// NB: file name keeps this suite alphabetically AFTER library.spec.ts — the events
// this file lands (search_requested / imported / fix_completed, dated now) must not
// outrank the seeded history in specs that assert timeline order.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { signIn } from './support/helpers';
import { readRuntimeEnv } from './support/env';
import { STUB_MOVIE_ID, STUB_SERIES_ID, type RecordedArrWrite } from './support/stub-arr';

const FIX_EPISODE_ID = 50105; // S01E05 · Chapter 5 (on disk) — untouched by other specs.
const REPLACEMENT_DOWNLOAD_ID = 'e2e-replacement-50105';
const SEASON2_MISSING_EPISODE_ID = 50302; // S02E02 · Reckoning — the roll-up's mover.

// ---------------------------------------------------------------------------
// Stub-arr controls
// ---------------------------------------------------------------------------

async function stubArrCalls(): Promise<RecordedArrWrite[]> {
  const env = readRuntimeEnv();
  const res = await fetch(`${env.STUB_ARR_URL}/_stub/calls`);
  if (!res.ok) throw new Error(`stub-arr calls fetch failed: ${res.status}`);
  return ((await res.json()) as { calls: RecordedArrWrite[] }).calls;
}

async function resetStubArr(): Promise<void> {
  const env = readRuntimeEnv();
  const res = await fetch(`${env.STUB_ARR_URL}/_stub/reset`, { method: 'POST' });
  if (!res.ok) throw new Error(`stub-arr reset failed: ${res.status}`);
}

/** Stage the scriptable download queue (replaces all records; [] empties it). */
async function stageQueue(records: Record<string, unknown>[]): Promise<void> {
  const env = readRuntimeEnv();
  const res = await fetch(`${env.STUB_ARR_URL}/_stub/queue`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ records }),
  });
  if (!res.ok) throw new Error(`stub-arr queue staging failed: ${res.status}`);
}

/** What the stub's EpisodeSearch answers: still running, or done with one grab (and its file landed). */
async function stageEpisodeSearch(state: { downloadId?: string; landed?: boolean; result?: 'none' | 'silent' }): Promise<void> {
  const env = readRuntimeEnv();
  const res = await fetch(`${env.STUB_ARR_URL}/_stub/episode-search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(state),
  });
  if (!res.ok) throw new Error(`stub-arr search staging failed: ${res.status}`);
}

/** A sonarr queue record for the fix episode (defaults: actively downloading). */
function episodeQueueRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 91,
    seriesId: STUB_SERIES_ID,
    episodeId: FIX_EPISODE_ID,
    seasonNumber: 1,
    status: 'downloading',
    trackedDownloadStatus: 'ok',
    trackedDownloadState: 'downloading',
    size: 1_000_000_000,
    sizeleft: 380_000_000, // 62% done
    estimatedCompletionTime: new Date(Date.now() + 4 * 60_000).toISOString(),
    title: 'Breaking.Prod.S01E05.REPACK.1080p.WEB-DL',
    downloadId: REPLACEMENT_DOWNLOAD_ID,
    ...overrides,
  };
}

/**
 * Land the `imported` milestone + run the real completeFixRequests matcher (the
 * production closure the sync cron performs) via the domain single-writers.
 */
function ingestImport(mediaItemId: string, source: 'sonarr' | 'radarr' | 'lidarr', childId?: number, downloadId?: string) {
  const env = readRuntimeEnv();
  const args = [
    join(process.cwd(), 'e2e', 'support', 'ingest-import.ts'),
    mediaItemId,
    source,
    ...(childId !== undefined ? [String(childId)] : []),
    ...(downloadId !== undefined ? [downloadId] : []),
  ];
  const run = spawnSync(join(process.cwd(), 'node_modules', '.bin', 'tsx'), args, {
    env: {
      ...process.env,
      DATABASE_URL: env.DATABASE_URL,
      E2E_SERIES_ID: String(STUB_SERIES_ID),
      SONARR_URL: env.SONARR_URL,
      SONARR_API_KEY: env.SONARR_API_KEY,
      RADARR_URL: env.RADARR_URL,
      RADARR_API_KEY: env.RADARR_API_KEY,
      LIDARR_URL: env.LIDARR_URL,
      LIDARR_API_KEY: env.LIDARR_API_KEY,
      BAZARR_URL: env.BAZARR_URL,
      BAZARR_API_KEY: env.BAZARR_API_KEY,
    },
    stdio: 'inherit',
    cwd: process.cwd(),
  });
  expect(run.status, 'ingest-import subprocess must succeed').toBe(0);
}

// ---------------------------------------------------------------------------
// Navigation helpers
// ---------------------------------------------------------------------------

async function openSeries(page: Page): Promise<string> {
  await page.goto('/library');
  await page.getByRole('tab', { name: 'TV' }).click();
  await page.locator('.media-card').filter({ hasText: 'Breaking Prod' }).click();
  await page.waitForURL(/\/library\/[0-9a-f-]{36}$/);
  await expect(page.locator('.detail-head__title')).toContainText('Breaking Prod');
  return page.url().split('/').pop()!;
}

async function openMovie(page: Page): Promise<string> {
  await page.goto('/library');
  await page.locator('.media-card').filter({ hasText: 'The Fixture' }).click();
  await page.waitForURL(/\/library\/[0-9a-f-]{36}$/);
  await expect(page.locator('.detail-head__title')).toContainText('The Fixture');
  return page.url().split('/').pop()!;
}

async function expandSeason(page: Page, name: string) {
  const season = page.locator('.season').filter({ hasText: name });
  await season.locator('.season__title').click();
  await expect(season).toHaveJSProperty('open', true);
  return season;
}

test.describe('live *arr action feedback (ADR-028 / PLAN-015)', () => {
  test('a fix reports searching → queued → downloading (meter+ETA) → importing → completed, locking the row in flight', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await resetStubArr();
    await stageEpisodeSearch({});
    await signIn(page, 'admin');
    const mediaItemId = await openSeries(page);
    await expandSeason(page, 'Season 1');

    const row = page.locator('.child-row').filter({ hasText: 'S01E05 · Chapter 5' });
    await expect(row).toContainText('On disk');
    await row.getByRole('button', { name: 'Fix' }).click();
    const dialog = page.getByRole('dialog', { name: 'Fix Breaking Prod' });
    await dialog.getByRole('radio', { name: 'Wrong version or quality' }).check();
    await dialog.getByRole('button', { name: 'Submit fix' }).click();

    // Wire-ack: the mutation resolved ⇒ the live view opens at `searching`.
    const live = dialog.locator('.action-progress');
    await expect(live).toBeVisible({ timeout: 15_000 });
    await expect(live).toContainText('Searching for a release…');
    await expect(live.locator('.phase-chip')).toHaveAttribute('data-phase', 'searching');

    // Stage: the search ends with one grab, queued in Sonarr (a queue record exists but the client is waiting).
    await stageEpisodeSearch({ downloadId: REPLACEMENT_DOWNLOAD_ID });
    await stageQueue([
      episodeQueueRecord({ status: 'queued', sizeleft: 1_000_000_000, estimatedCompletionTime: null }),
    ]);
    await expect(live).toContainText('Queued in Sonarr');

    // Stage: actively downloading — the meter fills to 62% and the ETA reads out.
    await stageQueue([episodeQueueRecord()]);
    await expect(live).toContainText('Downloading, 62%');
    await expect(live).toContainText('min left');
    await expect(live.locator('.progress-meter [role="progressbar"]')).toHaveAttribute(
      'aria-valuenow',
      '62',
    );

    // The dialog can be closed — the state lives on the item (D-21): the row's action
    // slot is LOCKED (live chip in place of the Fix button, Force Search gone too).
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(row.locator('.phase-chip')).toHaveAttribute('data-phase', 'downloading', {
      timeout: 15_000,
    });
    await expect(row.getByRole('button', { name: 'Fix' })).toHaveCount(0);
    await expect(row.getByRole('button', { name: 'Force Search' })).toHaveCount(0);
    const lockedBox = await row.boundingBox();

    // Stage: download finished, importing — the chip advances IN PLACE (no reflow:
    // the row's box must not move or resize — ADR-015 / hard rule 9).
    await stageQueue([
      episodeQueueRecord({ status: 'completed', trackedDownloadState: 'importing', sizeleft: 0 }),
    ]);
    await expect(row.locator('.phase-chip')).toHaveAttribute('data-phase', 'importing', {
      timeout: 15_000,
    });
    const importingBox = await row.boundingBox();
    const round = (b: { x: number; y: number; width: number; height: number } | null) =>
      b === null ? null : [b.x, b.y, b.width, b.height].map(Math.round);
    expect(round(importingBox)).toEqual(round(lockedBox));

    // The real closure: the imported milestone lands (as the sync cron would ingest
    // it) and completeFixRequests flips the row — the action buttons re-arm.
    await stageQueue([]);
    await stageEpisodeSearch({ downloadId: REPLACEMENT_DOWNLOAD_ID, landed: true });
    ingestImport(mediaItemId, 'sonarr', FIX_EPISODE_ID, REPLACEMENT_DOWNLOAD_ID);
    await expect(row.getByRole('button', { name: 'Fix' })).toBeVisible({ timeout: 20_000 });
    await expect(row.getByRole('button', { name: 'Force Search' })).toBeVisible();

    // Read-only guarantee: all that polling recorded NO extra *arr writes — the fix's
    // own blocklist + search command are the ONLY mutating calls of the whole journey.
    const calls = await stubArrCalls();
    const commands = calls.filter((c) => c.path === '/command');
    expect(commands).toHaveLength(1);
    expect(commands[0]!.body).toEqual({ name: 'EpisodeSearch', episodeIds: [FIX_EPISODE_ID] });
    expect(calls.filter((c) => c.path.startsWith('/history/failed/'))).toHaveLength(1);
    expect(calls).toHaveLength(2);
  });

  // OP1559 (rank 4) — a copy that is already downloading is never put at risk by a second report of the same episode.
  test('Fix on an episode whose new copy is downloading writes nothing and says it is on its way', async ({ page }) => {
    await resetStubArr();
    await signIn(page, 'admin');
    await openSeries(page);
    await expandSeason(page, 'Season 1');
    await stageQueue([
      episodeQueueRecord({ id: 97, episodeId: 50107, title: 'Breaking.Prod.S01E07.REPACK.1080p.WEB-DL', downloadId: 'e2e-on-its-way-50107' }),
    ]);

    const row = page.locator('.child-row').filter({ hasText: 'S01E07 · Chapter 7' });
    await row.getByRole('button', { name: 'Fix' }).click();
    const dialog = page.getByRole('dialog', { name: 'Fix Breaking Prod' });
    await dialog.getByRole('radio', { name: "Won't play / corrupt" }).check();
    await dialog.getByRole('button', { name: 'Submit fix' }).click();
    await expect(dialog).toContainText('A new copy of this episode is already on its way, so nothing was changed.', { timeout: 15_000 });
    await expect(dialog.locator('.action-progress')).toHaveCount(0);
    // Good news, so not a red error, and nothing left to press that could only give the same answer.
    await expect(dialog.locator('.status-note')).toBeVisible();
    await expect(dialog.locator('.alert')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Submit fix' })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(dialog).toHaveCount(0);

    // Nothing was marked, deleted or searched, and no request holds the episode.
    expect(await stubArrCalls()).toEqual([]);
    await page.reload();
    await expandSeason(page, 'Season 1');
    await expect(row.getByRole('button', { name: 'Fix' })).toBeVisible();
    await resetStubArr();
  });

  // OP1559 (Ghosts S06E03) — a search that brought nothing says so and lets the viewer try again; one whose result is
  // not known says that instead, and neither the page nor the server starts a second search for the episode.
  for (const search of [
    { result: 'none', proved: true, episodeId: 50108, episode: 'S01E08 · Chapter 8', chip: 'No download' },
    { result: 'silent', proved: false, episodeId: 50109, episode: 'S01E09 · Chapter 9', chip: 'Not confirmed' },
  ] as const) {
    test(`a viewer's episode fix whose search ${search.proved ? 'brought nothing says it was not fixed and can be retried' : 'result is unknown says to check back and starts nothing twice'}`, async ({
      page,
    }) => {
      test.setTimeout(180_000);
      await resetStubArr();
      await stageEpisodeSearch({});
      await signIn(page, 'member');
      const mediaItemId = await openSeries(page);
      await expandSeason(page, 'Season 1');
      const row = page.locator('.child-row').filter({ hasText: search.episode });
      await row.getByRole('button', { name: 'Fix' }).click();
      const dialog = page.getByRole('dialog', { name: 'Fix Breaking Prod' });
      await dialog.getByRole('radio', { name: 'Wrong version or quality' }).check();
      const created = page.waitForResponse((res) => res.url().includes('/fix.create'));
      await dialog.getByRole('button', { name: 'Submit fix' }).click();
      const live = dialog.locator('.action-progress');
      await expect(live).toContainText('Searching for a release…', { timeout: 15_000 });
      await expect(live.getByRole('button', { name: 'Search again' })).toHaveCount(0);
      const fixRequestId = /"id":"([0-9a-f-]{36})"/.exec(await (await created).text())![1]!;

      await stageEpisodeSearch({ result: search.result });
      await expect(live.locator('.phase-chip')).toHaveText(search.chip, { timeout: 40_000 });
      if (search.proved) {
        await expect(live).toContainText('This episode was not fixed.');
        await expect(live).toContainText('Your current file was not changed.');
        // The retry waits until the server has saved the end (its checks run at 1, 8, 30 and 75 seconds).
        const searchAgain = live.getByRole('button', { name: 'Search again' });
        await expect(searchAgain).toBeVisible({ timeout: 90_000 });
        await stageEpisodeSearch({});
        const retried = page.waitForResponse((res) => res.url().includes('/fix.forceSearch'));
        await searchAgain.click();
        expect((await retried).ok()).toBe(true);
        await expect(live).toContainText('Searching for a release…');
      } else {
        await expect(live).toContainText('A new copy may still arrive, so check back later.');
        await expect(live).not.toContainText('not fixed');
        await expect(live).not.toContainText(/no release|nothing/i);
        await expect(live.getByRole('button', { name: 'Search again' })).toHaveCount(0);
      }

      // The episode's row after a fresh load: free to report again, or held with no action to press.
      await dialog.getByRole('button', { name: 'Done' }).click();
      await page.reload();
      await expandSeason(page, 'Season 1');
      await expect(row).toContainText('On disk');
      if (search.proved) {
        await expect(row.getByRole('button', { name: 'Fix' })).toBeVisible({ timeout: 20_000 });
      } else {
        await expect(row.locator('.phase-chip')).toHaveText(search.chip, { timeout: 20_000 });
        // The sentence comes with the first load after the server has saved the end (its checks run at 1, 8, 30 and 75 seconds).
        const note = row.getByTestId('held-fix-note');
        await expect(async () => {
          await page.reload();
          await expandSeason(page, 'Season 1');
          await expect(note).toBeVisible({ timeout: 4_000 });
        }).toPass({ timeout: 90_000, intervals: [5_000] });
        await expect(note).toContainText('A new copy may still arrive, so check back later.');
        await expect(row.locator('.phase-chip')).toHaveText(search.chip, { timeout: 20_000 });
        await expect(row.getByRole('button')).toHaveCount(0);
        const second = await page.request.post('/api/trpc/fix.create', {
          data: { mediaItemId, targetChildId: search.episodeId, reason: 'wont_play_corrupt' },
        });
        expect(second.status()).toBe(409);
        expect(await second.text()).toContain('FIX_ALREADY_OPEN');
        // Leave no open row behind for later specs.
        expect((await page.request.post('/api/trpc/fix.close', { data: { fixRequestId } })).ok()).toBe(true);
      }

      // One search, plus the one the viewer asked for, and the file on disk was never touched.
      const calls = await stubArrCalls();
      expect(calls.map((c) => `${c.method} ${c.path.replace(/\d+$/, 'N')}`)).toEqual([
        'POST /history/failed/N',
        'POST /command',
        ...(search.proved ? ['POST /command'] : []),
      ]);
      expect(calls.filter((c) => c.path === '/command').map((c) => c.body)).toEqual(
        Array(search.proved ? 2 : 1).fill({ name: 'EpisodeSearch', episodeIds: [search.episodeId] }),
      );
    });
  }

  test('the fix dialog rides to the completed terminal, the re-armed button allows a REAL second fix, and My Fixes rows are live', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await resetStubArr();
    await signIn(page, 'admin');
    const mediaItemId = await openMovie(page);

    // Fix #1: watch it through to the terminal INSIDE the dialog.
    const actions = page.locator('.detail-head__actions');
    await actions.getByRole('button', { name: 'Fix' }).click();
    const dialog = page.getByRole('dialog', { name: 'Fix The Fixture' });
    await dialog.getByRole('radio', { name: "Won't play / corrupt" }).check();
    await dialog.getByRole('button', { name: 'Submit fix' }).click();
    const live = dialog.locator('.action-progress');
    await expect(live).toContainText('Searching for a release…', { timeout: 15_000 });

    await stageQueue([
      {
        id: 92,
        movieId: STUB_MOVIE_ID,
        status: 'downloading',
        trackedDownloadStatus: 'ok',
        trackedDownloadState: 'downloading',
        size: 2_000_000_000,
        sizeleft: 1_100_000_000, // 45%
        estimatedCompletionTime: new Date(Date.now() + 9 * 60_000).toISOString(),
        title: 'The.Fixture.2022.REPACK.1080p.WEB-DL',
      },
    ]);
    await expect(live).toContainText('Downloading, 45%');

    await stageQueue([]);
    ingestImport(mediaItemId, 'radarr');
    await expect(live).toContainText('Done. The new copy is in.', { timeout: 20_000 });
    await expect(live.locator('.phase-chip')).toHaveAttribute('data-phase', 'completed');
    await dialog.getByRole('button', { name: 'Done' }).click();

    // The completed fix re-armed the header — and a SECOND fix actually goes through
    // (the anti-mashing lock is a live gate, not a dead end).
    await actions.getByRole('button', { name: 'Fix' }).click();
    await dialog.getByRole('radio', { name: "Won't play / corrupt" }).check();
    await dialog.getByRole('button', { name: 'Submit fix' }).click();
    await expect(live).toContainText('Searching for a release…', { timeout: 15_000 });
    await dialog.getByRole('button', { name: 'Done' }).click();

    // My Fixes: the in-flight row carries the LIVE chip; stage a download and the
    // compact meter percent ticks in the table.
    await stageQueue([
      {
        id: 93,
        movieId: STUB_MOVIE_ID,
        status: 'downloading',
        trackedDownloadStatus: 'ok',
        trackedDownloadState: 'downloading',
        size: 2_000_000_000,
        sizeleft: 760_000_000, // 62%
        title: 'The.Fixture.2022.PROPER.1080p.WEB-DL',
      },
    ]);
    await page.goto('/library');
    await page.getByRole('tab', { name: 'My Fixes' }).click();
    const rows = page.locator('.admin-table tbody tr').filter({ hasText: 'The Fixture' });
    const liveRow = rows.first(); // newest first — the open fix
    await expect(liveRow.locator('.phase-chip')).toHaveAttribute('data-phase', 'downloading', {
      timeout: 15_000,
    });
    await expect(liveRow.locator('.phase-chip')).toContainText('62%');
    // The completed fix keeps its static badge — terminal rows are never polled.
    await expect(rows.nth(1)).toContainText('Completed');

    // Close the loop so no open row leaks into later specs.
    await stageQueue([]);
    ingestImport(mediaItemId, 'radarr');
    await expect(liveRow.locator('.phase-chip')).toHaveAttribute('data-phase', 'completed', {
      timeout: 20_000,
    });
  });

  test('a Force Search that finds nothing lands the honest nothing_found terminal with a working retry', async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await resetStubArr(); // queue stays EMPTY — nothing is ever found
    await signIn(page, 'admin');
    await openMovie(page);

    const actions = page.locator('.detail-head__actions');
    await actions.getByRole('button', { name: 'Force Search' }).click();
    const dialog = page.getByRole('dialog', { name: 'Force search The Fixture' });
    await dialog.getByRole('button', { name: 'Force search' }).click();

    const live = dialog.locator('.action-progress');
    await expect(live).toContainText('Searching for a release…', { timeout: 15_000 });

    // While the search is live, the header's Force Search is locked behind the chip.
    await expect(actions.locator('.phase-chip')).toBeVisible();
    await expect(actions.getByRole('button', { name: 'Force Search' })).toHaveCount(0);

    // Wait out the (test-shortened, 30 s) found-nothing window: the never-stuck
    // terminal lands with plain-language copy and a retry.
    await expect(live).toContainText('No release found yet', { timeout: 60_000 });
    await expect(live.locator('.phase-chip')).toHaveAttribute('data-phase', 'nothing_found');
    const retry = live.getByRole('button', { name: 'Search again' });
    await expect(retry).toBeVisible();

    // Retry re-issues the SAME search (a real second command) and re-opens the window.
    await retry.click();
    await expect(live).toContainText('Searching for a release…', { timeout: 15_000 });
    const commands = (await stubArrCalls()).filter((c) => c.path === '/command');
    expect(commands).toHaveLength(2);
    expect(commands[0]!.body).toEqual(commands[1]!.body);
    await dialog.getByRole('button', { name: 'Done' }).click();
  });

  test('a season Force Search cascades per-child phases (roll-up), headline = least advanced', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await resetStubArr();
    await signIn(page, 'admin');
    await openSeries(page);

    const season2 = page.locator('.season').filter({ hasText: 'Season 2' });
    await season2.locator('.season__head').getByRole('button', { name: 'Force Search' }).click();
    const dialog = page.getByRole('dialog', { name: 'Force search Breaking Prod' });
    await dialog.getByRole('button', { name: 'Force search' }).click();
    await expect(dialog).toContainText('Force Search asked for', { timeout: 15_000 });
    // The search finds a copy of S02E02; S02E01 has nothing yet. (A copy found before the press is left out: OP1563.)
    await stageQueue([
      {
        id: 94,
        seriesId: STUB_SERIES_ID,
        episodeId: SEASON2_MISSING_EPISODE_ID,
        seasonNumber: 2,
        status: 'downloading',
        trackedDownloadStatus: 'ok',
        trackedDownloadState: 'downloading',
        size: 800_000_000,
        sizeleft: 400_000_000, // 50%
        title: 'Breaking.Prod.S02E02.1080p.WEB-DL',
      },
    ]);

    // The roll-up expands per child: the downloading episode shows its own meter+pct,
    // the quiet one is still searching — and the HEADLINE is the least-advanced child.
    const live = dialog.locator('.action-progress');
    await expect(live).toBeVisible({ timeout: 15_000 });
    const rollupRows = live.locator('.rollup__row');
    await expect(rollupRows).toHaveCount(2, { timeout: 15_000 });
    const e1 = rollupRows.filter({ hasText: 'S02E01 · Return' });
    const e2 = rollupRows.filter({ hasText: 'S02E02 · Reckoning' });
    await expect(e2.locator('.phase-chip')).toHaveAttribute('data-phase', 'downloading');
    await expect(e2.locator('.phase-chip')).toContainText('50%');
    await expect(e1.locator('.phase-chip')).toHaveAttribute('data-phase', 'searching');
    await expect(live.locator('.action-progress__head .phase-chip')).toHaveAttribute(
      'data-phase',
      'searching',
    );
    await dialog.getByRole('button', { name: 'Done' }).click();

    // The season header slot carries the live headline chip while in flight.
    await expect(season2.locator('.season__actions .phase-chip')).toBeVisible();

    // Clean the stage for later specs.
    await stageQueue([]);
  });
});
