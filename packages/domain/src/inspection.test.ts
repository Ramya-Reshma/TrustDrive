import { describe, expect, it } from 'vitest';
import {
  completenessIssues,
  inspectionMachine,
  nextState,
  scoreInspection,
  tyreSeverity,
  type CapturedInspection,
  type InspectionTemplate,
} from './index';

const template: InspectionTemplate = {
  id: 't1',
  code: 'standard',
  version: 1,
  sections: [
    { code: 'core', label: 'Core', weight: 1.5 },
    { code: 'exteriors', label: 'Exteriors', weight: 1 },
    { code: 'test_drive', label: 'Test drive', weight: 1 },
  ],
  items: [
    { code: 'engine', section: 'core', label: 'Engine', inputType: 'condition', required: true, weight: 1.5, redFlag: false, requiresPhotoOn: ['major'] },
    { code: 'flood', section: 'core', label: 'Flood', inputType: 'flag', required: true, weight: 1, redFlag: true, requiresPhotoOn: [] },
    { code: 'panels', section: 'exteriors', label: 'Panels', inputType: 'condition', required: true, weight: 1, redFlag: false, requiresPhotoOn: ['minor', 'major'] },
    { code: 'steering', section: 'test_drive', label: 'Steering', inputType: 'condition', required: false, weight: 1, redFlag: false, requiresPhotoOn: [] },
  ],
  shots: [
    { code: 'front', label: 'Front', required: true },
    { code: 'keys', label: 'Keys', required: false },
  ],
};

const complete = (): CapturedInspection => ({
  checkedIn: true,
  registrationSeen: 'KA05MN1234',
  odometerKm: 42000,
  testDriveSkippedReason: null,
  answers: [
    { itemCode: 'engine', severity: 'ok' },
    { itemCode: 'flood', severity: null, value: false },
    { itemCode: 'panels', severity: 'ok' },
    { itemCode: 'steering', severity: 'ok' },
  ],
  damages: [],
  tyres: (['fl', 'fr', 'rl', 'rr'] as const).map((position) => ({ position, treadMm: 6 })),
  media: [{ shotCode: 'front', uploaded: true }],
});

describe('inspection state machine', () => {
  it('supports the reshoot loop', () => {
    expect(nextState(inspectionMachine, 'in_progress', 'submit')).toBe('submitted');
    expect(nextState(inspectionMachine, 'submitted', 'claim')).toBe('in_qc');
    expect(nextState(inspectionMachine, 'in_qc', 'request_reshoot')).toBe('reshoot_requested');
    expect(nextState(inspectionMachine, 'reshoot_requested', 'submit_pending_media')).toBe('submitted_pending_media');
    expect(nextState(inspectionMachine, 'submitted_pending_media', 'media_complete')).toBe('submitted');
    expect(() => nextState(inspectionMachine, 'approved', 'claim')).toThrow();
  });
});

describe('completeness', () => {
  it('accepts a complete inspection', () => {
    expect(completenessIssues(template, complete())).toEqual([]);
  });

  it('reports every missing piece', () => {
    const c = complete();
    c.checkedIn = false;
    c.odometerKm = null;
    c.answers = c.answers.filter((a) => a.itemCode !== 'flood');
    c.answers.find((a) => a.itemCode === 'panels')!.severity = 'minor'; // needs a photo
    c.media = [];
    c.tyres = c.tyres.filter((t) => t.position !== 'rr');
    c.damages = [{ id: 'd1', severity: 2 }];
    const codes = completenessIssues(template, c).map((i) => `${i.code}${i.ref ? `:${i.ref}` : ''}`);
    expect(codes.sort()).toEqual(
      ['CHECKIN_MISSING', 'ODOMETER_MISSING', 'ANSWER_MISSING:flood', 'ITEM_PHOTO_MISSING:panels', 'SHOT_MISSING:front', 'DAMAGE_PHOTO_MISSING:d1', 'TYRE_MISSING:rr'].sort(),
    );
  });

  it('requires a test drive answer or a skip reason', () => {
    const c = complete();
    c.answers = c.answers.filter((a) => a.itemCode !== 'steering');
    expect(completenessIssues(template, c).map((i) => i.code)).toEqual(['TEST_DRIVE_MISSING']);
    c.testDriveSkippedReason = 'no_road_access';
    expect(completenessIssues(template, c)).toEqual([]);
  });

  it('skips tyre tread readings for templates that rate tyres as a checklist item', () => {
    const c = complete();
    c.tyres = [];
    expect(completenessIssues(template, c).map((i) => i.code)).toContain('TYRE_MISSING');
    expect(completenessIssues({ ...template, tyreReadingsRequired: false }, c)).toEqual([]);
  });

  it('ignores deleted damage marks', () => {
    const c = complete();
    c.damages = [{ id: 'd1', severity: 3, deleted: true }];
    expect(completenessIssues(template, c)).toEqual([]);
  });
});

describe('scoring', () => {
  it('scores a clean car 10 and retail-eligible', () => {
    const s = scoreInspection(template, complete());
    expect(s.overall).toBe(10);
    expect(s.redFlags).toEqual([]);
    expect(s.retailEligible).toBe(true);
  });

  it('applies weighted penalties and tyre scoring', () => {
    const c = complete();
    c.answers.find((a) => a.itemCode === 'engine')!.severity = 'major'; // 1.5 × 3 = 4.5
    c.tyres[0]!.treadMm = 3; // minor
    const s = scoreInspection(template, c);
    expect(s.sections.find((x) => x.code === 'core')!.score).toBe(5.5);
    expect(s.sections.find((x) => x.code === 'tyres')!.score).toBe(9);
    expect(s.retailEligible).toBe(false); // core below 6
  });

  it('red flags block retail regardless of score', () => {
    const c = complete();
    c.answers.find((a) => a.itemCode === 'flood')!.value = true;
    const s = scoreInspection(template, c);
    expect(s.redFlags).toContain('flood');
    expect(s.retailEligible).toBe(false);
  });

  it('tread below the legal limit is a red flag (except the spare)', () => {
    expect(tyreSeverity(1.5)).toBe('major');
    const c = complete();
    c.tyres.push({ position: 'spare', treadMm: 1 });
    expect(scoreInspection(template, c).redFlags).toEqual([]);
    c.tyres[1]!.treadMm = 1.2;
    expect(scoreInspection(template, c).redFlags).toEqual(['tyre_fr_below_legal_tread']);
  });

  it('damage marks lower the exterior score', () => {
    const c = complete();
    c.damages = [{ id: 'd1', severity: 3 }, { id: 'd2', severity: 1 }];
    expect(scoreInspection(template, c).sections.find((x) => x.code === 'exteriors')!.score).toBe(8.8);
  });
});
