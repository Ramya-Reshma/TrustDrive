import { Body, Controller, Get, Inject, Module, OnModuleInit, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { listingResubmissionBody, listingSubmissionBody, type ListingResubmissionBody, type ListingSubmissionBody } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import { AcquisitionModule } from '../acquisition/acquisition.module';
import { CatalogModule } from '../catalog/catalog.module';
import { CurrentActor, Meta, type RequestMeta } from '../common/request-context';
import { zp } from '../common/zod.pipe';
import { DB, type Db } from '../db/database';
import type { Actor } from '../identity/actor';
import { NotificationCenter, NotificationCenterModule, type Message } from '../notify/center.module';
import { Idempotent } from '../platform/idempotency.interceptor';
import { OutboxService } from '../platform/outbox.service';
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

@Module({
  imports: [AcquisitionModule, CatalogModule, NotificationCenterModule],
  controllers: [MySubmissionsController],
  providers: [SubmissionsService],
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
