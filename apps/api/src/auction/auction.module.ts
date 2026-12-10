import { Body, Controller, Delete, Get, Headers, HttpCode, Put, Req, Res, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { auctionCommandBody, auctionDecisionBody, addToRunBody, assignKamBody, claimBody, completeAuctionBody, reviewFlagBody, createRunBody, dealerAlertBody, dealerFeedQuery, relaunchBody, confirmTopUpBody, createAuctionBody, decideClaimBody, deliverAuctionBody, pdiBody, recordAuctionPaymentBody, scheduleDeliveryBody, negotiationCommandBody, negotiationRankBody, placeBidBody, setProxyBody, startCounterBody } from '@trust-drive/contracts';
import { z } from 'zod';
import { AcquisitionModule } from '../acquisition/acquisition.module';
import { CommerceModule } from '../commerce/commerce.module';
import { CurrentActor, Meta, RequirePermission, type RequestMeta } from '../common/request-context';
import { pipeSse } from '../common/sse';
import { Idempotent } from '../platform/idempotency.interceptor';
import { zp } from '../common/zod.pipe';
import type { Request, Response } from 'express';
import type { Actor } from '../identity/actor';
import { VehicleModule } from '../vehicle/vehicle.module';
import { AuctionCore } from './auction-core.service';
import { AuctionEventsService } from './auction-events.service';
import { BiddingService } from './bidding.service';
import { AuctionsService } from './auctions.service';
import { NotificationCenterModule } from '../notify/center.module';
import { AuctionNotifications } from './auction-notifications';
import { DealerFeedService } from './dealer-feed.service';
import { CHALLAN_PROVIDER, createChallanProvider } from './challan-provider';
import { IntegrityService } from './integrity.service';
import { NegotiationService } from './negotiation.service';
import { OpsInsightService } from './ops-insight.service';
import { RelaunchService } from './relaunch.service';
import { RunsService } from './runs.service';
import { VehicleInfoService } from './vehicle-info.service';
import { APP_CONFIG, type AppConfig } from '../config/env';
import { PostWinService } from './post-win.service';
import { DealerAuctionsService } from './dealer-auctions.service';
import { SellerAuctionsService } from './seller-auctions.service';

@Controller('ops/auctions')
export class OpsAuctionsController {
  constructor(
    private readonly auctions: AuctionsService,
    private readonly events: AuctionEventsService,
    private readonly relaunches: RelaunchService,
  ) {}

  /** Suggested start price and what can still be done with a car that did not sell. */
  @RequirePermission('auction.manage')
  @Get(':id/relaunch-suggestion')
  async relaunchSuggestion(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.relaunches.suggestion(a, id) };
  }

  @RequirePermission('auction.manage')
  @Post(':id/relaunch')
  async relaunch(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(relaunchBody)) b: z.infer<typeof relaunchBody>, @Meta() m: RequestMeta) {
    return { data: await this.relaunches.relaunch(a, id, b, m) };
  }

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

/** Back-office helpers: what can be auctioned, guidance, dealers' record and account manager, integrity flags, the report. Declared first so 'guidance' and 'candidates' are never read as an auction id. */
@Controller('ops')
export class OpsInsightController {
  constructor(
    private readonly insight: OpsInsightService,
    private readonly integrity: IntegrityService,
  ) {}

  @RequirePermission('auction.manage')
  @Get('auctions/candidates')
  async candidates(@CurrentActor() a: Actor) {
    return { data: await this.insight.candidates(a) };
  }

  @RequirePermission('auction.manage')
  @Get('auctions/guidance')
  async guidance(@CurrentActor() a: Actor, @Query('case_id') caseId?: string, @Query('inventory_unit_id') unitId?: string) {
    return { data: await this.insight.guidance(a, { caseId, unitId }) };
  }

  @Get('dealers/:id/stats')
  async dealerStats(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.insight.dealerStats(a, id) };
  }

  @RequirePermission('dealer.manage')
  @Get('dealer-kams')
  async kams(@CurrentActor() a: Actor) {
    return { data: await this.insight.kamOptions(a) };
  }

  @RequirePermission('dealer.manage')
  @Put('dealers/:id/kam')
  async assignKam(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(assignKamBody)) b: z.infer<typeof assignKamBody>, @Meta() m: RequestMeta) {
    return { data: await this.insight.assignKam(a, id, b.kam_user_id, m) };
  }

  @RequirePermission('reports.read')
  @Get('reports/auctions')
  async report(@CurrentActor() a: Actor, @Query('from') from?: string, @Query('to') to?: string) {
    const day = (s: string | undefined, fallback: string) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : fallback);
    const today = new Date().toISOString().slice(0, 10);
    return { data: await this.insight.report(a, day(from, today.slice(0, 8) + '01'), day(to, today)) };
  }

  @RequirePermission('auction.integrity.review')
  @Get('auction-integrity')
  async flags(@CurrentActor() a: Actor, @Query('status') status?: string) {
    return { data: await this.integrity.list(a, status ?? 'open') };
  }

  @RequirePermission('auction.integrity.review')
  @Post('auction-integrity/:id/review')
  @HttpCode(200)
  async review(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(reviewFlagBody)) b: z.infer<typeof reviewFlagBody>, @Meta() m: RequestMeta) {
    return { data: await this.integrity.review(a, id, b, m) };
  }
}

/** Auction runs: batches of cars with staggered end times. */
@Controller('ops/auction-runs')
export class OpsRunsController {
  constructor(private readonly runs: RunsService) {}

  @RequirePermission('auction.manage')
  @Get()
  async list(@CurrentActor() a: Actor) {
    return { data: await this.runs.list(a) };
  }

  @RequirePermission('auction.manage')
  @Post()
  async create(@CurrentActor() a: Actor, @Body(zp(createRunBody)) b: z.infer<typeof createRunBody>, @Meta() m: RequestMeta) {
    return { data: await this.runs.create(a, b, m) };
  }

  @RequirePermission('auction.manage')
  @Get(':id')
  async get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.runs.view(a, id) };
  }

  @RequirePermission('auction.manage')
  @Post(':id/auctions')
  async add(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(addToRunBody)) b: z.infer<typeof addToRunBody>, @Meta() m: RequestMeta) {
    return { data: await this.runs.addAuction(a, id, b, m) };
  }

  @RequirePermission('auction.manage')
  @Post(':id/schedule')
  @HttpCode(200)
  async schedule(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(auctionCommandBody)) b: z.infer<typeof auctionCommandBody>, @Meta() m: RequestMeta) {
    return { data: await this.runs.schedule(a, id, b.version, m) };
  }

  @RequirePermission('auction.manage')
  @Post(':id/cancel')
  @HttpCode(200)
  async cancel(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(auctionCommandBody)) b: z.infer<typeof auctionCommandBody>, @Meta() m: RequestMeta) {
    return { data: await this.runs.cancel(a, id, b.reason ?? 'Run cancelled', m) };
  }
}

/** Wanted-car alerts. */
@Controller('dealer/alerts')
export class DealerAlertsController {
  constructor(private readonly feed: DealerFeedService) {}

  @Get()
  async list(@CurrentActor() a: Actor) {
    return { data: await this.feed.alerts(a) };
  }

  @Post()
  async create(@CurrentActor() a: Actor, @Body(zp(dealerAlertBody)) b: z.infer<typeof dealerAlertBody>) {
    return { data: await this.feed.createAlert(a, b) };
  }

  @Delete(':id')
  async remove(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    await this.feed.deleteAlert(a, id);
    return { data: await this.feed.alerts(a) };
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

/** Post-win board and actions for staff: PDI on a dealer's behalf, claims, payments, delivery. */
@Controller('ops')
export class OpsPostWinController {
  constructor(private readonly postWin: PostWinService) {}

  @Get('post-win')
  async board(@CurrentActor() a: Actor, @Query('status') status?: string, @Query('overdue') overdue?: string) {
    return { data: await this.postWin.board(a, { status, overdue: overdue === 'true' }) };
  }

  @Get('post-win/:id')
  async get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.postWin.staffView(a, id) };
  }

  @RequirePermission('auction.postwin.manage')
  @Post('post-win/:resultId/pdi')
  @HttpCode(200)
  async pdi(@CurrentActor() a: Actor, @Param('resultId', ParseUUIDPipe) id: string, @Body(zp(pdiBody)) b: z.infer<typeof pdiBody>, @Meta() m: RequestMeta) {
    return { data: await this.postWin.pdi(a, id, b.notes, true, m) };
  }

  @RequirePermission('auction.claim.review')
  @Post('claims/:id/decide')
  @HttpCode(200)
  async decideClaim(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(decideClaimBody)) b: z.infer<typeof decideClaimBody>, @Meta() m: RequestMeta) {
    return { data: await this.postWin.decideClaim(a, id, b, m) };
  }

  @RequirePermission('auction.postwin.manage')
  @Post('post-win/:id/payment')
  @HttpCode(200)
  async payment(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(recordAuctionPaymentBody)) b: z.infer<typeof recordAuctionPaymentBody>, @Meta() m: RequestMeta) {
    return { data: await this.postWin.recordPayment(a, id, b, m) };
  }

  @RequirePermission('auction.postwin.manage')
  @Post('post-win/:id/delivery')
  @HttpCode(200)
  async schedule(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(scheduleDeliveryBody)) b: z.infer<typeof scheduleDeliveryBody>, @Meta() m: RequestMeta) {
    return { data: await this.postWin.scheduleDelivery(a, id, b, m) };
  }

  @RequirePermission('auction.postwin.manage')
  @Post('post-win/:id/deliver')
  @HttpCode(200)
  async deliver(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(deliverAuctionBody)) b: z.infer<typeof deliverAuctionBody>, @Meta() m: RequestMeta) {
    return { data: await this.postWin.deliver(a, id, b, m) };
  }
}

/** The dealer's purchases after the award: confirm, inspect, claim, pay. Keyed by result id. */
@Controller('dealer/results')
export class DealerResultsController {
  constructor(
    private readonly postWin: PostWinService,
    private readonly auctions: DealerAuctionsService,
  ) {}

  @Get()
  async list(@CurrentActor() a: Actor) {
    return { data: await this.postWin.dealerList(a) };
  }

  @Get(':id')
  async get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.postWin.dealerView(a, id) };
  }

  @Post(':id/confirm')
  @HttpCode(200)
  async confirm(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Meta() m: RequestMeta) {
    await this.auctions.confirmByResult(a, id, m);
    return { data: await this.postWin.dealerView(a, id) };
  }

  @Post(':id/pdi')
  @Idempotent()
  @HttpCode(200)
  async pdi(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(pdiBody)) b: z.infer<typeof pdiBody>, @Meta() m: RequestMeta) {
    return { data: await this.postWin.pdi(a, id, b.notes, false, m) };
  }

  @Post(':id/claims')
  @Idempotent()
  async claim(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(claimBody)) b: z.infer<typeof claimBody>, @Meta() m: RequestMeta) {
    return { data: await this.postWin.raiseClaim(a, id, b, m) };
  }

  /** Trust Drive stock: pay the price online. */
  @Post(':id/pay')
  @HttpCode(200)
  async pay(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.postWin.startOnlinePayment(a, id) };
  }

  @Post(':id/pay/confirm')
  @HttpCode(200)
  async payConfirm(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(confirmTopUpBody)) b: z.infer<typeof confirmTopUpBody>) {
    return { data: await this.postWin.confirmOnlinePayment(a, id, b) };
  }

  /** Development only (simulated gateway). */
  @Post(':id/pay/simulate')
  @HttpCode(200)
  async paySimulate(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.postWin.simulateOnlinePayment(a, id) };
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
  constructor(
    private readonly auctions: DealerAuctionsService,
    private readonly feed: DealerFeedService,
    private readonly info: VehicleInfoService,
  ) {}

  @Get()
  async list(@CurrentActor() a: Actor, @Query(zp(dealerFeedQuery)) q: z.infer<typeof dealerFeedQuery>) {
    return { data: await this.auctions.dealerList(a, q) };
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

  /** The car behind the auction: report details, challan check, registration facts, history. */
  @Get(':id/vehicle')
  async vehicle(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.info.forDealer(a, id) };
  }

  @Post(':id/watch')
  @HttpCode(200)
  async watch(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    await this.feed.watch(a, id);
    return { data: { watching: true } };
  }

  @Delete(':id/watch')
  async unwatch(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    await this.feed.unwatch(a, id);
    return { data: { watching: false } };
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
  imports: [AcquisitionModule, CommerceModule, NotificationCenterModule, VehicleModule],
  controllers: [OpsInsightController, OpsAuctionsController, OpsRunsController, OpsNegotiationsController, OpsPostWinController, DealerAuctionsController, DealerAlertsController, DealerCounterOffersController, DealerResultsController, SellerAuctionsController],
  providers: [AuctionCore, AuctionEventsService, AuctionNotifications, BiddingService, DealerFeedService, IntegrityService, NegotiationService, OpsInsightService, PostWinService, RelaunchService, RunsService, VehicleInfoService, { provide: CHALLAN_PROVIDER, inject: [APP_CONFIG], useFactory: (cfg: AppConfig) => createChallanProvider(cfg) }, AuctionsService, DealerAuctionsService, SellerAuctionsService],
  exports: [AuctionsService],
})
export class AuctionModule {}
