import { Body, Controller, Get, Headers, HttpCode, Module, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import {
  bookTestDriveBody,
  cancelReservationBody,
  createSaleOrderBody,
  deliverBody,
  razorpayCheckoutResultBody,
  recordPaymentBody,
  testDriveCommandBody,
} from '@trust-drive/contracts';
import type { Request } from 'express';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../config/env';
import { Errors } from '../common/errors';
import { CurrentActor, Meta, Public, RequirePermission, type RequestMeta } from '../common/request-context';
import { zp } from '../common/zod.pipe';
import type { Actor } from '../identity/actor';
import { ListingModule } from '../listing/listing.module';
import { VehicleModule } from '../vehicle/vehicle.module';
import { createPaymentProvider, PAYMENT_PROVIDER } from './payment-provider';
import { ReservationsService } from './reservations.service';
import { SalesService } from './sales.service';
import { TestDrivesService } from './test-drives.service';

const TD_EVENTS = { confirm: 'confirm', complete: 'complete', 'no-show': 'no_show', cancel: 'cancel' } as const;

/** Customer-facing commerce endpoints (any signed-in user). */
@Controller()
export class CustomerCommerceController {
  constructor(
    private readonly testDrives: TestDrivesService,
    private readonly reservations: ReservationsService,
    private readonly sales: SalesService,
  ) {}

  @Public()
  @Get('listings/:id/test-drive-slots')
  async slots(@Param('id', ParseUUIDPipe) id: string, @Query('date') date: string) {
    return { data: await this.testDrives.slots(id, String(date ?? '')) };
  }

  @Post('listings/:id/test-drives')
  async book(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(bookTestDriveBody)) b: z.infer<typeof bookTestDriveBody>, @Meta() m: RequestMeta) {
    return { data: await this.testDrives.book(a, id, b.slot_start, m) };
  }

  @Get('me/test-drives')
  async myTestDrives(@CurrentActor() a: Actor) {
    return { data: await this.testDrives.mine(a) };
  }

  @Post('test-drives/:id/cancel')
  @HttpCode(200)
  async cancelTestDrive(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(testDriveCommandBody)) b: z.infer<typeof testDriveCommandBody>, @Meta() m: RequestMeta) {
    return { data: await this.testDrives.command(a, id, 'cancel', b, m) };
  }

  @Post('listings/:id/reservations')
  async reserve(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Meta() m: RequestMeta) {
    return { data: await this.reservations.reserve(a, id, m) };
  }

  @Get('me/reservations')
  async myReservations(@CurrentActor() a: Actor) {
    return { data: await this.reservations.mine(a) };
  }

  @Get('reservations/:id')
  async reservation(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.reservations.view(a, id) };
  }

  @Post('reservations/:id/checkout-result')
  @HttpCode(200)
  async checkoutResult(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(razorpayCheckoutResultBody)) b: z.infer<typeof razorpayCheckoutResultBody>) {
    return { data: await this.reservations.completeCheckout(a, id, b) };
  }

  @Post('reservations/:id/simulate-payment')
  @HttpCode(200)
  async simulate(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.reservations.simulatePayment(a, id) };
  }

  @Post('reservations/:id/cancel')
  @HttpCode(200)
  async cancel(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(cancelReservationBody)) b: z.infer<typeof cancelReservationBody>, @Meta() m: RequestMeta) {
    return { data: await this.reservations.cancel(a, id, b.reason, m) };
  }

  @Get('sale-orders/:id')
  async saleOrder(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.sales.view(a, id) };
  }
}

@Controller('ops')
export class OpsCommerceController {
  constructor(
    private readonly testDrives: TestDrivesService,
    private readonly reservations: ReservationsService,
    private readonly sales: SalesService,
  ) {}

  @RequirePermission('commerce.test_drive.manage')
  @Get('test-drives')
  async testDriveList(@CurrentActor() a: Actor, @Query('status') status?: string) {
    return { data: await this.testDrives.opsList(a, status) };
  }

  @RequirePermission('commerce.test_drive.manage')
  @Post('test-drives/:id/:event')
  @HttpCode(200)
  async testDriveCommand(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('event') event: string,
    @Body(zp(testDriveCommandBody)) b: z.infer<typeof testDriveCommandBody>,
    @Meta() m: RequestMeta,
  ) {
    const e = TD_EVENTS[event as keyof typeof TD_EVENTS];
    if (!e) throw Errors.notFound('Action');
    return { data: await this.testDrives.command(a, id, e, b, m) };
  }

  @RequirePermission('commerce.sale.manage')
  @Get('reservations')
  async reservationList(@CurrentActor() a: Actor, @Query('status') status?: string) {
    return { data: await this.reservations.opsList(a, status) };
  }

  @Get('sale-orders')
  async saleOrders(@CurrentActor() a: Actor, @Query('status') status?: string) {
    return { data: await this.sales.list(a, status) };
  }

  @RequirePermission('commerce.sale.manage')
  @Post('sale-orders')
  async createSaleOrder(@CurrentActor() a: Actor, @Body(zp(createSaleOrderBody)) b: z.infer<typeof createSaleOrderBody>, @Meta() m: RequestMeta) {
    return { data: await this.sales.create(a, b.reservation_id, m) };
  }

  @RequirePermission('commerce.payment.record')
  @Post('sale-orders/:id/payments')
  async recordPayment(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(recordPaymentBody)) b: z.infer<typeof recordPaymentBody>, @Meta() m: RequestMeta) {
    return { data: await this.sales.recordPayment(a, id, b, m) };
  }

  @RequirePermission('commerce.sale.manage')
  @Post('sale-orders/:id/deliver')
  @HttpCode(200)
  async deliver(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(deliverBody)) b: z.infer<typeof deliverBody>, @Meta() m: RequestMeta) {
    return { data: await this.sales.deliver(a, id, b, m) };
  }
}

/** Gateway webhooks. The raw body is kept (app.factory.ts) because the signature covers the exact bytes. */
@Controller('webhooks')
export class WebhooksController {
  constructor(private readonly reservations: ReservationsService) {}

  @Public()
  @Post('razorpay')
  @HttpCode(200)
  async razorpay(@Req() req: Request, @Headers('x-razorpay-signature') signature?: string, @Headers('x-razorpay-event-id') eventId?: string) {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
    return { data: await this.reservations.handleWebhook(raw, signature, eventId) };
  }
}

@Module({
  imports: [ListingModule, VehicleModule],
  controllers: [CustomerCommerceController, OpsCommerceController, WebhooksController],
  providers: [
    { provide: PAYMENT_PROVIDER, inject: [APP_CONFIG], useFactory: (cfg: AppConfig) => createPaymentProvider(cfg) },
    TestDrivesService,
    ReservationsService,
    SalesService,
  ],
  exports: [ReservationsService, PAYMENT_PROVIDER],
})
export class CommerceModule {}
