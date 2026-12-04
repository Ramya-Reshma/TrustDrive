import { Controller, Get, Header, Module, Query, Res } from '@nestjs/common';
import { asOfQuery, reportRangeQuery } from '@trust-drive/contracts';
import type { Response } from 'express';
import { z } from 'zod';
import { CurrentActor, RequirePermission } from '../common/request-context';
import { zp } from '../common/zod.pipe';
import type { Actor } from '../identity/actor';
import { ReportsService } from './reports.service';

@Controller('ops/reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @RequirePermission('reports.read')
  @Get('summary')
  async summary(@CurrentActor() a: Actor, @Query(zp(reportRangeQuery)) q: z.infer<typeof reportRangeQuery>) {
    return { data: await this.reports.summary(a, q.from, q.to) };
  }

  @RequirePermission('reports.read')
  @Get('vehicle-margins')
  async margins(@CurrentActor() a: Actor, @Query(zp(reportRangeQuery)) q: z.infer<typeof reportRangeQuery>) {
    return { data: await this.reports.vehicleMargins(a, q.from, q.to) };
  }

  @RequirePermission('reports.read')
  @Get('stock-ageing')
  async ageing(@CurrentActor() a: Actor) {
    return { data: await this.reports.stockAgeing(a) };
  }

  @RequirePermission('reports.read')
  @Get('dealers')
  async dealers(@CurrentActor() a: Actor) {
    return { data: await this.reports.dealerPerformance(a) };
  }
}

/** Exports for the chartered accountant (CSV opens in Excel / imports into Tally). */
@Controller('ops/finance/exports')
export class FinanceExportController {
  constructor(private readonly reports: ReportsService) {}

  @RequirePermission('finance.ledger.read')
  @Get('trial-balance')
  async trialBalance(@CurrentActor() a: Actor, @Query(zp(asOfQuery)) q: z.infer<typeof asOfQuery>) {
    return { data: await this.reports.trialBalance(a, q.as_of) };
  }

  @RequirePermission('finance.ledger.read')
  @Get('trial-balance.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async trialBalanceCsv(@CurrentActor() a: Actor, @Query(zp(asOfQuery)) q: z.infer<typeof asOfQuery>, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Content-Disposition', `attachment; filename="trust-drive-trial-balance-${q.as_of}.csv"`);
    return this.reports.trialBalanceCsv(a, q.as_of);
  }

  @RequirePermission('finance.ledger.read')
  @Get('journal.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async journalCsv(@CurrentActor() a: Actor, @Query(zp(reportRangeQuery)) q: z.infer<typeof reportRangeQuery>, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Content-Disposition', `attachment; filename="trust-drive-journal-${q.from}-to-${q.to}.csv"`);
    return this.reports.journalCsv(a, q.from, q.to);
  }
}

@Module({ controllers: [ReportsController, FinanceExportController], providers: [ReportsService] })
export class ReportsModule {}
