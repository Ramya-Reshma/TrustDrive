import { Body, Controller, Get, HttpCode, Inject, Module, OnModuleInit, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import {
  caseAssignBody,
  caseCommandBody,
  caseListQuery,
  caseRejectBody,
  sellRequestBody,
  type SellRequestBody,
} from '@trust-drive/contracts';
import { z } from 'zod';
import { CatalogModule } from '../catalog/catalog.module';
import { DB, type Db } from '../db/database';
import { CurrentActor, Meta, RequirePermission, type RequestMeta } from '../common/request-context';
import { zp } from '../common/zod.pipe';
import type { Actor } from '../identity/actor';
import { NotifyService } from '../notify/notify.module';
import { Idempotent } from '../platform/idempotency.interceptor';
import { OutboxService } from '../platform/outbox.service';
import { VehicleModule } from '../vehicle/vehicle.module';
import { CasesService } from './cases.service';
import { OffersService } from './offers.service';
import { OpsPurchaseController, SellerOffersController } from './purchase.controllers';
import { PurchaseOrdersService } from './purchase-orders.service';
import { RoutingService } from './routing.service';

@Controller('me/sell-requests')
export class SellRequestsController {
  constructor(private readonly cases: CasesService) {}

  /** Always 201; `data.outcome` says whether a new case was created or the car was linked to an open case. */
  @Idempotent()
  @Post()
  async submit(@CurrentActor() actor: Actor, @Body(zp(sellRequestBody)) body: SellRequestBody, @Meta() meta: RequestMeta) {
    const { result } = await this.cases.submit(actor, body, meta);
    return { data: result };
  }

  @Get()
  async list(@CurrentActor() actor: Actor) {
    return { data: await this.cases.listForSeller(actor) };
  }

  @Get(':id')
  async get(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.cases.getForSeller(actor, id) };
  }
}

@Controller('ops/cases')
export class OpsCasesController {
  constructor(private readonly cases: CasesService) {}

  @RequirePermission('acquisition.case.read')
  @Get()
  async list(@CurrentActor() actor: Actor, @Query(zp(caseListQuery)) q: z.infer<typeof caseListQuery>) {
    return this.cases.list(actor, q);
  }

  @RequirePermission('acquisition.case.read')
  @Get(':id')
  async detail(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.cases.detail(actor, id) };
  }

  @RequirePermission('acquisition.case.manage')
  @Post(':id/qualify')
  @HttpCode(200)
  async qualify(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(caseCommandBody)) b: z.infer<typeof caseCommandBody>, @Meta() m: RequestMeta) {
    return { data: await this.cases.command(a, id, 'qualify', b, m) };
  }

  @RequirePermission('acquisition.case.manage')
  @Post(':id/reject')
  @HttpCode(200)
  async reject(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(caseRejectBody)) b: z.infer<typeof caseRejectBody>, @Meta() m: RequestMeta) {
    return { data: await this.cases.command(a, id, 'reject', b, m) };
  }

  @RequirePermission('acquisition.case.manage')
  @Post(':id/close')
  @HttpCode(200)
  async close(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(caseRejectBody)) b: z.infer<typeof caseRejectBody>, @Meta() m: RequestMeta) {
    return { data: await this.cases.command(a, id, 'close_lost', b, m) };
  }

  @RequirePermission('acquisition.case.manage')
  @Post(':id/mark-duplicate')
  @HttpCode(200)
  async duplicate(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(caseRejectBody)) b: z.infer<typeof caseRejectBody>, @Meta() m: RequestMeta) {
    return { data: await this.cases.command(a, id, 'mark_duplicate', b, m) };
  }

  @RequirePermission('acquisition.case.manage')
  @Post(':id/assign')
  @HttpCode(200)
  async assign(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(caseAssignBody)) b: z.infer<typeof caseAssignBody>, @Meta() m: RequestMeta) {
    return { data: await this.cases.assign(a, id, b, m) };
  }
}

@Module({
  imports: [CatalogModule, VehicleModule],
  controllers: [SellRequestsController, OpsCasesController, OpsPurchaseController, SellerOffersController],
  providers: [CasesService, RoutingService, OffersService, PurchaseOrdersService],
  exports: [CasesService, OffersService, PurchaseOrdersService, RoutingService],
})
export class AcquisitionModule implements OnModuleInit {
  constructor(
    private readonly outbox: OutboxService,
    private readonly notify: NotifyService,
    private readonly orders: PurchaseOrdersService,
    @Inject(DB) private readonly db: Db,
  ) {}

  /** Event handlers run in the worker's outbox dispatcher; they must be idempotent. */
  onModuleInit(): void {
    this.outbox.on('case.created', async (event) => {
      const p = event.payload as { case_id: string; case_number: string; seller_user_id: string };
      const seller = await this.db.selectFrom('identity.users').select(['phone_e164', 'name']).where('id', '=', p.seller_user_id).executeTakeFirst();
      if (!seller) return;
      await this.notify.enqueue(this.db, {
        dedupeKey: `case.created:${p.case_id}:seller`,
        templateCode: 'sell_request_received',
        channel: 'whatsapp',
        recipientUserId: p.seller_user_id,
        to: seller.phone_e164,
        payload: { case_number: p.case_number, name: seller.name },
      });
    });

    // Offer sent → WhatsApp the seller a link to review and accept it in the app.
    this.outbox.on('offer.sent', async (event) => {
      const p = event.payload as { offer_id: string; case_id: string };
      const seller = await this.db
        .selectFrom('acquisition.acquisition_cases as c')
        .innerJoin('identity.parties as pt', 'pt.id', 'c.seller_party_id')
        .innerJoin('identity.users as u', 'u.id', 'pt.user_id')
        .select(['u.id', 'u.phone_e164', 'u.name'])
        .where('c.id', '=', p.case_id)
        .executeTakeFirst();
      if (!seller) return;
      await this.notify.enqueue(this.db, {
        dedupeKey: `offer.sent:${p.offer_id}`,
        templateCode: 'purchase_offer_sent',
        channel: 'whatsapp',
        recipientUserId: seller.id,
        to: seller.phone_e164,
        payload: { offer_path: `/offers/${p.offer_id}`, name: seller.name },
      });
    });

    // All payouts of a purchase order paid → the order moves to `paid`.
    this.outbox.on('payout.paid', async (event) => {
      const p = event.payload as { purchase_order_id: string | null };
      if (p.purchase_order_id) await this.orders.onPayoutPaid(p.purchase_order_id);
    });
  }
}
