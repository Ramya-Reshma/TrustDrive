import { Inject, Injectable } from '@nestjs/common';
import type { CarDetailsAdminView, CarDetailsBody } from '@trust-drive/contracts';
import { publicTextProblems } from '@trust-drive/domain';
import { sql } from 'kysely';
import { Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, type Db, type DbOrTrx } from '../db/database';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { AuditService } from '../platform/audit.service';

const isoDay = (column: string) => sql<string | null>`to_char(${sql.ref(column)}, 'YYYY-MM-DD')`;

/**
 * What staff enter for a car's public page: variant, ownership, insurance, specifications and features. It belongs to
 * the vehicle, so it stays when the car is listed again. Buyers read it through ListingsService.detail.
 */
@Injectable()
export class CarDetailsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
  ) {}

  async view(actor: Actor, listingId: string): Promise<CarDetailsAdminView> {
    this.authz.require(actor, 'listing.manage');
    const l = await this.db.selectFrom('listing.listings').select('vehicle_id').where('id', '=', listingId).executeTakeFirst();
    if (!l) throw Errors.notFound('Listing');
    return this.read(this.db, l.vehicle_id);
  }

  async save(actor: Actor, listingId: string, body: CarDetailsBody, meta: RequestMeta): Promise<CarDetailsAdminView> {
    this.authz.require(actor, 'listing.manage');
    return this.db.transaction().execute(async (trx) => {
      // The vehicle row is the lock: there may be no details row yet.
      const v = await trx
        .selectFrom('listing.listings as l')
        .innerJoin('vehicle.vehicles as v', 'v.id', 'l.vehicle_id')
        .select(['v.id', 'v.registration_normalized', 'v.td_number'])
        .where('l.id', '=', listingId)
        .forUpdate('v')
        .executeTakeFirst();
      if (!v) throw Errors.notFound('Listing');
      const before = await this.read(trx, v.id);
      if ((before.updated_at && Date.parse(before.updated_at)) !== (body.updated_at && Date.parse(body.updated_at))) throw Errors.versionConflict();

      // Buyers read this text: no registration, TrustDrive id or contact details.
      const texts = [body.variant_name, body.emission_norm, body.gearbox_type, ...body.features.map((f) => f.name)].filter((t): t is string => !!t);
      const problems = [...new Set(texts.flatMap((t) => publicTextProblems(t, { registration: v.registration_normalized, tdNumber: v.td_number })))];
      if (problems.length) throw Errors.validation(`Car details are shown to buyers. ${problems.join('. ')}.`);

      const { features, updated_at: _, ...fields } = body;
      // Dates go to the driver as plain text, so no time zone can move them by a day.
      const row = {
        ...fields,
        registered_on: sql<Date | null>`${fields.registered_on}::date`,
        insurance_valid_to: sql<Date | null>`${fields.insurance_valid_to}::date`,
        mileage_kmpl: fields.mileage_kmpl === null ? null : String(fields.mileage_kmpl),
        power_bhp: fields.power_bhp === null ? null : String(fields.power_bhp),
        torque_nm: fields.torque_nm === null ? null : String(fields.torque_nm),
        updated_at: new Date(),
      };
      await trx
        .insertInto('vehicle.vehicle_details')
        .values({ vehicle_id: v.id, ...row })
        .onConflict((oc) => oc.column('vehicle_id').doUpdateSet(row))
        .execute();
      await trx.deleteFrom('vehicle.vehicle_features').where('vehicle_id', '=', v.id).execute();
      if (features.length) {
        await trx
          .insertInto('vehicle.vehicle_features')
          .values(features.map((f, position) => ({ vehicle_id: v.id, ...f, position })))
          .execute();
      }
      const after = await this.read(trx, v.id);
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'vehicle.details_saved', entityType: 'vehicle', entityId: v.id, before, after, meta });
      return after;
    });
  }

  private async read(db: DbOrTrx, vehicleId: string): Promise<CarDetailsAdminView> {
    const d = await db
      .selectFrom('vehicle.vehicle_details')
      .selectAll()
      .select([isoDay('registered_on').as('registered_day'), isoDay('insurance_valid_to').as('insurance_day')])
      .where('vehicle_id', '=', vehicleId)
      .executeTakeFirst();
    const features = await db.selectFrom('vehicle.vehicle_features').select(['category', 'name', 'is_top']).where('vehicle_id', '=', vehicleId).orderBy('category').orderBy('position').orderBy('name').execute();
    const num = (v: string | null | undefined) => (v === null || v === undefined ? null : Number(v));
    return {
      updated_at: d?.updated_at.toISOString() ?? null,
      variant_name: d?.variant_name ?? null,
      mfg_month: d?.mfg_month ?? null,
      registered_on: d?.registered_day ?? null,
      owner_number: d?.owner_number ?? null,
      emission_norm: d?.emission_norm ?? null,
      gearbox_type: d?.gearbox_type ?? null,
      insurance_type: d?.insurance_type ?? null,
      insurance_valid_to: d?.insurance_day ?? null,
      mileage_kmpl: num(d?.mileage_kmpl),
      engine_cc: d?.engine_cc ?? null,
      power_bhp: num(d?.power_bhp),
      torque_nm: num(d?.torque_nm),
      seats: d?.seats ?? null,
      boot_litres: d?.boot_litres ?? null,
      fuel_tank_litres: d?.fuel_tank_litres ?? null,
      features,
    };
  }
}
