// DESIGN-056 D-10 — the owner's own steps against the REAL Open Library (2026-12-28): open the link signed out, sign
// in, search "Foundation" with no author. Everything else is the local stack, so nobody's data is touched. Skipped
// unless asked for:
//   HNET_LIVE_OPENLIBRARY=1 pnpm --filter web e2e book-lists-live.spec.ts
import { expect, test } from '@playwright/test';
import { selectStubUser, SIGN_IN_BUTTON } from './support/helpers';

test.skip(process.env.HNET_LIVE_OPENLIBRARY !== '1', 'asks the real Open Library');

test('the link, the sign-in, then real books', async ({ page }) => {
  test.setTimeout(180_000);
  await selectStubUser('admin');
  await page.goto('/integrations/book-lists');
  await expect(async () => {
    if (new URL(page.url()).pathname === '/login')
      await page.getByRole('button', { name: SIGN_IN_BUTTON }).click({ timeout: 2_000 });
    await page.waitForURL('/integrations/book-lists', { timeout: 5_000 });
  }).toPass({ timeout: 30_000 });

  for (const [words, work, title] of [
    ['Foundation', 'OL46125W', 'Foundation'],
    ['Educated', 'OL18139176W', 'Educated'],
    ['Stephen King', 'OL81613W', 'It'],
  ] as const) {
    const started = Date.now();
    await page.getByTestId('book-search-words').fill(words);
    await page.getByTestId('book-search-go').click();
    const row = page.locator(`[data-testid="book-row"][data-work="${work}"]`);
    await expect(row).toContainText(title, { timeout: 30_000 });
    await expect(page.getByTestId('book-search-status')).toHaveText(/^\d+ books found$/);
    console.log(`live search "${words}": ${Date.now() - started} ms`);
    await page.screenshot({
      path: `test-results/live-${words.replace(' ', '-').toLowerCase()}.png`,
    });
  }
});
