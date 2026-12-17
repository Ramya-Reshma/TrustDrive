import { Inject, Injectable, Logger } from '@nestjs/common';
import type { RegistrationLookupView } from '@trust-drive/contracts';
import { LOOKUP_POLICY, hasBlockingFlags, normalizeFuel, registrationFlags, type LookupFlag, type RegistrationRecord } from '@trust-drive/domain';
import { sql } from 'kysely';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, type Db, type DbOrTrx } from '../db/database';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { OpsTaskService } from '../ops/ops.module';
import { AuditService } from '../platform/audit.service';
import { REGISTRATION_PROVIDER, type RegistrationProvider } from './registration-provider';

/**
 * Registration (VAHAN) lookups (ADR 0013). Run when a seller submits a car and on demand by staff. The record
 * fills gaps in the vehicle's details and raises flags; theft, blacklisting, a suspended registration or a
 * chassis mismatch block offers, auctions and listings until an admin accepts them with a reason.
 */
@Injectable()
export class RegistrationService {
  private readonly log = new Logger('Registration');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REGISTRATION_PROVIDER) private readonly provider: RegistrationProvider,
    private readonly authz: AuthzService,
    private readonly tasks: OpsTaskService,
    private readonly audit: AuditService,
  ) {}

  get enabled() {
    return this.provider.enabled;
  }

  /** Looks the car up (reusing a recent result unless `fresh`), stores it, fills missing details. */
  async lookup(vehicleId: string, trigger: 'seller_intake' | 'staff', requestedBy: string | null, fresh = false): Promise<RegistrationLookupView | null> {
    if (!this.provider.enabled) return null;
    const v = await this.db.selectFrom('vehicle.vehicles').select(['id', 'registration_normalized', 'vin_normalized', 'mfg_year', 'fuel', 'color', 'make_id', 'model_id']).where('id', '=', vehicleId).executeTakeFirst();
    if (!v?.registration_normalized) throw Errors.validation('This car has no registration number to look up');
    if (!fresh) {
      const recent = await this.db
        .selectFrom('vehicle.registration_lookups')
        .select('id')
        .where('vehicle_id', '=', vehicleId)
        .where('created_at', '>', sql<Date>`now() - make_interval(hours => ${LOOKUP_POLICY.cacheHours})`)
        .orderBy('created_at', 'desc')
        .executeTakeFirst();
      if (recent) return this.latest(vehicleId);
    }
    let record: RegistrationRecord;
    try {
      record = await this.provider.lookup(v.registration_normalized);
    } catch (err) {
      this.log.warn(`Lookup ${v.registration_normalized}: ${(err as Error).message}`);
      throw new AppError('UPSTREAM_UNAVAILABLE', 503, 'The registration service did not answer. Try again in a minute.');
    }
    const flags = registrationFlags(record, new Date(), { vehicleChassis: v.vin_normalized });
    const blocking = hasBlockingFlags(flags);
    await this.db.transaction().execute(async (trx) => {
      await trx
        .insertInto('vehicle.registration_lookups')
        .values({ vehicle_id: vehicleId, registration: v.registration_normalized!, provider: this.provider.name, trigger, requested_by: requestedBy, found: record.found, record: JSON.stringify(record), flags: JSON.stringify(flags), blocking })
        .execute();
      // Fill only what we do not know yet; never overwrite what staff entered.
      const fill: Record<string, unknown> = {};
      if (record.found) {
        if (!v.mfg_year && record.mfgYear) fill.mfg_year = record.mfgYear;
        const fuel = normalizeFuel(record.fuel);
        if (!v.fuel && fuel) fill.fuel = fuel;
        if (!v.color && record.color) fill.color = record.color.toLowerCase();
        if (!v.make_id && record.maker) {
          const make = await trx.selectFrom('vehicle.makes').select('id').where(sql<boolean>`upper(${record.maker}) like upper(name) || '%'`).executeTakeFirst();
          if (make) {
            fill.make_id = make.id;
            if (!v.model_id && record.model) {
              const model = await trx.selectFrom('vehicle.models').select('id').where('make_id', '=', make.id).where(sql<boolean>`upper(${record.model}) like upper(name) || '%'`).orderBy(sql`char_length(name)`, 'desc').executeTakeFirst();
              if (model) fill.model_id = model.id;
            }
          }
        }
      }
      if (Object.keys(fill).length) await trx.updateTable('vehicle.vehicles').set({ ...fill, updated_at: new Date(), version: sql`version + 1` }).where('id', '=', vehicleId).execute();
      if (blocking) {
        await this.tasks.create(trx, {
          type: 'registration_flag',
          entityType: 'vehicle',
          entityId: vehicleId,
          title: `${v.registration_normalized}: ${flags.filter((f) => f.severity === 'critical').map((f) => f.message).join('; ')}`,
          priority: 1,
          dueInMinutes: 120,
        });
      }
    });
    return this.latest(vehicleId);
  }

  async latest(vehicleId: string, db: DbOrTrx = this.db): Promise<RegistrationLookupView | null> {
    const r = await db
      .selectFrom('vehicle.registration_lookups as l')
      .leftJoin('identity.users as u', 'u.id', 'l.accepted_by')
      .selectAll('l')
      .select('u.name as accepted_by_name')
      .where('l.vehicle_id', '=', vehicleId)
      .orderBy('l.created_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (!r) return null;
    return {
      id: r.id,
      provider: r.provider,
      checked_at: r.created_at.toISOString(),
      found: r.found,
      record: r.record as unknown as RegistrationRecord,
      flags: r.flags as unknown as LookupFlag[],
      blocking: r.blocking,
      accepted: r.accepted_at ? { by: r.accepted_by_name ?? 'Admin', reason: r.accepted_reason!, at: r.accepted_at.toISOString() } : null,
    };
  }

  /** Why the car cannot be bought, auctioned or listed now (null: it can). */
  async saleBlocker(db: DbOrTrx, vehicleId: string): Promise<string | null> {
    const l = await this.latest(vehicleId, db);
    if (!l || !l.blocking || l.accepted) return null;
    return `Registration check: ${l.flags.filter((f) => f.severity === 'critical').map((f) => f.message).join('; ')}. An admin must review it first.`;
  }

  /** An admin accepts the critical findings (e.g. a cleared blacklist with proof) with a reason. */
  async accept(actor: Actor, vehicleId: string, reason: string, meta: RequestMeta): Promise<RegistrationLookupView> {
    this.authz.require(actor, 'acquisition.route.override');
    await this.db.transaction().execute(async (trx) => {
      const l = await trx.selectFrom('vehicle.registration_lookups').select(['id', 'blocking', 'accepted_at']).where('vehicle_id', '=', vehicleId).orderBy('created_at', 'desc').limit(1).forUpdate().executeTakeFirst();
      if (!l) throw Errors.notFound('Registration check');
      if (!l.blocking || l.accepted_at) throw Errors.invalidTransition(l.accepted_at ? 'accepted' : 'clear', 'accept');
      await trx.updateTable('vehicle.registration_lookups').set({ accepted_by: actor.userId, accepted_reason: reason, accepted_at: sql`now()` }).where('id', '=', l.id).execute();
      await this.tasks.closeOpen(trx, vehicleId, ['registration_flag'], actor.userId);
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'registration.flags_accepted', entityType: 'vehicle', entityId: vehicleId, after: { lookup_id: l.id, reason }, meta });
    });
    return (await this.latest(vehicleId))!;
  }
}
