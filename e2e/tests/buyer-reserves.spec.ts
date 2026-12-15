import { expect, test } from '@playwright/test';
import { createListing, forgetSignInCodes, newPhone, removeListing } from '../support/data';
import { signIn } from '../support/sign-in';

test.afterEach(forgetSignInCodes);

test('a buyer reserves a car on the customer site', async ({ page }) => {
  const car = await createListing();
  try {
    page.on('dialog', (d) => void d.accept());
    await signIn(page, 'customer', newPhone(), `/cars/${car.slug}`);
    await page.getByRole('button', { name: /^Reserve for/ }).click();
    await page.waitForURL(/\/reservations\//);
    await page.getByRole('button', { name: /^Pay .*test mode/ }).click();
    const cancel = page.getByRole('button', { name: 'Cancel reservation' });
    await expect(page.getByText('confirmed', { exact: true }).first()).toBeVisible();
    await cancel.click();
    await expect(page.getByText('Your deposit has been refunded', { exact: false })).toBeVisible();
  } finally {
    await removeListing(car.id);
  }
});
