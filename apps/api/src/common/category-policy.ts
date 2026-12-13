import { categoryPolicy, type CategoryPolicy } from '@trust-drive/domain';
import type { DbOrTrx } from '../db/database';

/** The rules that apply to a vehicle, by its category. */
export async function policyFor(db: DbOrTrx, vehicleId: string): Promise<CategoryPolicy> {
  const v = await db.selectFrom('vehicle.vehicles').select('category_code').where('id', '=', vehicleId).executeTakeFirstOrThrow();
  return categoryPolicy(v.category_code);
}
