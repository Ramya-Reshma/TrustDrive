import { Body, Controller, Get, Inject, Injectable, Module, Param, ParseUUIDPipe, Patch } from '@nestjs/common';
import { updateVehicleBody, type VehicleView } from '@trust-drive/contracts';
import { isValidRegistration, isValidVin, normalizeRegistration, normalizeVin } from '@trust-drive/domain';
import { sql } from 'kysely';
import { z } from 'zod';
import { DB, isUniqueViolation, type Db, type Trx } from '../db/database';
import { AppError, Errors } from '../common/errors';
import { CurrentActor, Meta, RequirePermission, type RequestMeta } from '../common/request-context';
import { zp } from '../common/zod.pipe';
import type { Actor } from '../identity/actor';
import { AuditService } from '../platform/audit.service';

/**
 * Vehicle registry (docs/architecture/03-lifecycle-and-routing.md §1).
 * One row per physical vehicle; identified by normalised registration (and VIN once known).
 */
@Injectable()
export class VehicleService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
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
    await sql`insert into vehicle.vehicle_ownerships (vehicle_id, owner_party_id, period, source, source_id, rto_transfer_status)
              values (${vehicleId}, ${toPartyId}, tstzrange(${since}, null), ${source}, ${sourceId}, 'pending')`.execute(trx);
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
  constructor(private readonly vehicles: VehicleService) {}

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

@Module({ controllers: [VehiclesController], providers: [VehicleService], exports: [VehicleService] })
export class VehicleModule {}

export const isValidRegistrationNumber = (r: string) => isValidRegistration(normalizeRegistration(r));
