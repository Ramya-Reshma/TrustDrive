import { Body, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { addDealerMemberBody, confirmTopUpBody, DEALER_VERIFIABLE_DOC_TYPES, dealerApplicationBody, dealerDecisionBody, dealerReceiptBody, decideRefundBody, refundRequestBody, topUpBody, verifyDealerDocBody } from '@trust-drive/contracts';
import { z } from 'zod';
import { Errors } from '../common/errors';
import { CurrentActor, Meta, RequirePermission, type RequestMeta, RequireStepUp } from '../common/request-context';
import { zp } from '../common/zod.pipe';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { CommerceModule } from '../commerce/commerce.module';
import { Idempotent } from '../platform/idempotency.interceptor';
import { APP_CONFIG, type AppConfig } from '../config/env';
import { DealersService } from './dealers.service';
import { DealerOnboardingController } from './onboarding/onboarding.controller';
import { DealerOnboardingService } from './onboarding/onboarding.service';
import { createEsignProvider, ESIGN_PROVIDER } from './onboarding/esign';
import { WalletService } from './wallet.service';

const EVENTS = ['activate', 'reject', 'suspend', 'reinstate'] as const;

/** Self-service for dealer applicants and members. */
@Controller()
export class DealerSelfController {
  constructor(private readonly dealers: DealersService) {}

  @Post('dealers/applications')
  async apply(@CurrentActor() a: Actor, @Body(zp(dealerApplicationBody)) b: z.infer<typeof dealerApplicationBody>, @Meta() m: RequestMeta) {
    return { data: await this.dealers.apply(a, b, m) };
  }

  @Get('me/dealer')
  async mine(@CurrentActor() a: Actor) {
    return { data: await this.dealers.mine(a) };
  }

  @Post('me/dealer/members')
  async addMember(@CurrentActor() a: Actor, @Body(zp(addDealerMemberBody)) b: z.infer<typeof addDealerMemberBody>, @Meta() m: RequestMeta) {
    const mine = await this.dealers.mine(a);
    if (!mine) throw Errors.notFound('Dealer');
    return { data: await this.dealers.addMember(a, mine.organisation_id, b, m) };
  }
}

@Controller('ops/dealers')
export class OpsDealersController {
  constructor(
    private readonly dealers: DealersService,
    private readonly authz: AuthzService,
  ) {}

  @Get()
  async list(@CurrentActor() a: Actor, @Query('status') status?: string) {
    return { data: await this.dealers.list(a, status) };
  }

  @Get(':id')
  async get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    // Ops manage dealers; finance looks them up to record deposits and commission.
    if (!this.authz.hasAnywhere(a, 'dealer.manage') && !this.authz.hasAnywhere(a, 'commerce.payment.record')) throw Errors.forbidden();
    return { data: await this.dealers.view(id) };
  }

  @RequirePermission('dealer.manage')
  @Post(':id/documents/:docType/verify')
  @HttpCode(200)
  async verify(
    @CurrentActor() a: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('docType') docType: string,
    @Body(zp(verifyDealerDocBody)) b: z.infer<typeof verifyDealerDocBody>,
    @Meta() m: RequestMeta,
  ) {
    if (!(DEALER_VERIFIABLE_DOC_TYPES as readonly string[]).includes(docType)) throw Errors.notFound('Document');
    return { data: await this.dealers.verifyDocument(a, id, docType, b, m) };
  }

  @RequirePermission('dealer.manage')
  @Post(':id/members')
  async addMember(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(addDealerMemberBody)) b: z.infer<typeof addDealerMemberBody>, @Meta() m: RequestMeta) {
    return { data: await this.dealers.addMember(a, id, b, m) };
  }

  @RequirePermission('dealer.manage')
  @Post(':id/members/:userId/phone')
  @HttpCode(200)
  async revealPhone(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Param('userId', ParseUUIDPipe) userId: string, @Meta() m: RequestMeta) {
    return { data: await this.dealers.revealMemberPhone(a, id, userId, m) };
  }

  @RequirePermission('commerce.payment.record')
  @Post(':id/receipts')
  async receipt(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(dealerReceiptBody)) b: z.infer<typeof dealerReceiptBody>, @Meta() m: RequestMeta) {
    return { data: await this.dealers.recordReceipt(a, id, b, m) };
  }

  @RequirePermission('dealer.manage')
  @Post(':id/:event')
  @HttpCode(200)
  async decide(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Param('event') event: string, @Body(zp(dealerDecisionBody)) b: z.infer<typeof dealerDecisionBody>, @Meta() m: RequestMeta) {
    if (!(EVENTS as readonly string[]).includes(event)) throw Errors.notFound('Action');
    return { data: await this.dealers.decide(a, id, event as (typeof EVENTS)[number], b, m) };
  }
}

/** The dealer's wallet: deposit, buying limit, top-up and refund requests. */
@Controller('dealer/wallet')
export class DealerWalletController {
  constructor(private readonly wallet: WalletService) {}

  @Get()
  async view(@CurrentActor() a: Actor) {
    return { data: await this.wallet.view(a) };
  }

  @Get('statement')
  async statement(@CurrentActor() a: Actor) {
    return { data: await this.wallet.statement(a) };
  }

  @Post('top-up')
  @Idempotent()
  async topUp(@CurrentActor() a: Actor, @Body(zp(topUpBody)) b: z.infer<typeof topUpBody>, @Meta() m: RequestMeta) {
    return { data: await this.wallet.createTopUp(a, b.amount_paise, m) };
  }

  @Post('top-up/:id/confirm')
  @HttpCode(200)
  async confirm(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(confirmTopUpBody)) b: z.infer<typeof confirmTopUpBody>) {
    return { data: await this.wallet.confirmTopUp(a, id, b) };
  }

  /** Development only (simulated gateway). */
  @Post('top-up/:id/simulate')
  @HttpCode(200)
  async simulate(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.wallet.simulateTopUp(a, id) };
  }

  @Post('refund-request')
  @Idempotent()
  @HttpCode(200)
  async refund(@CurrentActor() a: Actor, @Body(zp(refundRequestBody)) b: z.infer<typeof refundRequestBody>, @Meta() m: RequestMeta) {
    return { data: await this.wallet.requestRefund(a, b.note, m) };
  }
}

/** Finance: deposit refund requests. Approval creates a payout that a second person approves and sends. */
@Controller('ops/deposit-refunds')
export class OpsDepositRefundsController {
  constructor(private readonly wallet: WalletService) {}

  @RequirePermission('finance.payout.manage')
  @Get()
  async list(@CurrentActor() a: Actor) {
    return { data: await this.wallet.listRefunds(a) };
  }

  @RequirePermission('finance.payout.manage')
  @RequireStepUp()
  @Post(':id/decide')
  @HttpCode(200)
  async decide(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(decideRefundBody)) b: z.infer<typeof decideRefundBody>, @Meta() m: RequestMeta) {
    return { data: await this.wallet.decideRefund(a, id, b, m) };
  }
}

@Module({
  imports: [CommerceModule],
  controllers: [DealerSelfController, OpsDealersController, DealerWalletController, OpsDepositRefundsController, DealerOnboardingController],
  providers: [
    DealersService,
    WalletService,
    DealerOnboardingService,
    { provide: ESIGN_PROVIDER, inject: [APP_CONFIG], useFactory: (cfg: AppConfig) => createEsignProvider(cfg.ESIGN_PROVIDER) },
  ],
  exports: [DealersService, WalletService, DealerOnboardingService],
})
export class DealerModule {}
