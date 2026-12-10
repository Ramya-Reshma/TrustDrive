import { Body, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { TradeMarketplaceGuard } from '../common/trade-marketplace.guard';
import { acceptAgreementBody, cancelTradeBody, completeTradeBody, createOwnerListingBody, createTradeListingBody, ownerSaleBody, renewListingBody, tradeBuyBody } from '@trust-drive/contracts';
import { z } from 'zod';
import { CurrentActor, Meta, RequirePermission, type RequestMeta } from '../common/request-context';
import { zp } from '../common/zod.pipe';
import type { Actor } from '../identity/actor';
import { ListingModule } from '../listing/listing.module';
import { ListingsService } from '../listing/listings.service';
import { VehicleModule } from '../vehicle/vehicle.module';
import { MarketplaceService } from './marketplace.service';

@Controller('ops')
export class OpsMarketplaceController {
  constructor(
    private readonly market: MarketplaceService,
    private readonly listings: ListingsService,
  ) {}

  @RequirePermission('listing.manage')
  @Post('owner-listings')
  async createOwner(@CurrentActor() a: Actor, @Body(zp(createOwnerListingBody)) b: z.infer<typeof createOwnerListingBody>, @Meta() m: RequestMeta) {
    return { data: await this.market.createOwnerListing(a, b, m) };
  }

  @RequirePermission('listing.manage')
  @UseGuards(TradeMarketplaceGuard)
  @Post('trade-listings')
  async createTrade(@CurrentActor() a: Actor, @Body(zp(createTradeListingBody)) b: z.infer<typeof createTradeListingBody>, @Meta() m: RequestMeta) {
    return { data: await this.market.createTradeListing(a, b, m) };
  }

  @RequirePermission('listing.manage')
  @Post('listings/:id/renew')
  @HttpCode(200)
  async renew(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(renewListingBody)) b: z.infer<typeof renewListingBody>, @Meta() m: RequestMeta) {
    return { data: await this.listings.renew(a, id, b.version, m) };
  }

  @RequirePermission('listing.manage')
  @Post('listings/:id/owner-sale')
  @HttpCode(200)
  async ownerSale(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(ownerSaleBody)) b: z.infer<typeof ownerSaleBody>, @Meta() m: RequestMeta) {
    return { data: await this.market.recordOwnerSale(a, id, b, m) };
  }

  @RequirePermission('listing.manage')
  @UseGuards(TradeMarketplaceGuard)
  @Post('trade-purchases/:id/complete')
  @HttpCode(200)
  async complete(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(completeTradeBody)) b: z.infer<typeof completeTradeBody>, @Meta() m: RequestMeta) {
    return { data: await this.market.completeTrade(a, id, b, m) };
  }

  @RequirePermission('listing.manage')
  @UseGuards(TradeMarketplaceGuard)
  @Post('trade-purchases/:id/cancel')
  @HttpCode(200)
  async cancel(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(cancelTradeBody)) b: z.infer<typeof cancelTradeBody>, @Meta() m: RequestMeta) {
    return { data: await this.market.cancelTrade(a, id, b, m) };
  }

  @Get('vehicles/:id/history')
  async history(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.market.vehicleHistory(a, id) };
  }
}

/** The owner's side of an owner listing: review the terms and accept with a one-time code. */
@Controller('me/listings')
export class SellerListingsController {
  constructor(private readonly market: MarketplaceService) {}

  @Get()
  async list(@CurrentActor() a: Actor) {
    return { data: await this.market.sellerListings(a) };
  }

  @Get(':id')
  async get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.market.sellerView(a, id) };
  }

  @Post(':id/agreement-code')
  @HttpCode(200)
  async code(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Meta() m: RequestMeta) {
    return { data: await this.market.requestAgreementCode(a, id, m) };
  }

  @Post(':id/agreement')
  @HttpCode(200)
  async accept(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(acceptAgreementBody)) b: z.infer<typeof acceptAgreementBody>, @Meta() m: RequestMeta) {
    return { data: await this.market.acceptAgreement(a, id, b, m) };
  }
}

/** Verified dealers only: fixed-price trade catalogue with "buy now" confirmed by a one-time code. */
@Controller('dealer/trade')
@UseGuards(TradeMarketplaceGuard)
export class DealerTradeController {
  constructor(private readonly market: MarketplaceService) {}

  @Get()
  async list(@CurrentActor() a: Actor) {
    return { data: await this.market.tradeCatalog(a) };
  }

  @Get(':id')
  async get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.market.tradeView(a, id) };
  }

  @Post(':id/buy-code')
  @HttpCode(200)
  async code(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Meta() m: RequestMeta) {
    return { data: await this.market.requestBuyCode(a, id, m) };
  }

  @Post(':id/buy')
  @HttpCode(200)
  async buy(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(tradeBuyBody)) b: z.infer<typeof tradeBuyBody>, @Meta() m: RequestMeta) {
    return { data: await this.market.buy(a, id, b, m) };
  }
}

@Module({
  imports: [ListingModule, VehicleModule],
  controllers: [OpsMarketplaceController, SellerListingsController, DealerTradeController],
  providers: [MarketplaceService],
  exports: [MarketplaceService],
})
export class MarketplaceModule {}
