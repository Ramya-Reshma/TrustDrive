import { Body, Controller, Delete, Get, Headers, HttpCode, Put, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { auctionCommandBody, auctionDecisionBody, completeAuctionBody, createAuctionBody, placeBidBody, setProxyBody } from '@trust-drive/contracts';
import { z } from 'zod';
import { AcquisitionModule } from '../acquisition/acquisition.module';
import { CurrentActor, Meta, RequirePermission, type RequestMeta } from '../common/request-context';
import { zp } from '../common/zod.pipe';
import type { Actor } from '../identity/actor';
import { VehicleModule } from '../vehicle/vehicle.module';
import { AuctionCore } from './auction-core.service';
import { BiddingService } from './bidding.service';
import { AuctionsService } from './auctions.service';
import { DealerAuctionsService } from './dealer-auctions.service';
import { SellerAuctionsService } from './seller-auctions.service';

@Controller('ops/auctions')
export class OpsAuctionsController {
  constructor(private readonly auctions: AuctionsService) {}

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

/** Dealer portal. Responses never contain another dealer's identity or bid amount. */
@Controller('dealer/auctions')
export class DealerAuctionsController {
  constructor(private readonly auctions: DealerAuctionsService) {}

  @Get()
  async list(@CurrentActor() a: Actor) {
    return { data: await this.auctions.dealerList(a) };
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
  controllers: [OpsAuctionsController, DealerAuctionsController, SellerAuctionsController],
  providers: [AuctionCore, BiddingService, AuctionsService, DealerAuctionsService, SellerAuctionsService],
  exports: [AuctionsService],
})
export class AuctionModule {}
