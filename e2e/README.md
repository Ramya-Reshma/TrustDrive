# Browser tests

Real-browser tests across the three websites (the acceptance test of Phase 1, `docs/plans/phase-0-1.md`).

| Test | What it does |
|---|---|
| `dealer-journey` (Tamil, English) | A new dealer on a 390px phone signs up, adds shop, photos and papers, signs the agreement; staff approve on Admin; finance records the deposit; the dealer bids in a live auction, wins, confirms and checks the car. Every Partners screen on the way is also checked at 320px: no sideways scrolling, 44px tap targets, AA contrast. The dealer's sign-in must not open Admin. |
| `buyer-reserves` | A buyer reserves a car on the customer site, pays the test deposit and cancels. |

**Run:** start the database, API, **worker** (it closes the auctions) and all three websites, then:

```bash
pnpm test:e2e
```

- `.env` needs `OTP_DEV_ECHO=true`, `AUTH_MFA_DISABLED=true` and the simulated eSign and payments (the development defaults).
- A Demo Inspector with an approved phone must exist (same need as `seed:demo-auctions`).
- Uses your installed Chrome, without opening a window. `E2E_CHANNEL=msedge` uses Edge.
- It adds test data to the **development** database: dealers "E2E Motors …", staff "E2E …" and demo cars. It refuses to run against anything that is not on this computer.
- Not in CI yet. The phone app (`apps/dealer`) has its own CI job (type-check and bundle) but no browser test in this repo.
- Report after a failure: `pnpm --filter @trust-drive/e2e exec playwright show-report`.
