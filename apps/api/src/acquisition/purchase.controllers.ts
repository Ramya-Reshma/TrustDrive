import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import {
  attachPoDocumentBody,
  cancelPoBody,
  completePoBody,
  createOfferBody,
  createValuationBody,
  offerCommandBody,
  PO_DOC_TYPES,
  routeDecisionBody,
  sellerAcceptBody,
  sellerRejectBody,
  updatePoBody,
  verifyPoDocumentBody,
  withdrawRouteBody,
} from '@trust-drive/contracts';
import { z } from 'zod';
import { Errors } from '../common/errors';
import { CurrentActor, Meta, RequirePermission, type RequestMeta } from '../common/request-context';
import { zp } from '../common/zod.pipe';
import type { Actor } from '../identity/actor';
import { OffersService } from './offers.service';
import { PurchaseOrdersService } from './purchase-orders.service';
import { RoutingService } from './routing.service';

const docType = (t: string) => {
  if (!(PO_DOC_TYPES as readonly string[]).includes(t)) throw Errors.notFound('Document type');
  return t as (typeof PO_DOC_TYPES)[number];
};

@Controller('ops')
export class OpsPurchaseController {
  constructor(
    private readonly routing: RoutingService,
    private readonly offers: OffersService,
    private readonly orders: PurchaseOrdersService,
  ) {}

  // ---------------------------------------------------------------- valuation & routing
  @RequirePermission('acquisition.case.read')
  @Get('cases/:id/routing')
  async routingView(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.routing.view(a, id) };
  }

  @RequirePermission('valuation.manage')
  @Post('cases/:id/valuations')
  async valuation(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(createValuationBody)) b: z.infer<typeof createValuationBody>, @Meta() m: RequestMeta) {
    return { data: await this.routing.createValuation(a, id, b, m) };
  }

  @RequirePermission('acquisition.route.decide')
  @Post('cases/:id/route-decisions')
  async decide(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(routeDecisionBody)) b: z.infer<typeof routeDecisionBody>, @Meta() m: RequestMeta) {
    return { data: await this.routing.decide(a, id, b, m) };
  }

  @RequirePermission('acquisition.route.decide')
  @Post('cases/:id/route-decisions/withdraw')
  @HttpCode(200)
  async withdrawRoute(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(withdrawRouteBody)) b: z.infer<typeof withdrawRouteBody>, @Meta() m: RequestMeta) {
    return { data: await this.routing.withdraw(a, id, b.reason, m) };
  }

  // ---------------------------------------------------------------- offers
  @RequirePermission('acquisition.case.read')
  @Get('cases/:id/offers')
  async listOffers(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.offers.listForCase(a, id) };
  }

  @RequirePermission('acquisition.offer.manage')
  @Post('cases/:id/offers')
  async createOffer(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(createOfferBody)) b: z.infer<typeof createOfferBody>, @Meta() m: RequestMeta) {
    return { data: await this.offers.create(a, id, b, m) };
  }

  @RequirePermission('acquisition.offer.approve')
  @Post('offers/:id/approve')
  @HttpCode(200)
  async approveOffer(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(offerCommandBody)) b: { version: number }, @Meta() m: RequestMeta) {
    return { data: await this.offers.approve(a, id, b.version, m) };
  }

  @RequirePermission('acquisition.offer.manage')
  @Post('offers/:id/send')
  @HttpCode(200)
  async sendOffer(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(offerCommandBody)) b: { version: number }, @Meta() m: RequestMeta) {
    return { data: await this.offers.send(a, id, b.version, m) };
  }

  @RequirePermission('acquisition.offer.manage')
  @Post('offers/:id/withdraw')
  @HttpCode(200)
  async withdrawOffer(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(offerCommandBody)) b: { version: number }, @Meta() m: RequestMeta) {
    return { data: await this.offers.withdraw(a, id, b.version, m) };
  }

  // ---------------------------------------------------------------- purchase orders
  @RequirePermission('acquisition.case.read')
  @Get('cases/:id/purchase-order')
  async poForCase(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    const poId = await this.orders.idForCase(id);
    return { data: poId ? await this.orders.view(a, poId) : null };
  }

  @RequirePermission('acquisition.case.read')
  @Get('purchase-orders/:id')
  async po(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.orders.view(a, id) };
  }

  @RequirePermission('acquisition.po.manage')
  @Patch('purchase-orders/:id')
  async updatePo(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(updatePoBody)) b: z.infer<typeof updatePoBody>, @Meta() m: RequestMeta) {
    return { data: await this.orders.update(a, id, b, m) };
  }

  @RequirePermission('acquisition.po.manage')
  @Post('purchase-orders/:id/documents/:type')
  @HttpCode(200)
  async attach(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Param('type') type: string, @Body(zp(attachPoDocumentBody)) b: { media_id: string }, @Meta() m: RequestMeta) {
    return { data: await this.orders.attachDocument(a, id, docType(type), b.media_id, m) };
  }

  @RequirePermission('acquisition.po.manage')
  @Post('purchase-orders/:id/documents/:type/verify')
  @HttpCode(200)
  async verify(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('type') type: string,
    @Body(zp(verifyPoDocumentBody)) b: z.infer<typeof verifyPoDocumentBody>,
    @Meta() m: RequestMeta,
  ) {
    return { data: await this.orders.verifyDocument(a, id, docType(type), b, m) };
  }

  @RequirePermission('acquisition.po.manage')
  @Post('purchase-orders/:id/complete')
  @HttpCode(200)
  async complete(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(completePoBody)) b: z.infer<typeof completePoBody>, @Meta() m: RequestMeta) {
    return { data: await this.orders.complete(a, id, b, m) };
  }

  @RequirePermission('acquisition.po.manage')
  @Post('purchase-orders/:id/cancel')
  @HttpCode(200)
  async cancel(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(cancelPoBody)) b: z.infer<typeof cancelPoBody>, @Meta() m: RequestMeta) {
    return { data: await this.orders.cancel(a, id, b, m) };
  }
}

/** Seller-facing offer endpoints (only the seller of the case can see or answer an offer). */
@Controller('me/offers')
export class SellerOffersController {
  constructor(private readonly offers: OffersService) {}

  @Get()
  async list(@CurrentActor() a: Actor) {
    return { data: await this.offers.listForSeller(a) };
  }

  @Get(':id')
  async get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.offers.getForSeller(a, id) };
  }

  /** Sends a one-time code to the seller's phone to confirm acceptance. */
  @Post(':id/accept-code')
  @HttpCode(200)
  async code(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Meta() m: RequestMeta) {
    return { data: await this.offers.requestAcceptCode(a, id, m) };
  }

  @Post(':id/accept')
  @HttpCode(200)
  async accept(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(sellerAcceptBody)) b: z.infer<typeof sellerAcceptBody>, @Meta() m: RequestMeta) {
    return { data: await this.offers.accept(a, id, b, m) };
  }

  @Post(':id/reject')
  @HttpCode(200)
  async reject(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(sellerRejectBody)) b: z.infer<typeof sellerRejectBody>, @Meta() m: RequestMeta) {
    return { data: await this.offers.reject(a, id, b, m) };
  }
}
