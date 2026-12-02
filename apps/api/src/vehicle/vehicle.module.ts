import { Body, Controller, Get, HttpCode, Inject, Injectable, Module, OnModuleInit, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import {
  RTO_DOCUMENT_TYPES,
  acceptRegistrationBody,
  rtoApproveBody,
  rtoCommandBody,
  rtoDocumentBody,
  rtoProofBody,
  rtoRejectBody,
  rtoSubmitBody,
  rtoVerifyDocumentBody,
  updateVehicleBody,
  type VehicleView,
} from '@trust-drive/contracts';
import { isValidRegistration, isValidVin, normalizeRegistration, normalizeVin } from '@trust-drive/domain';
import { sql } from 'kysely';
import { z } from 'zod';
import { DB, isUniqueViolation, type Db, type Trx } from '../db/database';
import { AppError, Errors } from '../common/errors';
import { CurrentActor, Meta, RequirePermission, type RequestMeta } from '../common/request-context';
import { zp } from '../common/zod.pipe';
import type { Actor } from '../identity/actor';
import { AuditService } from '../platform/audit.service';
import { APP_CONFIG, type AppConfig } from '../config/env';
import { OutboxService } from '../platform/outbox.service';
import { REGISTRATION_PROVIDER, createRegistrationProvider } from './registration-provider';
import { RegistrationService } from './registration.service';
import { RtoTransfersService } from './rto.service';

/**
 * Vehicle registry (docs/architecture/03-lifecycle-and-routing.md §1).
 * One row per physical vehicle; identified by normalised registration (and VIN once known).
 */
@Injectable()
export class VehicleService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly rto: RtoTransfersService,
  ) {}

  /**
   * Finds the vehicle with this registration or creates it. Race-safe: concurrent callers converge
   * on the same row via the partial unique index on registration_normalized.
   */
  async resolveByRegistration(trx: Trx, registrationRaw: string): Promise<{ id: string; registration: string; created: boolean }> {
    const registration = normalizeRegistration(registrationRaw);
    if (!isValidRegistration(registration)) {
      throw Errors.validation('Enter a valid registration number, e.g. KA05MN1234', { field: 'registration' });
    }
    const inserted = await trx
      .insertInto('vehicle.vehicles')
      .values({ registration_normalized: registration })
      .onConflict((oc) => oc.column('registration_normalized').where('registration_normalized', 'is not', null).doNothing())
      .returning('id')
      .executeTakeFirst();
    if (inserted) return { id: inserted.id, registration, created: true };
    const existing = await trx
      .selectFrom('vehicle.vehicles')
      .select('id')
      .where('registration_normalized', '=', registration)
      .executeTakeFirstOrThrow();
    return { id: existing.id, registration, created: false };
  }

  async recordOdometer(trx: Trx, vehicleId: string, km: number, source: 'seller' | 'inspection' | 'document', sourceId: string): Promise<void> {
    const last = await trx
      .selectFrom('vehicle.vehicle_odometer_readings')
      .select('km')
      .where('vehicle_id', '=', vehicleId)
      .orderBy('recorded_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    await trx
      .insertInto('vehicle.vehicle_odometer_readings')
      .values({ vehicle_id: vehicleId, km, source, source_id: sourceId, anomaly: !!last && km < last.km })
      .execute();
  }

  async latestKm(db: Db | Trx, vehicleId: string): Promise<number | null> {
    const r = await db
      .selectFrom('vehicle.vehicle_odometer_readings')
      .select('km')
      .where('vehicle_id', '=', vehicleId)
      .orderBy('recorded_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    return r?.km ?? null;
  }

  /**
   * Ownership: closes the current owner's open period and opens the new owner's period, in one
   * transaction. The exclusion constraint guarantees periods never overlap.
   */
  async transferOwnership(trx: Trx, vehicleId: string, fromPartyId: string, toPartyId: string, source: 'purchase_order' | 'sale_order' | 'auction_result' | 'owner_sale' | 'trade_purchase', sourceId: string, since: Date) {
    const open = await trx
      .selectFrom('vehicle.vehicle_ownerships')
      .select(['id', 'owner_party_id'])
      .where('vehicle_id', '=', vehicleId)
      .where(sql<boolean>`upper_inf(period)`)
      .forUpdate()
      .executeTakeFirst();
    if (open) {
      await sql`update vehicle.vehicle_ownerships set period = tstzrange(lower(period), ${since}) where id = ${open.id}`.execute(trx);
    } else {
      // First record we have: the seller owned it at least until now (start unknown).
      await sql`insert into vehicle.vehicle_ownerships (vehicle_id, owner_party_id, period, source, source_id)
                values (${vehicleId}, ${fromPartyId}, tstzrange(null, ${since}), 'manual', ${sourceId})`.execute(trx);
    }
    const created = await sql<{ id: string }>`insert into vehicle.vehicle_ownerships (vehicle_id, owner_party_id, period, source, source_id, rto_transfer_status)
              values (${vehicleId}, ${toPartyId}, tstzrange(${since}, null), ${source}, ${sourceId}, 'pending') returning id`.execute(trx);
    // Every change of owner is tracked until the RTO issues the RC in the new name (ADR 0012).
    await this.rto.open(trx, { vehicleId, ownershipId: created.rows[0]!.id, fromPartyId, toPartyId, sourceType: source, sourceId, at: since });
  }

  async view(id: string): Promise<VehicleView> {
    const v = await this.db
      .selectFrom('vehicle.vehicles as v')
      .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
      .leftJoin('vehicle.models as md', 'md.id', 'v.model_id')
      .select([
        'v.id',
        'v.registration_normalized',
        'v.vin_normalized',
        'v.make_id',
        'mk.name as make',
        'v.model_id',
        'md.name as model',
        'v.mfg_year',
        'v.fuel',
        'v.transmission',
        'v.color',
        'v.identity_status',
        'v.version',
      ])
      .where('v.id', '=', id)
      .executeTakeFirst();
    if (!v) throw Errors.notFound('Vehicle');
    return {
      id: v.id,
      registration: v.registration_normalized,
      vin: v.vin_normalized,
      make_id: v.make_id,
      make: v.make,
      model_id: v.model_id,
      model: v.model,
      mfg_year: v.mfg_year,
      fuel: v.fuel,
      transmission: v.transmission,
      color: v.color,
      identity_status: v.identity_status,
      version: v.version,
    };
  }

  async update(actor: Actor, id: string, body: z.infer<typeof updateVehicleBody>, meta: RequestMeta): Promise<VehicleView> {
    try {
      await this.db.transaction().execute(async (trx) => {
        const v = await trx.selectFrom('vehicle.vehicles').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
        if (!v) throw Errors.notFound('Vehicle');
        if (v.version !== body.version) throw Errors.versionConflict(v.version);
        if (body.model_id) {
          const m = await trx.selectFrom('vehicle.models').select('make_id').where('id', '=', body.model_id).executeTakeFirst();
          if (!m) throw Errors.validation('Unknown model');
          if (body.make_id && m.make_id !== body.make_id) throw Errors.validation('Model does not belong to the chosen make');
          body.make_id = m.make_id;
        }
        let vin: string | undefined;
        if (body.vin) {
          vin = normalizeVin(body.vin);
          if (!isValidVin(vin)) throw Errors.validation('VIN must be 17 characters (no I, O or Q)');
        }
        const patch = {
          ...(body.make_id ? { make_id: body.make_id } : {}),
          ...(body.model_id ? { model_id: body.model_id } : {}),
          ...(body.mfg_year ? { mfg_year: body.mfg_year } : {}),
          ...(body.fuel ? { fuel: body.fuel } : {}),
          ...(body.transmission ? { transmission: body.transmission } : {}),
          ...(body.color ? { color: body.color } : {}),
          ...(vin ? { vin_normalized: vin } : {}),
        };
        await trx
          .updateTable('vehicle.vehicles')
          .set({ ...patch, updated_at: sql`now()`, version: sql`version + 1` })
          .where('id', '=', id)
          .execute();
        await this.audit.record(trx, {
          actorUserId: actor.userId,
          action: 'vehicle.updated',
          entityType: 'vehicle',
          entityId: id,
          before: { make_id: v.make_id, model_id: v.model_id, mfg_year: v.mfg_year, fuel: v.fuel, transmission: v.transmission, vin: v.vin_normalized },
          after: patch,
          meta,
        });
      });
    } catch (err) {
      if (isUniqueViolation(err, 'vehicles_vin_uq')) throw new AppError('VALIDATION_FAILED', 409, 'Another vehicle already has this VIN');
      throw err;
    }
    return this.view(id);
  }
}

@Controller('ops/vehicles')
export class VehiclesController {
  constructor(
    private readonly vehicles: VehicleService,
    private readonly registration: RegistrationService,
  ) {}

  @RequirePermission('acquisition.case.read')
  @Get(':id/registration')
  async registrationCheck(@Param('id', ParseUUIDPipe) id: string) {
    return { data: { enabled: this.registration.enabled, lookup: await this.registration.latest(id) } };
  }

  @RequirePermission('vehicle.lookup')
  @Post(':id/registration/lookup')
  @HttpCode(200)
  async lookup(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    if (!this.registration.enabled) throw new AppError('UPSTREAM_UNAVAILABLE', 503, 'Registration lookups are not set up yet');
    return { data: { enabled: true, lookup: await this.registration.lookup(id, 'staff', a.userId, true) } };
  }

  @RequirePermission('acquisition.route.override')
  @Post(':id/registration/accept')
  @HttpCode(200)
  async accept(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(acceptRegistrationBody)) b: z.infer<typeof acceptRegistrationBody>, @Meta() m: RequestMeta) {
    return { data: { enabled: this.registration.enabled, lookup: await this.registration.accept(a, id, b.reason, m) } };
  }

  @RequirePermission('acquisition.case.read')
  @Get(':id')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.vehicles.view(id) };
  }

  @RequirePermission('vehicle.manage')
  @Patch(':id')
  async update(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(updateVehicleBody)) b: z.infer<typeof updateVehicleBody>, @Meta() m: RequestMeta) {
    return { data: await this.vehicles.update(a, id, b, m) };
  }
}

const rtoDocType = (d: string) => {
  if (!(RTO_DOCUMENT_TYPES as readonly string[]).includes(d)) throw Errors.validation('Unknown document type');
  return d as (typeof RTO_DOCUMENT_TYPES)[number];
};

@Controller('ops/rto-transfers')
export class RtoTransfersController {
  constructor(private readonly rto: RtoTransfersService) {}

  @RequirePermission('rto.transfer.manage')
  @Get()
  async list(@CurrentActor() a: Actor, @Query('status') status?: string, @Query('overdue') overdue?: string, @Query('responsible') responsible?: string) {
    return { data: await this.rto.list(a, { status, overdue: overdue === 'true', responsible }) };
  }

  @RequirePermission('rto.transfer.manage')
  @Get(':id')
  async get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.rto.view(a, id) };
  }

  @RequirePermission('rto.transfer.manage')
  @Post(':id/documents/:docType')
  @HttpCode(200)
  async upload(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Param('docType') d: string, @Body(zp(rtoDocumentBody)) b: z.infer<typeof rtoDocumentBody>, @Meta() m: RequestMeta) {
    return { data: await this.rto.uploadDocument(a, id, rtoDocType(d), b.media_id, m) };
  }

  @RequirePermission('rto.transfer.manage')
  @Post(':id/documents/:docType/verify')
  @HttpCode(200)
  async verify(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Param('docType') d: string, @Body(zp(rtoVerifyDocumentBody)) b: z.infer<typeof rtoVerifyDocumentBody>, @Meta() m: RequestMeta) {
    return { data: await this.rto.verifyDocument(a, id, rtoDocType(d), b, m) };
  }

  @RequirePermission('rto.transfer.manage')
  @Post(':id/submit')
  @HttpCode(200)
  async submit(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(rtoSubmitBody)) b: z.infer<typeof rtoSubmitBody>, @Meta() m: RequestMeta) {
    return { data: await this.rto.submit(a, id, b, m) };
  }

  @RequirePermission('rto.transfer.manage')
  @Post(':id/approve')
  @HttpCode(200)
  async approve(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(rtoApproveBody)) b: z.infer<typeof rtoApproveBody>, @Meta() m: RequestMeta) {
    return { data: await this.rto.approve(a, id, b, m) };
  }

  @RequirePermission('rto.transfer.manage')
  @Post(':id/reject')
  @HttpCode(200)
  async reject(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(rtoRejectBody)) b: z.infer<typeof rtoRejectBody>, @Meta() m: RequestMeta) {
    return { data: await this.rto.reject(a, id, b, m) };
  }

  @RequirePermission('rto.transfer.manage')
  @Post(':id/:event')
  @HttpCode(200)
  async command(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Param('event') event: string, @Body(zp(rtoCommandBody)) b: z.infer<typeof rtoCommandBody>, @Meta() m: RequestMeta) {
    if (event !== 'reopen' && event !== 'cancel') throw Errors.notFound('Action');
    return { data: await this.rto.command(a, id, event, b, m) };
  }
}

/** A person's (or their dealership's) transfers: cars coming to them and cars leaving their name. */
@Controller('me/rto-transfers')
export class MyRtoTransfersController {
  constructor(private readonly rto: RtoTransfersService) {}

  @Get()
  async list(@CurrentActor() a: Actor) {
    return { data: await this.rto.mine(a) };
  }

  @Post(':id/proof')
  @HttpCode(200)
  async proof(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(rtoProofBody)) b: z.infer<typeof rtoProofBody>, @Meta() m: RequestMeta) {
    return { data: await this.rto.submitProof(a, id, b, m) };
  }
}

@Module({
  controllers: [VehiclesController, RtoTransfersController, MyRtoTransfersController],
  providers: [
    { provide: REGISTRATION_PROVIDER, inject: [APP_CONFIG], useFactory: (cfg: AppConfig) => createRegistrationProvider(cfg) },
    VehicleService,
    RtoTransfersService,
    RegistrationService,
  ],
  exports: [VehicleService, RtoTransfersService, RegistrationService],
})
export class VehicleModule implements OnModuleInit {
  constructor(
    private readonly outbox: OutboxService,
    private readonly registration: RegistrationService,
    @Inject(DB) private readonly db: Db,
  ) {}

  onModuleInit(): void {
    // A new seller lead: check the registration in the background (failures leave it for staff to retry).
    this.outbox.on('case.created', async (e) => {
      if (!this.registration.enabled) return;
      const p = e.payload as { case_id: string };
      const c = await this.db.selectFrom('acquisition.acquisition_cases').select('vehicle_id').where('id', '=', p.case_id).executeTakeFirst();
      if (c) await this.registration.lookup(c.vehicle_id, 'seller_intake', null).catch(() => undefined);
    });
  }
}

export const isValidRegistrationNumber = (r: string) => isValidRegistration(normalizeRegistration(r));
