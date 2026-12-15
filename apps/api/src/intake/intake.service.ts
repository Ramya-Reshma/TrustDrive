import { Inject, Injectable } from '@nestjs/common';
import { INTAKE_FUELS, INTAKE_TRANSMISSIONS, type IntakeCarBody, type IntakeCarOpsView, type IntakeCarView, type IntakeFormView } from '@trust-drive/contracts';
import { INTAKE_TEMPLATE_CODE, intakeCarMachine, inventoryUnitMachine, isValidRegistration, normalizeRegistration } from '@trust-drive/domain';
import { sql } from 'kysely';
import { TRUST_DRIVE_PARTY_ID } from '../acquisition/purchase-orders.service';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, isUniqueViolation, type Db, type DbOrTrx, type Trx } from '../db/database';
import { LedgerService } from '../finance/ledger.service';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { SyncService } from '../inspection/sync.service';
import { TemplatesService, type LoadedTemplate } from '../inspection/templates.service';
import { MediaService } from '../media/media.service';
import { OpsTaskService } from '../ops/ops.module';
import { AuditService } from '../platform/audit.service';
import { TransitionService } from '../platform/transition.service';
import { VehicleService } from '../vehicle/vehicle.module';
import { IntakeReportService, type Condition } from './intake-report.service';

const TABLE: [string, string] = ['inventory', 'intake_cars'];
const REVIEW_TASK = 'review_intake_car';

/**
 * An inspector adds a car in the field; the office approves it (docs/plans/launch-partners.md, steps 3-4).
 * Approval makes the car Trust Drive stock, at its purchase price, with a short condition report made from the inspector's
 * answers, so it can go straight to a dealer auction. Front, back and damage photos still need an approved masked copy
 * before any dealer sees them.
 */
@Injectable()
export class IntakeService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly sync: SyncService,
    private readonly templates: TemplatesService,
    private readonly media: MediaService,
    private readonly vehicles: VehicleService,
    private readonly ledger: LedgerService,
    private readonly transitions: TransitionService,
    private readonly tasks: OpsTaskService,
    private readonly audit: AuditService,
    private readonly reports: IntakeReportService,
  ) {}

  private async template(): Promise<LoadedTemplate> {
    return this.templates.load(await this.templates.publishedId(this.db, INTAKE_TEMPLATE_CODE));
  }

  // ================================================================ inspector
  async form(actor: Actor, deviceId: string | undefined): Promise<IntakeFormView> {
    await this.sync.device(actor, deviceId, true);
    const [t, cities, models] = await Promise.all([
      this.template(),
      this.db.selectFrom('vehicle.cities').select(['slug', 'name']).where('active', '=', true).orderBy('name').execute(),
      this.db
        .selectFrom('vehicle.models as m')
        .innerJoin('vehicle.makes as k', 'k.id', 'm.make_id')
        .select(['m.id', 'm.name', 'k.name as make'])
        .orderBy('k.name')
        .orderBy('m.name')
        .execute(),
    ]);
    const makes = new Map<string, { id: string; name: string }[]>();
    for (const m of models) makes.set(m.make, [...(makes.get(m.make) ?? []), { id: m.id, name: m.name }]);
    return {
      cities,
      makes: [...makes].map(([name, list]) => ({ name, models: list })),
      fuels: INTAKE_FUELS,
      transmissions: INTAKE_TRANSMISSIONS,
      questions: t.view.items.map((i) => ({ code: i.code, label: i.label })),
      shots: t.view.shots,
    };
  }

  async mine(actor: Actor, deviceId: string | undefined): Promise<IntakeCarView[]> {
    await this.sync.device(actor, deviceId, true);
    const rows = await this.query().where('c.inspector_id', '=', actor.userId).orderBy('c.created_at', 'desc').limit(100).execute();
    return this.views(rows);
  }

  /** Adds a car, or answers the office after it sent one back. Sending the same car again changes nothing. */
  async submit(actor: Actor, deviceId: string | undefined, body: IntakeCarBody, meta: RequestMeta): Promise<IntakeCarView> {
    const device = await this.sync.device(actor, deviceId, true);
    const registration = normalizeRegistration(body.registration);
    if (!isValidRegistration(registration)) throw Errors.validation('Enter a valid registration number, e.g. KA05MN1234', { field: 'registration' });
    if (body.mfg_year > new Date().getFullYear() + 1) throw Errors.validation('Check the year', { field: 'mfg_year' });
    this.assertComplete(await this.template(), body);

    try {
      await this.db.transaction().execute(async (trx) => {
        const existing = await trx.selectFrom('inventory.intake_cars').select(['id', 'inspector_id', 'status', 'version']).where('id', '=', body.id).forUpdate().executeTakeFirst();
        if (existing && existing.inspector_id !== actor.userId) throw Errors.notFound('Car');
        // A repeat of something already received: the phone never heard the answer.
        if (existing && (existing.status !== 'sent_back' || body.version === undefined || body.version < existing.version)) return;
        if (existing && existing.version !== body.version) throw Errors.versionConflict(existing.version);

        const city = await trx.selectFrom('vehicle.cities').select('id').where('slug', '=', body.city_slug).where('active', '=', true).executeTakeFirst();
        if (!city) throw Errors.validation('Choose a city from the list', { field: 'city_slug' });
        const model = await trx.selectFrom('vehicle.models').select('id').where('id', '=', body.model_id).executeTakeFirst();
        if (!model) throw Errors.validation('Choose a model from the list', { field: 'model_id' });
        await this.assertNotInUse(trx, registration);
        const photoIds = body.photos.map((p) => p.media_id);
        await this.media.assertUsable(trx, actor, photoIds, 'inspection');
        const images = await trx.selectFrom('media.media_objects').select('id').where('id', 'in', photoIds).where('mime', 'like', 'image/%').execute();
        if (images.length !== photoIds.length) throw Errors.validation('Only photos can be added');
        // A photo that already belongs to an inspection proves nothing about this car.
        const inspected = await trx.selectFrom('inspection.inspection_media').select('media_id').where('media_id', 'in', photoIds).executeTakeFirst();
        if (inspected) throw Errors.validation('A photo was already used for another car');

        const fields = {
          device_id: device.id,
          registration_normalized: registration,
          model_id: body.model_id,
          mfg_year: body.mfg_year,
          km: body.km,
          fuel: body.fuel,
          transmission: body.transmission,
          city_id: city.id,
          condition: JSON.stringify(body.condition),
          notes: body.notes || null,
          price_idea_paise: body.price_idea_paise ?? null,
          lat: body.location?.lat ?? null,
          lng: body.location?.lng ?? null,
        };
        if (existing) {
          await this.transitions.apply(trx, { machine: intakeCarMachine, table: TABLE, id: body.id, event: 'resubmit', actorUserId: actor.userId, expectedVersion: body.version });
          await trx.updateTable('inventory.intake_cars').set({ ...fields, office_note: null, submitted_at: new Date(), updated_at: new Date() }).where('id', '=', body.id).execute();
          await trx.deleteFrom('inventory.intake_car_photos').where('intake_id', '=', body.id).execute();
        } else {
          await trx.insertInto('inventory.intake_cars').values({ id: body.id, inspector_id: actor.userId, ...fields }).execute();
          await this.transitions.recordInitial(trx, intakeCarMachine.name, body.id, 'submitted', actor.userId);
        }
        await trx
          .insertInto('inventory.intake_car_photos')
          .values(body.photos.map((p) => ({ intake_id: body.id, shot_code: p.shot_code, media_id: p.media_id, captured_at: new Date(p.captured_at) })))
          .execute();
        await this.media.attach(trx, photoIds, body.id);
        await this.tasks.create(trx, { type: REVIEW_TASK, entityType: 'intake_car', entityId: body.id, title: `Check a new car: ${registration}`, cityId: city.id, dueInMinutes: 24 * 60, priority: 2 });
        await this.audit.record(trx, { actorUserId: actor.userId, action: existing ? 'intake_car.resubmitted' : 'intake_car.submitted', entityType: 'intake_car', entityId: body.id, after: { registration }, meta });
      });
    } catch (err) {
      if (isUniqueViolation(err, 'intake_cars_open_registration_uq')) throw new AppError('INVALID_TRANSITION', 409, 'This car is already waiting for the office');
      if (isUniqueViolation(err, 'intake_car_photos_media_id_key')) throw Errors.validation('A photo was already used for another car');
      // Two sends of the same car at the same moment: the other one won, and the answer is the same.
      if (!isUniqueViolation(err, 'intake_cars_pkey')) throw err;
    }
    const row = await this.query().where('c.id', '=', body.id).where('c.inspector_id', '=', actor.userId).executeTakeFirst();
    if (!row) throw Errors.notFound('Car');
    return (await this.views([row]))[0]!;
  }

  private assertComplete(t: LoadedTemplate, body: IntakeCarBody) {
    const questions = t.view.items.map((i) => i.code);
    const unknown = Object.keys(body.condition).filter((k) => !questions.includes(k));
    if (unknown.length) throw Errors.validation(`Unknown question: ${unknown.join(', ')}`);
    const unanswered = t.view.items.filter((i) => !body.condition[i.code]).map((i) => i.label);
    if (unanswered.length) throw Errors.validation(`Answer these: ${unanswered.join(', ')}`);
    const codes = body.photos.map((p) => p.shot_code);
    if (new Set(codes).size !== codes.length || new Set(body.photos.map((p) => p.media_id)).size !== codes.length) throw Errors.validation('Each photo can be sent once');
    const strange = codes.filter((c) => !t.view.shots.some((s) => s.code === c));
    if (strange.length) throw Errors.validation(`Unknown photo: ${strange.join(', ')}`);
    const missing = t.view.shots.filter((s) => s.required && !codes.includes(s.code)).map((s) => s.label);
    if (missing.length) throw Errors.validation(`Take these photos: ${missing.join(', ')}`);
  }

  /** Not a car we already hold, sell for someone, or are buying through another route. */
  private async assertNotInUse(db: DbOrTrx, registration: string) {
    const v = await db.selectFrom('vehicle.vehicles').select('id').where('registration_normalized', '=', registration).executeTakeFirst();
    if (!v) return;
    // 'sold' stock still counts: the database keeps one open unit per car until it is closed.
    const stock = await db.selectFrom('inventory.inventory_units').select('id').where('vehicle_id', '=', v.id).where('status', '<>', 'closed').executeTakeFirst();
    if (stock) throw new AppError('INVALID_TRANSITION', 409, 'This car is already in our stock');
    const lock = await db.selectFrom('vehicle.vehicle_channel_locks').select('id').where('vehicle_id', '=', v.id).where('released_at', 'is', null).executeTakeFirst();
    if (lock) throw new AppError('VEHICLE_CHANNEL_LOCKED', 409, 'This car is already on sale with us');
    const lead = await db.selectFrom('acquisition.acquisition_cases').select('id').where('vehicle_id', '=', v.id).where('status', 'not in', ['completed', 'closed_lost', 'rejected', 'duplicate']).executeTakeFirst();
    if (lead) throw new AppError('INVALID_TRANSITION', 409, 'A seller already offered us this car. Ask the office.');
  }

  // ================================================================ office
  async list(actor: Actor, status?: string): Promise<IntakeCarOpsView[]> {
    const scope = this.authz.cityScope(actor, 'inventory.manage');
    if (scope !== 'all' && !scope.length) throw Errors.forbidden();
    let q = this.query().orderBy('c.submitted_at', 'desc').limit(200);
    if (status) q = q.where('c.status', '=', status as 'submitted');
    if (scope !== 'all') q = q.where('c.city_id', 'in', scope);
    return this.opsViews(await q.execute());
  }

  async get(actor: Actor, id: string): Promise<IntakeCarOpsView> {
    const row = await this.query().where('c.id', '=', id).executeTakeFirst();
    if (!row || !this.authz.can(actor, 'inventory.manage', { cityId: row.city_id })) throw Errors.notFound('Car');
    return (await this.opsViews([row]))[0]!;
  }

  private async lock(trx: Trx, actor: Actor, id: string) {
    const c = await trx.selectFrom('inventory.intake_cars').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!c || !this.authz.can(actor, 'inventory.manage', { cityId: c.city_id })) throw Errors.notFound('Car');
    return c;
  }

  /** Sends the car back to the inspector with a question, or refuses it. The note is shown to the inspector. */
  async answer(actor: Actor, id: string, event: 'send_back' | 'reject', input: { version: number; note: string }, meta: RequestMeta): Promise<IntakeCarOpsView> {
    await this.db.transaction().execute(async (trx) => {
      await this.lock(trx, actor, id);
      await this.transitions.apply(trx, {
        machine: intakeCarMachine,
        table: TABLE,
        id,
        event,
        actorUserId: actor.userId,
        expectedVersion: input.version,
        reason: input.note,
        set: { office_note: input.note, decided_by: actor.userId, decided_at: new Date(), updated_at: new Date() },
      });
      await this.tasks.closeOpen(trx, id, [REVIEW_TASK], actor.userId);
      await this.audit.record(trx, { actorUserId: actor.userId, action: `intake_car.${event}`, entityType: 'intake_car', entityId: id, after: { note: input.note }, meta });
    });
    return this.get(actor, id);
  }

  /** The car becomes stock: vehicle, owner, cost, condition report and stock unit, all or nothing. */
  async approve(actor: Actor, id: string, input: { version: number; hub_id: string; purchase_price_paise: number; dealer_notes?: string | null }, meta: RequestMeta): Promise<IntakeCarOpsView> {
    const template = await this.template();
    await this.db.transaction().execute(async (trx) => {
      const c = await this.lock(trx, actor, id);
      this.authz.requireSecondPerson(actor, c.inspector_id, 'Someone other than the inspector who added the car must approve it');
      if (c.version !== input.version) throw Errors.versionConflict(c.version);
      if (c.status !== 'submitted') throw Errors.invalidTransition(c.status, 'approve');
      const hub = await trx.selectFrom('vehicle.hubs').select(['id', 'name', 'city_id']).where('id', '=', input.hub_id).where('active', '=', true).executeTakeFirst();
      if (!hub) throw Errors.validation('Choose a hub from the list');
      await this.assertNotInUse(trx, c.registration_normalized);

      const { id: vehicleId } = await this.vehicles.resolveByRegistration(trx, c.registration_normalized);
      const model = await trx.selectFrom('vehicle.models').select('make_id').where('id', '=', c.model_id).executeTakeFirstOrThrow();
      await trx
        .updateTable('vehicle.vehicles')
        .set({ make_id: model.make_id, model_id: c.model_id, mfg_year: c.mfg_year, fuel: c.fuel, transmission: c.transmission, updated_at: sql`now()`, version: sql`version + 1` })
        .where('id', '=', vehicleId)
        .execute();

      const now = new Date();
      const unitNumber = (await sql<{ n: string }>`select platform.next_number('STK') as n`.execute(trx)).rows[0]!.n;
      const unit = await trx
        .insertInto('inventory.inventory_units')
        .values({ unit_number: unitNumber, vehicle_id: vehicleId, purchase_order_id: null, hub_id: hub.id, status: 'ready', ready_at: now })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.transitions.recordInitial(trx, inventoryUnitMachine.name, unit.id, 'ready', actor.userId);

      // Trust Drive owns it from now. Whoever sold it to us is not on record here, so an earlier period simply ends.
      await sql`update vehicle.vehicle_ownerships set period = tstzrange(lower(period), ${now}) where vehicle_id = ${vehicleId} and upper_inf(period)`.execute(trx);
      await sql`insert into vehicle.vehicle_ownerships (vehicle_id, owner_party_id, period, source, source_id)
                values (${vehicleId}, ${TRUST_DRIVE_PARTY_ID}, tstzrange(${now}, null), 'manual', ${id})`.execute(trx);
      await this.ledger.post(trx, {
        entryType: 'purchase',
        sourceType: 'intake_car',
        sourceId: id,
        idempotencyKey: `intake.approved:${id}`,
        description: `${unitNumber}: car bought, added by an inspector`,
        postedBy: actor.userId,
        lines: [
          { account: '1200', debit: input.purchase_price_paise, vehicleId, inventoryUnitId: unit.id, memo: 'Purchase price' },
          { account: '2200', credit: input.purchase_price_paise, vehicleId, inventoryUnitId: unit.id, memo: 'Due to seller' },
        ],
      });

      // An empty text means "say nothing to dealers"; leaving it out keeps the inspector's words.
      const notes = input.dealer_notes === undefined || input.dealer_notes === null ? c.notes : input.dealer_notes || null;
      await this.reports.create(trx, actor, template, { ...c, condition: c.condition as Condition, vehicleId, unitId: unit.id, hub, dealerNotes: notes });
      await this.transitions.apply(trx, {
        machine: intakeCarMachine,
        table: TABLE,
        id,
        event: 'approve',
        actorUserId: actor.userId,
        expectedVersion: input.version,
        set: { office_note: null, decided_by: actor.userId, decided_at: now, updated_at: now, purchase_price_paise: input.purchase_price_paise, vehicle_id: vehicleId, inventory_unit_id: unit.id },
      });
      await this.tasks.closeOpen(trx, id, [REVIEW_TASK], actor.userId);
      await this.audit.record(trx, {
        actorUserId: actor.userId,
        action: 'intake_car.approved',
        entityType: 'intake_car',
        entityId: id,
        after: { inventory_unit_id: unit.id, purchase_price_paise: input.purchase_price_paise, hub_id: hub.id },
        meta,
      });
    });
    return this.get(actor, id);
  }

  // ================================================================ views
  private query() {
    return this.db
      .selectFrom('inventory.intake_cars as c')
      .innerJoin('vehicle.models as m', 'm.id', 'c.model_id')
      .innerJoin('vehicle.makes as k', 'k.id', 'm.make_id')
      .innerJoin('vehicle.cities as ct', 'ct.id', 'c.city_id')
      .innerJoin('identity.users as u', 'u.id', 'c.inspector_id')
      .selectAll('c')
      .select(['m.name as model', 'k.name as make', 'ct.name as city', 'ct.slug as city_slug', 'u.name as inspector_name']);
  }

  private async views(rows: IntakeRow[]): Promise<IntakeCarView[]> {
    if (!rows.length) return [];
    const shots = (await this.template()).view.shots;
    const photos = await this.db
      .selectFrom('inventory.intake_car_photos')
      .select(['intake_id', 'shot_code', 'media_id'])
      .where('intake_id', 'in', rows.map((r) => r.id))
      .execute();
    return rows.map((r) => ({
      id: r.id,
      status: r.status,
      registration: r.registration_normalized,
      title: `${r.mfg_year} ${r.make} ${r.model}`,
      model_id: r.model_id,
      mfg_year: r.mfg_year,
      km: r.km,
      fuel: r.fuel,
      transmission: r.transmission,
      city: r.city,
      city_slug: r.city_slug,
      condition: r.condition as Condition,
      notes: r.notes,
      price_idea_paise: r.price_idea_paise,
      office_note: r.office_note,
      photos: shots.flatMap((s) => photos.filter((p) => p.intake_id === r.id && p.shot_code === s.code).map((p) => ({ shot_code: s.code, label: s.label, media_id: p.media_id }))),
      submitted_at: r.submitted_at.toISOString(),
      decided_at: r.decided_at?.toISOString() ?? null,
      version: r.version,
    }));
  }

  private async opsViews(rows: IntakeRow[]): Promise<IntakeCarOpsView[]> {
    const base = await this.views(rows);
    const questions = (await this.template()).view.items.map((i) => ({ code: i.code, label: i.label }));
    return base.map((v, i) => {
      const r = rows[i]!;
      return {
        ...v,
        inspector_name: r.inspector_name,
        location: r.lat === null || r.lng === null ? null : { lat: r.lat, lng: r.lng },
        questions,
        purchase_price_paise: r.purchase_price_paise,
        inventory_unit_id: r.inventory_unit_id,
        vehicle_id: r.vehicle_id,
      };
    });
  }
}

type IntakeRow = Awaited<ReturnType<ReturnType<IntakeService['query']>['execute']>>[number];
