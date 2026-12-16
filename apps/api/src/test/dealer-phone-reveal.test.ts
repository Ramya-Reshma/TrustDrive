import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activeDealer } from './fixtures';
import { bootApp, login, loginStaff, migratorQuery, randomPhone, type Session, type TestApp } from './helpers';

/** Staff see dealers' phone numbers masked; the full number shows only on request, to dealer managers, and is audited. */
describe('dealer details for staff: address, owner, phone on request', () => {
  let t: TestApp;
  let ops: Session;
  let finance: Session;
  let orgId: string;
  let memberId: string;

  beforeAll(async () => {
    t = await bootApp();
    ops = await loginStaff(t, 'ops');
    finance = await loginStaff(t, 'finance');
    const d = await activeDealer(t, ops, finance, 'Reveal');
    orgId = d.orgId;
    memberId = (await ops.auth(t.http.get(`/v1/ops/dealers/${orgId}`)).expect(200)).body.data.members[0].user_id;
  });
  afterAll(async () => t.close());

  it('the dealer card carries the address and a masked phone', async () => {
    const v = (await ops.auth(t.http.get(`/v1/ops/dealers/${orgId}`)).expect(200)).body.data;
    expect(v.address).toBe('42 Hosur Road, Bengaluru 560068');
    expect(v.members[0].phone_masked).toContain('*');
    expect(JSON.stringify(v)).not.toMatch(/\+91\d{10}/);
  });

  it('a dealer manager can show the full number, and the look is written to the audit log', async () => {
    const r = await ops.auth(t.http.post(`/v1/ops/dealers/${orgId}/members/${memberId}/phone`)).expect(200);
    expect(r.body.data.phone).toMatch(/^\+91\d{10}$/);
    const rows = await migratorQuery<{ n: string }>(`select count(*) n from platform.audit_log where action = 'dealer.phone_revealed' and entity_id = $1`, [orgId]);
    expect(Number(rows[0]!.n)).toBe(1);
  });

  it('finance cannot show it, and a member of another dealer is not found', async () => {
    await finance.auth(t.http.post(`/v1/ops/dealers/${orgId}/members/${memberId}/phone`)).expect(403);
    const other = await activeDealer(t, ops, finance, 'Other');
    await ops.auth(t.http.post(`/v1/ops/dealers/${other.orgId}/members/${memberId}/phone`)).expect(404);
  });
});

describe('customer phone numbers: masked for staff, shown only to an admin, and audited', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootApp();
  });
  afterAll(async () => t.close());

  it('an admin can show a customer’s number; ops cannot; a dealer or staff number is refused', async () => {
    const admin = await loginStaff(t, 'admin');
    const ops = await loginStaff(t, 'ops');
    const c = { id: (await login(t, randomPhone())).userId };
    const r = await admin.auth(t.http.post(`/v1/ops/customers/${c.id}/phone`)).expect(200);
    expect(r.body.data.phone).toMatch(/^\+91\d{10}$/);
    const n = await migratorQuery<{ n: string }>(`select count(*) n from platform.audit_log where action = 'customer.phone_revealed' and entity_id = $1`, [c.id]);
    expect(Number(n[0]!.n)).toBe(1);
    await ops.auth(t.http.post(`/v1/ops/customers/${c.id}/phone`)).expect(403);
    const [staff] = await migratorQuery<{ id: string }>(`select user_id id from identity.role_assignments ra join identity.roles r on r.id = ra.role_id where r.code = 'ops' limit 1`);
    await admin.auth(t.http.post(`/v1/ops/customers/${staff!.id}/phone`)).expect(404);
  });
});
