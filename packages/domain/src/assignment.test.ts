import { describe, expect, it } from 'vitest';
import { pickInspector, type InspectorCandidate } from './assignment';

const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 3, h, m));
const job = { cityId: 'blr', start: at(5), end: at(6, 30) };
const base = (id: string, over: Partial<InspectorCandidate> = {}): InspectorCandidate => ({ id, name: id, cityIds: ['blr'], maxJobsPerDay: null, jobsThatDay: 0, busy: [], ...over });

describe('inspector auto-assignment', () => {
  it('picks the least-loaded inspector who covers the city and is free', () => {
    const r = pickInspector([base('asha', { jobsThatDay: 2 }), base('ravi', { jobsThatDay: 1 }), base('hyd', { cityIds: ['hyd'] })], job);
    expect(r.chosen).toBe('ravi');
    expect(r.verdicts.find((v) => v.id === 'hyd')!.reasons).toContain('Works in another city');
  });

  it('respects the daily cap and the travel buffer around other jobs', () => {
    const r = pickInspector(
      [
        base('capped', { jobsThatDay: 3, maxJobsPerDay: 3 }),
        base('clash', { busy: [{ start: at(6, 50), end: at(8) }] }), // starts 20 min after our job ends: inside the 30 min buffer
        base('free', { jobsThatDay: 4, busy: [{ start: at(7, 10), end: at(8) }] }), // 40 min gap is fine
      ],
      job,
    );
    expect(r.chosen).toBe('free');
    expect(r.verdicts.find((v) => v.id === 'capped')!.eligible).toBe(false);
    expect(r.verdicts.find((v) => v.id === 'clash')!.reasons).toContain('Has another job at that time');
  });

  it('an unrestricted inspector covers any city; nobody eligible → no choice', () => {
    expect(pickInspector([base('roam', { cityIds: [] })], { ...job, cityId: 'pune' }).chosen).toBe('roam');
    expect(pickInspector([base('x', { cityIds: ['hyd'] })], job).chosen).toBeNull();
  });
});
