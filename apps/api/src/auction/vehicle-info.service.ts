import { Inject, Injectable } from '@nestjs/common';
import type { DealerVehicleInfoView } from '@trust-drive/contracts';
import { sql } from 'kysely';
import { Errors } from '../common/errors';
import { DB, type Db } from '../db/database';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { CHALLAN_PROVIDER, type ChallanProvider } from './challan-provider';

/**
 * The car behind an auction, for an invited dealer: the full inspection report (scores, red flags, damage map, tyres), the
 * challan check, the registration facts that matter to a buyer (owner count, insurance, loan → NOC) and the vehicle's own
 * timeline. Owner names, other dealers and other dealers' prices are never part of it.
 */
@Injectable()
export class VehicleInfoService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CHALLAN_PROVIDER) private readonly challans: ChallanProvider,
    private readonly authz: AuthzService,
  ) {}

  async forDealer(actor: Actor, auctionId: string): Promise<DealerVehicleInfoView> {
    const m = await this.db.selectFrom('identity.organisation_members').select('organisation_id').where('user_id', '=', actor.userId).executeTakeFirst();
    if (!m || !this.authz.can(actor, 'auction.bid.place', { organisationId: m.organisation_id })) throw Errors.forbidden('Only active dealers can do this');
    const a = await this.db
      .selectFrom('auction.auctions as a')
      .innerJoin('auction.auction_invitations as i', (j) => j.onRef('i.auction_id', '=', 'a.id').on('i.dealer_org_id', '=', m.organisation_id))
      .innerJoin('inspection.inspection_reports as rep', 'rep.id', 'a.inspection_report_id')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'a.vehicle_id')
      .select(['a.id', 'a.vehicle_id', 'v.registration_normalized as reg', 'rep.public_payload', 'rep.overall_score', 'rep.generated_at'])
      .where('a.id', '=', auctionId)
      .executeTakeFirst();
    if (!a) throw Errors.notFound('Auction');
    const p = a.public_payload as {
      sections?: { code: string; label: string; score: number }[];
      red_flags?: string[];
      odometer_km?: number | null;
      damages?: { panel: string; type: string; severity: string }[];
      tyres?: { position: string; tread_mm: number | null }[];
      notes?: string | null;
    };

    const [lookup, ownerships, readings, reports, attempts, challan] = await Promise.all([
      this.db.selectFrom('vehicle.registration_lookups').select(['record', 'created_at']).where('vehicle_id', '=', a.vehicle_id).where('found', '=', true).orderBy('created_at', 'desc').limit(1).executeTakeFirst(),
      this.db.selectFrom('vehicle.vehicle_ownerships').select(['period', sql<Date>`lower(period)`.as('since')]).where('vehicle_id', '=', a.vehicle_id).orderBy(sql`lower(period)`).execute(),
      this.db.selectFrom('vehicle.vehicle_odometer_readings').select(['km', 'recorded_at', 'source']).where('vehicle_id', '=', a.vehicle_id).orderBy('recorded_at').limit(20).execute(),
      this.db.selectFrom('inspection.inspection_reports').select(['generated_at', 'overall_score', 'version']).where('vehicle_id', '=', a.vehicle_id).orderBy('generated_at').execute(),
      this.db.selectFrom('auction.auctions').select(['auction_number', 'attempt_number', 'start_at', 'status']).where('vehicle_id', '=', a.vehicle_id).where('status', '=', 'no_sale').orderBy('start_at').execute(),
      a.reg ? this.challans.lookup(a.reg).catch(() => ({ provider: this.challans.name, status: 'unavailable' as const, count: 0, totalPaise: 0 })) : Promise.resolve(null),
    ]);

    const rec = lookup?.record as { ownerSerial?: number | null; insuranceValidUntil?: string | null; pucValidUntil?: string | null; fitnessValidUntil?: string | null; status?: string | null; hypothecated?: boolean } | undefined;
    const history: DealerVehicleInfoView['history'] = [];
    for (const r of reports) history.push({ at: r.generated_at.toISOString(), kind: 'inspection', title: `Inspected: score ${Number(r.overall_score).toFixed(1)}/10`, detail: r.version > 1 ? `Report version ${r.version}` : null, value: Number(r.overall_score) });
    for (const r of readings) history.push({ at: r.recorded_at.toISOString(), kind: 'odometer', title: `Odometer ${r.km.toLocaleString('en-IN')} km`, detail: r.source.replace(/_/g, ' '), value: r.km });
    for (const x of attempts) history.push({ at: x.start_at.toISOString(), kind: 'auction', title: `Earlier auction (attempt ${x.attempt_number}) ended without a sale`, detail: null, value: x.attempt_number });
    ownerships.forEach((o, i) => history.push({ at: new Date(o.since).toISOString(), kind: 'ownership', title: i === 0 ? 'Owner on record' : `Ownership change ${i}`, detail: null, value: i }));
    if (lookup) history.push({ at: lookup.created_at.toISOString(), kind: 'registration', title: 'Registration checked', detail: rec?.ownerSerial ? `Owner number ${rec.ownerSerial}` : null, value: rec?.ownerSerial ?? null });
    history.sort((x, y) => x.at.localeCompare(y.at));

    return {
      report: {
        overall_score: Number(a.overall_score),
        odometer_km: p.odometer_km ?? null,
        sections: p.sections ?? [],
        red_flags: p.red_flags ?? [],
        damages: p.damages ?? [],
        tyres: p.tyres ?? [],
        notes: p.notes ?? null,
        generated_at: a.generated_at.toISOString(),
      },
      challan: challan ? { provider: challan.provider, status: challan.status, count: challan.count, total_paise: challan.totalPaise, checked_at: new Date().toISOString() } : null,
      registration: rec
        ? {
            owner_serial: rec.ownerSerial ?? null,
            insurance_valid_until: rec.insuranceValidUntil ?? null,
            puc_valid_until: rec.pucValidUntil ?? null,
            fitness_valid_until: rec.fitnessValidUntil ?? null,
            status: rec.status ?? null,
            hypothecated: !!rec.hypothecated,
            noc_needed: !!rec.hypothecated,
            checked_at: lookup!.created_at.toISOString(),
          }
        : null,
      service_history: { known: false, note: 'Service records are not on file for this car. Ask your account manager if you need them.' },
      history,
    };
  }
}
