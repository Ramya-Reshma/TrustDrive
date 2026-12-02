import { Body, Controller, Get, Global, HttpCode, Inject, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { createExpenseBody, decideExpenseBody, invoicePaymentBody, markPaidBody, offerCommandBody, reverseEntryBody } from '@trust-drive/contracts';
import { z } from 'zod';
import { DB, type Db } from '../db/database';
import { Errors } from '../common/errors';
import { CurrentActor, Meta, RequirePermission, type RequestMeta } from '../common/request-context';
import { zp } from '../common/zod.pipe';
import type { Actor } from '../identity/actor';
import { AuditService } from '../platform/audit.service';
import { FinanceService } from './finance.service';
import { InvoicesService } from './invoices.service';
import { LedgerService } from './ledger.service';

@Controller('ops/finance')
export class FinanceController {
  constructor(
    private readonly finance: FinanceService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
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
  @Post('payouts/:id/approve')
  @HttpCode(200)
  async approvePayout(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(offerCommandBody)) b: { version: number }, @Meta() m: RequestMeta) {
    return { data: await this.finance.approvePayout(a, id, b.version, m) };
  }

  @RequirePermission('finance.payout.manage')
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

@Global()
@Module({
  controllers: [FinanceController, OpsInvoicesController, MyInvoicesController],
  providers: [LedgerService, FinanceService, InvoicesService],
  exports: [LedgerService, FinanceService, InvoicesService],
})
export class FinanceModule {}
