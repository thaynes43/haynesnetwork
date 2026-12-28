// ADR-127 / DESIGN-056 D-08, D-09 (PLAN-092 S3) end to end — find a book, save it, ask for one format. Open Library,
// Google Books and LazyLibrarian are all local stubs; the hourly pass runs as the real `goodreads-sync` subprocess.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { readRuntimeEnv } from './support/env';
import {
  armAndConfirm,
  expectViewportFit,
  openUserMenu,
  selectStubUser,
  signIn,
  SIGN_IN_BUTTON,
} from './support/helpers';
import { STUB_USERS } from './support/stub-oidc';

const MOON = 'OL100W';
const COVER =
  '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="3"><rect width="2" height="3"/></svg>';

function run(script: string, ...args: string[]): void {
  const result = spawnSync(
    join(process.cwd(), 'node_modules', '.bin', 'tsx'),
    [join(process.cwd(), script), ...args],
    { env: { ...process.env, ...readRuntimeEnv() }, encoding: 'utf8', cwd: process.cwd() },
  );
  expect(result.status, result.stderr || script).toBe(0);
}
const post = (url: string, body?: unknown) =>
  fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
const openLibrary = (mode: string) =>
  post(`${readRuntimeEnv().OPENLIBRARY_BASE_URL}/_stub/state`, { mode });
async function calls(base: string): Promise<Array<Record<string, unknown>>> {
  return ((await (await fetch(`${base}/_stub/calls`)).json()) as { calls: never[] }).calls;
}

const row = (page: Page, work = MOON): Locator =>
  page.locator(`[data-testid="book-row"][data-work="${work}"]`);
const tab = async (page: Page, name: 'find' | 'lists' | 'requests') => {
  await page.getByTestId(`bl-tab-${name}`).click();
  await expect(page.getByTestId(`bl-tab-${name}`)).toHaveAttribute('aria-selected', 'true');
};
async function search(page: Page, words: string, author = ''): Promise<void> {
  await page.getByTestId('book-search-words').fill(words);
  await page.getByTestId('book-search-author').fill(author);
  await page.getByTestId('book-search-go').click();
}
async function open(page: Page, path = '/integrations/book-lists'): Promise<void> {
  await page.route('https://covers.openlibrary.org/**', (route) =>
    route.fulfill({ contentType: 'image/svg+xml', body: COVER }),
  );
  await page.goto(path);
  await expect(page.getByRole('heading', { name: 'Book lists' })).toBeVisible();
}

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  const env = readRuntimeEnv();
  await post(`${env.OPENLIBRARY_BASE_URL}/_stub/reset`);
  await post(`${env.STUB_LAZYLIBRARIAN_URL}/_stub/reset`);
});

test('a role without Integrations is refused', async ({ page }) => {
  await signIn(page, 'fresh-member');
  await page.goto('/integrations/book-lists');
  await expect(page.getByTestId('integrations-unavailable')).toBeVisible();
  const refused = await page.request.get('/api/trpc/bookLists.lists');
  expect(refused.status()).toBe(403);
});

test('a link to the page comes back to it after sign-in', async ({ page }) => {
  await selectStubUser('admin');
  await page.goto('/integrations/book-lists?tab=find');
  await expect(page).toHaveURL(/\/login\?next=%2Fintegrations%2Fbook-lists%3Ftab%3Dfind$/);
  await expect(async () => {
    if (new URL(page.url()).pathname === '/login')
      await page.getByRole('button', { name: SIGN_IN_BUTTON }).click({ timeout: 2_000 });
    await page.waitForURL('/integrations/book-lists?tab=find', { timeout: 5_000 });
  }).toPass({ timeout: 30_000, intervals: [250, 500, 1_000] });
  await expect(page.getByRole('heading', { name: 'Book lists' })).toBeVisible();
});

test('a crafted return address never leaves the site', async ({ page }) => {
  await signIn(page, 'admin');
  for (const next of ['https://evil.example/', '//evil.example/', '/\\evil.example']) {
    await page.goto(`/login?next=${encodeURIComponent(next)}`);
    await expect(page).toHaveURL('/');
  }
});

test('a title Open Library cannot answer as words is still found', async ({ page }) => {
  test.setTimeout(60_000);
  await signIn(page, 'admin');
  await open(page);
  await openLibrary('slow-words');
  try {
    await search(page, 'Paper Moon');
    // About 4 s, not the 10 s Open Library takes to give up on the words.
    await expect(row(page)).toContainText('The Paper Moon', { timeout: 9_000 });
  } finally {
    await openLibrary('ok');
  }
});

test('find by title and author, save, reload, then ask for the audiobook only', async ({
  page,
}) => {
  await signIn(page, 'admin');
  await openUserMenu(page);
  await page.getByRole('menuitem', { name: 'Integrations' }).click();
  await page.getByTestId('hub-card-book-lists').click();
  await expect(page).toHaveURL(/\/integrations\/book-lists/);
  await open(page);

  await search(page, 'Paper Moon', 'Alex Example');
  await expect(page.getByTestId('book-search-status')).toHaveText('1 book found');
  await expect(row(page)).toContainText('The Paper Moon');
  await expect(row(page)).toContainText('Alex Example · 2001');

  // Saving asks for nothing.
  await row(page).getByTestId('book-save').click();
  await expect(row(page).getByTestId('book-save')).toHaveText('Saved');
  await expect(row(page).getByTestId('request-ebook')).toBeVisible();
  await tab(page, 'requests');
  await expect(page.getByTestId('requests-empty')).toBeVisible();

  // The list is ours: it is there after a reload.
  await tab(page, 'lists');
  await page.reload();
  await expect(page.getByTestId('list-name')).toHaveValue('Want to read');
  await expect(row(page)).toBeVisible();

  // One format, one request, however often it is pressed; the box keeps its place.
  const audio = row(page).getByTestId('request-audiobook');
  await audio.scrollIntoViewIfNeeded();
  const before = await audio.boundingBox();
  await audio.dblclick();
  const state = row(page).getByTestId('format-audiobook');
  await expect(state).toHaveText('Audiobook: Looking for it');
  expect(await state.boundingBox()).toEqual(before);
  await expect(row(page).getByTestId('request-ebook')).toBeVisible();
  await tab(page, 'requests');
  await expect(page.getByTestId('book-row')).toHaveCount(1);
  await expect(page.getByTestId('format-audiobook')).toHaveText('Audiobook: Looking for it');
});

test('the hourly pass asks LazyLibrarian for that one format, once', async ({ page }) => {
  const ll = readRuntimeEnv().STUB_LAZYLIBRARIAN_URL!;
  const mine = async () => (await calls(ll)).filter((call) => call.id === 'gb-paper-moon');
  run('../../packages/sync/src/scripts/sync.ts', '--mode=goodreads-sync');
  const pushed = await mine();
  expect(pushed.map((call) => call.cmd)).toEqual(['addBook', 'queueBook', 'searchBook']);
  expect(pushed.slice(1).map((call) => call.type)).toEqual(['AudioBook', 'AudioBook']);
  run('../../packages/sync/src/scripts/sync.ts', '--mode=goodreads-sync');
  expect(await mine()).toEqual(pushed);

  await signIn(page, 'admin');
  await open(page, '/integrations/book-lists?tab=requests');
  await expect(page.getByTestId('format-audiobook')).toHaveText('Audiobook: Looking for it');
});

test('search by ISBN; a mistyped one is explained without asking Open Library', async ({
  page,
}) => {
  await signIn(page, 'admin');
  await open(page);
  await search(page, '978-0-306-40615-7');
  await expect(row(page)).toContainText('The Paper Moon');
  // The book already saved and asked for says so here too.
  await expect(row(page).getByTestId('book-save')).toHaveText('Saved');
  await expect(row(page).getByTestId('format-audiobook')).toHaveText('Audiobook: Looking for it');

  const asked = (await calls(readRuntimeEnv().OPENLIBRARY_BASE_URL)).length;
  await search(page, '978-0-306-40615-8');
  await expect(page.getByTestId('book-search-error')).toContainText('ISBN');
  expect((await calls(readRuntimeEnv().OPENLIBRARY_BASE_URL)).length).toBe(asked);
});

for (const mode of ['429', 'timeout'] as const)
  test(`a search outage (${mode}) never reads as "no books", and lists still work`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await signIn(page, 'admin');
    await open(page);
    await openLibrary(mode);
    try {
      await search(page, `never searched ${mode}`);
      await expect(page.getByTestId('book-search-unavailable')).toBeVisible({ timeout: 25_000 });
      await expect(page.getByTestId('book-search-empty')).toHaveCount(0);
      await tab(page, 'lists');
      await expect(row(page)).toBeVisible();
      await page.getByTestId('new-list-name').fill(`Outage ${mode}`);
      await page.getByTestId('new-list-create').click();
      await expect(page.getByTestId('list-name')).toHaveValue(`Outage ${mode}`);
      await armAndConfirm(page.getByTestId('list-delete'));
      await expect(page.getByTestId('list-name')).toHaveValue('Want to read');
    } finally {
      await openLibrary('ok');
    }
    await tab(page, 'find');
    await search(page, `still nothing ${mode}`);
    await expect(page.getByTestId('book-search-empty')).toBeVisible();
    await expect(page.getByTestId('book-search-unavailable')).toHaveCount(0);
  });

test('a second person sees none of it, and asking for an unsaved book saves it', async ({
  page,
}) => {
  await signIn(page, 'reader');
  run('e2e/support/seed-book-reader.ts', STUB_USERS.reader.email);
  await open(page, '/integrations/book-lists?tab=lists');
  await expect(page.getByTestId('lists-empty')).toBeVisible();
  await tab(page, 'requests');
  await expect(page.getByTestId('requests-empty')).toBeVisible();
  await tab(page, 'find');
  await search(page, 'paper moon');
  await expect(row(page).getByTestId('request-audiobook')).toBeVisible();
  await row(page).getByTestId('request-ebook').click();
  await expect(row(page).getByTestId('format-ebook')).toHaveText('Ebook: Looking for it');
  await expect(row(page).getByTestId('book-save')).toHaveText('Saved');
  await expect(row(page).getByTestId('request-audiobook')).toBeVisible();
});

test('a reply lost on the way back still leaves one request and a truthful button', async ({
  page,
}) => {
  await signIn(page, 'reader');
  await open(page, '/integrations/book-lists?tab=lists');
  let lost = 0;
  await page.route('**/api/trpc/bookLists.request?*', async (route) => {
    lost += 1;
    await route.fetch();
    await route.abort('connectionreset');
  });
  await row(page).getByTestId('request-audiobook').click();
  await expect(row(page).getByTestId('format-audiobook')).toHaveText('Audiobook: Looking for it');
  await expect(row(page)).not.toContainText('go through');
  expect(lost).toBe(1);
  await tab(page, 'requests');
  await expect(page.getByTestId('book-row')).toHaveCount(2);
});

test('removing the book and deleting the list keep the request', async ({ page }) => {
  await signIn(page, 'admin');
  await open(page, '/integrations/book-lists?tab=lists');
  await armAndConfirm(row(page).getByTestId('book-remove'));
  await expect(page.getByTestId('list-empty')).toBeVisible();
  await armAndConfirm(page.getByTestId('list-delete'));
  await expect(page.getByTestId('lists-empty')).toBeVisible();
  await tab(page, 'requests');
  await expect(row(page)).toContainText('The Paper Moon');
  await expect(row(page).getByTestId('format-audiobook')).toHaveText('Audiobook: Looking for it');
});

test('by keyboard, and with the book taken off its list in another tab', async ({
  page,
  context,
}) => {
  await signIn(page, 'admin');
  await open(page);
  await search(page, 'paper moon');
  const save = row(page).getByTestId('book-save');
  await save.press('Enter');
  await expect(save).toHaveText('Saved');
  await expect(save).toBeFocused();
  await expect(row(page).getByRole('status')).toHaveText('Saved to your list.');

  const other = await context.newPage();
  await open(other, '/integrations/book-lists?tab=lists');
  await armAndConfirm(row(other).getByTestId('book-remove'));
  await expect(other.getByTestId('list-empty')).toBeVisible();
  await other.close();

  await row(page).getByTestId('request-ebook').press('Enter');
  const state = row(page).getByTestId('format-ebook');
  await expect(state).toHaveText('Ebook: Looking for it');
  await expect(state).toBeFocused();
  await expect(row(page).getByRole('status')).toHaveText('Ebook requested.');
  await expect(save).toHaveText('Saved');
});

test('fits a phone and a desktop in every tab', async ({ page }) => {
  await signIn(page, 'reader');
  for (const size of [
    { width: 390, height: 844 },
    { width: 1280, height: 800 },
  ]) {
    await page.setViewportSize(size);
    await open(page);
    await search(page, 'paper moon');
    await expect(row(page)).toBeVisible();
    await expectViewportFit(page);
    for (const name of ['lists', 'requests'] as const) {
      await tab(page, name);
      await expect(row(page).first()).toBeVisible();
      await expectViewportFit(page);
    }
  }
});
