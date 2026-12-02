import { Body, Controller, Delete, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { VehicleModule } from '../vehicle/vehicle.module';
import { changePriceBody, createListingBody, enquiryBody, listingSearchQuery, publishListingBody, withdrawListingBody } from '@trust-drive/contracts';
import { z } from 'zod';
import { CurrentActor, Meta, Public, RequirePermission, type RequestMeta } from '../common/request-context';
import { zp } from '../common/zod.pipe';
import type { Actor } from '../identity/actor';
import { ListingsService } from './listings.service';

@Controller('ops/listings')
export class OpsListingsController {
  constructor(private readonly listings: ListingsService) {}

  @RequirePermission('listing.manage')
  @Get()
  async list(@CurrentActor() a: Actor, @Query('status') status?: string) {
    return { data: await this.listings.adminList(a, status) };
  }

  @RequirePermission('listing.manage')
  @Post()
  async create(@CurrentActor() a: Actor, @Body(zp(createListingBody)) b: z.infer<typeof createListingBody>, @Meta() m: RequestMeta) {
    return { data: await this.listings.create(a, b, m) };
  }

  @RequirePermission('listing.manage')
  @Get(':id')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.listings.adminView(id) };
  }

  @RequirePermission('listing.manage')
  @Post(':id/publish')
  @HttpCode(200)
  async publish(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(publishListingBody)) b: z.infer<typeof publishListingBody>, @Meta() m: RequestMeta) {
    return { data: await this.listings.publish(a, id, b, m) };
  }

  @RequirePermission('listing.price.manage')
  @Post(':id/price')
  @HttpCode(200)
  async price(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(changePriceBody)) b: z.infer<typeof changePriceBody>, @Meta() m: RequestMeta) {
    return { data: await this.listings.changePrice(a, id, b, m) };
  }

  @RequirePermission('listing.manage')
  @Post(':id/withdraw')
  @HttpCode(200)
  async withdraw(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(withdrawListingBody)) b: z.infer<typeof withdrawListingBody>, @Meta() m: RequestMeta) {
    return { data: await this.listings.withdraw(a, id, b, m) };
  }
}

/** Public catalogue. Signed-in customers additionally see their wishlist state. */
@Controller('cars')
export class CarsController {
  constructor(private readonly listings: ListingsService) {}

  @Public()
  @Get()
  async search(@Query(zp(listingSearchQuery)) q: z.infer<typeof listingSearchQuery>) {
    const r = await this.listings.search(q);
    return { data: r.data, total: r.total };
  }

  @Public()
  @Get(':slug')
  async detail(@CurrentActor() a: Actor | undefined, @Param('slug') slug: string) {
    if (!/^[a-z0-9-]{3,120}$/.test(slug)) return { data: null };
    return { data: await this.listings.detail(slug, a) };
  }
}

@Controller()
export class WishlistController {
  constructor(private readonly listings: ListingsService) {}

  @Get('me/wishlist')
  async mine(@CurrentActor() a: Actor) {
    return { data: await this.listings.wishlist(a) };
  }

  @Put('listings/:id/wishlist')
  async add(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.listings.setWishlist(a, id, true) };
  }

  @Delete('listings/:id/wishlist')
  async remove(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.listings.setWishlist(a, id, false) };
  }

  @Post('listings/:id/enquiries')
  async enquire(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(enquiryBody)) b: z.infer<typeof enquiryBody>, @Meta() m: RequestMeta) {
    return { data: await this.listings.enquire(a, id, b.message, m) };
  }
}

@Module({ imports: [VehicleModule], controllers: [OpsListingsController, CarsController, WishlistController], providers: [ListingsService], exports: [ListingsService] })
export class ListingModule {}
