import { Body, Controller, Get, HttpCode, Inject, Module, OnModuleInit, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import {
  adminSubmissionListQuery,
  listingResubmissionBody,
  listingSubmissionBody,
  submissionAssignInspectorBody,
  submissionCommandBody,
  submissionCorrectionBody,
  submissionFinalPriceBody,
  submissionRejectBody,
  submissionApproveBody,
  submissionReinspectionBody,
  submissionUnpublishBody,
  type ListingResubmissionBody,
  type SubmissionApproveBody,
  type ListingSubmissionBody,
} from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import { z } from 'zod';
import { AcquisitionModule } from '../acquisition/acquisition.module';
import { CatalogModule } from '../catalog/catalog.module';
import { CurrentActor, Meta, RequirePermission, type RequestMeta } from '../common/request-context';
import { zp } from '../common/zod.pipe';
import { DB, type Db } from '../db/database';
import type { Actor } from '../identity/actor';
import { InspectionModule } from '../inspection/inspection.module';
import { NotificationCenter, NotificationCenterModule, type Message } from '../notify/center.module';
import { Idempotent } from '../platform/idempotency.interceptor';
import { OutboxService } from '../platform/outbox.service';
import { ListingModule } from '../listing/listing.module';
import { FinalApprovalService } from './final-approval.service';
import { ReviewService } from './review.service';
import { SubmissionsService } from './submissions.service';

/** The seller's own submissions. Every query is scoped to the signed-in user. */
@Controller('me/listing-submissions')
export class MySubmissionsController {
  constructor(private readonly submissions: SubmissionsService) {}

  @Idempotent()
  @Post()
  async submit(@CurrentActor() actor: Actor, @Body(zp(listingSubmissionBody)) body: ListingSubmissionBody, @Meta() meta: RequestMeta) {
    return { data: await this.submissions.submit(actor, body, meta) };
  }

  @Get()
  async list(@CurrentActor() actor: Actor) {
    return { data: await this.submissions.mine(actor) };
  }

  @Get(':id')
  async get(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.submissions.viewForSeller(actor, id) };
  }

  @Put(':id')
  async resubmit(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(listingResubmissionBody)) body: ListingResubmissionBody, @Meta() meta: RequestMeta) {
    return { data: await this.submissions.resubmit(actor, id, body, meta) };
  }
}

/** Admin dashboard and review. Both the registration number and the TrustDrive id are visible here, and only here. */
@Controller('ops/verified')
export class OpsVerifiedController {
  constructor(
    private readonly review: ReviewService,
    private readonly finals: FinalApprovalService,
  ) {}

  @RequirePermission('verified_listing.manage')
  @Get('summary')
  async summary() {
    return { data: await this.review.counts() };
  }

  @RequirePermission('verified_listing.manage')
  @Get('inspectors')
  async inspectors() {
    return { data: await this.review.inspectors() };
  }

  @RequirePermission('verified_listing.manage')
  @Get()
  async list(@Query(zp(adminSubmissionListQuery)) q: z.infer<typeof adminSubmissionListQuery>) {
    return { data: await this.review.list(q) };
  }

  @RequirePermission('verified_listing.manage')
  @Get(':id')
  async view(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.review.view(a, id) };
  }

  @RequirePermission('verified_listing.manage')
  @Post(':id/start-review')
  @HttpCode(200)
  async startReview(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(submissionCommandBody)) b: z.infer<typeof submissionCommandBody>, @Meta() m: RequestMeta) {
    return { data: await this.review.startReview(a, id, b, m) };
  }

  @RequirePermission('verified_listing.manage')
  @Post(':id/request-correction')
  @HttpCode(200)
  async correction(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(submissionCorrectionBody)) b: z.infer<typeof submissionCorrectionBody>, @Meta() m: RequestMeta) {
    return { data: await this.review.requestCorrection(a, id, b, m) };
  }

  @RequirePermission('verified_listing.manage')
  @Post(':id/reject')
  @HttpCode(200)
  async reject(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(submissionRejectBody)) b: z.infer<typeof submissionRejectBody>, @Meta() m: RequestMeta) {
    return { data: await this.review.reject(a, id, b, m) };
  }

  @RequirePermission('verified_listing.price')
  @Put(':id/final-price')
  async finalPrice(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(submissionFinalPriceBody)) b: z.infer<typeof submissionFinalPriceBody>, @Meta() m: RequestMeta) {
    return { data: await this.review.setFinalPrice(a, id, b, m) };
  }

  @RequirePermission('verified_listing.manage')
  @Post(':id/assign-inspector')
  @HttpCode(200)
  async assign(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zp(submissionAssignInspectorBody)) b: z.infer<typeof submissionAssignInspectorBody>,
    @Meta() m: RequestMeta,
  ) {
    return { data: await this.review.assignInspector(a, id, b, m) };
  }

  @RequirePermission('verified_listing.manage')
  @Post(':id/report-pdf')
  @HttpCode(200)
  async regeneratePdf(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Meta() m: RequestMeta) {
    return { data: await this.review.regeneratePdf(a, id, m) };
  }

  // ---------------------------------------------------------------- final decision (phase 5)
  /** Approves and publishes at once. */
  @RequirePermission('verified_listing.manage')
  @Post(':id/approve')
  @HttpCode(200)
  async approve(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(submissionApproveBody)) b: SubmissionApproveBody, @Meta() m: RequestMeta) {
    return { data: await this.finals.approve(a, id, b, m) };
  }

  @RequirePermission('verified_listing.manage')
  @Post(':id/request-reinspection')
  @HttpCode(200)
  async reinspect(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zp(submissionReinspectionBody)) b: z.infer<typeof submissionReinspectionBody>,
    @Meta() m: RequestMeta,
  ) {
    return { data: await this.finals.requestReinspection(a, id, b, m) };
  }

  @RequirePermission('verified_listing.manage')
  @Post(':id/unpublish')
  @HttpCode(200)
  async unpublish(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(submissionUnpublishBody)) b: z.infer<typeof submissionUnpublishBody>, @Meta() m: RequestMeta) {
    return { data: await this.finals.unpublish(a, id, b, m) };
  }

  @RequirePermission('verified_listing.manage')
  @Post(':id/publish')
  @HttpCode(200)
  async publish(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(submissionCommandBody)) b: z.infer<typeof submissionCommandBody>, @Meta() m: RequestMeta) {
    return { data: await this.finals.publishAgain(a, id, b, m) };
  }
}

@Module({
  imports: [AcquisitionModule, CatalogModule, InspectionModule, ListingModule, NotificationCenterModule],
  controllers: [MySubmissionsController, OpsVerifiedController],
  providers: [SubmissionsService, ReviewService, FinalApprovalService],
  exports: [SubmissionsService],
})
export class VerifiedListingsModule implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly outbox: OutboxService,
    private readonly center: NotificationCenter,
  ) {}

  /** Event → messages (ADR 0009). Keyed by the outbox row, so replays never notify twice. */
  onModuleInit(): void {
    const toAdmins = (eventType: string, build: (s: SubmissionSummary) => { title: string; body: string }) =>
      this.outbox.on(eventType, async (e) => {
        const s = await this.summary((e.payload as { submission_id: string }).submission_id);
        if (!s) return;
        const text = build(s);
        const messages: Message[] = (await this.admins()).map((userId) => ({ userId, category: 'selling', title: text.title, body: text.body, link: `/ops/verified/${s.id}` }));
        if (messages.length) await this.center.send(this.db, `${eventType}:${e.id}`, messages);
      });

    toAdmins('listing_submission.submitted', (s) => ({
      title: `New car to verify: ${s.td_number}`,
      body: `${s.title}, ${s.km.toLocaleString('en-IN')} km, ${s.city}. Seller expects ${formatINR(s.expected)}. Review it in the back office.`,
    }));
    toAdmins('listing_submission.resubmitted', (s) => ({
      title: `Corrections received: ${s.td_number}`,
      body: `The seller of the ${s.title} has sent the changes you asked for. Review it again.`,
    }));

    // Inspection milestones, so the admin knows when the report is in and when it has passed QC.
    toAdmins('listing_submission.inspection_started', (s) => ({ title: `Inspection started: ${s.td_number}`, body: `The inspector has checked in at the ${s.title}.` }));
    toAdmins('listing_submission.inspection_completed', (s) => ({
      title: `Inspection report in: ${s.td_number}`,
      body: `The inspector submitted the report for the ${s.title}. It goes through QC next.`,
    }));
    toAdmins('listing_submission.inspection_approved', (s) => ({
      title: `Ready for final approval: ${s.td_number}`,
      body: `QC approved the inspection of the ${s.title}. Compare the photos and give your final decision.`,
    }));
    toAdmins('listing_submission.inspection_rejected', (s) => ({
      title: `Inspection rejected by QC: ${s.td_number}`,
      body: `QC did not accept the inspection of the ${s.title}. Book another inspection.`,
    }));

    // The seller hears about decisions on their car: correction requests, rejection and the agreed amount. Only
    // notes written for the seller are included, never internal remarks.
    const toSeller = (
      eventType: string,
      build: (s: SubmissionSummary & { note: string | null; final: number | null; status: string }) => { title: string; body: string },
      when: (payload: Record<string, unknown>) => boolean = () => true,
    ) =>
      this.outbox.on(eventType, async (e) => {
        if (!when(e.payload as Record<string, unknown>)) return;
        const s = await this.summary((e.payload as { submission_id: string }).submission_id);
        if (!s) return;
        const row = await this.db
          .selectFrom('acquisition.listing_submissions')
          .select(['seller_user_id', 'correction_note', 'rejection_reason', 'final_price_paise', 'status'])
          .where('id', '=', s.id)
          .executeTakeFirstOrThrow();
        const note = eventType.endsWith('rejected') ? row.rejection_reason : row.correction_note;
        const text = build({ ...s, note, final: row.final_price_paise === null ? null : Number(row.final_price_paise), status: row.status });
        await this.center.send(this.db, `${eventType}:${e.id}`, [{ userId: row.seller_user_id, category: 'selling', title: text.title, body: text.body, link: `/my-submissions/${s.id}` }]);
      });
    toSeller('listing_submission.correction_requested', (s) => ({ title: `Please update your ${s.title}`, body: s.note ?? 'TrustDrive asked for a change to your submission.' }));
    toSeller('listing_submission.rejected', (s) => ({ title: `We can’t list your ${s.title}`, body: s.note ?? 'Your submission was not accepted.' }));
    toSeller('listing_submission.price_agreed', (s) => ({
      title: `Agreed amount for your ${s.title}`,
      body: !s.final
        ? 'The agreed amount was updated.'
        : s.status === 'published'
          ? `${formatINR(s.final)}, as agreed with TrustDrive. Your listing now shows this price.`
          : `${formatINR(s.final)}, as agreed with TrustDrive. We’ll keep you posted on the inspection.`,
    }));

    // Final decision (spec event 6): approval publishes at once, so the seller gets one message for both. A later
    // "publish again" (after taking the car off sale) has its own message.
    toSeller('listing_submission.approved', (s) => ({
      title: `TrustDrive approved your ${s.title}`,
      body: `It passed our inspection and is now listed by TrustDrive${s.final ? ` at ${formatINR(s.final)}` : ''}. Buyers can see it now; we’ll call you when one is interested.`,
    }));
    toSeller(
      'listing_submission.published',
      (s) => ({ title: `Your ${s.title} is live again`, body: `Buyers can see it again${s.final ? `, listed by TrustDrive at ${formatINR(s.final)}` : ''}.` }),
      (p) => p.republish === true,
    );
    toSeller('listing_submission.unpublished', (s) => ({ title: `Your ${s.title} is off sale for now`, body: 'TrustDrive has taken the listing down. We’ll be in touch about next steps.' }));
    toAdmins('listing_submission.published', (s) => ({ title: `Published: ${s.td_number}`, body: `The ${s.title} is live for buyers as a TrustDrive verified listing.` }));

    // The PDF report (spec event 8) is on the buyers' car page as soon as it exists. Admins hear about every version;
    // the seller about the first, so they can share it.
    this.outbox.on('listing.report_pdf_ready', async (e) => {
      const p = e.payload as { listing_id: string; version: number; reason: string };
      const row = await this.db
        .selectFrom('acquisition.listing_submissions as s')
        .innerJoin('listing.listings as l', 'l.id', 's.listing_id')
        .select(['s.id', 's.seller_user_id', 'l.slug'])
        .where('s.listing_id', '=', p.listing_id)
        .executeTakeFirst();
      const s = row && (await this.summary(row.id));
      if (!row || !s) return;
      const messages: Message[] = (await this.admins()).map((userId) => ({
        userId,
        category: 'selling',
        title: `Buyer report ${p.version === 1 ? 'ready' : 'updated'}: ${s.td_number}`,
        body: `Version ${p.version} of the PDF report for the ${s.title} is on its car page${p.reason === 'price_changed' ? ', with the new price' : ''}.`,
        link: `/ops/verified/${s.id}`,
      }));
      if (p.version === 1) {
        messages.push({ userId: row.seller_user_id, category: 'selling', title: `Your ${s.title}’s TrustDrive report is ready`, body: 'Buyers can download it from the car page. You can share the page with anyone interested.', link: `/cars/${row.slug}` });
      }
      await this.center.send(this.db, `listing.report_pdf_ready:${e.id}`, messages);
    });

    // The assigned inspector gets the booking; the details and the seller's photos are in the inspector portal.
    this.outbox.on('listing_submission.inspector_assigned', async (e) => {
      const p = e.payload as { submission_id: string; job_id: string; inspector_id: string };
      const s = await this.summary(p.submission_id);
      const job = await this.db.selectFrom('inspection.inspection_jobs').select(['job_number', 'scheduled_start', 'address']).where('id', '=', p.job_id).executeTakeFirst();
      if (!s || !job) return;
      const when = job.scheduled_start.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
      await this.center.send(this.db, `listing_submission.inspector_assigned:${e.id}`, [
        {
          userId: p.inspector_id,
          category: 'account',
          title: `New inspection: ${s.title} (${s.td_number})`,
          body: `${job.job_number} on ${when}, ${job.address}. Open it in the inspector portal or the Trust Drive Inspector app.`,
          link: `/inspector/jobs/${p.job_id}`,
          essential: true,
        },
      ]);
    });
  }

  private async summary(id: string): Promise<SubmissionSummary | null> {
    const r = await this.db
      .selectFrom('acquisition.listing_submissions as s')
      .innerJoin('vehicle.vehicles as v', 'v.id', 's.vehicle_id')
      .innerJoin('vehicle.makes as mk', 'mk.id', 's.make_id')
      .innerJoin('vehicle.models as md', 'md.id', 's.model_id')
      .innerJoin('vehicle.cities as ct', 'ct.id', 's.city_id')
      .select(['s.id', 'v.td_number', 'mk.name as make', 'md.name as model', 's.mfg_year', 's.km_driven', 'ct.name as city', 's.expected_price_paise'])
      .where('s.id', '=', id)
      .executeTakeFirst();
    if (!r) return null;
    return { id: r.id, td_number: r.td_number, title: `${r.mfg_year} ${r.make} ${r.model}`, km: r.km_driven, city: r.city, expected: Number(r.expected_price_paise) };
  }

  /** Everyone who can review verified listings today. */
  private async admins(): Promise<string[]> {
    const rows = await this.db
      .selectFrom('identity.role_assignments as ra')
      .innerJoin('identity.roles as r', 'r.id', 'ra.role_id')
      .innerJoin('identity.users as u', 'u.id', 'ra.user_id')
      .select('ra.user_id')
      .distinct()
      .where('r.code', '=', 'admin')
      .where('ra.revoked_at', 'is', null)
      .where('u.status', '=', 'active')
      .execute();
    return rows.map((r) => r.user_id);
  }
}

interface SubmissionSummary {
  id: string;
  td_number: string;
  title: string;
  km: number;
  city: string;
  expected: number;
}
