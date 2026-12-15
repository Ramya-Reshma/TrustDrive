import type { IntakeCarBody, IntakeFormView } from '@trust-drive/contracts';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activeDealer, makeInspector, uploadFile, type ActiveDealer, type Inspector } from './fixtures';
import { bootApp, grantRole, loginStaff, migratorQuery, randomRegistration, type Session, type TestApp } from './helpers';

describe('an inspector adds a car', () => {
  let t: TestApp;
  let ops: Session;
  let dealer: ActiveDealer;
  let inspector: Inspector;
  let form: IntakeFormView;
  let hubId: string;

  const asInspector = (i: Inspector, req: Parameters<Session['auth']>[0]) => i.session.auth(req).set('X-Device-Id', i.deviceId);
  const send = (body: unknown, i = inspector) => asInspector(i, t.http.post('/v1/inspector/cars')).send(body as object);

  async function car(over: Partial<IntakeCarBody> = {}, i = inspector): Promise<IntakeCarBody> {
    const photos = [];
    for (const s of form.shots.filter((x) => x.required)) photos.push({ shot_code: s.code, media_id: await uploadFile(t, i.session, 'inspection'), captured_at: new Date().toISOString() });
    return {
      id: randomUUID(),
      registration: randomRegistration(),
      model_id: form.makes[0]!.models[0]!.id,
      mfg_year: 2019,
      km: 48_000,
      fuel: 'petrol',
      transmission: 'manual',
      city_slug: 'bengaluru',
      condition: Object.fromEntries(form.questions.map((q) => [q.code, 'ok' as const])),
      notes: 'Small dent on the left door',
      price_idea_paise: 4_00_000_00,
      photos,
      ...over,
    };
  }
  const approve = (id: string, version: number, over: object = {}, who = ops) =>
    who.auth(t.http.post(`/v1/ops/intake-cars/${id}/approve`)).send({ version, hub_id: hubId, purchase_price_paise: 3_75_000_00, ...over });

  beforeAll(async () => {
    t = await bootApp();
    const finance = await loginStaff(t, 'finance');
    ops = await loginStaff(t, 'ops');
    dealer = await activeDealer(t, ops, finance, 'Intake Anchor Motors');
    inspector = await makeInspector(t);
    form = (await asInspector(inspector, t.http.get('/v1/inspector/cars/form')).expect(200)).body.data;
    hubId = (await migratorQuery<{ id: string }>(`select h.id from vehicle.hubs h join vehicle.cities c on c.id = h.city_id where c.slug = 'bengaluru' limit 1`))[0]!.id;
  });
  afterAll(async () => t?.close());

  it('gives the phone everything the form needs', () => {
    expect(form.questions).toHaveLength(5);
    expect(form.shots.filter((s) => s.required).map((s) => s.code)).toEqual(['front', 'rear', 'left', 'right', 'dashboard', 'odometer', 'engine_bay']);
    expect(form.cities.some((c) => c.slug === 'bengaluru')).toBe(true);
  });

  it('only an inspector with an approved phone can add a car', async () => {
    const body = await car();
    await inspector.session.auth(t.http.post('/v1/inspector/cars')).send(body).expect(403);
    const waiting = await makeInspector(t);
    await migratorQuery(`update identity.staff_devices set status = 'pending' where id = $1`, [waiting.deviceId]);
    expect((await send(body, waiting)).body.error.code).toBe('DEVICE_NOT_APPROVED');
    await ops.auth(t.http.get('/v1/inspector/cars')).expect(403);
    await inspector.session.as('admin')(t.http.get('/v1/ops/intake-cars')).expect(403);
  });

  it('names what is missing, and refuses photos of someone else', async () => {
    const good = await car();
    const noPhoto = await send({ ...good, photos: good.photos.filter((p) => p.shot_code !== 'rear') });
    expect(noPhoto.status).toBe(422);
    expect(noPhoto.body.error.message).toContain('Back');
    const unanswered = await send({ ...good, condition: { core: 'ok' } });
    expect(unanswered.status).toBe(422);
    expect(unanswered.body.error.message).toContain('Tyres');
    expect((await send({ ...good, registration: 'NOT A PLATE' })).status).toBe(422);
    const other = await makeInspector(t);
    expect((await send(good, other)).status).toBe(422);
  });

  it('sending twice adds one car; the same registration cannot wait twice', async () => {
    const body = await car();
    const both = await Promise.all([send(body), send(body)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    await send(body).expect(200);
    const mine = (await asInspector(inspector, t.http.get('/v1/inspector/cars')).expect(200)).body.data as { id: string }[];
    expect(mine.filter((c) => c.id === body.id)).toHaveLength(1);
    expect((await send(await car({ registration: body.registration }))).status).toBe(409);
    // Another inspector never sees it.
    const other = await makeInspector(t);
    expect((await asInspector(other, t.http.get('/v1/inspector/cars')).expect(200)).body.data).toEqual([]);
  });

  it('the office sends a car back with a question, and the inspector answers it', async () => {
    const body = await car();
    await send(body).expect(200);
    const back = (await ops.auth(t.http.post(`/v1/ops/intake-cars/${body.id}/send-back`)).send({ version: 1, note: 'Take the front photo again' }).expect(200)).body.data;
    expect(back).toMatchObject({ status: 'sent_back', office_note: 'Take the front photo again', version: 2 });
    await approve(body.id, 2).expect(409);
    // The first send arriving late does not count as the answer.
    expect((await send(body).expect(200)).body.data.status).toBe('sent_back');
    const fixed = { ...body, km: 48_500, version: 2, photos: body.photos.map((p) => ({ ...p })) };
    fixed.photos[0]!.media_id = await uploadFile(t, inspector.session, 'inspection');
    expect((await send(fixed).expect(200)).body.data).toMatchObject({ status: 'submitted', km: 48_500, version: 3 });
    // A repeat of the answer changes nothing.
    expect((await send(fixed).expect(200)).body.data.version).toBe(3);
    const rejected = await ops.auth(t.http.post(`/v1/ops/intake-cars/${body.id}/reject`)).send({ version: 3, note: 'Price too high' }).expect(200);
    expect(rejected.body.data.status).toBe('rejected');
    await approve(body.id, 4).expect(409);
  });

  it('the inspector who added the car cannot approve it', async () => {
    const both = await makeInspector(t);
    await grantRole({ userId: both.session.userId }, 'ops');
    const body = await car({}, both);
    await send(body, both).expect(200);
    const own = await approve(body.id, 1, {}, both.session);
    expect(own.status).toBe(403);
    expect(own.body.error.code).toBe('FOUR_EYES_VIOLATION');
  });

  it('approval makes it stock with its cost and report, and dealers can bid on it', async () => {
    const body = await car({ condition: { core: 'ok', exteriors: 'major', interiors: 'ok', tyres: 'minor', supporting: 'ok' } });
    const damage = { shot_code: 'damage_1', media_id: await uploadFile(t, inspector.session, 'inspection'), captured_at: new Date().toISOString() };
    body.photos.push(damage);
    await send(body).expect(200);
    const list = (await ops.auth(t.http.get('/v1/ops/intake-cars?status=submitted')).expect(200)).body.data as { id: string }[];
    expect(list.some((c) => c.id === body.id)).toBe(true);
    await ops.auth(t.http.get(`/v1/media/${body.photos[0]!.media_id}/url`)).expect(200);

    const done = (await approve(body.id, 1, { dealer_notes: 'Dent on the left door' }).expect(200)).body.data;
    expect(done.status).toBe('approved');
    await approve(body.id, 2).expect(409);

    const unit = ((await ops.auth(t.http.get('/v1/ops/inventory')).expect(200)).body.data as { id: string; status: string; cost_paise: number }[]).find((u) => u.id === done.inventory_unit_id)!;
    expect(unit).toMatchObject({ status: 'ready', cost_paise: 3_75_000_00 });
    const [lines] = await migratorQuery<{ dr: number; cr: number }>(`select sum(debit_paise)::bigint as dr, sum(credit_paise)::bigint as cr from finance.journal_lines where inventory_unit_id = $1`, [unit.id]);
    expect(Number(lines!.dr)).toBe(Number(lines!.cr));

    const created = (await ops
      .auth(t.http.post('/v1/ops/auctions'))
      .send({ inventory_unit_id: unit.id, format: 'live', start_price_paise: 3_00_000_00, reserve_price_paise: 3_90_000_00, start_at: new Date().toISOString(), duration_minutes: 30 })
      .expect(201)).body.data;
    await ops.auth(t.http.post(`/v1/ops/auctions/${created.id}/schedule`)).send({ version: created.version }).expect(200);

    const seen = (await dealer.session.auth(t.http.get(`/v1/dealer/auctions/${created.id}`)).expect(200)).body.data;
    expect(seen.title).toContain('2019');
    expect(seen.report.sections.find((s: { code: string }) => s.code === 'exteriors').score).toBe(4);
    expect(seen.report.overall_score).toBeLessThan(10);
    // Front, back and damage photos can show the number plate: hidden until a masked copy is approved.
    const labels = seen.photos.map((p: { label: string }) => p.label);
    expect(labels).toContain('left');
    for (const hidden of ['front', 'rear', 'damage 1']) expect(labels).not.toContain(hidden);
    const info = (await dealer.session.auth(t.http.get(`/v1/dealer/auctions/${created.id}/vehicle`)).expect(200)).body.data;
    expect(info.report.notes).toBe('Dent on the left door');
    expect(JSON.stringify([seen, info])).not.toContain(body.registration);
    // It is our car now: nobody can add it again.
    const again = await send(await car({ registration: body.registration }));
    expect(again.status).toBe(409);
  });
});
