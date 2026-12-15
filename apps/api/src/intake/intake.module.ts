import { Body, Controller, Get, Headers, HttpCode, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { intakeApproveBody, intakeCarBody, intakeListQuery, intakeNoteBody, type IntakeCarBody } from '@trust-drive/contracts';
import type { z } from 'zod';
import { CurrentActor, Meta, RequirePermission, type RequestMeta } from '../common/request-context';
import { zp } from '../common/zod.pipe';
import { FinanceModule } from '../finance/finance.module';
import type { Actor } from '../identity/actor';
import { InspectionModule } from '../inspection/inspection.module';
import { VehicleModule } from '../vehicle/vehicle.module';
import { IntakeReportService } from './intake-report.service';
import { IntakeService } from './intake.service';

/** Inspector app: add a car and follow it. Every call needs an approved phone (X-Device-Id). */
@Controller('inspector/cars')
export class InspectorCarsController {
  constructor(private readonly intake: IntakeService) {}

  @RequirePermission('inspection.perform')
  @Get('form')
  async form(@CurrentActor() a: Actor, @Headers('x-device-id') deviceId?: string) {
    return { data: await this.intake.form(a, deviceId) };
  }

  @RequirePermission('inspection.perform')
  @Get()
  async mine(@CurrentActor() a: Actor, @Headers('x-device-id') deviceId?: string) {
    return { data: await this.intake.mine(a, deviceId) };
  }

  @RequirePermission('inspection.perform')
  @Post()
  @HttpCode(200)
  async submit(@CurrentActor() a: Actor, @Body(zp(intakeCarBody)) b: IntakeCarBody, @Meta() m: RequestMeta, @Headers('x-device-id') deviceId?: string) {
    return { data: await this.intake.submit(a, deviceId, b, m) };
  }
}

@Controller('ops/intake-cars')
export class OpsIntakeCarsController {
  constructor(private readonly intake: IntakeService) {}

  @RequirePermission('inventory.manage')
  @Get()
  async list(@CurrentActor() a: Actor, @Query(zp(intakeListQuery)) q: z.infer<typeof intakeListQuery>) {
    return { data: await this.intake.list(a, q.status) };
  }

  @RequirePermission('inventory.manage')
  @Get(':id')
  async get(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.intake.get(a, id) };
  }

  @RequirePermission('inventory.manage')
  @Post(':id/approve')
  @HttpCode(200)
  async approve(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(intakeApproveBody)) b: z.infer<typeof intakeApproveBody>, @Meta() m: RequestMeta) {
    return { data: await this.intake.approve(a, id, b, m) };
  }

  @RequirePermission('inventory.manage')
  @Post(':id/send-back')
  @HttpCode(200)
  async sendBack(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(intakeNoteBody)) b: z.infer<typeof intakeNoteBody>, @Meta() m: RequestMeta) {
    return { data: await this.intake.answer(a, id, 'send_back', b, m) };
  }

  @RequirePermission('inventory.manage')
  @Post(':id/reject')
  @HttpCode(200)
  async reject(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(intakeNoteBody)) b: z.infer<typeof intakeNoteBody>, @Meta() m: RequestMeta) {
    return { data: await this.intake.answer(a, id, 'reject', b, m) };
  }
}

@Module({
  imports: [InspectionModule, VehicleModule, FinanceModule],
  controllers: [InspectorCarsController, OpsIntakeCarsController],
  providers: [IntakeService, IntakeReportService],
})
export class IntakeModule {}
