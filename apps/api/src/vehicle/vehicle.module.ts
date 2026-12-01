import { Injectable, Module } from '@nestjs/common';
import { isValidRegistration, normalizeRegistration } from '@trust-drive/domain';
import type { Trx } from '../db/database';
import { Errors } from '../common/errors';

/**
 * Vehicle registry (docs/architecture/03-lifecycle-and-routing.md §1).
 * One row per physical vehicle; identified by normalised registration (and VIN once known).
 */
@Injectable()
export class VehicleService {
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

  async recordOdometer(trx: Trx, vehicleId: string, km: number, source: 'seller' | 'inspection', sourceId: string): Promise<void> {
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
}

@Module({ providers: [VehicleService], exports: [VehicleService] })
export class VehicleModule {}
