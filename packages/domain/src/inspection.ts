/**
 * Inspection domain rules: state machines, completeness validation and scoring.
 * Pure functions, shared by the API (authoritative) and the inspector app (instant feedback).
 * See docs/architecture/04-inspection-qc-offline.md §2.3–2.5 and §5.
 */
import { defineMachine } from './state-machine';

// ------------------------------------------------------------------ state machines
export const INSPECTION_JOB_STATES = ['unassigned', 'assigned', 'in_progress', 'submitted', 'approved', 'cancelled'] as const;
export type InspectionJobStatus = (typeof INSPECTION_JOB_STATES)[number];
export type InspectionJobEvent = 'assign' | 'start' | 'submit' | 'reopen' | 'approve' | 'cancel';

export const inspectionJobMachine = defineMachine<InspectionJobStatus, InspectionJobEvent>({
  name: 'inspection_job',
  initial: 'unassigned',
  states: INSPECTION_JOB_STATES,
  terminal: ['approved', 'cancelled'],
  transitions: [
    { from: ['unassigned', 'assigned'], event: 'assign', to: 'assigned', permission: 'inspection.job.manage' },
    { from: 'assigned', event: 'start', to: 'in_progress' },
    { from: 'in_progress', event: 'submit', to: 'submitted' },
    { from: 'submitted', event: 'reopen', to: 'in_progress' }, // QC asked for reshoots
    { from: 'submitted', event: 'approve', to: 'approved' },
    { from: ['unassigned', 'assigned', 'in_progress', 'submitted'], event: 'cancel', to: 'cancelled', permission: 'inspection.job.manage' },
  ],
});

export const INSPECTION_STATES = [
  'in_progress',
  'submitted_pending_media',
  'submitted',
  'in_qc',
  'reshoot_requested',
  'approved',
  'rejected',
] as const;
export type InspectionStatus = (typeof INSPECTION_STATES)[number];
export type InspectionEvent = 'submit_pending_media' | 'submit' | 'media_complete' | 'claim' | 'release' | 'request_reshoot' | 'approve' | 'reject';

export const inspectionMachine = defineMachine<InspectionStatus, InspectionEvent>({
  name: 'inspection',
  initial: 'in_progress',
  states: INSPECTION_STATES,
  terminal: ['approved', 'rejected'],
  transitions: [
    // reshoot_requested stays editable (only the targeted items/shots) until resubmitted.
    { from: ['in_progress', 'reshoot_requested'], event: 'submit_pending_media', to: 'submitted_pending_media' },
    { from: ['in_progress', 'reshoot_requested'], event: 'submit', to: 'submitted' },
    { from: 'submitted_pending_media', event: 'media_complete', to: 'submitted' },
    { from: 'submitted', event: 'claim', to: 'in_qc', permission: 'inspection.qc.review' },
    { from: 'in_qc', event: 'release', to: 'submitted' },
    { from: 'in_qc', event: 'request_reshoot', to: 'reshoot_requested', permission: 'inspection.qc.review' },
    { from: 'in_qc', event: 'approve', to: 'approved', permission: 'inspection.qc.review' },
    { from: 'in_qc', event: 'reject', to: 'rejected', permission: 'inspection.qc.review' },
  ],
});

/** Statuses in which the inspector may still change captured data. */
export const INSPECTION_EDITABLE: readonly InspectionStatus[] = ['in_progress', 'reshoot_requested'];

// ------------------------------------------------------------------ template & capture shapes
export type Severity = 'ok' | 'minor' | 'major' | 'na';
export type InputType = 'condition' | 'flag' | 'number' | 'text';
export type TyrePosition = 'fl' | 'fr' | 'rl' | 'rr' | 'spare';
export const REQUIRED_TYRES: readonly TyrePosition[] = ['fl', 'fr', 'rl', 'rr'];

export interface TemplateItem {
  code: string;
  section: string;
  label: string;
  inputType: InputType;
  required: boolean;
  weight: number;
  redFlag: boolean;
  requiresPhotoOn: Severity[];
}
export interface TemplateSection {
  code: string;
  label: string;
  weight: number;
}
export interface TemplateShot {
  code: string;
  label: string;
  required: boolean;
}
export interface InspectionTemplate {
  id: string;
  code: string;
  version: number;
  sections: TemplateSection[];
  items: TemplateItem[];
  shots: TemplateShot[];
  /** Tread depth for the four road tyres; templates without it rate tyres as a checklist item. Default true. */
  tyreReadingsRequired?: boolean;
  /** Tyre positions that must have a tread reading; comes from the template (cars: the four road wheels). */
  requiredTyres?: readonly TyrePosition[];
}

export interface CapturedAnswer {
  itemCode: string;
  severity: Severity | null;
  /** flag items: true = the red-flag condition is present */
  value?: unknown;
  note?: string | null;
}
export interface CapturedDamage {
  id: string;
  severity: 1 | 2 | 3;
  deleted?: boolean;
}
export interface CapturedTyre {
  position: TyrePosition;
  treadMm: number;
}
export interface CapturedMedia {
  shotCode?: string | null;
  itemCode?: string | null;
  damageId?: string | null;
  uploaded: boolean;
}
export interface CapturedInspection {
  checkedIn: boolean;
  registrationSeen: string | null;
  odometerKm: number | null;
  testDriveSkippedReason: string | null;
  answers: CapturedAnswer[];
  damages: CapturedDamage[];
  tyres: CapturedTyre[];
  media: CapturedMedia[];
}

// ------------------------------------------------------------------ completeness
export interface CompletenessIssue {
  code:
    | 'CHECKIN_MISSING'
    | 'IDENTITY_MISSING'
    | 'ODOMETER_MISSING'
    | 'ANSWER_MISSING'
    | 'ITEM_PHOTO_MISSING'
    | 'SHOT_MISSING'
    | 'DAMAGE_PHOTO_MISSING'
    | 'TYRE_MISSING'
    | 'TEST_DRIVE_MISSING';
  ref?: string;
}

const isAnswered = (a: CapturedAnswer | undefined, item: TemplateItem) => {
  if (!a) return false;
  if (item.inputType === 'condition') return a.severity !== null && a.severity !== undefined;
  if (item.inputType === 'flag') return typeof a.value === 'boolean';
  return a.value !== undefined && a.value !== null && a.value !== '';
};

/**
 * Lists what is still missing before an inspection can be submitted. `media.uploaded` is not
 * required here: an offline inspection may be submitted while photos are still queued.
 */
export function completenessIssues(t: InspectionTemplate, c: CapturedInspection): CompletenessIssue[] {
  const issues: CompletenessIssue[] = [];
  if (!c.checkedIn) issues.push({ code: 'CHECKIN_MISSING' });
  if (!c.registrationSeen) issues.push({ code: 'IDENTITY_MISSING' });
  if (c.odometerKm === null || c.odometerKm === undefined) issues.push({ code: 'ODOMETER_MISSING' });

  const answers = new Map(c.answers.map((a) => [a.itemCode, a]));
  const skipTestDrive = !!c.testDriveSkippedReason;
  for (const item of t.items) {
    const a = answers.get(item.code);
    const optionalBecauseSkipped = skipTestDrive && item.section === 'test_drive';
    if (item.required && !optionalBecauseSkipped && !isAnswered(a, item)) issues.push({ code: 'ANSWER_MISSING', ref: item.code });
    if (a?.severity && item.requiresPhotoOn.includes(a.severity) && !c.media.some((m) => m.itemCode === item.code)) {
      issues.push({ code: 'ITEM_PHOTO_MISSING', ref: item.code });
    }
  }
  const testDriveItems = t.items.filter((i) => i.section === 'test_drive');
  if (testDriveItems.length && !skipTestDrive && !testDriveItems.some((i) => isAnswered(answers.get(i.code), i))) {
    issues.push({ code: 'TEST_DRIVE_MISSING' });
  }
  for (const shot of t.shots) {
    if (shot.required && !c.media.some((m) => m.shotCode === shot.code)) issues.push({ code: 'SHOT_MISSING', ref: shot.code });
  }
  for (const d of c.damages) {
    if (!d.deleted && !c.media.some((m) => m.damageId === d.id)) issues.push({ code: 'DAMAGE_PHOTO_MISSING', ref: d.id });
  }
  for (const p of t.tyreReadingsRequired === false ? [] : (t.requiredTyres ?? REQUIRED_TYRES)) {
    if (!c.tyres.some((ty) => ty.position === p)) issues.push({ code: 'TYRE_MISSING', ref: p });
  }
  return issues;
}

// ------------------------------------------------------------------ scoring
export interface SectionScore {
  code: string;
  label: string;
  score: number;
}
export interface InspectionScore {
  sections: SectionScore[];
  overall: number;
  redFlags: string[];
  retailEligible: boolean;
}

const PENALTY: Record<Severity, number> = { ok: 0, na: 0, minor: 1, major: 3 };
const round1 = (n: number) => Math.round(n * 10) / 10;

/** Tread depth → severity (1.6 mm is the legal minimum). */
export function tyreSeverity(treadMm: number): Severity {
  if (treadMm < 1.6) return 'major';
  if (treadMm < 4) return 'minor';
  return 'ok';
}

/**
 * Section score = max(0, 10 − Σ weight × penalty) with penalty minor = 1, major = 3.
 * A virtual "tyres" section is derived from tread depth. Overall = weighted mean.
 * Red flags (flag items answered true, tyres below legal tread, odometer tampering, etc.)
 * make the car ineligible for retail regardless of score.
 */
export function scoreInspection(t: InspectionTemplate, c: Pick<CapturedInspection, 'answers' | 'tyres' | 'damages'>): InspectionScore {
  const answers = new Map(c.answers.map((a) => [a.itemCode, a]));
  const redFlags: string[] = [];
  const sections: (SectionScore & { weight: number })[] = t.sections.map((s) => {
    let penalty = 0;
    for (const item of t.items.filter((i) => i.section === s.code)) {
      const a = answers.get(item.code);
      if (!a) continue;
      if (item.inputType === 'flag') {
        if (a.value === true) {
          if (item.redFlag) redFlags.push(item.code);
          penalty += 3 * item.weight;
        }
      } else if (item.inputType === 'condition' && a.severity) {
        penalty += item.weight * PENALTY[a.severity];
      }
    }
    if (s.code === 'exteriors') {
      // Recorded body damage also lowers the exterior score (severity 3 counts as major).
      for (const d of c.damages) if (!d.deleted) penalty += d.severity === 3 ? 1 : d.severity === 2 ? 0.5 : 0.25;
    }
    return { code: s.code, label: s.label, weight: s.weight, score: round1(Math.max(0, 10 - penalty)) };
  });

  if (c.tyres.length) {
    let penalty = 0;
    for (const ty of c.tyres) {
      const sev = tyreSeverity(ty.treadMm);
      penalty += PENALTY[sev];
      if (sev === 'major' && ty.position !== 'spare') redFlags.push(`tyre_${ty.position}_below_legal_tread`);
    }
    sections.push({ code: 'tyres', label: 'Tyres', weight: 0.5, score: round1(Math.max(0, 10 - penalty)) });
  }

  const totalWeight = sections.reduce((s, x) => s + x.weight, 0) || 1;
  const overall = round1(sections.reduce((s, x) => s + x.score * x.weight, 0) / totalWeight);
  const coreScore = sections.find((s) => s.code === 'core')?.score ?? 10;
  return {
    sections: sections.map(({ code, label, score }) => ({ code, label, score })),
    overall,
    redFlags,
    retailEligible: redFlags.length === 0 && overall >= 6 && coreScore >= 6,
  };
}
