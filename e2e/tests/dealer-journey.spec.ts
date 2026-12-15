import { expect, test, type Page } from '@playwright/test';
import { formatINR } from '@trust-drive/domain';
import { en } from '../../apps/partners-web/src/i18n/en';
import { ta } from '../../apps/partners-web/src/i18n/ta';
import { createLiveAuction, createStaff, endAuctionNow, forgetSignInCodes, newBusiness, newPhone, photo, query } from '../support/data';
import { checkScreen } from '../support/screen';
import { shownCode, signIn } from '../support/sign-in';
import { SITES } from '../support/sites';

test.afterEach(forgetSignInCodes);

/**
 * The roadmap's "done when" for the Partners website: a new dealer with no help signs up, sends their papers, pays the
 * deposit, bids and completes a win on a phone, in Tamil and in English.
 */
for (const [language, t] of [
  ['Tamil', ta],
  ['English', en],
] as const) {
  test(`a new dealer joins, bids and buys a car in ${language}`, async ({ browser }) => {
    const phone = newPhone();
    const business = newBusiness();
    const [ops, finance] = [await createStaff('ops'), await createStaff('finance')];
    const dealer = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const [opsDesk, financeDesk] = [await browser.newContext(), await browser.newContext()];
    const page = await dealer.newPage();

    await test.step('sign up', async () => {
      await page.goto(SITES.partners);
      if (t === ta) await page.getByRole('button', { name: 'தமிழ்' }).click();
      await expect(page.getByRole('heading', { name: t.join.hello })).toBeVisible();
      await expect(page.getByRole('link', { name: t.common.call })).toBeVisible();
      await checkScreen(page, 'Sign up');
      await page.getByRole('tab', { name: t.join.signIn }).click();
      await checkScreen(page, 'Sign in');
      await page.getByRole('tab', { name: t.join.signUp }).click();
      await page.getByLabel(t.join.mobile).fill(phone);
      await page.getByLabel(t.join.first).fill('Asha');
      await page.getByLabel(t.join.last).fill('Kumar');
      await page.getByLabel(t.join.state).selectOption('Karnataka');
      await page.getByLabel(t.join.city).selectOption('bengaluru');
      await page.getByRole('button', { name: t.join.sendCode }).click();
      await page.getByLabel(t.join.codeLabel).fill(await shownCode(page));
      await page.getByRole('button', { name: t.join.verifyJoin }).click();
      await expect(page.getByRole('heading', { name: t.join.done })).toBeVisible();
      await checkScreen(page, 'Number verified');
      await page.getByRole('link', { name: t.join.continue }).click();
    });

    await test.step('shop details and papers', async () => {
      const o = t.onboarding;
      const next = page.getByRole('button', { name: o.next });
      await page.getByLabel(o.businessName).fill(business.name);
      await page.getByLabel(o.gstin).fill(business.gstin);
      await page.getByLabel(o.address).fill('12 Test Street, Indiranagar');
      await page.getByLabel(o.pin).fill('560038');
      await expect(page.getByRole('button', { name: t.cities.bengaluru, pressed: true })).toBeVisible();
      await checkScreen(page, 'Step 1: shop');
      await next.click();

      const add = async (label: string, name: string) => {
        await page.getByLabel(label).setInputFiles(photo(name));
        await expect(page.getByRole('img', { name: label })).toBeVisible();
      };
      await expect(page.getByText(o.photosLead)).toBeVisible();
      await add(o.selfie, 'selfie');
      await add(o.shopPhoto, 'shop');
      await expect(page.getByText(o.noLocation)).toBeVisible();
      await checkScreen(page, 'Step 2: photos');
      await next.click();

      await expect(page.getByText(o.kycLead)).toBeVisible();
      await add(o.aadhaarFront, 'front');
      await add(o.aadhaarBack, 'back');
      await add(o.pan, 'pan');
      await page.getByLabel(o.panNumber).fill(business.pan);
      await checkScreen(page, 'Step 3: Aadhaar and PAN');
      await next.click();

      await expect(page.getByText(o.depositBody)).toBeVisible();
      await checkScreen(page, 'Step 4: deposit');
      await page.getByRole('button', { name: o.later }).click();

      await add(t.apply.docs.gstin_certificate, 'gst');
      await add(t.apply.docs.cancelled_cheque, 'cheque');
      await checkScreen(page, 'Step 5: business papers');
      await next.click();
    });

    await test.step('sign the agreement', async () => {
      const o = t.onboarding;
      await page.getByRole('button', { name: o.read }).click();
      await expect(page.getByText(o.agreementNote)).toBeVisible();
      await checkScreen(page, 'Agreement');
      await page.getByRole('button', { name: o.sign }).click();
      await page.getByRole('checkbox').check();
      await checkScreen(page, 'Agreement: accept');
      await page.getByRole('button', { name: o.sendOtp }).click();
      await page.getByLabel(o.otp(phone.slice(-4))).fill(await shownCode(page));
      await page.getByRole('button', { name: o.verify }).click();
      await expect(page.getByRole('heading', { name: o.doneTitle })).toBeVisible();
      await checkScreen(page, 'All done');
    });

    await test.step('the office checks the papers and records the deposit', async () => {
      const staff = await opsDesk.newPage();
      await signIn(staff, 'admin', ops, '/ops/dealers');
      const card = (p: Page) => p.getByRole('listitem').filter({ has: p.getByText(business.name, { exact: true }) }).first();
      const verify = card(staff).getByRole('button', { name: 'Verify' });
      await expect(verify.first()).toBeVisible();
      for (let left = await verify.count(); left > 0; left--) {
        await verify.first().click();
        await expect(verify).toHaveCount(left - 1);
      }
      await card(staff).getByRole('button', { name: 'Activate' }).click();
      await expect(staff.getByText(business.name, { exact: true })).toHaveCount(0);

      const cashier = await financeDesk.newPage();
      await signIn(cashier, 'admin', finance, '/ops/dealers');
      await cashier.getByLabel('Status').selectOption('active');
      await card(cashier).getByRole('button', { name: 'Record money received' }).click();
      await card(cashier).getByLabel('Amount in rupees').fill('10000');
      await card(cashier).getByLabel('Bank reference').fill(`E2E${phone}`);
      await card(cashier).getByRole('button', { name: 'Save' }).click();
      await expect(card(cashier).getByText(`Deposit ${formatINR(10_000_00)} of ${formatINR(10_000_00)}`)).toBeVisible();
    });

    const auction = await createLiveAuction();
    const bid = Math.ceil(auction.reserveRupees / 1000) * 1000;

    await test.step('bid in a live auction', async () => {
      await page.goto(`${SITES.partners}/home`);
      await expect(page.getByRole('heading', { name: t.home.ready.title })).toBeVisible();
      await checkScreen(page, 'Home');
      await page.goto(`${SITES.partners}/auctions`);
      await page.locator(`a[href="/auctions/${auction.id}"]`).first().waitFor();
      await checkScreen(page, 'Auctions');
      await page.locator(`a[href="/auctions/${auction.id}"]`).first().click();
      await page.getByLabel(/₹/).first().waitFor();
      await checkScreen(page, 'Auction');
      await page.locator('input[inputmode="numeric"]').first().fill(String(bid));
      await page.getByRole('button', { name: t.auction.place, exact: true }).click();
      await expect(page.getByText(t.auction.standing.winning)).toBeVisible();
      await checkScreen(page, 'Auction: winning');
    });

    await test.step('win the car', async () => {
      await endAuctionNow(auction.id);
      await expect.poll(async () => (await query<{ status: string }>('select status from auction.auctions where id = $1', [auction.id]))[0]!.status, { timeout: 150_000, intervals: [3000] }).toBe('awaiting_seller');
      const staff = await opsDesk.newPage();
      await staff.goto(`${SITES.admin}/ops/auctions/${auction.id}`);
      await staff.getByRole('button', { name: 'Accept top bid' }).click();
      await expect(staff.getByText('awarded', { exact: true }).first()).toBeVisible();

      await page.goto(`${SITES.partners}/home`);
      await expect(page.getByText(t.home.confirm.title).first()).toBeVisible();
      await checkScreen(page, 'Home: car won');
      await page.goto(`${SITES.partners}/auctions/${auction.id}`);
      await page.getByRole('link', { name: t.auction.won.confirm }).click();
      await page.getByRole('button', { name: t.won.confirm.button }).waitFor();
      await checkScreen(page, 'Won car: confirm');
      await page.getByRole('button', { name: t.won.confirm.button }).click();
      await page.getByRole('button', { name: t.won.check.matches }).waitFor();
      await checkScreen(page, 'Won car: check');
      await page.getByRole('button', { name: t.won.check.matches }).click();
      await expect(page.getByRole('heading', { name: t.won.payment.title(formatINR(bid * 100)) })).toBeVisible();
      await checkScreen(page, 'Won car: pay');
    });

    await test.step('the other dealer screens', async () => {
      for (const path of ['/wallet', '/alerts', '/account', '/notifications', '/auctions?tab=won']) {
        await page.goto(`${SITES.partners}${path}`);
        await page.getByRole('heading', { level: 1 }).waitFor();
        await page.waitForLoadState('networkidle').catch(() => undefined);
        await checkScreen(page, path);
      }
    });

    await test.step("the dealer's sign-in does not open Admin", async () => {
      const cookies = (await dealer.cookies()).filter((c) => c.name.startsWith('td_s_'));
      expect(cookies.map((c) => c.name)).toEqual(['td_s_partners']);
      for (const name of ['td_s_partners', 'td_s_admin']) {
        const answer = await fetch(`${SITES.admin}/v1/ops/dealers`, { headers: { cookie: `${name}=${cookies[0]!.value}`, 'x-td-app': 'admin' } });
        expect([401, 403]).toContain(answer.status);
      }
    });
    await dealer.close();
    await opsDesk.close();
    await financeDesk.close();
  });
}
