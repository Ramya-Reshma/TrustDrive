import type { Dictionary } from '../i18n/en';
import { named, placeName } from '../i18n/format';

/** "45,000 km, Petrol, Chennai": the facts a dealer looks for, in their language. */
export function carFacts(car: { km: number | null; fuel: string | null; transmission?: string | null; city: string | null }, t: Dictionary): string {
  return [
    car.km !== null ? t.common.km(car.km.toLocaleString('en-IN')) : null,
    car.fuel ? named(t.fuel, car.fuel) : null,
    car.transmission ? named(t.transmission, car.transmission) : null,
    placeName(car.city, t),
  ]
    .filter(Boolean)
    .join(', ');
}
