import { expect, type Page } from '@playwright/test';
import { SITES } from './sites';

/** The one-time code, which the development servers show on the page. */
export async function shownCode(page: Page): Promise<string> {
  const code = page.getByRole('status').filter({ hasText: /\d{6}/ }).locator('strong');
  await expect(code).toHaveText(/^\d{6}$/);
  return (await code.textContent())!;
}

/** The sign-in screen that the customer and Admin sites share. */
export async function signIn(page: Page, site: 'customer' | 'admin', phone: string, next: string) {
  await page.goto(`${SITES[site]}/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel('Mobile number').fill(phone);
  await page.getByRole('button', { name: 'Send code' }).click();
  const code = await shownCode(page);
  await page.getByLabel('Enter the 6-digit code').fill(code);
  await page.getByRole('button', { name: 'Verify and continue' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login') || url.pathname === '/login/mfa');
  expect(page.url(), 'The browser tests need AUTH_MFA_DISABLED=true in .env').not.toContain('/login/mfa');
}
