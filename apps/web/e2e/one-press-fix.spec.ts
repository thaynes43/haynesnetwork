// ADR-130 / DESIGN-055 D-16 step 3 (OpenProject #1615) end to end: a viewer presses Fix once on an episode that has a file.
// The real engine works against the domain tests' stand-in for Sonarr (support/one-press-show.ts, "Some Show"), pass by pass:
//   • a phone: a double press is one Fix; the progress, a reload in the middle, a second person, "Replaced", and nothing on
//     the page or in the dialog moves meanwhile;
//   • a desktop: three copies that are wrong end in an honest "couldn't fix", with one ticket, and the old file in place;
//   • Stop; every choice Fix used to ask for, under its own name; Force Search on an episode the Fix keeps back;
//   • a Seerr report about the episode lands on its row, and Fix answers it;
//   • a show that cannot be repaired says so at once, and offers no Fix after that;
//   • the switch off: today's Fix, before and after.
// The show, the switch and the reports are there for this file only.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { signIn } from './support/helpers';
import { readRuntimeEnv } from './support/env';
import type { PersonaName } from './support/stub-oidc';

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 900 };
const SEERR_REPORT = 990;
const tsx = join(process.cwd(), 'node_modules', '.bin', 'tsx');

interface ShowState {
  runs: Array<{ id: string; episode: number; state: string; ended: boolean; ticketId: string | null }>;
  files: Record<string, string | null>;
}

let show: ChildProcess;
let showUrl = '';

async function at(path: string, body: unknown = {}): Promise<ShowState> {
  const res = await fetch(showUrl + path, { method: 'POST', body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`one-press-show ${path}: ${await res.text()}`);
  return (await res.json()) as ShowState;
}

async function asAdmin(browser: Browser, run: (page: Page) => Promise<void>): Promise<void> {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await signIn(page, 'admin');
    await run(page);
  } finally {
    await context.close();
  }
}

/** The switch and the remedies that have an action of their own, on the admin card (audited, one Save). */
async function setSwitches(page: Page, on: boolean): Promise<void> {
  await page.goto('/admin/fixes');
  const card = page.locator('.repair-guide-settings');
  for (const name of [/Fix an episode with one press/, /Check the play before/, /Check the audio before/, /Move files onto the right episodes/]) {
    await card.getByRole('checkbox', { name }).setChecked(on);
  }
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(card.getByRole('status')).toHaveText('Saved.');
}

/** Put a report about S01E02 in the stub Seerr, or none, and mirror it. */
async function setReport(on: boolean, issueType = 1): Promise<void> {
  const env = readRuntimeEnv();
  const now = '2026-10-12T09:00:00.000Z';
  const by = { id: 3, email: 'fresh-member@example.test', plexUsername: 'stubfresh', username: null, displayName: 'stubfresh', userType: 1, permissions: 32, avatar: '/avatar.png' };
  const report = {
    id: SEERR_REPORT, issueType, status: 1, problemSeason: 1, problemEpisode: 2, createdAt: now, updatedAt: now, createdBy: by, modifiedBy: null,
    media: { id: 9990, downloadStatus: [], status: 5, mediaType: 'tv', tmdbId: 1, tvdbId: 1 },
    comments: [{ id: 9991, message: 'It stops after ten minutes', createdAt: now, updatedAt: now }],
  };
  await fetch(`${env.STUB_ARR_URL}/_stub/seerr-issues`, { method: 'POST', body: JSON.stringify({ issues: on ? [report] : [] }) });
  const sync = join(process.cwd(), '..', '..', 'packages', 'sync', 'src', 'scripts', 'sync.ts');
  const res = spawnSync(tsx, [sync, '--mode=seerr-issues'], { env: { ...process.env, ...env }, encoding: 'utf8' });
  expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
}

const row = (page: Page, n: number): Locator => page.locator('.child-row').filter({ hasText: `S01E0${n}` });
const dialog = (page: Page): Locator => page.getByTestId('one-press-fix');
const phase = (page: Page, is: string | RegExp) => expect(dialog(page)).toHaveAttribute('data-phase', is);

async function openShow(page: Page): Promise<void> {
  await page.goto('/library?tab=tv');
  await page.getByRole('tab', { name: 'TV' }).click();
  await page.locator('.media-card').filter({ hasText: 'Some Show' }).click();
  await page.waitForURL(/\/library\/[0-9a-f-]{36}$/);
  await openSeason(page);
}
async function openSeason(page: Page): Promise<void> {
  await page.locator('.season').first().locator('.season__title').click();
  await expect(row(page, 1)).toBeVisible();
}
async function newViewer(browser: Browser, who: PersonaName, viewport: { width: number; height: number }): Promise<Page> {
  const page = await (await browser.newContext({ viewport })).newPage();
  await signIn(page, who);
  return page;
}

/** Where each row stands and how tall it is, from the first one. */
const rows = (page: Page) =>
  page.locator('.child-row').evaluateAll((all) => {
    const top = all[0]!.getBoundingClientRect().top;
    return all.map((e) => [Math.round(e.getBoundingClientRect().top - top), Math.round(e.getBoundingClientRect().height)]);
  });
const dialogSize = async (page: Page) => {
  const b = (await page.locator('.modal').boundingBox())!;
  return [Math.round(b.width), Math.round(b.height)];
};
const noSidewaysScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

const STATUS = '**/api/trpc/fix.onePressStatus*';
const exactFix = (at: Locator): Locator => at.getByRole('button', { name: 'Fix', exact: true });
/** From the top of the page: where every row and its Force Search are. */
const places = (page: Page) =>
  page.locator('.child-row').evaluateAll((all) =>
    all.map((e) => {
      const at = (el: Element) => { const b = el.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top + window.scrollY), Math.round(b.width), Math.round(b.height)]; };
      return [...at(e), ...at([...e.querySelectorAll('button')].find((b) => b.textContent === 'Force Search')!)];
    }),
  );

test.describe.configure({ mode: 'serial', timeout: 90_000 });

test.describe('One-press Fix on an episode (ADR-130, DESIGN-055 D-16 step 3)', () => {
  test.beforeAll(async () => {
    show = spawn(tsx, ['e2e/support/one-press-show.ts'], { env: { ...process.env, ...readRuntimeEnv() }, stdio: ['ignore', 'pipe', 'inherit'] });
    showUrl = await new Promise<string>((resolve, reject) => {
      show.stdout!.on('data', (d: Buffer) => {
        const said = /^one-press-show (\S+)/m.exec(d.toString());
        if (said) resolve(said[1]!);
      });
      show.on('exit', (code) => reject(new Error(`one-press-show ended with ${String(code)}`)));
    });
  });

  test.afterAll(async ({ browser }) => {
    await asAdmin(browser, (page) => setSwitches(page, false));
    await setReport(false);
    const gone = new Promise((resolve) => show.on('exit', resolve));
    show.kill('SIGTERM');
    await gone;
  });

  test('with the switch off, Fix is the dialog it was', async ({ browser }) => {
    const page = await newViewer(browser, 'member', DESKTOP);
    await openShow(page);
    await expect(row(page, 3).getByRole('button', { name: /^More/ })).toHaveCount(0);
    await row(page, 3).getByRole('button', { name: 'Fix', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Fix Some Show' })).toContainText('Submit fix');
    await expect(dialog(page)).toHaveCount(0);
    await page.context().close();
    await asAdmin(browser, (admin) => setSwitches(admin, true));
  });

  for (const [on, size] of [[false, PHONE], [true, PHONE], [true, DESKTOP]] as const) {
    test(`Fix is not known to be on or off: no Fix on an episode, and a retry that moves nothing (then ${on ? 'on' : 'off'}, ${size.width})`, async ({ browser }) => {
      await asAdmin(browser, (page) => setSwitches(page, on));
      const page = await newViewer(browser, 'member', size);
      let answer = () => {};
      const held = new Promise<void>((resolve) => (answer = resolve));
      let broken = true;
      await page.route(STATUS, async (route) => {
        await held;
        await (broken ? route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : route.continue());
      });
      await page.goto('/library?tab=tv');
      await page.getByRole('tab', { name: 'TV' }).click();
      await page.locator('.media-card').filter({ hasText: 'Some Show' }).click();
      // The first answer is still on its way: no rows yet, so none can move and none has the old Fix.
      await expect(page.getByText('Loading episodes…')).toBeVisible();
      await page.waitForTimeout(1_000);
      await expect(page.locator('.season')).toHaveCount(0);
      answer();
      const line = page.getByTestId('one-press-unread');
      await expect(line).toContainText('Fix for single episodes can’t be loaded right now.');
      await openSeason(page);
      await expect(exactFix(page.locator('[data-episode-row]'))).toHaveCount(0);
      await expect(page.getByRole('button', { name: /^More/ })).toHaveCount(0);
      await expect(page.locator('[data-episode-row]').getByRole('button', { name: 'Force Search' })).toHaveCount(8);
      const before = await places(page);
      const again = line.getByRole('button', { name: 'Try again' });
      await again.click();
      await expect(again).toBeDisabled();
      expect(await places(page)).toEqual(before);
      await expect(again).toBeEnabled();
      expect(await places(page)).toEqual(before);
      broken = false;
      await again.click();
      await expect(exactFix(row(page, 1))).toBeVisible();
      await expect(again).toHaveCount(0);
      expect(await places(page)).toEqual(before);
      await exactFix(row(page, 1)).click({ trial: true });
      await expect(row(page, 1).getByRole('button', { name: /^More/ })).toHaveCount(on ? 1 : 0);
      await noSidewaysScroll(page);
      await page.context().close();
    });
  }

  test('phone: a double press is one Fix, seen through to "Replaced" with nothing moving', async ({ browser }) => {
    const page = await newViewer(browser, 'member', PHONE);
    await openShow(page);
    const before = await rows(page);
    await row(page, 3).getByRole('button', { name: 'Fix', exact: true }).dblclick();
    await phase(page, 'finding');
    const size = await dialogSize(page);
    await expect(dialog(page)).toContainText("Finding out what's wrong.");
    await expect(dialog(page).getByRole('radio').or(dialog(page).getByRole('checkbox'))).toHaveCount(0);
    expect((await at('/state')).runs).toHaveLength(1);

    await at('/pass', { until: 'downloading' });
    await at('/download', { left: 0.565 });
    await phase(page, 'downloading');
    await expect(dialog(page)).toContainText('43%');
    expect(await dialogSize(page)).toEqual(size);
    await noSidewaysScroll(page);
    await dialog(page).getByRole('button', { name: 'Close' }).click();
    await expect(row(page, 3).getByTestId('fix-chip')).toContainText('Downloading');
    expect(await rows(page)).toEqual(before);

    // Another person sees the same Fix, and cannot stop it.
    const other = await newViewer(browser, 'fresh-member', PHONE);
    await other.goto(page.url());
    await openSeason(other);
    await row(other, 3).getByTestId('fix-chip').click();
    await phase(other, 'downloading');
    await expect(dialog(other).getByRole('button', { name: 'Stop' })).toHaveCount(0);
    await other.context().close();

    // A reload in the middle has the row and the dialog back.
    await page.reload();
    await openSeason(page);
    await row(page, 3).getByTestId('fix-chip').click();
    await expect(dialog(page).getByRole('button', { name: 'Stop' })).toBeVisible();
    await at('/pass', { until: 'checking' });
    await phase(page, 'checking');
    await at('/pass', { until: 'exchanging' });
    await phase(page, 'swapping');
    await at('/pass');
    await expect(dialog(page).getByRole('button', { name: 'Stop' })).toHaveCount(0);
    const end = await at('/pass', { until: 'end' });
    await phase(page, 'completed');
    await expect(dialog(page)).toContainText('Replaced. Play it to make sure.');
    expect(await dialogSize(page)).toEqual(size);
    expect(end.runs[0]).toMatchObject({ state: 'completed', ticketId: null });
    expect(end.files.E03).toMatch(/^NEW/);
    await dialog(page).getByRole('button', { name: 'Done' }).click();
    await expect(row(page, 3).getByRole('button', { name: 'Fix', exact: true })).toBeVisible();
    expect(await rows(page)).toEqual(before);
    await page.reload();
    await openSeason(page);
    await expect(row(page, 3).getByTestId('one-press-note')).toContainText('Replaced.');
    await page.context().close();
  });

  test('desktop: when every copy is wrong it says so, keeps the old one and saves one ticket', async ({ browser }) => {
    const page = await newViewer(browser, 'member', DESKTOP);
    await openShow(page);
    await at('/show', { releases: 'wrong' });
    await row(page, 4).getByRole('button', { name: 'Fix', exact: true }).click();
    await phase(page, 'finding');
    const size = await dialogSize(page);
    await at('/pass', { until: 'rejecting' });
    await phase(page, 'another');
    await expect(dialog(page)).toContainText("That copy wasn't right. Trying another.");
    const end = await at('/pass', { until: 'end' });
    await phase(page, 'not_fixed');
    await expect(dialog(page)).toContainText("We couldn't fix this one. Your current copy is still there. We've told the staff.");
    expect(await dialogSize(page)).toEqual(size);
    expect(end.runs[0]).toMatchObject({ episode: 104, state: 'not_fixed', ticketId: expect.any(String) });
    expect(end.files.E04).toBe('FILE4');
    await page.goto('/bulletin');
    await expect(page.getByText(/Some Show S01E04/)).toHaveCount(1);
    await page.goto('/my-fixes');
    const mine = page.getByRole('row').filter({ hasText: 'S01E04' });
    await expect(mine).toContainText('Not fixed');
    await expect(mine).not.toContainText('Failed');
    await expect(page.getByRole('row').filter({ hasText: 'S01E03' })).toContainText('Replaced');
    await page.setViewportSize(PHONE);
    await expect(mine.locator('[data-label="Status"]')).toBeVisible();
    await expect(mine.locator('[data-label="Reason"]')).toBeHidden();
    await page.context().close();
    await at('/show', { releases: 'good' });
  });

  test('Stop, and Force Search on an episode the Fix keeps back', async ({ browser }) => {
    const page = await newViewer(browser, 'member', PHONE);
    await openShow(page);
    await row(page, 5).getByRole('button', { name: 'Fix', exact: true }).click();
    await phase(page, 'finding');
    await at('/pass', { until: 'downloading' });
    await phase(page, 'downloading');
    // While the engine is off nothing moves on it, and nothing on the page does.
    const moving = page.locator('.modal--fix').locator('.progress-meter__track--indeterminate, .phase-chip--pulse');
    await expect(moving.first()).toBeVisible();
    await at('/show', { engine: false });
    await phase(page, 'paused');
    await expect(moving).toHaveCount(0);
    await at('/show', { engine: true });
    await phase(page, 'downloading');
    await dialog(page).getByRole('button', { name: 'Close' }).click();

    await row(page, 7).getByRole('button', { name: 'Force Search' }).click();
    await expect(dialog(page)).toContainText('S01E07 · The Seventh Story isn’t searched while this one is being fixed.');
    await dialog(page).getByRole('button', { name: 'Stop' }).click();
    await phase(page, 'stopping');
    const end = await at('/pass', { until: 'end' });
    await phase(page, 'stopped');
    await expect(dialog(page)).toContainText('Stopped. Nothing was changed.');
    expect(end.runs[0]).toMatchObject({ episode: 105, state: 'stopped', ticketId: null });
    expect(end.files).toMatchObject({ E05: 'FILE5', E07: null });
    await page.context().close();
  });

  test('every choice Fix used to ask for has a name of its own', async ({ browser }) => {
    const page = await newViewer(browser, 'fresh-member', PHONE);
    await openShow(page);
    const before = await rows(page);
    const pick = async (name: string) => {
      await row(page, 6).getByRole('button', { name: /^More/ }).click();
      expect(await rows(page)).toEqual(before);
      await expect(page.getByRole('menuitem')).toHaveText(['Playback help', 'Audio language', 'Find subtitles', 'Move to another episode', 'Report a problem']);
      await page.getByRole('menuitem', { name }).click();
      await noSidewaysScroll(page);
      return page.getByRole('dialog', { name: `${name}: Some Show` });
    };
    for (const [name, shows] of [
      ['Playback help', 'Open our copy from one of these links'],
      ['Audio language', 'Which language did you want?'],
      ['Find subtitles', 'The video file is not touched.'],
      ['Move to another episode', 'Nothing moves until you confirm.'],
    ] as const) {
      const d = await pick(name);
      await expect(d).toContainText(shows);
      await d.getByRole('button', { name: 'Close' }).click();
    }
    const d = await pick('Report a problem');
    await d.getByRole('textbox').fill('The last two minutes have no sound.');
    await d.getByRole('button', { name: 'Send to the staff' }).click();
    await expect(d).toContainText('The staff have it.');
    expect((await at('/state')).runs.some((r) => !r.ended)).toBe(false);
    await page.context().close();
  });

  test('a Seerr report lands on its row, and Fix answers it', async ({ browser }) => {
    await setReport(true);
    const page = await newViewer(browser, 'fresh-member', DESKTOP);
    // While it is not known what Fix does here, the report opens nothing and has no Fix either.
    let broken = true;
    await page.route(STATUS, (route) => (broken ? route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : route.continue()));
    await page.goto(`/r/seerr/${SEERR_REPORT}`);
    await expect(page.getByTestId('one-press-unread')).toBeVisible();
    await expect(row(page, 2)).toBeInViewport();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('seerr-report').getByRole('button')).toHaveCount(0);
    broken = false;
    await page.goto(`/r/seerr/${SEERR_REPORT}`);
    await page.waitForURL(/\/library\/[0-9a-f-]{36}/);
    await expect(row(page, 2)).toBeInViewport();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByTestId('seerr-report').getByRole('button', { name: /Fix/ }).click();
    await phase(page, 'finding');
    await dialog(page).getByRole('button', { name: 'Stop' }).click();
    await at('/pass', { until: 'end' });
    await phase(page, 'stopped');
    await page.context().close();
  });

  test('a report about subtitles has Find subtitles in place of Fix', async ({ browser }) => {
    await setReport(true, 3);
    const page = await newViewer(browser, 'fresh-member', DESKTOP);
    await page.goto(`/r/seerr/${SEERR_REPORT}`);
    await page.waitForURL(/\/library\/[0-9a-f-]{36}/);
    await expect(row(page, 2)).toBeInViewport();
    await expect(page.getByTestId('seerr-report').getByRole('button')).toHaveText(/^Find subtitles/);
    await page.getByTestId('seerr-report').getByRole('button').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(dialog(page)).toHaveCount(0);
    expect((await at('/state')).runs.every((r) => r.ended)).toBe(true);
    await setReport(true);
    await page.context().close();
  });

  test("a setting of Sonarr's is one notice for everybody, and the admin card names it", async ({ browser }) => {
    await at('/show', { redownload: true });
    const page = await newViewer(browser, 'member', PHONE);
    await openShow(page);
    const before = (await at('/state')).runs.length;
    await exactFix(row(page, 1)).click();
    await expect(dialog(page)).toContainText("Fix isn't available right now. Try again later.");
    expect((await at('/state')).runs).toHaveLength(before);
    await asAdmin(browser, async (admin) => {
      await admin.goto('/admin/fixes');
      const needs = admin.getByTestId('one-press-needs').getByRole('listitem');
      await expect(needs).toHaveCount(5);
      await expect(needs.filter({ hasText: 'The repair engine' })).toContainText('On.');
      await expect(needs.filter({ hasText: 'The schedule' })).toContainText('Last worked on a Fix');
      await expect(needs.filter({ hasText: 'Sonarr’s settings' })).toContainText('Redownload Failed');
    });
    await at('/show', { redownload: false });
    await openShow(page);
    await expect(exactFix(row(page, 1))).toBeVisible();
    await page.context().close();
  });

  test('a show that cannot be repaired says so at once, and Fix is gone', async ({ browser }) => {
    const page = await newViewer(browser, 'member', PHONE);
    await openShow(page);
    await at('/show', { spares: false });
    await row(page, 1).getByRole('button', { name: 'Fix', exact: true }).click();
    await phase(page, 'cannot_fix');
    await expect(dialog(page)).toContainText("We can't fix episodes of this show by ourselves yet. Your current copy is still there. We've told the staff.");
    expect((await at('/state')).files.E01).toBe('FILE1');
    await page.reload();
    await openSeason(page);
    await expect(page.getByTestId('one-press-blocked')).toBeVisible();
    await expect(page.locator('[data-episode-row]').getByRole('button', { name: 'Fix', exact: true })).toHaveCount(0);
    await expect(row(page, 1).getByRole('button', { name: /^More/ })).toBeVisible();
    await page.context().close();
  });
});
