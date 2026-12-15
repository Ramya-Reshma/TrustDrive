import { defineConfig } from '@playwright/test';

/**
 * Browser tests across the three websites, on the local development servers (see README.md).
 * Uses the Chrome already on the computer; set E2E_CHANNEL=msedge for Edge, or E2E_CHANNEL=chromium for Playwright's own.
 */
export default defineConfig({
  testDir: './tests',
  // The journeys share one database and the worker closes auctions once a minute.
  workers: 1,
  retries: 0,
  timeout: 6 * 60_000,
  expect: { timeout: 20_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    channel: process.env.E2E_CHANNEL ?? 'chrome',
    headless: true,
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    actionTimeout: 20_000,
    navigationTimeout: 60_000, // the first visit compiles the page
  },
});
