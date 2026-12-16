import { expect, test } from '@playwright/test';
import { forgetSignInCodes, newPhone } from '../support/data';
import { signIn } from '../support/sign-in';
import { SITES } from '../support/sites';

const site = (path: string) => `${SITES.customer}${path}`;

test.afterEach(forgetSignInCodes);
test.use({ viewport: { width: 390, height: 844 } });

/** A random but well-formed registration number, so repeated runs never collide. */
function plate(): string {
  const letters = () => String.fromCharCode(65 + Math.floor(Math.random() * 26));
  return `KA05${letters()}${letters()}${String(1000 + Math.floor(Math.random() * 9000))}`;
}

test('a new visitor chooses Sell, a seller submits a car and sees it, then switches to Buy', async ({ page }) => {
  // First visit: the app asks, and remembers the answer.
  await page.goto(site('/'));
  await expect(page.getByRole('heading', { name: 'What would you like to do?' })).toBeVisible();
  await page.getByRole('link', { name: /Sell a car/ }).first().click();
  await page.waitForURL(/\/login|\/sell/);

  // Sell mode has its own tabs.
  const nav = page.getByRole('navigation', { name: 'Main' });
  await signIn(page, 'customer', newPhone(), '/sell');
  for (const tab of ['My vehicles', 'Sell', 'Offers', 'Account']) await expect(nav.getByRole('link', { name: tab })).toBeVisible();
  await expect(page.getByText('Two ways to sell')).toBeVisible();

  // A direct request to Trust Drive.
  const reg = plate();
  await page.getByLabel('Registration number').fill(reg);
  await page.getByLabel('Kilometres driven').fill('42000');
  await page.getByLabel('City').selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Get my free inspection' }).click();
  await expect(page.getByRole('heading', { name: 'Request received' })).toBeVisible();

  // It shows in My vehicles.
  await page.getByRole('link', { name: 'View my vehicles' }).click();
  await expect(page.getByRole('heading', { name: 'My vehicles' })).toBeVisible();
  await expect(page.getByText(reg)).toBeVisible();

  // Switching to Buy changes the tabs, and the choice survives a reload.
  await page.getByRole('group', { name: 'Buy or Sell' }).getByRole('button', { name: 'Buy' }).click();
  await page.waitForURL(/\/buy/);
  for (const tab of ['Home', 'Search', 'Saved', 'Bookings', 'Account']) await expect(nav.getByRole('link', { name: tab })).toBeVisible();
  await page.goto(site('/account'));
  await expect(nav.getByRole('link', { name: 'Saved' })).toBeVisible();
});

test('Saved and Bookings open for a buyer, and old dealer addresses move to Partners', async ({ page }) => {
  await signIn(page, 'customer', newPhone(), '/saved');
  await expect(page.getByRole('heading', { name: 'Saved', exact: true })).toBeVisible();
  await page.goto(site('/bookings'));
  await expect(page.getByRole('heading', { name: 'Bookings', exact: true })).toBeVisible();
  await expect(page.getByText('Nothing booked yet', { exact: false })).toBeVisible();

  const res = await page.request.get(site('/dealer/won/abc'), { maxRedirects: 0 });
  expect(res.status()).toBe(307);
  expect(res.headers()['location']).toContain('/dealer/won/abc');
});
