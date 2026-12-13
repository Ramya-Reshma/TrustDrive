/**
 * Phase 2 contracts: inspection jobs, inspector offline sync, QC and reports.
 * See docs/architecture/04-inspection-qc-offline.md §6.3 for the sync protocol.
 */
import { z } from 'zod';

const uuid = z.string().uuid();
const isoTime = z.string().datetime({ offset: true });
const severity = z.enum(['ok', 'minor', 'major', 'na']);

// ---------------------------------------------------------------- ops: jobs
export const createEvaluationJobBody = z
  .object({
    case_version: z.number().int().min(1),
    scheduled_start: isoTime,
    scheduled_end: isoTime.optional(),
    address: z.string().trim().min(5).max(500),
    assignee_id: uuid.optional(),
  })
  .strict();
export const assignJobBody = z.object({ version: z.number().int().min(1), inspector_id: uuid }).strict();
export const cancelJobBody = z.object({ version: z.number().int().min(1), reason: z.string().trim().min(3).max(500) }).strict();
export const jobListQuery = z.object({
  status: z.string().max(30).optional(),
  assignee: z.union([z.literal('me'), z.literal('unassigned'), uuid]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export interface InspectionJobView {
  id: string;
  job_number: string;
  purpose: string;
  status: string;
  vehicle_id: string;
  registration: string | null;
  case_id: string | null;
  case_number: string | null;
  city: string;
  address: string;
  scheduled_start: string;
  scheduled_end: string;
  assignee_id: string | null;
  assignee_name: string | null;
  lock_device_id: string | null;
  lock_expires_at: string | null;
  latest_inspection: { id: string; status: string } | null;
  /** Checklist: 'verified' can be done in the web portal or the app; others in the Trust Drive Inspector app. */
  template_code: string;
  version: number;
}

export interface InspectorView {
  id: string;
  name: string | null;
  phone_masked: string;
}

// ---------------------------------------------------------------- templates
export interface TemplateView {
  id: string;
  code: string;
  version: number;
  sections: { code: string; label: string; weight: number }[];
  items: {
    code: string;
    section: string;
    label: string;
    input_type: 'condition' | 'flag' | 'number' | 'text';
    required: boolean;
    weight: number;
    red_flag: boolean;
    requires_photo_on: ('ok' | 'minor' | 'major' | 'na')[];
  }[];
  shots: { code: string; label: string; required: boolean }[];
  /** False for templates that rate tyres as a checklist item instead of tread depth. */
  tyre_readings_required: boolean;
  /** The wheels this template has; `required` ones need a tread reading. */
  tyre_positions: { position: string; required: boolean }[];
}

// ---------------------------------------------------------------- inspector sync: pull
export interface InspectorJobView {
  id: string;
  job_number: string;
  purpose: string;
  status: string;
  template_id: string;
  registration: string | null;
  /** Permanent TrustDrive vehicle id (internal; never shown to buyers). */
  td_number: string;
  /** Admin's notes for this inspection, if any. */
  instructions: string | null;
  /** A TrustDrive verified listing: the seller's photos are at GET /inspector/jobs/:id. */
  verified: boolean;
  address: string;
  scheduled_start: string;
  scheduled_end: string;
  seller_first_name: string | null;
  /** Live attempt on this job, if any (lets a reinstalled app resume). */
  inspection: { id: string; status: string } | null;
  /** Items/shots reopened by QC; everything else is locked while reshooting. */
  reshoot: { target_type: 'shot' | 'item' | 'damage'; target_ref: string; reason_code: string }[];
}

export interface SyncPullResult {
  server_time: string;
  device: { id: string; status: 'pending' | 'approved' | 'revoked' };
  jobs: InspectorJobView[];
  templates: TemplateView[];
}

// ---------------------------------------------------------------- inspector sync: push
const base = { client_mutation_id: uuid };
export const syncMutation = z.discriminatedUnion('type', [
  z.object({
    ...base,
    type: z.literal('START_INSPECTION'),
    payload: z.object({ inspection_id: uuid, job_id: uuid, template_id: uuid, started_at: isoTime }).strict(),
  }),
  z.object({
    ...base,
    type: z.literal('CHECK_IN'),
    payload: z
      .object({ inspection_id: uuid, at: isoTime, lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracy_m: z.number().min(0).max(100000) })
      .strict(),
  }),
  z.object({
    ...base,
    type: z.literal('SET_IDENTITY'),
    payload: z
      .object({
        inspection_id: uuid,
        registration_seen: z.string().trim().min(4).max(20),
        vin_entered: z.string().trim().max(30).optional(),
        odometer_km: z.number().int().min(0).max(2_000_000),
      })
      .strict(),
  }),
  z.object({
    ...base,
    type: z.literal('UPSERT_ANSWER'),
    payload: z
      .object({
        inspection_id: uuid,
        answer_id: uuid,
        item_code: z.string().min(1).max(60),
        severity: severity.nullable().optional(),
        value: z.union([z.boolean(), z.number(), z.string().max(2000)]).nullable().optional(),
        note: z.string().max(2000).nullable().optional(),
        updated_at: isoTime,
      })
      .strict(),
  }),
  z.object({
    ...base,
    type: z.literal('UPSERT_DAMAGE'),
    payload: z
      .object({
        inspection_id: uuid,
        damage_id: uuid,
        panel_code: z.string().min(1).max(60),
        x: z.number().min(0).max(1).optional(),
        y: z.number().min(0).max(1).optional(),
        damage_type: z.enum(['scratch', 'dent', 'crack', 'rust', 'repaint', 'missing', 'other']),
        severity: z.union([z.literal(1), z.literal(2), z.literal(3)]),
        note: z.string().max(1000).nullable().optional(),
        deleted: z.boolean().default(false),
        updated_at: isoTime,
      })
      .strict(),
  }),
  z.object({
    ...base,
    type: z.literal('UPSERT_TYRE'),
    payload: z
      .object({
        inspection_id: uuid,
        position: z.enum(['fl', 'fr', 'rl', 'rr', 'spare']),
        tread_mm: z.number().min(0).max(20),
        brand: z.string().max(60).optional(),
        dot_week_year: z.string().max(10).optional(),
      })
      .strict(),
  }),
  z.object({
    ...base,
    type: z.literal('ADD_OBD_CODE'),
    payload: z
      .object({
        inspection_id: uuid,
        obd_id: uuid,
        code: z.string().regex(/^[PBCU][0-9A-F]{4}$/i),
        description: z.string().max(300).optional(),
        status: z.enum(['stored', 'pending', 'permanent']).default('stored'),
      })
      .strict(),
  }),
  z.object({
    ...base,
    type: z.literal('ATTACH_MEDIA'),
    payload: z
      .object({
        inspection_id: uuid,
        media_id: uuid,
        shot_code: z.string().max(60).optional(),
        item_code: z.string().max(60).optional(),
        damage_id: uuid.optional(),
        captured_at: isoTime,
        lat: z.number().min(-90).max(90).optional(),
        lng: z.number().min(-180).max(180).optional(),
      })
      .strict()
      .refine((p) => [p.shot_code, p.item_code, p.damage_id].filter(Boolean).length === 1, {
        message: 'exactly one of shot_code, item_code, damage_id',
      }),
  }),
  z.object({
    ...base,
    type: z.literal('SET_NOTES'),
    payload: z
      .object({
        inspection_id: uuid,
        notes: z.string().max(5000).nullable().optional(),
        test_drive_skipped_reason: z.string().max(200).nullable().optional(),
      })
      .strict(),
  }),
  z.object({
    ...base,
    type: z.literal('SUBMIT_INSPECTION'),
    payload: z.object({ inspection_id: uuid, submitted_at: isoTime }).strict(),
  }),
]);
export type SyncMutation = z.infer<typeof syncMutation>;

export const syncPushBody = z.object({ mutations: z.array(syncMutation).min(1).max(200) }).strict();

export type MutationOutcome = 'applied' | 'duplicate' | 'rejected';
export interface MutationResult {
  client_mutation_id: string;
  status: MutationOutcome;
  code?: string;
  message?: string;
  details?: unknown;
}
export interface SyncPushResult {
  server_time: string;
  results: MutationResult[];
}

// ---------------------------------------------------------------- QC
export const qcFinding = z
  .object({
    target_type: z.enum(['shot', 'item', 'damage']),
    target_ref: z.string().min(1).max(60),
    finding: z.enum(['reshoot', 'adjust']),
    reason_code: z.enum(['blurry', 'wrong_angle', 'missing', 'dark', 'obstructed', 'incorrect_assessment', 'other']),
    adjusted_severity: severity.optional(),
  })
  .strict()
  .refine((f) => f.finding !== 'adjust' || (f.target_type === 'item' && f.adjusted_severity !== undefined), {
    message: 'adjust findings must target an item and give adjusted_severity',
  });

export const qcDecisionBody = z
  .object({
    version: z.number().int().min(1),
    outcome: z.enum(['approved', 'reshoot', 'rejected']),
    notes: z.string().trim().max(2000).optional(),
    findings: z.array(qcFinding).max(100).default([]),
  })
  .strict()
  .refine((b) => b.outcome !== 'reshoot' || b.findings.some((f) => f.finding === 'reshoot'), {
    message: 'a reshoot decision needs at least one reshoot finding',
  })
  .refine((b) => b.outcome !== 'rejected' || (b.notes?.length ?? 0) >= 3, { message: 'rejection needs notes' });
export type QcDecisionBody = z.infer<typeof qcDecisionBody>;

export interface QcQueueItem {
  inspection_id: string;
  job_id: string;
  job_number: string;
  purpose: string;
  registration: string | null;
  city: string;
  inspector_name: string | null;
  submitted_at: string | null;
  status: string;
  flags: string[];
  integrity: { critical: number; warning: number };
  claimed_by_me: boolean;
}

export interface InspectionDetailView {
  id: string;
  status: string;
  version: number;
  job: InspectionJobView;
  inspector: { id: string; name: string | null };
  started_at: string;
  submitted_at: string | null;
  checkin: { at: string; lat: number; lng: number; accuracy_m: number | null } | null;
  registration_seen: string | null;
  vin_entered: string | null;
  odometer_km: number | null;
  notes: string | null;
  test_drive_skipped_reason: string | null;
  flags: string[];
  template: TemplateView;
  answers: { item_code: string; severity: string | null; value: unknown; note: string | null }[];
  damages: { id: string; panel_code: string; damage_type: string; severity: number; note: string | null }[];
  tyres: { position: string; tread_mm: number; brand: string | null }[];
  obd_codes: { code: string; description: string | null; status: string }[];
  media: { media_id: string; shot_code: string | null; item_code: string | null; damage_id: string | null; status: string }[];
  open_findings: { target_type: string; target_ref: string; finding: string; reason_code: string }[];
  qc_lease: { user_id: string; expires_at: string } | null;
  report_id: string | null;
  integrity: { checked_at: string | null; flags: IntegrityFlagView[] };
}

// ---------------------------------------------------------------- integrity (fraud) checks
export interface IntegrityFlagView {
  id: string;
  code: string;
  severity: 'critical' | 'warning' | 'info';
  message: string;
  detail: Record<string, unknown>;
  status: 'open' | 'cleared' | 'resolved';
  cleared_by: string | null;
  cleared_reason: string | null;
  cleared_at: string | null;
}

export const clearFlagBody = z.object({ reason: z.string().trim().min(10).max(500) }).strict();

export interface InspectorIntegrityRow {
  inspector_id: string;
  name: string | null;
  inspections: number;
  approved: number;
  rejected: number;
  reshoot_rate: number;
  critical_flags: number;
  critical_cleared: number;
  flagged_inspections: number;
  last_critical_at: string | null;
}

export interface ReportView {
  id: string;
  vehicle_id: string;
  inspection_id: string;
  version: number;
  overall_score: number;
  section_scores: { code: string; label: string; score: number }[];
  red_flags: string[];
  retail_eligible: boolean;
  generated_at: string;
  superseded_by: string | null;
  internal: unknown;
}
