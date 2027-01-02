// DESIGN-057. Navigate one Playwright Page as if the browser had activated a notification.
// The harness tests page behavior only. No subscription or delivery service is involved.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { NotifyOutboxEventType } from '@hnet/db';
import { renderHomeScreenNotification } from '@hnet/domain/notify-home-screen';
import { expectViewportFit, signIn, SIGN_IN_BUTTON } from './support/helpers';

const PREVIEW = '/e2e/phone-notifications';
const HEADING = 'Notifications on this phone';
const TICKET = '00000000-0000-4000-8000-000000000123';

function destination(eventType: NotifyOutboxEventType, payload: Record<string, unknown> = {}) {
  const candidate = renderHomeScreenNotification(
    { channel: 'pushover', eventType, payload },
    'UTC',
  );
  if (!candidate) throw new Error('Expected a navigation target');
  const target = new URL(candidate.navigate);
  expect(target.origin).toBe('https://app.invalid');
  return target.pathname + target.search + target.hash;
}

const trash = {
  tv: destination('batch_created', { mediaKind: 'tv' }),
  movies: destination('batch_created', { mediaKind: 'movie' }),
};

async function expectTrash(page: Page, tab: keyof typeof trash) {
  await expect(page).toHaveURL(`/trash?tab=${tab}`);
  await expect(page.getByRole('tab', { selected: true })).toHaveId(`trashtab-${tab}`);
  await expect(page.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', `trashtab-${tab}`);
  await expect(page.getByRole('searchbox', { name: 'Search the pending list' })).toHaveValue('');
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

test('the same window goes from TV to Movies and back to TV', async ({ page }) => {
  await signIn(page, 'admin');
  for (const tab of ['tv', 'movies', 'tv'] as const) {
    await page.goto(trash[tab]);
    await expectTrash(page, tab);
  }
});

test('navigating to TV leaves Start a batch unconfirmed and sends no Trash mutation', async ({
  page,
}) => {
  await signIn(page, 'admin');
  await page.goto(trash.movies);
  await expectTrash(page, 'movies');

  // Queries use GET. A tRPC mutation uses POST and may share a batch with other procedures.
  const writes: string[] = [];
  page.context().on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path.startsWith('/api/trpc/') && path.includes('trash.')) {
      writes.push(path);
    }
  });
  await page.getByTestId('batch-start').click();
  await expect(page.getByTestId('batch-start-modal')).toBeVisible();
  await expect(page.getByTestId('batch-start-submit')).toBeEnabled();

  await page.goto(trash.tv);
  await expectTrash(page, 'tv');
  expect(writes).toEqual([]);
});

for (const tab of ['movies', 'tv'] as const) {
  test(`navigating to ${tab} clears the search and closes the Genre filter editor`, async ({
    page,
  }) => {
    await signIn(page, 'admin');
    await page.goto('/trash');
    await expect(page.getByRole('tab', { name: 'Overview', selected: true })).toBeVisible();
    await page.getByRole('tab', { name: tab === 'movies' ? 'TV' : 'Movies' }).click();
    await page.getByRole('searchbox', { name: 'Search the pending list' }).fill('sample');
    await expect(page).toHaveURL(/q=sample/);
    await page.getByTitle('Edit the Genre filter').click();
    await expect(page.getByRole('dialog', { name: 'Edit the Genre filter' })).toBeVisible();

    await page.goto(trash[tab]);
    await expectTrash(page, tab);
  });

  test(`an expired session returns to ${tab} through stub sign-in`, async ({ page }) => {
    await signIn(page, 'admin');
    // Leave the browser cookie intact and expire just its backing row.
    const response = await page.request.get('/api/auth/get-session');
    expect(response.ok()).toBe(true);
    const { session } = await response.json();
    const expiry = spawnSync(join(process.cwd(), 'node_modules/.bin/tsx'), [
      'e2e/support/expire-session.ts',
      session.id,
    ]);
    expect(expiry.status, 'expire the fixture session').toBe(0);

    await page.goto(trash[tab]);
    await expect(page).toHaveURL(`/login?next=${encodeURIComponent(trash[tab])}`);
    // The sign-in button may render before hydration (support/helpers.ts).
    await expect(async () => {
      if (new URL(page.url()).pathname === '/login') {
        await page.getByRole('button', { name: SIGN_IN_BUTTON }).click({ timeout: 2_000 });
      }
      await page.waitForURL(trash[tab], { timeout: 5_000 });
    }).toPass({ timeout: 20_000, intervals: [250, 500, 1_000] });
    await expectTrash(page, tab);
  });
}

test('a SMART event opens Hardware', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto(destination('smart_recovered'));
  await expect(page).toHaveURL('/metrics?tab=hardware');
  await expect(page.getByRole('tab', { name: 'Hardware', selected: true })).toBeVisible();
  await expect(page.getByTestId('metrics-hardware')).toBeVisible();
});

test('Helpdesk looks up the exact ticket and falls back to Bulletin for a bad id', async ({
  page,
}) => {
  await signIn(page, 'admin');
  // A synthetic UUID with no ticket exercises the real detail query and stale-link page.
  const detail = page.waitForRequest((req) => req.url().includes('communication.tickets.detail'));
  await page.goto(destination('ticket_created', { ticketId: TICKET }));
  await expect(page).toHaveURL(`/bulletin/ticket/${TICKET}`);
  expect((await detail).url()).toContain(TICKET);
  await expect(page.getByTestId('ticket-not-found')).toBeVisible();

  await page.goto(destination('ticket_created', { ticketId: '//host' }));
  await expect(page).toHaveURL('/bulletin');
  await expect(page.getByRole('tab', { selected: true })).toHaveId('bulletintab-helpdesk');
});

test('only the fixture links its standalone manifest and a browser tab hides the card', async ({
  page,
}) => {
  await page.goto('/login');
  const link = page.locator('link[rel="manifest"]');
  await expect(link).toHaveCount(0);
  await page.goto(PREVIEW);
  await expect(link).toHaveCount(1);
  const manifest = await link.evaluate(async (element) => {
    const response = await fetch((element as HTMLLinkElement).href);
    return response.json();
  });
  const origin = new URL(page.url()).origin;
  expect(manifest).toMatchObject({
    start_url: origin + '/trash',
    scope: origin + '/',
    display: 'standalone',
  });
  await expect(page.getByRole('heading', { name: HEADING })).toHaveCount(0);
});

for (const theme of ['light', 'dark'] as const) {
  test(`standalone preview at 390px in ${theme} mode`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript((mode) => {
      if (mode === 'light') {
        Object.defineProperty(navigator, 'standalone', { value: true });
      } else {
        const media = window.matchMedia.bind(window);
        window.matchMedia = (query) =>
          media(query === '(display-mode: standalone)' ? 'all' : query);
      }
    }, theme);
    await page.goto(PREVIEW);
    await expect(page.locator('html')).toHaveAttribute('data-theme', `hnet-${theme}`);
    await expect(page.getByRole('heading', { name: HEADING })).toBeVisible();
    const toggle = page.getByRole('switch', { name: 'Trash alerts' });
    await expect(toggle).toBeDisabled();
    await expect(toggle).not.toBeChecked();
    await expectViewportFit(page);
    await page.evaluate(() => document.fonts.ready);
    await page.getByRole('main').screenshot({ path: testInfo.outputPath(`phone-${theme}.png`) });
  });
}
