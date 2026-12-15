import { Injectable } from '@nestjs/common';
import { INTAKE_TEMPLATE_CODE, inspectionJobMachine, inspectionMachine, scoreInspection } from '@trust-drive/domain';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Trx } from '../db/database';
import type { Actor } from '../identity/actor';
import type { LoadedTemplate } from '../inspection/templates.service';
import { MediaService } from '../media/media.service';
import { TransitionService } from '../platform/transition.service';
import { VehicleService } from '../vehicle/vehicle.module';

export type Condition = Record<string, 'ok' | 'minor' | 'major'>;

export interface ApprovedIntake {
  id: string;
  inspector_id: string;
  device_id: string;
  registration_normalized: string;
  km: number;
  condition: Condition;
  notes: string | null;
  lat: number | null;
  lng: number | null;
  submitted_at: Date;
  vehicleId: string;
  unitId: string;
  hub: { name: string; city_id: string };
  dealerNotes: string | null;
}

/**
 * Turns an approved intake car into an ordinary, already approved inspection with its report, so auctions, the dealers'
 * photo gallery and plate masking work exactly as for any other car.
 */
@Injectable()
export class IntakeReportService {
  constructor(
    private readonly media: MediaService,
    private readonly vehicles: VehicleService,
    private readonly transitions: TransitionService,
  ) {}

  async create(trx: Trx, actor: Actor, t: LoadedTemplate, c: ApprovedIntake): Promise<string> {
    const jobNumber = (await sql<{ n: string }>`select platform.next_number('INSP') as n`.execute(trx)).rows[0]!.n;
    const job = await trx
      .insertInto('inspection.inspection_jobs')
      .values({
        job_number: jobNumber,
        purpose: 'intake',
        vehicle_id: c.vehicleId,
        case_id: null,
        inventory_unit_id: c.unitId,
        city_id: c.hub.city_id,
        template_code: INTAKE_TEMPLATE_CODE,
        address: c.hub.name,
        scheduled_start: c.submitted_at,
        scheduled_end: new Date(c.submitted_at.getTime() + 3_600_000),
        assignee_id: c.inspector_id,
        status: 'approved',
        created_by: actor.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.transitions.recordInitial(trx, inspectionJobMachine.name, job.id, 'approved', actor.userId);

    const inspectionId = randomUUID();
    await trx
      .insertInto('inspection.inspections')
      .values({
        id: inspectionId,
        job_id: job.id,
        template_id: t.view.id,
        inspector_id: c.inspector_id,
        device_id: c.device_id,
        status: 'approved',
        started_at: c.submitted_at,
        submitted_at: c.submitted_at,
        checkin_at: c.lat === null ? null : c.submitted_at,
        checkin_lat: c.lat,
        checkin_lng: c.lng,
        registration_seen: c.registration_normalized,
        odometer_km: c.km,
        notes: c.notes,
      })
      .execute();
    await this.transitions.recordInitial(trx, inspectionMachine.name, inspectionId, 'approved', actor.userId);
    const answers = Object.entries(c.condition).map(([itemCode, severity]) => ({ itemCode, severity }));
    await trx
      .insertInto('inspection.inspection_answers')
      .values(answers.map((a) => ({ id: randomUUID(), inspection_id: inspectionId, item_id: t.itemIds.get(a.itemCode)!, severity: a.severity, value: null, note: null, device_updated_at: c.submitted_at })))
      .execute();
    const photos = await trx.selectFrom('inventory.intake_car_photos').select(['shot_code', 'media_id', 'captured_at']).where('intake_id', '=', c.id).execute();
    await trx
      .insertInto('inspection.inspection_media')
      .values(photos.map((p) => ({ inspection_id: inspectionId, media_id: p.media_id, shot_code: p.shot_code, captured_at: p.captured_at })))
      .execute();
    await this.media.attach(trx, photos.map((p) => p.media_id), inspectionId);

    // Fewer km than when we last saw the car: dealers must know that first.
    const lastKm = await this.vehicles.latestKm(trx, c.vehicleId);
    await this.vehicles.recordOdometer(trx, c.vehicleId, c.km, 'inspection', inspectionId);
    const score = scoreInspection(t.domain, { answers, tyres: [], damages: [] });
    const redFlags = [...score.redFlags, ...(lastKm !== null && c.km < lastKm ? ['odometer_lower_than_history'] : [])];
    const previous = await trx.selectFrom('inspection.inspection_reports').select(['id', 'version']).where('vehicle_id', '=', c.vehicleId).orderBy('version', 'desc').limit(1).executeTakeFirst();
    const reg = c.registration_normalized;
    const report = await trx
      .insertInto('inspection.inspection_reports')
      .values({
        vehicle_id: c.vehicleId,
        inspection_id: inspectionId,
        job_id: job.id,
        case_id: null,
        version: (previous?.version ?? 0) + 1,
        overall_score: score.overall,
        section_scores: JSON.stringify(score.sections),
        red_flags: redFlags,
        // A short check is enough for dealers, never for selling to a buyer: that needs the full certification.
        retail_eligible: false,
        public_payload: JSON.stringify({
          overall_score: score.overall,
          sections: score.sections,
          red_flags: redFlags,
          odometer_km: c.km,
          registration_masked: `${reg.slice(0, 4)}****${reg.slice(-2)}`,
          damages: [],
          tyres: [],
          notes: c.dealerNotes,
        }),
        internal_payload: JSON.stringify({ intake_car_id: c.id, answers, notes: c.notes, approved_by: actor.userId }),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    if (previous) await trx.updateTable('inspection.inspection_reports').set({ superseded_by: report.id }).where('id', '=', previous.id).execute();
    return report.id;
  }
}
