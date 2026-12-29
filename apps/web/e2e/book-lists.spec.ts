// ADR-127 / ADR-128 / DESIGN-056 D-08, D-09 (PLAN-092) end to end — find a book, save it, and request it: one press
// looks for both the ebook and the audiobook, and the book shows once. Open Library, Google Books and LazyLibrarian are
// all local stubs; the hourly pass runs as the real `goodreads-sync` subprocess.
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
import { STUB_OPENLIBRARY_DOCS } from './support/stub-openlibrary';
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

const ABC = 'OL200W';
const row = (page: Page, work = MOON): Locator =>
  page.locator(`[data-testid="book-row"][data-work="${work}"]`);
/** The row's own message line (a Remove button keeps a second, hidden status of its own). */
const note = (book: Locator): Locator => book.locator('p.bl-row__note');
/** The space a press must not change: the button's box, or the union of the states that replace it. */
async function boxOf(...locators: Locator[]) {
  const boxes = await Promise.all(locators.map((l) => l.boundingBox()));
  const xs = boxes.map((b) => b!.x);
  const ys = boxes.map((b) => b!.y);
  const right = Math.max(...boxes.map((b) => b!.x + b!.width));
  const bottom = Math.max(...boxes.map((b) => b!.y + b!.height));
  return { x: Math.min(...xs), y: Math.min(...ys), right, bottom };
}
function expectSameBox(
  after: Awaited<ReturnType<typeof boxOf>>,
  before: Awaited<ReturnType<typeof boxOf>>,
) {
  for (const side of ['x', 'y', 'right', 'bottom'] as const)
    expect(Math.abs(after[side] - before[side]), side).toBeLessThan(1);
}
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
    // Its books are ready when the words fail.
    await expect(row(page)).toContainText('The Paper Moon', { timeout: 15_000 });
  } finally {
    await openLibrary('ok');
  }
});

test('find by title and author, save, reload, then request the book: both formats, one row', async ({
  page,
}) => {
  await signIn(page, 'admin');
  await openUserMenu(page);
  await page.getByRole('menuitem', { name: 'Integrations' }).click();
  await page.getByTestId('hub-card-book-lists').click();
  await expect(page).toHaveURL(/\/integrations\/book-lists/);
  await open(page);
  await expect(page.getByTestId('book-request-rule')).toHaveText(
    'Request book looks for both the ebook and the audiobook, and each shows its own progress. If one is already in your library, it looks for the other only.',
  );

  await search(page, 'Paper Moon', 'Alex Example');
  await expect(page.getByTestId('book-search-status')).toHaveText('1 book found');
  await expect(row(page)).toContainText('The Paper Moon');
  await expect(row(page)).toContainText('Alex Example · 2001');

  // Saving asks for nothing. One button covers both formats; there is no ebook-only or audiobook-only choice.
  await row(page).getByTestId('book-save').click();
  await expect(row(page).getByTestId('book-save')).toHaveText('Saved');
  const press = row(page).getByTestId('request-book');
  await expect(press).toHaveText('Request book');
  await expect(press).toHaveAttribute('data-formats', 'ebook audiobook');
  await expect(row(page).getByRole('button', { name: /Request (ebook|audiobook)/ })).toHaveCount(0);
  await tab(page, 'requests');
  await expect(page.getByTestId('requests-empty')).toBeVisible();

  // The list is ours: it is there after a reload.
  await tab(page, 'lists');
  await page.reload();
  await expect(page.getByTestId('list-name')).toHaveValue('Want to read');
  await expect(row(page)).toBeVisible();

  // One press, however often it is pressed; the two states fill exactly the button's box.
  const button = row(page).getByTestId('request-book');
  await button.scrollIntoViewIfNeeded();
  const before = await boxOf(button);
  await button.dblclick();
  const ebook = row(page).getByTestId('format-ebook');
  const audio = row(page).getByTestId('format-audiobook');
  await expect(ebook).toHaveText('Ebook: Looking for it');
  await expect(audio).toHaveText('Audiobook: Looking for it');
  expectSameBox(await boxOf(ebook, audio), before);
  await expect(row(page).getByTestId('request-book')).toHaveCount(0);
  await expect(note(row(page))).toHaveText(
    'Requested. We’ll look for the ebook and the audiobook.',
  );
  await tab(page, 'requests');
  await expect(page.getByTestId('book-row')).toHaveCount(1);
  await expect(page.getByTestId('format-ebook')).toHaveText('Ebook: Looking for it');
  await expect(page.getByTestId('format-audiobook')).toHaveText('Audiobook: Looking for it');
  await expect(row(page)).toContainText(/Alex Example · Requested \w{3} \d{1,2}/);
  await expect(row(page).getByRole('button')).toHaveCount(0);
});

test('the hourly pass asks LazyLibrarian for both formats with one search, once', async ({
  page,
}) => {
  const ll = readRuntimeEnv().STUB_LAZYLIBRARIAN_URL!;
  const mine = async () => (await calls(ll)).filter((call) => call.id === 'gb-paper-moon');
  run('../../packages/sync/src/scripts/sync.ts', '--mode=goodreads-sync');
  const pushed = await mine();
  expect(pushed.map((call) => call.cmd)).toEqual([
    'addBook',
    'queueBook',
    'queueBook',
    'searchBook',
  ]);
  expect(
    pushed
      .filter((call) => call.cmd === 'queueBook')
      .map((call) => call.type)
      .sort(),
  ).toEqual(['AudioBook', 'eBook']);
  run('../../packages/sync/src/scripts/sync.ts', '--mode=goodreads-sync');
  expect(await mine()).toEqual(pushed);

  await signIn(page, 'admin');
  await open(page, '/integrations/book-lists?tab=requests');
  await expect(page.getByTestId('format-ebook')).toHaveText('Ebook: Looking for it');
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
  await expect(row(page).getByTestId('format-ebook')).toHaveText('Ebook: Looking for it');
  await expect(row(page).getByTestId('format-audiobook')).toHaveText('Audiobook: Looking for it');
  await expect(row(page).getByTestId('request-book')).toHaveCount(0);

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
  await row(page).getByTestId('request-book').click();
  await expect(row(page).getByTestId('format-ebook')).toHaveText('Ebook: Looking for it');
  await expect(row(page).getByTestId('format-audiobook')).toHaveText('Audiobook: Looking for it');
  await expect(row(page).getByTestId('book-save')).toHaveText('Saved');
  await tab(page, 'requests');
  await expect(page.getByTestId('book-row')).toHaveCount(1);
});

test('a reply lost on the way back still leaves one request and a truthful row', async ({
  page,
}) => {
  await signIn(page, 'reader');
  await open(page);
  await search(page, 'b / c');
  await row(page, ABC).getByTestId('book-save').click();
  await expect(row(page, ABC).getByTestId('book-save')).toHaveText('Saved');
  await tab(page, 'lists');
  let lost = 0;
  await page.route('**/api/trpc/bookLists.request?*', async (route) => {
    lost += 1;
    await route.fetch();
    await route.abort('connectionreset');
  });
  await row(page, ABC).getByTestId('request-book').click();
  await expect(row(page, ABC).getByTestId('format-ebook')).toHaveText('Ebook: Looking for it');
  await expect(row(page, ABC).getByTestId('format-audiobook')).toHaveText(
    'Audiobook: Looking for it',
  );
  await expect(row(page, ABC)).not.toContainText('go through');
  expect(lost).toBe(1);
  await tab(page, 'requests');
  // Two books, one row each, both formats in each.
  await expect(page.getByTestId('book-row')).toHaveCount(2);
  await expect(page.getByTestId('format-ebook')).toHaveCount(2);
  await expect(page.getByTestId('format-audiobook')).toHaveCount(2);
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
  await expect(row(page).getByTestId('format-ebook')).toHaveText('Ebook: Looking for it');
  await expect(row(page).getByTestId('format-audiobook')).toHaveText('Audiobook: Looking for it');
});

test('by keyboard, and with the book taken off its list in another tab', async ({
  page,
  context,
}) => {
  await signIn(page, 'admin');
  await open(page);
  await search(page, 'b / c');
  const save = row(page, ABC).getByTestId('book-save');
  await save.press('Enter');
  await expect(save).toHaveText('Saved');
  await expect(save).toBeFocused();
  await expect(note(row(page, ABC))).toHaveText('Saved to your list.');

  const other = await context.newPage();
  await open(other, '/integrations/book-lists?tab=lists');
  await armAndConfirm(row(other, ABC).getByTestId('book-remove'));
  await expect(other.getByTestId('list-empty')).toBeVisible();
  await other.close();

  await row(page, ABC).getByTestId('request-book').press('Enter');
  const state = row(page, ABC).getByTestId('format-ebook');
  await expect(state).toHaveText('Ebook: Looking for it');
  await expect(state).toBeFocused();
  await expect(note(row(page, ABC))).toHaveText(
    'Requested. We’ll look for the ebook and the audiobook.',
  );
  await expect(save).toHaveText('Saved');
});

test('a book with one format in the library looks for the other only, and says so', async ({
  page,
}) => {
  const env = readRuntimeEnv();
  const oliver = {
    key: '/works/OL300W',
    title: 'Oliver Twist',
    author_name: ['Charles Dickens'],
    first_publish_year: 1838,
    language: ['eng'],
    editions: { docs: [] },
  };
  await post(`${env.OPENLIBRARY_BASE_URL}/_stub/state`, {
    docs: [...STUB_OPENLIBRARY_DOCS, oliver],
  });
  try {
    // On a phone, where the longer message wraps: the shorter answer must not move the row's neighbours.
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, 'admin');
    await open(page);
    await search(page, 'Oliver Twist', 'Charles Dickens');
    const book = row(page, 'OL300W');
    // The stub Audiobookshelf holds its audiobook; admin has Books, so it links there.
    const held = book.getByTestId('format-audiobook');
    await expect(held).toHaveText('Audiobook: In your library');
    await expect(held).toHaveAttribute('href', /\/library\/books\/.+\?from=book-lists$/);
    const button = book.getByTestId('request-book');
    await expect(button).toHaveAttribute('data-formats', 'ebook');
    const onlyEbook = 'Your library has the audiobook, so Request book looks for the ebook only.';
    await expect(note(book)).toHaveText(onlyEbook);
    // The button says which format it looks for, through the row's message, and still while another message stands.
    await expect(button).toHaveAccessibleDescription(onlyEbook);
    await book.getByTestId('book-save').click();
    await expect(note(book)).toHaveText('Saved to your list.');
    await expect(button).toHaveAccessibleDescription(onlyEbook);
    await button.scrollIntoViewIfNeeded();
    const before = await boxOf(button);
    const rowBefore = await boxOf(book);
    await button.click();
    const ebook = book.getByTestId('format-ebook');
    await expect(ebook).toHaveText('Ebook: Looking for it');
    expectSameBox(await boxOf(ebook), before);
    expectSameBox(await boxOf(book), rowBefore);
    await expect(note(book)).toHaveText('Requested. We’ll look for the ebook.');
    await expect(held).toHaveText('Audiobook: In your library');
    await tab(page, 'requests');
    await expect(row(page, 'OL300W').getByTestId('format-audiobook')).toHaveText(
      'Audiobook: In your library',
    );
  } finally {
    await post(`${env.OPENLIBRARY_BASE_URL}/_stub/reset`);
  }
});

for (const [format, other, work, title] of [
  ['ebook', 'audiobook', 'OL600W', 'The Quiet Orchard'],
  ['audiobook', 'ebook', 'OL700W', 'The Long Harbour'],
] as const) {
  test(`an older ${format}-only request offers Request book for the ${other}, and one press adds it`, async ({
    page,
  }) => {
    const env = readRuntimeEnv();
    const Name = (f: string) => f[0]!.toUpperCase() + f.slice(1);
    await post(`${env.OPENLIBRARY_BASE_URL}/_stub/state`, {
      docs: [
        ...STUB_OPENLIBRARY_DOCS,
        {
          key: `/works/${work}`,
          title,
          author_name: ['Alex Example'],
          language: ['eng'],
          editions: { docs: [] },
        },
      ],
    });
    try {
      await signIn(page, 'admin');
      run(
        'e2e/support/seed-list-request.ts',
        STUB_USERS.admin.email,
        work,
        format,
        title,
        'Alex Example',
      );
      // My requests: the older format reads its request; the landed placeholder never reads as the other.
      await open(page, '/integrations/book-lists?tab=requests');
      await expect(row(page, work).getByTestId(`format-${format}`)).toHaveText(
        `${Name(format)}: Looking for it`,
      );
      await expect(row(page, work).getByTestId(`format-${other}`)).toHaveText(
        `${Name(other)}: not requested yet`,
      );
      await expect(row(page, work).getByRole('button')).toHaveCount(0);

      await tab(page, 'find');
      await search(page, title);
      const book = row(page, work);
      await expect(book.getByTestId(`format-${format}`)).toHaveText(
        `${Name(format)}: Looking for it`,
      );
      await expect(book.getByTestId(`format-${other}`)).toHaveCount(0);
      const button = book.getByTestId('request-book');
      await expect(button).toHaveAttribute('data-formats', other);
      await expect(note(book)).toHaveText(
        `The ${format} is already requested, so Request book adds the ${other}.`,
      );
      await button.scrollIntoViewIfNeeded();
      const before = await boxOf(button);
      await button.click();
      const added = book.getByTestId(`format-${other}`);
      await expect(added).toHaveText(`${Name(other)}: Looking for it`);
      expectSameBox(await boxOf(added), before);
      await expect(note(book)).toHaveText(`Requested. We’ll look for the ${other}.`);
      await tab(page, 'requests');
      await expect(row(page, work).getByTestId(`format-${other}`)).toHaveText(
        `${Name(other)}: Looking for it`,
      );
    } finally {
      await post(`${env.OPENLIBRARY_BASE_URL}/_stub/reset`);
    }
  });
}

test('an older server’s My requests answer during a rollout reads as no requests, and nothing breaks', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // Rewrite this person's real answer into the shape a pod from before ADR-128 sends: one entry per format, no `formats`.
  await page.route('**/api/trpc/**', async (route) => {
    const url = new URL(route.request().url());
    const names = decodeURIComponent(url.pathname.split('/api/trpc/')[1] ?? '').split(',');
    const at = names.indexOf('bookLists.requests');
    if (at < 0) return route.continue();
    const response = await route.fetch();
    const body = (await response.json()) as Array<{ result?: { data?: unknown } }>;
    const entries = (body[at]?.result?.data ?? []) as Array<{
      workKey: string;
      formats: Record<
        string,
        { requested: boolean; label: string | null; libraryItemId: string | null }
      >;
      [key: string]: unknown;
    }>;
    body[at] = {
      result: {
        data: entries.flatMap(({ formats, ...entry }) =>
          Object.entries(formats)
            .filter(([, slot]) => slot.requested)
            .map(([format, slot]) => ({
              ...entry,
              id: `${entry.workKey}-${format}`,
              format,
              label: slot.label,
              libraryItemId: slot.libraryItemId,
            })),
        ),
      },
    };
    await route.fulfill({ response, json: body });
  });
  await signIn(page, 'admin');
  await open(page, '/integrations/book-lists?tab=requests');
  await expect(page.getByTestId('requests-empty')).toBeVisible();
  await tab(page, 'find');
  await search(page, 'Paper Moon', 'Alex Example');
  // The row still reads its states from the search answer, and offers nothing it has already asked for.
  await expect(row(page).getByTestId('format-ebook')).toHaveText('Ebook: Looking for it');
  await expect(row(page).getByTestId('format-audiobook')).toHaveText('Audiobook: Looking for it');
  await expect(row(page).getByTestId('request-book')).toHaveCount(0);
  await tab(page, 'lists');
  await expect(page.getByRole('heading', { name: 'Book lists' })).toBeVisible();
  expect(errors).toEqual([]);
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
