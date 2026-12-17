import { Body, Controller, Delete, Get, HttpCode, Module, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Errors } from '../common/errors';
import { NotificationCenterModule } from '../notify/center.module';
import { AlertsService } from './alerts.service';
import { VehicleModule } from '../vehicle/vehicle.module';
import {
  carDetailsBody,
  changePriceBody,
  createListingBody,
  enquiryBody,
  listingSearchQuery,
  publishListingBody,
  saveSearchBody,
  updateSavedSearchBody,
  wishlistAlertBody,
  withdrawListingBody,
} from '@trust-drive/contracts';
import { z } from 'zod';
import { CurrentActor, Meta, Public, RequirePermission, type RequestMeta } from '../common/request-context';
import { zp } from '../common/zod.pipe';
import type { Actor } from '../identity/actor';
import { CarDetailsService } from './car-details.service';
import { ListingsService } from './listings.service';
import { ReportPdfService } from './report-pdf.service';

@Controller('ops/listings')
export class OpsListingsController {
  constructor(
    private readonly listings: ListingsService,
    private readonly carDetails: CarDetailsService,
  ) {}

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

  /** Variant, ownership, insurance, specifications and features shown on the car's public page. */
  @RequirePermission('listing.manage')
  @Get(':id/details')
  async details(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.carDetails.view(a, id) };
  }

  @RequirePermission('listing.manage')
  @Put(':id/details')
  async saveDetails(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(carDetailsBody)) b: z.infer<typeof carDetailsBody>, @Meta() m: RequestMeta) {
    return { data: await this.carDetails.save(a, id, b, m) };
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
  constructor(
    private readonly listings: ListingsService,
    private readonly pdfs: ReportPdfService,
  ) {}

  @Public()
  @Get()
  async search(@Query(zp(listingSearchQuery)) q: z.infer<typeof listingSearchQuery>) {
    const r = await this.listings.search(q);
    return { data: r.data, total: r.total };
  }

  /** The filters the Buy page shows. Registered before `:slug` so "filters" is not taken for a car. */
  @Public()
  @Get('filters')
  async filters() {
    return { data: await this.listings.searchConfig() };
  }

  /** The branded PDF report of a verified listing (no registration, TrustDrive id or seller details in it). */
  @Public()
  @Get(':slug/report.pdf')
  async reportPdf(@Param('slug') slug: string, @Res() res: Response) {
    if (!/^[a-z0-9-]{3,120}$/.test(slug)) throw Errors.notFound('Report');
    const f = await this.pdfs.download(slug);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(f.body);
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

/** A buyer's saved searches (alerts on new matching cars) and price-drop alerts on wishlisted cars. */
@Controller('me')
export class SavedSearchesController {
  constructor(private readonly alerts: AlertsService) {}

  @Get('saved-searches')
  async list(@CurrentActor() a: Actor) {
    return { data: await this.alerts.mine(a) };
  }

  @Post('saved-searches')
  async save(@CurrentActor() a: Actor, @Body(zp(saveSearchBody)) b: z.infer<typeof saveSearchBody>) {
    return { data: await this.alerts.save(a, b) };
  }

  @Patch('saved-searches/:id')
  async update(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(updateSavedSearchBody)) b: z.infer<typeof updateSavedSearchBody>) {
    return { data: await this.alerts.update(a, id, b) };
  }

  @Delete('saved-searches/:id')
  @HttpCode(204)
  async remove(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    await this.alerts.remove(a, id);
  }

  @Patch('wishlist/:listingId')
  @HttpCode(204)
  async wishlistAlert(@CurrentActor() a: Actor, @Param('listingId', ParseUUIDPipe) id: string, @Body(zp(wishlistAlertBody)) b: z.infer<typeof wishlistAlertBody>) {
    await this.alerts.setWishlistAlert(a, id, b.price_alert);
  }
}

@Module({
  imports: [VehicleModule, NotificationCenterModule],
  controllers: [OpsListingsController, CarsController, WishlistController, SavedSearchesController],
  providers: [ListingsService, CarDetailsService, AlertsService, ReportPdfService],
  exports: [ListingsService, ReportPdfService],
})
export class ListingModule {}
