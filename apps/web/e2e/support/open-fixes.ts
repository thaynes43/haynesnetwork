import { expect, type Page } from '@playwright/test';

/**
 * Close every open Fix on Breaking Prod (the admin escape hatch, the two-step ConfirmButton), so a spec that fixes or imports into
 * one of its seasons meets no open fix left by an earlier spec, and leaves none.
 */
export async function closeOpenFixes(page: Page): Promise<void> {
  await page.goto('/admin/fixes');
  // The list loads after the page: count the close buttons only once it is there (a row, or the empty state when this
  // spec runs alone on a fresh database).
  await expect(page.locator('.admin-table tbody tr').first().or(page.getByText(/^No fix requests/))).toBeVisible();
  const rows = page.locator('.admin-table tbody tr').filter({ hasText: 'Breaking Prod' });
  const close = rows.getByRole('button', { name: /Close the open fix/ });
  const confirm = rows.getByRole('button', { name: /Confirm closing the fix/ });
  const open = close.or(confirm);
  for (let i = 0; i < 10; i += 1) {
    const before = await open.count();
    if (before === 0) return;
    await close.first().click();
    await expect(confirm).toBeVisible();
    await page.waitForTimeout(350);
    await confirm.click();
    // ConfirmButton disarms immediately. Wait for the refreshed rows to show the persisted close.
    await expect.poll(() => open.count()).toBeLessThan(before);
  }
  await expect(open).toHaveCount(0);
}
