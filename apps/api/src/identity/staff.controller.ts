import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { assignRoleBody, createStaffBody, registerDeviceBody } from '@trust-drive/contracts';
import { z } from 'zod';
import { CurrentActor, Meta, RequirePermission, type RequestMeta, RequireStepUp } from '../common/request-context';
import { zp } from '../common/zod.pipe';
import type { Actor } from './actor';
import { StaffService } from './staff.service';

const versionBody = z.object({ version: z.number().int().min(1) }).strict();

@Controller()
export class StaffController {
  constructor(private readonly staff: StaffService) {}

  @RequirePermission('identity.staff.manage')
  @Get('ops/staff')
  async list(@CurrentActor() actor: Actor) {
    return { data: await this.staff.listStaff(actor) };
  }

  @RequirePermission('identity.staff.manage')
  @Post('ops/staff')
  async create(@CurrentActor() actor: Actor, @Body(zp(createStaffBody)) body: z.infer<typeof createStaffBody>, @Meta() meta: RequestMeta) {
    return { data: await this.staff.createStaff(actor, body, meta) };
  }

  @RequirePermission('identity.role.assign')
  @RequireStepUp()
  @Post('ops/staff/:userId/roles')
  async assignRole(
    @CurrentActor() actor: Actor,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body(zp(assignRoleBody)) body: z.infer<typeof assignRoleBody>,
    @Meta() meta: RequestMeta,
  ) {
    return { data: await this.staff.assignRole(actor, userId, body, meta) };
  }

  @RequirePermission('identity.role.assign')
  @Delete('ops/staff/:userId/roles/:assignmentId')
  async revokeRole(
    @CurrentActor() actor: Actor,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
    @Meta() meta: RequestMeta,
  ) {
    return { data: await this.staff.revokeRole(actor, userId, assignmentId, meta) };
  }

  @RequirePermission('identity.staff.manage')
  @Post('ops/staff/:userId/deactivate')
  @HttpCode(200)
  async deactivate(@CurrentActor() actor: Actor, @Param('userId', ParseUUIDPipe) userId: string, @Meta() meta: RequestMeta) {
    return { data: await this.staff.deactivate(actor, userId, meta) };
  }

  // Inspector app registers its device after login; a supervisor approves it.
  @Post('inspector/devices')
  async registerDevice(@CurrentActor() actor: Actor, @Body(zp(registerDeviceBody)) body: z.infer<typeof registerDeviceBody>) {
    return { data: await this.staff.registerDevice(actor, body) };
  }

  @Post('ops/customers/:id/phone')
  @HttpCode(200)
  async customerPhone(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    return { data: await this.staff.revealCustomerPhone(actor, id, meta) };
  }

  @RequirePermission('identity.device.manage')
  @Get('ops/staff-devices')
  async listDevices(@CurrentActor() actor: Actor, @Query('status') status?: string) {
    return { data: await this.staff.listDevices(actor, status) };
  }

  @RequirePermission('identity.device.manage')
  @RequireStepUp()
  @Post('ops/staff-devices/:id/approve')
  @HttpCode(200)
  async approve(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(versionBody)) b: { version: number }, @Meta() meta: RequestMeta) {
    return { data: await this.staff.decideDevice(actor, id, 'approve', b.version, meta) };
  }

  @RequirePermission('identity.device.manage')
  @Post('ops/staff-devices/:id/revoke')
  @HttpCode(200)
  async revoke(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Body(zp(versionBody)) b: { version: number }, @Meta() meta: RequestMeta) {
    return { data: await this.staff.decideDevice(actor, id, 'revoke', b.version, meta) };
  }
}
