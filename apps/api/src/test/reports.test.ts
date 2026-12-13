import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuctionsService } from '../auction/auctions.service';
import { toCsv } from '../reports/reports.service';
import { activeDealer, certifiedStockCar } from './fixtures';
import { bootApp, login, loginStaff, migratorQuery, randomPhone, randomRegistration, type Session, type TestApp } from './helpers';

const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

describe('insight: reports, accounting export, inspector auto-assignment (Phase 7)', () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  let finance: Session;
  let pricing: Session;
  let admin: Session;

  beforeAll(async () => {
    t = await bootApp();
    [ops, qc, finance, pricing, admin] = await Promise.all([loginStaff(t, 'ops'), loginStaff(t, 'qc_reviewer'), loginStaff(t, 'finance'), loginStaff(t, 'pricing_manager'), loginStaff(t, 'admin')]);
  });
  afterAll(async () => {
    await t.close();
  });

  async function unassignedJob(start: Date) {
    const seller = await login(t, randomPhone());
    const c = await seller
      .auth(t.http.post('/v1/me/sell-requests'))
      .set('Idempotency-Key', randomUUID())
      .send({ registration: randomRegistration(), km_driven: 30000, city_slug: 'bengaluru' })
      .expect(201);
    const q = await ops.auth(t.http.post(`/v1/ops/cases/${c.body.data.case_id}/qualify`)).send({ version: 1 }).expect(200);
    const job = await ops
      .auth(t.http.post(`/v1/ops/cases/${c.body.data.case_id}/evaluation-jobs`))
      .send({ case_version: q.body.data.version, scheduled_start: start.toISOString(), address: '1 Residency Road, Bengaluru' })
      .expect(201);
    expect(job.body.data.status).toBe('unassigned');
    return job.body.data as { id: string };
  }

  it('auto-assignment: least-loaded free inspector in the city; a clashing second job goes to someone else', async () => {
    // Two fresh inspectors guarantee at least two free candidates; one is restricted to another city.
    await Promise.all([loginStaff(t, 'inspector'), loginStaff(t, 'inspector')]);
    const [hyd] = await migratorQuery<{ id: string }>(`select id from vehicle.cities where slug <> 'bengaluru' order by slug limit 1`);
    if (hyd) await loginStaff(t, 'inspector', { type: 'city', id: hyd.id });

    const start = new Date(Date.now() + 3 * 86_400_000);
    start.setUTCMinutes(0, 0, 0);
    const j1 = await unassignedJob(start);
    const r1 = (await ops.auth(t.http.post(`/v1/ops/inspection-jobs/${j1.id}/auto-assign`)).expect(200)).body.data;
    expect(r1.assigned_to).not.toBeNull();
    const eligible = r1.candidates.filter((c: { eligible: boolean }) => c.eligible);
    expect(eligible.length).toBeGreaterThanOrEqual(2);
    const chosen = r1.candidates.find((c: { id: string }) => c.id === r1.assigned_to.id);
    expect(chosen.load).toBe(Math.min(...eligible.map((c: { load: number }) => c.load)));
    if (hyd) expect(r1.candidates.some((c: { reasons: string[] }) => c.reasons.includes('Works in another city'))).toBe(true);
    const job = (await ops.auth(t.http.get(`/v1/ops/inspection-jobs/${j1.id}`)).expect(200)).body.data;
    expect(job).toMatchObject({ status: 'assigned' });
    await ops.auth(t.http.post(`/v1/ops/inspection-jobs/${j1.id}/auto-assign`)).expect(409);

    // Same time slot: the first inspector is now busy, so the job goes to someone else.
    const j2 = await unassignedJob(start);
    const r2 = (await ops.auth(t.http.post(`/v1/ops/inspection-jobs/${j2.id}/auto-assign`)).expect(200)).body.data;
    expect(r2.assigned_to.id).not.toBe(r1.assigned_to.id);
    expect(r2.candidates.find((c: { id: string }) => c.id === r1.assigned_to.id).reasons).toContain('Has another job at that time');

    // Bulk: nothing unassigned left in scope that can't be explained.
    const all = (await ops.auth(t.http.post('/v1/ops/inspection-jobs/auto-assign')).expect(200)).body.data;
    expect(Array.isArray(all)).toBe(true);
    // Inspectors and QC cannot auto-assign.
    await qc.auth(t.http.post('/v1/ops/inspection-jobs/auto-assign')).expect(403);
  });

  it('reports: permissions, funnel and a car sold at auction in the margins report with ledger figures', async () => {
    const range = `from=${today()}&to=${today()}`;
    await ops.auth(t.http.get(`/v1/ops/reports/summary?${range}`)).expect(403);
    await ops.auth(t.http.get(`/v1/ops/reports/summary?from=2026-13-01&to=2026-01-01`)).expect(403);
    await finance.auth(t.http.get(`/v1/ops/reports/summary?from=2026-12-31&to=2026-01-01`)).expect(422);

    // Sell one stock car at a dealer auction today.
    const dealer = await activeDealer(t, ops, finance, 'Oscar');
    const car = await certifiedStockCar(t, ops, qc);
    const a = await ops.auth(t.http.post('/v1/ops/auctions')).send({ inventory_unit_id: car.unitId, start_price_paise: 50000000, format: 'sealed', start_at: new Date().toISOString(), duration_hours: 2 }).expect(201);
    await ops.auth(t.http.post(`/v1/ops/auctions/${a.body.data.id}/schedule`)).send({ version: a.body.data.version }).expect(200);
    await dealer.session.auth(t.http.post(`/v1/dealer/auctions/${a.body.data.id}/bids`)).send({ amount_paise: 66000000 }).expect(201);
    await migratorQuery(`update auction.auctions set start_at = now() - interval '3 hours', end_at = now() - interval '1 second' where id = $1`, [a.body.data.id]);
    await t.app.get(AuctionsService).tick();
    const acc = (await ops.auth(t.http.post(`/v1/ops/auctions/${a.body.data.id}/accept`)).expect(200)).body.data;
    await dealer.session.auth(t.http.post(`/v1/dealer/auctions/${a.body.data.id}/confirm`)).expect(200);
    await ops.auth(t.http.post(`/v1/ops/auctions/${a.body.data.id}/complete`)).send({ version: acc.version, handover_km: 42200, payment_reference: 'RPT-0001' }).expect(200);

    const summary = (await pricing.auth(t.http.get(`/v1/ops/reports/summary?${range}`)).expect(200)).body.data;
    expect(summary.funnel.leads).toBeGreaterThanOrEqual(1);
    expect(summary.sales.find((s: { channel: string }) => s.channel === 'Dealer auction').cars).toBeGreaterThanOrEqual(1);
    const incomeTotal = summary.income.reduce((s: number, r: { amount_paise: number }) => s + r.amount_paise, 0);
    expect(summary.contribution_paise).toBe(incomeTotal - summary.cost_of_sales_paise - summary.direct_costs_paise);
    expect(summary.auctions.sold).toBeGreaterThanOrEqual(1);

    const margins = (await finance.auth(t.http.get(`/v1/ops/reports/vehicle-margins?${range}`)).expect(200)).body.data;
    const row = margins.find((m: { vehicle_id: string }) => m.vehicle_id === car.vehicleId);
    // ₹6.6 L sale + ₹12,000 premium − ₹6,12,500 cost (seeded purchase + refurb).
    expect(row).toMatchObject({ sold_via: 'Auction (our stock)', realized_contribution_paise: 66000000 + 1200000 - car.costPaise, predicted_margin_paise: null });
    const pnl = (await finance.auth(t.http.get(`/v1/ops/finance/vehicles/${car.vehicleId}/pnl`)).expect(200)).body.data;
    expect(row.realized_contribution_paise).toBe(pnl.contribution_paise);

    const ageing = (await admin.auth(t.http.get('/v1/ops/reports/stock-ageing')).expect(200)).body.data;
    expect(ageing.find((u: { unit_id: string }) => u.unit_id === car.unitId)).toBeUndefined(); // sold cars leave the ageing list
    const dealers = (await admin.auth(t.http.get('/v1/ops/reports/dealers')).expect(200)).body.data;
    expect(dealers.find((d: { organisation_id: string }) => d.organisation_id === dealer.orgId)).toMatchObject({ won: 1, completed: 1, fees_billed_paise: 1200000 });
  }, 90_000);

  it('accounting export: trial balance balances; CSVs download with formula-safe cells', async () => {
    await pricing.auth(t.http.get(`/v1/ops/finance/exports/trial-balance?as_of=${today()}`)).expect(403);
    const tb = (await finance.auth(t.http.get(`/v1/ops/finance/exports/trial-balance?as_of=${today()}`)).expect(200)).body.data;
    expect(tb.rows.length).toBeGreaterThan(0);
    expect(tb.total_debit_paise).toBe(tb.total_credit_paise);

    const csv = await finance.auth(t.http.get(`/v1/ops/finance/exports/trial-balance.csv?as_of=${today()}`)).expect(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toContain(`trust-drive-trial-balance-${today()}.csv`);
    expect(csv.text).toContain('Account code,Account,Type');
    const journal = await finance.auth(t.http.get(`/v1/ops/finance/exports/journal.csv?from=${today()}&to=${today()}`)).expect(200);
    expect(journal.text.split('\r\n').length).toBeGreaterThan(3);
    expect(journal.text).toMatch(/JE-\d{4}-\d{6}/);
    // Dates are the accounting date, not shifted by the server's time zone.
    expect(journal.text.split('\r\n')[1]!.slice(0, 10)).toBe(today());

    // CSV cells: quoting and spreadsheet-formula neutralisation, negative numbers untouched.
    expect(toCsv([['=HYPERLINK("x")', 'a,b', '-500.00', '+91 98']])).toBe(`﻿"'=HYPERLINK(""x"")","a,b",-500.00,'+91 98\r\n`);
  });
});
