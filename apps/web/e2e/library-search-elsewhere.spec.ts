// DESIGN-026 D-12: a Library search that finds nothing in the open tab says which other tabs have it, and when none do
// it offers to request it. Read-only: no spec state is changed here.
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './support/helpers';

const searchBox = (page: Page) => page.getByLabel('Search the library');

test('an empty search points at the tab that has the title and keeps the search', async ({
  page,
}) => {
  await signIn(page, 'member');
  const asked: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('library.searchCounts')) asked.push(r.url());
  });

  // A search that finds something asks nothing more.
  await page.goto('/library?tab=movies&view=flat');
  await searchBox(page).fill('stub runner');
  await expect(page).toHaveURL(/q=stub/);
  await expect(page.locator('.poster-card')).toHaveCount(1);
  expect(asked).toHaveLength(0);

  // "Breaking Prod" is a TV show. From Movies the empty state says so, with the count.
  await searchBox(page).fill('breaking');
  const empty = page.getByTestId('search-empty');
  await expect(empty).toContainText('Nothing in Movies matches “breaking”.');
  const tv = empty.getByRole('link', { name: 'TV (1 match)' });
  await expect(tv).toBeVisible();
  // One question for the whole search, not one per letter.
  expect(asked).toHaveLength(1);

  await tv.click();
  await expect(page).toHaveURL(/tab=tv/);
  await expect(page).toHaveURL(/q=breaking/);
  await expect(searchBox(page)).toHaveValue('breaking');
  await expect(page.locator('.poster-card').filter({ hasText: 'Breaking Prod' })).toHaveCount(1);

  // The link is a normal page step, so Back returns to the empty search.
  await page.goBack();
  await expect(page.getByTestId('search-empty')).toContainText('Nothing in Movies');
});

test('a search no tab can answer offers to request the title', async ({ page }) => {
  await signIn(page, 'member');
  await page.goto('/library?tab=movies&view=flat&q=zzz%20no%20such%20title');
  const request = page.getByTestId('search-request');
  await expect(request.getByRole('link', { name: 'Request a movie or show' })).toHaveAttribute(
    'href',
    'https://overseerr.haynesnetwork.com/search?query=zzz%20no%20such%20title',
  );
  await expect(page.getByTestId('search-elsewhere')).toHaveCount(0);
});

test('typing in the YouTube tab puts the search in the address', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/library?tab=youtube');
  const box = page.getByLabel('Search YouTube');
  await box.fill('breaking');
  await expect(page).toHaveURL(/tab=youtube&q=breaking/);
  await expect(
    page.getByTestId('search-empty').getByRole('link', { name: 'TV (1 match)' }),
  ).toBeVisible();

  // Opening that address fills the box, and clearing the box clears the address.
  await page.reload();
  await expect(box).toHaveValue('breaking');
  await box.fill('');
  await expect(page).not.toHaveURL(/q=/);
});
