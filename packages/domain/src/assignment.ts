/**
 * Phase 7: inspector auto-assignment by zone and workload (roadmap "inspector auto-assignment by zone").
 * Pure function; the API gathers the facts inside a transaction and applies the choice.
 */

export const ASSIGNMENT_POLICY = {
  /** Used when an inspector's profile has no daily cap. */
  defaultMaxJobsPerDay: 6,
  /** Travel and paperwork time kept free before and after each job. */
  bufferMinutes: 30,
};

export interface InspectorCandidate {
  id: string;
  name: string | null;
  /** Cities the inspector covers (hub city + city-scoped roles). Empty = not restricted. */
  cityIds: string[];
  maxJobsPerDay: number | null;
  /** Jobs already assigned on the job's day (IST), excluding cancelled. */
  jobsThatDay: number;
  /** Time windows of their other assigned jobs. */
  busy: { start: Date; end: Date }[];
  /** They are selling the vehicle to be inspected (conflict of interest). */
  isSeller?: boolean;
}

export interface CandidateVerdict {
  id: string;
  name: string | null;
  eligible: boolean;
  reasons: string[];
  load: number;
}

/**
 * Eligible = covers the job's city, under the daily cap, and free (with buffer) during the job's window.
 * Among eligible inspectors, the least-loaded wins; ties go to the one with fewer total busy windows, then name.
 */
export function pickInspector(candidates: InspectorCandidate[], job: { cityId: string; start: Date; end: Date }): { chosen: string | null; verdicts: CandidateVerdict[] } {
  const buffer = ASSIGNMENT_POLICY.bufferMinutes * 60_000;
  const verdicts: CandidateVerdict[] = candidates.map((c) => {
    const reasons: string[] = [];
    if (c.isSeller) reasons.push('Is the seller of this car');
    if (c.cityIds.length > 0 && !c.cityIds.includes(job.cityId)) reasons.push('Works in another city');
    const cap = c.maxJobsPerDay ?? ASSIGNMENT_POLICY.defaultMaxJobsPerDay;
    if (c.jobsThatDay >= cap) reasons.push(`Already has ${c.jobsThatDay} job(s) that day (limit ${cap})`);
    const clash = c.busy.some((b) => b.start.getTime() < job.end.getTime() + buffer && job.start.getTime() < b.end.getTime() + buffer);
    if (clash) reasons.push('Has another job at that time');
    return { id: c.id, name: c.name, eligible: reasons.length === 0, reasons, load: c.jobsThatDay };
  });
  const best = verdicts
    .filter((v) => v.eligible)
    .sort((a, b) => a.load - b.load || (a.name ?? '').localeCompare(b.name ?? '') || a.id.localeCompare(b.id))[0];
  return { chosen: best?.id ?? null, verdicts };
}
