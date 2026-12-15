import { Controller, Get, Inject, MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { sql } from 'kysely';
import { AcquisitionModule } from './acquisition/acquisition.module';
import { CatalogModule } from './catalog/catalog.module';
import { AuctionModule } from './auction/auction.module';
import { CommerceModule } from './commerce/commerce.module';
import { DealerModule } from './dealer/dealer.module';
import { AllExceptionsFilter } from './common/http-exception.filter';
import { Public, RequestIdMiddleware } from './common/request-context';
import { DB, type Db } from './db/database';
import { AuthGuard } from './identity/auth.guard';
import { FinanceModule } from './finance/finance.module';
import { IdentityModule } from './identity/identity.module';
import { InventoryModule } from './inventory/inventory.module';
import { InspectionModule } from './inspection/inspection.module';
import { ListingModule } from './listing/listing.module';
import { MarketplaceModule } from './marketplace/marketplace.module';
import { ReportsModule } from './reports/reports.module';
import { SystemModule } from './platform/system.module';
import { MediaModule } from './media/media.module';
import { PlateMaskModule } from './plate-masking/plate-mask.module';
import { NotifyModule } from './notify/notify.module';
import { IntakeModule } from './intake/intake.module';
import { NotificationCenterModule } from './notify/center.module';
import { OpsModule } from './ops/ops.module';
import { IdempotencyInterceptor } from './platform/idempotency.interceptor';
import { PlatformModule } from './platform/platform.module';
import { VehicleModule } from './vehicle/vehicle.module';
import { VerifiedListingsModule } from './verified/verified.module';

@Controller()
export class HealthController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Public()
  @Get('healthz')
  live() {
    return { status: 'ok' };
  }

  @Public()
  @Get('readyz')
  async ready() {
    await sql`select 1`.execute(this.db);
    return { status: 'ready' };
  }
}

@Module({
  imports: [
    PlatformModule,
    IdentityModule,
    NotifyModule,
    NotificationCenterModule,
    MediaModule,
    PlateMaskModule,
    OpsModule,
    FinanceModule,
    CatalogModule,
    VehicleModule,
    AcquisitionModule,
    InspectionModule,
    InventoryModule,
    IntakeModule,
    ListingModule,
    CommerceModule,
    DealerModule,
    AuctionModule,
    MarketplaceModule,
    ReportsModule,
    SystemModule,
    VerifiedListingsModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useExisting: AuthGuard },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes('*path');
  }
}
