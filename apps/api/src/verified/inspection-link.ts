import { findTransition, listingSubmissionMachine, type ListingSubmissionStatus } from '@trust-drive/domain';
import type { Trx } from '../db/database';
import type { OutboxService } from '../platform/outbox.service';
import type { TransitionService } from '../platform/transition.service';

/** Inspection milestones that move a verified submission along. */
export type InspectionMilestone = 'start_inspection' | 'complete_inspection' | 'inspection_approved' | 'inspection_rejected';

const EVENT_NAME: Record<InspectionMilestone, string> = {
  start_inspection: 'listing_submission.inspection_started',
  complete_inspection: 'listing_submission.inspection_completed',
  inspection_approved: 'listing_submission.inspection_approved',
  inspection_rejected: 'listing_submission.inspection_rejected',
};

/**
 * Keeps a verified submission in step with the inspection booked for it, inside the caller's transaction
 * (ADR 0016). Called by the phone sync, the web inspector portal and QC; a job that belongs to no
 * submission is left alone, so the four existing routes behave exactly as before.
 *
 * Returns null when the job isn't a verified submission's inspection; `moved` is false when the submission
 * is somewhere the milestone doesn't apply (for example the admin already asked the seller for corrections).
 */
export async function advanceSubmissionForJob(
  trx: Trx,
  deps: { transitions: TransitionService; outbox: OutboxService },
  jobId: string,
  milestone: InspectionMilestone,
  actorUserId: string | null,
): Promise<{ id: string; moved: boolean } | null> {
  const sub = await trx
    .selectFrom('acquisition.listing_submissions')
    .select(['id', 'status'])
    .where('inspection_job_id', '=', jobId)
    .forUpdate()
    .executeTakeFirst();
  if (!sub) return null;
  if (!findTransition(listingSubmissionMachine, sub.status as ListingSubmissionStatus, milestone)) return { id: sub.id, moved: false };
  await deps.transitions.apply(trx, {
    machine: listingSubmissionMachine,
    table: ['acquisition', 'listing_submissions'],
    id: sub.id,
    event: milestone,
    actorUserId,
    // A rejected report frees the submission for a new booking.
    set: { updated_at: new Date(), ...(milestone === 'inspection_rejected' ? { inspection_job_id: null } : {}) },
  });
  await deps.outbox.add(trx, {
    aggregateType: 'listing_submission',
    aggregateId: sub.id,
    eventType: EVENT_NAME[milestone],
    payload: { submission_id: sub.id, job_id: jobId },
  });
  return { id: sub.id, moved: true };
}
