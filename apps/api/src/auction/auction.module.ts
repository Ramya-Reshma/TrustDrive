import { Body, Controller, Delete, Get, Headers, HttpCode, Put, Req, Res, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { auctionCommandBody, auctionDecisionBody, completeAuctionBody, createAuctionBody, negotiationCommandBody, negotiationRankBody, placeBidBody, setProxyBody, startCounterBody } from '@trust-drive/contracts';
import { z } from 'zod';
import { AcquisitionModule } from '../acquisition/acquisition.module';
import { CurrentActor, Meta, RequirePermission, type RequestMeta } from '../common/request-context';
import { pipeSse } from '../common/sse';
import { zp } from '../common/zod.pipe';
import type { Request, Response } from 'express';
import type { Actor } from '../identity/actor';
import { VehicleModule } from '../vehicle/vehicle.module';
import { AuctionCore } from './auction-core.service';
import { AuctionEventsService } from './auction-events.service';
import { BiddingService } from './bidding.service';
import { AuctionsService } from './auctions.service';
import { NegotiationService } from './negotiation.service';
import { DealerAuctionsService } from './dealer-auctions.service';
import { SellerAuctionsService } from './seller-auctions.service';

@Controller('ops/auctions')
export class OpsAuctionsController {
  constructor(
    private readonly auctions: AuctionsService,
    private readonly events: AuctionEventsService,
  ) {}

  @RequirePermission('auction.manage')
  @Get()
  async list(@CurrentActor() a: Actor, @Query('status') status?: string) {
    return { data: await this.auctions.opsList(a, status) };
  }

  @RequirePermission('auction.manage')
  @Post()
  async create(@CurrentActor() a: Actor, @Body(zp(createAuctionBody)) b: z.infer<typeof createAuctionBody>, @Meta() m: RequestMeta) {
    return { data: await this.auctions.create(a, b, m) };
  }

  @RequirePermission('auction.manage')
  @Get(':id')
  async get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.auctions.opsView(a, id) };
  }

  /** Staff live monitor: every bid with the dealer's name, auto-bid steps and extensions. */
  @RequirePermission('auction.manage')
  @Get(':id/stream')
  async stream(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Res() res: Response) {
    await this.auctions.opsView(a, id);
    pipeSse(req, res, this.events.stream('ops', [id]));
  }

  @RequirePermission('auction.manage')
  @Post(':id/schedule')
  @HttpCode(200)
  async schedule(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(auctionCommandBody)) b: z.infer<typeof auctionCommandBody>, @Meta() m: RequestMeta) {
    return { data: await this.auctions.schedule(a, id, b.version, m) };
  }

  @RequirePermission('auction.manage')
  @Post(':id/cancel')
  @HttpCode(200)
  async cancel(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(auctionCommandBody)) b: z.infer<typeof auctionCommandBody>, @Meta() m: RequestMeta) {
    return { data: await this.auctions.cancel(a, id, b, m) };
  }

  /** Trust Drive stock only: ops decide as the seller. */
  @RequirePermission('auction.manage')
  @Post(':id/accept')
  @HttpCode(200)
  async accept(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Meta() m: RequestMeta) {
    return { data: await this.auctions.decideForStock(a, id, true, m) };
  }

  @RequirePermission('auction.manage')
  @Post(':id/reject')
  @HttpCode(200)
  async reject(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Meta() m: RequestMeta) {
    return { data: await this.auctions.decideForStock(a, id, false, m) };
  }

  @RequirePermission('auction.manage')
  @Post(':id/default')
  @HttpCode(200)
  async markDefault(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(auctionCommandBody)) b: z.infer<typeof auctionCommandBody>, @Meta() m: RequestMeta) {
    await this.auctions.markDefault(a, id, b.reason ?? 'Marked as defaulted by ops', m);
    return { data: await this.auctions.opsView(a, id) };
  }

  @RequirePermission('auction.manage')
  @Post(':id/complete')
  @HttpCode(200)
  async complete(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(completeAuctionBody)) b: z.infer<typeof completeAuctionBody>, @Meta() m: RequestMeta) {
    return { data: await this.auctions.complete(a, id, b, m) };
  }
}

/** The negotiation desk: auctions whose top bid is below the seller's target. Keyed by auction id. */
@Controller('ops/negotiations')
export class OpsNegotiationsController {
  constructor(private readonly negotiations: NegotiationService) {}

  @RequirePermission('auction.negotiate')
  @Get()
  async list(@CurrentActor() a: Actor, @Query('all') all?: string) {
    return { data: await this.negotiations.list(a, all !== 'true') };
  }

  @RequirePermission('auction.negotiate')
  @Get(':auctionId')
  async get(@CurrentActor() a: Actor, @Param('auctionId', ParseUUIDPipe) id: string) {
    return { data: await this.negotiations.view(a, id) };
  }

  @RequirePermission('auction.negotiate')
  @Post(':auctionId/counter')
  @HttpCode(200)
  async counter(@CurrentActor() a: Actor, @Param('auctionId', ParseUUIDPipe) id: string, @Body(zp(startCounterBody)) b: z.infer<typeof startCounterBody>, @Meta() m: RequestMeta) {
    return { data: await this.negotiations.counter(a, id, b, m) };
  }

  @RequirePermission('auction.negotiate')
  @Post(':auctionId/ask-seller')
  @HttpCode(200)
  async askSeller(@CurrentActor() a: Actor, @Param('auctionId', ParseUUIDPipe) id: string, @Body(zp(negotiationRankBody)) b: z.infer<typeof negotiationRankBody>, @Meta() m: RequestMeta) {
    return { data: await this.negotiations.askSeller(a, id, b, m) };
  }

  @RequirePermission('auction.negotiate')
  @Post(':auctionId/propose-accept')
  @HttpCode(200)
  async proposeAccept(@CurrentActor() a: Actor, @Param('auctionId', ParseUUIDPipe) id: string, @Body(zp(negotiationRankBody)) b: z.infer<typeof negotiationRankBody>, @Meta() m: RequestMeta) {
    return { data: await this.negotiations.proposeAccept(a, id, b, m) };
  }

  @RequirePermission('auction.negotiate')
  @Post(':auctionId/approve')
  @HttpCode(200)
  async approve(@CurrentActor() a: Actor, @Param('auctionId', ParseUUIDPipe) id: string, @Body(zp(negotiationCommandBody)) b: z.infer<typeof negotiationCommandBody>, @Meta() m: RequestMeta) {
    return { data: await this.negotiations.approve(a, id, b, m) };
  }

  @RequirePermission('auction.negotiate')
  @Post(':auctionId/reject-approval')
  @HttpCode(200)
  async rejectApproval(@CurrentActor() a: Actor, @Param('auctionId', ParseUUIDPipe) id: string, @Body(zp(negotiationCommandBody)) b: z.infer<typeof negotiationCommandBody>, @Meta() m: RequestMeta) {
    return { data: await this.negotiations.rejectApproval(a, id, b, m) };
  }

  @RequirePermission('auction.negotiate')
  @Post(':auctionId/fail')
  @HttpCode(200)
  async fail(@CurrentActor() a: Actor, @Param('auctionId', ParseUUIDPipe) id: string, @Body(zp(negotiationCommandBody)) b: z.infer<typeof negotiationCommandBody>, @Meta() m: RequestMeta) {
    return { data: await this.negotiations.failByStaff(a, id, b, m) };
  }
}

/** Counter-offers made to this dealer (the price and the time left; never the reserve, never the seller). */
@Controller('dealer/counter-offers')
export class DealerCounterOffersController {
  constructor(private readonly negotiations: NegotiationService) {}

  @Get()
  async list(@CurrentActor() a: Actor) {
    return { data: await this.negotiations.myCounterOffers(a) };
  }

  @Post(':auctionId/accept')
  @HttpCode(200)
  async accept(@CurrentActor() a: Actor, @Param('auctionId', ParseUUIDPipe) id: string, @Meta() m: RequestMeta) {
    await this.negotiations.dealerAnswer(a, id, true, m);
    return { data: { ok: true } };
  }

  @Post(':auctionId/decline')
  @HttpCode(200)
  async decline(@CurrentActor() a: Actor, @Param('auctionId', ParseUUIDPipe) id: string, @Meta() m: RequestMeta) {
    await this.negotiations.dealerAnswer(a, id, false, m);
    return { data: { ok: true } };
  }
}

/** Dealer portal. Responses never contain another dealer's identity or bid amount. */
@Controller('dealer/auctions')
export class DealerAuctionsController {
  constructor(private readonly auctions: DealerAuctionsService) {}

  @Get()
  async list(@CurrentActor() a: Actor) {
    return { data: await this.auctions.dealerList(a) };
  }

  /** Server-Sent Events for the given auctions (?ids=a,b,c). Declared before ':id' so 'stream' is not read as an id. */
  @Get('stream')
  async stream(@CurrentActor() a: Actor, @Query('ids') ids: string | undefined, @Req() req: Request, @Res() res: Response) {
    pipeSse(req, res, await this.auctions.stream(a, ids ?? ''));
  }

  @Get(':id')
  async get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.auctions.dealerView(a, id) };
  }

  @Post(':id/bids')
  async bid(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zp(placeBidBody)) b: z.infer<typeof placeBidBody>,
    @Meta() m: RequestMeta,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.auctions.placeBid(a, id, b.amount_paise, key?.slice(0, 100), m) };
  }

  /** Auto-bid: a private maximum. The system bids for the dealer one increment at a time, never above it. */
  @Put(':id/proxy')
  async setProxy(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zp(setProxyBody)) b: z.infer<typeof setProxyBody>,
    @Meta() m: RequestMeta,
    @Headers('idempotency-key') key?: string,
  ) {
    return { data: await this.auctions.setProxy(a, id, b.max_paise, key?.slice(0, 100), m) };
  }

  @Delete(':id/proxy')
  async cancelProxy(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Meta() m: RequestMeta) {
    return { data: await this.auctions.cancelProxy(a, id, m) };
  }

  @Post(':id/confirm')
  @HttpCode(200)
  async confirm(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Meta() m: RequestMeta) {
    return { data: await this.auctions.confirmWin(a, id, m) };
  }
}

/** The seller of a Route 2 car sees the top bid (never the dealer) and accepts with a step-up code. */
@Controller('me/auctions')
export class SellerAuctionsController {
  constructor(private readonly auctions: SellerAuctionsService) {}

  @Get()
  async list(@CurrentActor() a: Actor) {
    return { data: await this.auctions.sellerList(a) };
  }

  @Get(':id')
  async get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.auctions.sellerView(a, id) };
  }

  @Get(':id/stream')
  async stream(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Res() res: Response) {
    pipeSse(req, res, await this.auctions.stream(a, id));
  }

  @Post(':id/accept-code')
  @HttpCode(200)
  async code(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Meta() m: RequestMeta) {
    return { data: await this.auctions.requestDecisionCode(a, id, m) };
  }

  @Post(':id/accept')
  @HttpCode(200)
  async accept(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(auctionDecisionBody)) b: z.infer<typeof auctionDecisionBody>, @Meta() m: RequestMeta) {
    return { data: await this.auctions.sellerAccept(a, id, b, m) };
  }

  @Post(':id/reject')
  @HttpCode(200)
  async reject(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Meta() m: RequestMeta) {
    return { data: await this.auctions.sellerReject(a, id, m) };
  }
}

@Module({
  imports: [AcquisitionModule, VehicleModule],
  controllers: [OpsAuctionsController, OpsNegotiationsController, DealerAuctionsController, DealerCounterOffersController, SellerAuctionsController],
  providers: [AuctionCore, AuctionEventsService, BiddingService, NegotiationService, AuctionsService, DealerAuctionsService, SellerAuctionsService],
  exports: [AuctionsService],
})
export class AuctionModule {}
