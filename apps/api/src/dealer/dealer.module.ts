import { Body, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { addDealerMemberBody, DEALER_DOC_TYPES, dealerApplicationBody, dealerDecisionBody, dealerReceiptBody, verifyDealerDocBody } from '@trust-drive/contracts';
import { z } from 'zod';
import { Errors } from '../common/errors';
import { CurrentActor, Meta, RequirePermission, type RequestMeta } from '../common/request-context';
import { zp } from '../common/zod.pipe';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { DealersService } from './dealers.service';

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
    if (!(DEALER_DOC_TYPES as readonly string[]).includes(docType)) throw Errors.notFound('Document');
    return { data: await this.dealers.verifyDocument(a, id, docType, b, m) };
  }

  @RequirePermission('dealer.manage')
  @Post(':id/members')
  async addMember(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(addDealerMemberBody)) b: z.infer<typeof addDealerMemberBody>, @Meta() m: RequestMeta) {
    return { data: await this.dealers.addMember(a, id, b, m) };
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

@Module({ controllers: [DealerSelfController, OpsDealersController], providers: [DealersService], exports: [DealersService] })
export class DealerModule {}
