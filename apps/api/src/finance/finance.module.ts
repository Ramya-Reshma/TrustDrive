import { Body, Controller, Get, Global, Headers, HttpCode, Inject, Module, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import {
  addBankAccountBody,
  createExpenseBody,
  decideExpenseBody,
  invoicePaymentBody,
  markPaidBody,
  myBankAccountBody,
  offerCommandBody,
  overrideBankAccountBody,
  reverseEntryBody,
  sendPayoutBody,
} from '@trust-drive/contracts';
import { z } from 'zod';
import { DB, type Db } from '../db/database';
import { Errors } from '../common/errors';
import { CurrentActor, Meta, Public, RequirePermission, type RequestMeta, RequireStepUp } from '../common/request-context';
import { APP_CONFIG, type AppConfig } from '../config/env';
import { OtpService } from '../identity/otp.service';
import { zp } from '../common/zod.pipe';
import type { Actor } from '../identity/actor';
import { AuditService } from '../platform/audit.service';
import { BankAccountsService } from './bank-accounts.service';
import { FinanceService } from './finance.service';
import { PAYOUT_PROVIDER, createPayoutProvider } from './payout-provider';
import { PayoutsService } from './payouts.service';
import { InvoicesService } from './invoices.service';
import { LedgerService } from './ledger.service';

@Controller('ops/finance')
export class FinanceController {
  constructor(
    private readonly finance: FinanceService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly payoutSender: PayoutsService,
    private readonly accounts: BankAccountsService,
    @Inject(DB) private readonly db: Db,
  ) {}

  // ---------------------------------------------------------------- expenses
  @RequirePermission('finance.expense.create')
  @Get('expenses')
  async expenses(@CurrentActor() a: Actor, @Query('status') status?: string, @Query('vehicle_id') vehicleId?: string) {
    return { data: await this.finance.listExpenses(a, { status, vehicleId }) };
  }

  @RequirePermission('finance.expense.create')
  @Post('expenses')
  async createExpense(@CurrentActor() a: Actor, @Body(zp(createExpenseBody)) b: z.infer<typeof createExpenseBody>, @Meta() m: RequestMeta) {
    return { data: await this.finance.createExpense(a, b, m) };
  }

  @RequirePermission('finance.expense.approve')
  @Post('expenses/:id/approve')
  @HttpCode(200)
  async approveExpense(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(decideExpenseBody)) b: z.infer<typeof decideExpenseBody>, @Meta() m: RequestMeta) {
    return { data: await this.finance.decideExpense(a, id, 'approve', b, m) };
  }

  @RequirePermission('finance.expense.approve')
  @Post('expenses/:id/reject')
  @HttpCode(200)
  async rejectExpense(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(decideExpenseBody)) b: z.infer<typeof decideExpenseBody>, @Meta() m: RequestMeta) {
    return { data: await this.finance.decideExpense(a, id, 'reject', b, m) };
  }

  @RequirePermission('finance.payout.manage')
  @Post('expenses/:id/payout')
  async vendorPayout(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Meta() m: RequestMeta) {
    return { data: await this.finance.createVendorPayout(a, id, m) };
  }

  // ---------------------------------------------------------------- payouts
  @RequirePermission('finance.ledger.read')
  @Get('payouts')
  async payouts(@CurrentActor() a: Actor, @Query('status') status?: string) {
    return { data: await this.finance.listPayouts(a, { status }) };
  }

  @RequirePermission('finance.payout.manage')
  @RequireStepUp()
  @Post('payouts/:id/approve')
  @HttpCode(200)
  async approvePayout(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(offerCommandBody)) b: { version: number }, @Meta() m: RequestMeta) {
    return { data: await this.finance.approvePayout(a, id, b.version, m) };
  }

  @RequirePermission('finance.payout.manage')
  @RequireStepUp()
  @Post('payouts/:id/send')
  @HttpCode(200)
  async sendPayout(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(sendPayoutBody)) b: z.infer<typeof sendPayoutBody>, @Meta() m: RequestMeta) {
    return { data: await this.payoutSender.send(a, id, b.version, m) };
  }

  /** Staff enter the payee's bank details for a payout (vendors, lenders, or a seller who gave them in person). */
  @RequirePermission('finance.payout.manage')
  @RequireStepUp()
  @Post('payouts/:id/bank-account')
  async payoutBankAccount(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(addBankAccountBody)) b: z.infer<typeof addBankAccountBody>, @Meta() m: RequestMeta) {
    const p = await this.db.selectFrom('finance.payouts').select(['id', 'status', 'payee_party_id', 'payee_name']).where('id', '=', id).executeTakeFirst();
    if (!p) throw Errors.notFound('Payout');
    if (!['pending_approval', 'approved', 'failed'].includes(p.status)) throw Errors.invalidTransition(p.status, 'change bank account');
    await this.accounts.add(a, { partyId: p.payee_party_id, expectedName: p.payee_name, holderName: b.holder_name, ifsc: b.ifsc, accountNumber: b.account_number, via: 'staff', payoutId: id }, m);
    return { data: (await this.finance.listPayouts(a, { id }))[0] };
  }

  @RequirePermission('finance.payout.manage')
  @RequireStepUp()
  @Post('bank-accounts/:id/accept-name')
  @HttpCode(200)
  async acceptName(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(overrideBankAccountBody)) b: z.infer<typeof overrideBankAccountBody>, @Meta() m: RequestMeta) {
    return { data: await this.accounts.override(a, id, b.reason, m) };
  }

  @RequirePermission('finance.payout.manage')
  @RequireStepUp()
  @Post('payouts/:id/mark-paid')
  @HttpCode(200)
  async markPaid(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(markPaidBody)) b: z.infer<typeof markPaidBody>, @Meta() m: RequestMeta) {
    return { data: await this.finance.markPaid(a, id, b, m) };
  }

  // ---------------------------------------------------------------- ledger
  @RequirePermission('finance.ledger.read')
  @Get('journal')
  async journal(@Query('source_id') sourceId?: string, @Query('vehicle_id') vehicleId?: string) {
    if (sourceId && !/^[0-9a-f-]{36}$/i.test(sourceId)) throw Errors.validation('Invalid source_id');
    if (vehicleId && !/^[0-9a-f-]{36}$/i.test(vehicleId)) throw Errors.validation('Invalid vehicle_id');
    return { data: await this.ledger.entries(this.db, { sourceId, vehicleId, limit: 100 }) };
  }

  @RequirePermission('finance.journal.adjust')
  @RequireStepUp()
  @Post('journal-entries/:id/reverse')
  @HttpCode(200)
  async reverse(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(reverseEntryBody)) b: z.infer<typeof reverseEntryBody>, @Meta() m: RequestMeta) {
    const entryId = await this.db.transaction().execute(async (trx) => {
      const rid = await this.ledger.reverse(trx, id, a.userId, b.reason);
      await this.audit.record(trx, { actorUserId: a.userId, action: 'journal.reversed', entityType: 'journal_entry', entityId: id, after: { reversal_id: rid, reason: b.reason }, meta: m });
      return rid;
    });
    return { data: { reversal_entry_id: entryId } };
  }

  @RequirePermission('finance.ledger.read')
  @Get('vehicles/:id/pnl')
  async pnl(@Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.ledger.vehiclePnl(id) };
  }
}

@Controller('ops/invoices')
export class OpsInvoicesController {
  constructor(private readonly invoices: InvoicesService) {}

  @Get()
  async list(@CurrentActor() a: Actor, @Query('status') status?: string, @Query('overdue') overdue?: string) {
    return { data: await this.invoices.list(a, { status, overdue: overdue === 'true' }) };
  }

  @Get(':id')
  async get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.invoices.viewForActor(a, id) };
  }

  @RequirePermission('commerce.payment.record')
  @Post(':id/payments')
  @HttpCode(200)
  async pay(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(invoicePaymentBody)) b: z.infer<typeof invoicePaymentBody>, @Meta() m: RequestMeta) {
    return { data: await this.invoices.recordPayment(a, id, b, m) };
  }
}

@Controller('me/invoices')
export class MyInvoicesController {
  constructor(private readonly invoices: InvoicesService) {}

  @Get()
  async list(@CurrentActor() a: Actor) {
    return { data: await this.invoices.mine(a) };
  }

  @Get(':id')
  async get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.invoices.viewForActor(a, id) };
  }
}

/** The payee's own bank account for payouts. Changing it needs a fresh OTP; money waits 24 h after a change. */
@Controller('me/bank-account')
export class MyBankAccountController {
  constructor(
    private readonly accounts: BankAccountsService,
    private readonly otp: OtpService,
  ) {}

  @Get()
  async get(@CurrentActor() a: Actor) {
    return { data: await this.accounts.mine(a) };
  }

  @Post('otp')
  @HttpCode(200)
  async requestCode(@CurrentActor() a: Actor, @Meta() m: RequestMeta) {
    return { data: await this.otp.requestAction(a.userId, 'bank_account:set', m) };
  }

  @Put()
  async set(@CurrentActor() a: Actor, @Body(zp(myBankAccountBody)) b: z.infer<typeof myBankAccountBody>, @Meta() m: RequestMeta) {
    await this.otp.verifyAction(a.userId, 'bank_account:set', b.challenge_id, b.code);
    return { data: await this.accounts.setMine(a, b, m) };
  }
}

/** RazorpayX payout webhooks (raw body kept for the signature, see app.factory.ts). */
@Controller('webhooks')
export class PayoutWebhooksController {
  constructor(private readonly payouts: PayoutsService) {}

  @Public()
  @Post('razorpayx')
  @HttpCode(200)
  async razorpayx(@Req() req: Request, @Headers('x-razorpay-signature') signature?: string, @Headers('x-razorpay-event-id') eventId?: string) {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
    return { data: await this.payouts.handleWebhook(raw, signature, eventId) };
  }
}

@Global()
@Module({
  controllers: [FinanceController, OpsInvoicesController, MyInvoicesController, MyBankAccountController, PayoutWebhooksController],
  providers: [
    { provide: PAYOUT_PROVIDER, inject: [APP_CONFIG], useFactory: (cfg: AppConfig) => createPayoutProvider(cfg) },
    LedgerService,
    FinanceService,
    InvoicesService,
    BankAccountsService,
    PayoutsService,
  ],
  exports: [LedgerService, FinanceService, InvoicesService, BankAccountsService, PayoutsService, PAYOUT_PROVIDER],
})
export class FinanceModule {}
