import { Body, Controller, Delete, Get, Headers, HttpCode, Inject, Module, OnModuleInit, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import {
  assignJobBody,
  cancelJobBody,
  clearFlagBody,
  createCertificationJobBody,
  createEvaluationJobBody,
  inspectorJobListQuery,
  inspectorPhotoBody,
  inspectorReportBody,
  inspectorStartBody,
  jobListQuery,
  qcDecisionBody,
  syncPushBody,
  type QcDecisionBody,
} from '@trust-drive/contracts';
import { z } from 'zod';
import { AcquisitionModule } from '../acquisition/acquisition.module';
import { DB, type Db } from '../db/database';
import { CurrentActor, Meta, RequirePermission, type RequestMeta } from '../common/request-context';
import { zp } from '../common/zod.pipe';
import type { Actor } from '../identity/actor';
import { NotifyService } from '../notify/notify.module';
import { OutboxService } from '../platform/outbox.service';
import { VehicleModule } from '../vehicle/vehicle.module';
import { IntegrityService } from './integrity.service';
import { JobsService } from './jobs.service';
import { InspectorPortalService } from './portal.service';
import { QcService } from './qc.service';
import { SyncService } from './sync.service';
import { TemplatesService } from './templates.service';

@Controller('ops')
export class OpsInspectionController {
  constructor(
    private readonly jobs: JobsService,
    private readonly qc: QcService,
    private readonly integrity: IntegrityService,
  ) {}

  @RequirePermission('inspection.qc.review')
  @Post('inspections/:id/integrity/run')
  @HttpCode(200)
  async runIntegrity(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    await this.qc.detail(a, id); // scope check
    await this.integrity.run(id);
    return { data: await this.integrity.flags(id) };
  }

  @RequirePermission('inspection.qc.review')
  @Post('inspections/:id/integrity-flags/:flagId/clear')
  @HttpCode(200)
  async clearFlag(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('flagId', ParseUUIDPipe) flagId: string,
    @Body(zp(clearFlagBody)) b: z.infer<typeof clearFlagBody>,
    @Meta() m: RequestMeta,
  ) {
    return { data: await this.integrity.clear(a, id, flagId, b.reason, m) };
  }

  @RequirePermission('inspection.job.manage')
  @Get('inspectors/integrity')
  async inspectorIntegrity(@CurrentActor() a: Actor, @Query('days') days?: string) {
    const d = Math.min(365, Math.max(7, Number(days) || 90));
    return { data: await this.integrity.inspectorMetrics(a, d) };
  }

  @RequirePermission('inspection.job.manage')
  @Post('cases/:id/evaluation-jobs')
  async createEvaluation(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) caseId: string,
    @Body(zp(createEvaluationJobBody)) b: z.infer<typeof createEvaluationJobBody>,
    @Meta() m: RequestMeta,
  ) {
    return { data: await this.jobs.createEvaluationJob(a, caseId, b, m) };
  }

  @RequirePermission('inspection.job.manage')
  @Post('inventory/:id/certification-jobs')
  async createCertification(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) unitId: string,
    @Body(zp(createCertificationJobBody)) b: z.infer<typeof createCertificationJobBody>,
    @Meta() m: RequestMeta,
  ) {
    return { data: await this.jobs.createCertificationJob(a, unitId, b, m) };
  }

  /** Latest evaluation job and current report for a case (case page). */
  @RequirePermission('inspection.job.read')
  @Get('cases/:id/evaluation')
  async evaluation(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) caseId: string) {
    return { data: await this.jobs.evaluationForCase(a, caseId) };
  }

  @RequirePermission('inspection.job.read')
  @Get('inspection-jobs')
  async list(@CurrentActor() a: Actor, @Query(zp(jobListQuery)) q: z.infer<typeof jobListQuery>) {
    return { data: await this.jobs.list(a, q) };
  }

  @RequirePermission('inspection.job.read')
  @Get('inspection-jobs/:id')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.jobs.getView(id) };
  }

  @RequirePermission('inspection.job.manage')
  @Get('inspectors')
  async inspectors(@CurrentActor() a: Actor) {
    return { data: await this.jobs.listInspectors(a) };
  }

  @RequirePermission('inspection.job.manage')
  @Post('inspection-jobs/:id/assign')
  @HttpCode(200)
  async assign(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(assignJobBody)) b: z.infer<typeof assignJobBody>, @Meta() m: RequestMeta) {
    return { data: await this.jobs.assign(a, id, b, m) };
  }

  /** Assign every unassigned upcoming job to the least-loaded free inspector in its city. */
  @RequirePermission('inspection.job.manage')
  @Post('inspection-jobs/auto-assign')
  @HttpCode(200)
  async autoAssignAll(@CurrentActor() a: Actor, @Meta() m: RequestMeta) {
    return { data: await this.jobs.autoAssignAll(a, m) };
  }

  @RequirePermission('inspection.job.manage')
  @Post('inspection-jobs/:id/auto-assign')
  @HttpCode(200)
  async autoAssign(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Meta() m: RequestMeta) {
    return { data: await this.jobs.autoAssign(a, id, m) };
  }

  @RequirePermission('inspection.job.manage')
  @Post('inspection-jobs/:id/cancel')
  @HttpCode(200)
  async cancel(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(cancelJobBody)) b: z.infer<typeof cancelJobBody>, @Meta() m: RequestMeta) {
    return { data: await this.jobs.cancel(a, id, b, m) };
  }

  @RequirePermission('inspection.job.manage')
  @Post('inspection-jobs/:id/release-lease')
  @HttpCode(200)
  async release(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Meta() m: RequestMeta) {
    return { data: await this.jobs.releaseLease(a, id, m) };
  }

  @RequirePermission('inspection.qc.review')
  @Get('qc/queue')
  async queue(@CurrentActor() a: Actor) {
    return { data: await this.qc.queue(a) };
  }

  @RequirePermission('inspection.job.read')
  @Get('inspections/:id')
  async detail(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.qc.detail(a, id) };
  }

  @RequirePermission('inspection.qc.review')
  @Post('inspections/:id/qc/claim')
  @HttpCode(200)
  async claim(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Meta() m: RequestMeta) {
    return { data: await this.qc.claim(a, id, m) };
  }

  @RequirePermission('inspection.qc.review')
  @Post('inspections/:id/qc/decision')
  @HttpCode(200)
  async decide(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(qcDecisionBody)) b: QcDecisionBody, @Meta() m: RequestMeta) {
    return { data: await this.qc.decide(a, id, b, m) };
  }

  @RequirePermission('inspection.job.read')
  @Get('inspection-reports/:id')
  async report(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.qc.report(a, id) };
  }
}

/** Inspector app endpoints. Every call needs an approved device (X-Device-Id). */
@Controller('inspector/sync')
export class InspectorSyncController {
  constructor(private readonly sync: SyncService) {}

  @Get()
  async pull(@CurrentActor() a: Actor, @Headers('x-device-id') deviceId?: string) {
    return { data: await this.sync.pull(a, deviceId) };
  }

  @Post('mutations')
  @HttpCode(200)
  async push(@CurrentActor() a: Actor, @Body(zp(syncPushBody)) b: z.infer<typeof syncPushBody>, @Headers('x-device-id') deviceId?: string) {
    return { data: await this.sync.push(a, deviceId, b.mutations) };
  }
}

/**
 * Web inspector portal (ADR 0016). Each inspector sees only the jobs assigned to them; the service filters every
 * query by assignee, so another inspector's job answers "not found".
 */
@Controller('inspector')
export class InspectorPortalController {
  constructor(private readonly portal: InspectorPortalService) {}

  @RequirePermission('inspection.perform')
  @Get('summary')
  async summary(@CurrentActor() a: Actor) {
    return { data: await this.portal.counts(a) };
  }

  @RequirePermission('inspection.perform')
  @Get('jobs')
  async list(@CurrentActor() a: Actor, @Query(zp(inspectorJobListQuery)) q: z.infer<typeof inspectorJobListQuery>) {
    return { data: await this.portal.list(a, q.bucket) };
  }

  @RequirePermission('inspection.perform')
  @Get('jobs/:id')
  async get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.portal.view(a, id) };
  }

  @RequirePermission('inspection.perform')
  @Post('jobs/:id/start')
  @HttpCode(200)
  async start(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(inspectorStartBody)) b: z.infer<typeof inspectorStartBody>, @Meta() m: RequestMeta) {
    return { data: await this.portal.start(a, id, b, m) };
  }

  @RequirePermission('inspection.perform')
  @Put('jobs/:id/report')
  async save(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(inspectorReportBody)) b: z.infer<typeof inspectorReportBody>) {
    return { data: await this.portal.saveReport(a, id, b) };
  }

  @RequirePermission('inspection.perform')
  @Post('jobs/:id/photos')
  @HttpCode(200)
  async addPhoto(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(inspectorPhotoBody)) b: z.infer<typeof inspectorPhotoBody>) {
    return { data: await this.portal.addPhoto(a, id, b) };
  }

  @RequirePermission('inspection.perform')
  @Delete('jobs/:id/photos/:mediaId')
  async removePhoto(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Param('mediaId', ParseUUIDPipe) mediaId: string) {
    return { data: await this.portal.removePhoto(a, id, mediaId) };
  }

  @RequirePermission('inspection.perform')
  @Post('jobs/:id/submit')
  @HttpCode(200)
  async submit(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Meta() m: RequestMeta) {
    return { data: await this.portal.submit(a, id, m) };
  }
}

@Module({
  imports: [AcquisitionModule, VehicleModule],
  controllers: [OpsInspectionController, InspectorSyncController, InspectorPortalController],
  providers: [TemplatesService, JobsService, SyncService, QcService, IntegrityService, InspectorPortalService],
  exports: [JobsService, SyncService, TemplatesService],
})
export class InspectionModule implements OnModuleInit {
  constructor(
    private readonly outbox: OutboxService,
    private readonly sync: SyncService,
    private readonly notify: NotifyService,
    private readonly integrity: IntegrityService,
    @Inject(DB) private readonly db: Db,
  ) {}

  onModuleInit(): void {
    // Photos uploaded after an offline submission: move the inspection into the QC queue once all are in.
    this.outbox.on('media.uploaded', async (e) => {
      const p = e.payload as { context_type: string; context_id: string | null };
      if (p.context_type === 'inspection' && p.context_id) await this.sync.promoteIfMediaComplete(p.context_id);
    });

    // Integrity checks as soon as an inspection with all its photos is in (QC runs them again on claim).
    this.outbox.on('inspection.submitted', async (e) => {
      const p = e.payload as { inspection_id: string; pending_media?: boolean };
      if (!p.pending_media) await this.integrity.run(p.inspection_id);
    });

    const notifyInspector = (template: string) => async (e: { payload: Record<string, unknown>; id: string }) => {
      const p = e.payload as { assignee_id?: string | null; inspector_id?: string; job_id: string };
      const userId = p.assignee_id ?? p.inspector_id;
      if (!userId) return;
      const u = await this.db.selectFrom('identity.users').select('phone_e164').where('id', '=', userId).executeTakeFirst();
      if (!u) return;
      await this.notify.enqueue(this.db, {
        dedupeKey: `${template}:${e.id}`,
        templateCode: template,
        channel: 'push',
        recipientUserId: userId,
        to: u.phone_e164,
        payload: { job_id: p.job_id },
      });
    };
    this.outbox.on('inspection_job.created', notifyInspector('inspection_job_assigned'));
    this.outbox.on('inspection_job.assigned', notifyInspector('inspection_job_assigned'));
    this.outbox.on('inspection.reshoot_requested', notifyInspector('inspection_reshoot_requested'));
  }
}
