import { Inject, Injectable } from '@nestjs/common';
import type { DeviceView, StaffDeviceView } from '@trust-drive/contracts';
import { maskPhone, normalizeIndianMobile, PRIVILEGED_ROLES, ROLES, STAFF_ROLES, staffDeviceMachine, type Role } from '@trust-drive/domain';
import { sql } from 'kysely';
import { DB, isUniqueViolation, type Db, type Trx } from '../db/database';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { AuditService } from '../platform/audit.service';
import { TransitionService } from '../platform/transition.service';
import type { Actor } from './actor';
import { AuthzService } from './authz.service';
import { SessionService } from './session.service';

@Injectable()
export class StaffService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly sessions: SessionService,
    private readonly transitions: TransitionService,
  ) {}

  async createStaff(actor: Actor, input: { phone: string; name: string; employee_code: string; hub_id?: string }, meta: RequestMeta) {
    this.authz.require(actor, 'identity.staff.manage');
    const phone = normalizeIndianMobile(input.phone);
    if (!phone) throw Errors.validation('Enter a valid Indian mobile number');
    return this.db.transaction().execute(async (trx) => {
      const user = await trx
        .insertInto('identity.users')
        .values({ phone_e164: phone, name: input.name })
        .onConflict((oc) => oc.column('phone_e164').doUpdateSet({ name: sql`coalesce(identity.users.name, excluded.name)` }))
        .returning(['id'])
        .executeTakeFirstOrThrow();
      await this.assertNotDealer(trx, user.id);
      await trx
        .insertInto('identity.parties')
        .values({ type: 'person', user_id: user.id, display_name: input.name })
        .onConflict((oc) => oc.column('user_id').doNothing())
        .execute();
      try {
        await trx
          .insertInto('identity.staff_profiles')
          .values({ user_id: user.id, employee_code: input.employee_code, hub_id: input.hub_id ?? null })
          .execute();
      } catch (err) {
        if (isUniqueViolation(err)) throw new AppError('VALIDATION_FAILED', 409, 'Staff profile or employee code already exists');
        throw err;
      }
      await this.audit.record(trx, {
        actorUserId: actor.userId,
        action: 'staff.created',
        entityType: 'user',
        entityId: user.id,
        after: { employee_code: input.employee_code, hub_id: input.hub_id ?? null },
        meta,
      });
      return { user_id: user.id };
    });
  }

  /** Conflict of interest: someone who buys at auction for a dealer cannot also work for Trust Drive. */
  private async assertNotDealer(trx: Trx, userId: string): Promise<void> {
    const member = await trx.selectFrom('identity.organisation_members').select('user_id').where('user_id', '=', userId).executeTakeFirst();
    if (member) throw Errors.validation('This person belongs to a dealer organisation, so they cannot be staff');
  }

  async listStaff(actor: Actor) {
    this.authz.require(actor, 'identity.staff.manage');
    const rows = await this.db
      .selectFrom('identity.staff_profiles as sp')
      .innerJoin('identity.users as u', 'u.id', 'sp.user_id')
      .select(['u.id', 'u.name', 'u.phone_e164', 'u.status', 'sp.employee_code', 'sp.hub_id', 'sp.active'])
      .orderBy('u.name')
      .execute();
    const roles = await this.db
      .selectFrom('identity.role_assignments as ra')
      .innerJoin('identity.roles as r', 'r.id', 'ra.role_id')
      .select(['ra.id', 'ra.user_id', 'r.code', 'ra.scope_type', 'ra.scope_id'])
      .where('ra.revoked_at', 'is', null)
      .where(
        'ra.user_id',
        'in',
        rows.map((r) => r.id).concat(['00000000-0000-0000-0000-000000000000']),
      )
      .execute();
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      phone: r.phone_e164,
      status: r.status,
      employee_code: r.employee_code,
      hub_id: r.hub_id,
      active: r.active,
      roles: roles.filter((x) => x.user_id === r.id).map((x) => ({ id: x.id, role: x.code, scope_type: x.scope_type, scope_id: x.scope_id })),
    }));
  }

  async assignRole(
    actor: Actor,
    userId: string,
    input: { role: string; scope_type: 'global' | 'city' | 'hub' | 'organisation'; scope_id?: string },
    meta: RequestMeta,
  ) {
    this.authz.require(actor, 'identity.role.assign');
    if (!(ROLES as readonly string[]).includes(input.role)) throw Errors.validation(`Unknown role "${input.role}"`);
    const role = input.role as Role;
    if (PRIVILEGED_ROLES.includes(role)) this.authz.require(actor, 'identity.role.assign_privileged');
    if (userId === actor.userId) throw Errors.forbidden('You cannot change your own roles');

    return this.db.transaction().execute(async (trx) => {
      const target = await trx.selectFrom('identity.users').select('id').where('id', '=', userId).executeTakeFirst();
      if (!target) throw Errors.notFound('User');
      if (STAFF_ROLES.includes(role)) await this.assertNotDealer(trx, userId);
      const roleRow = await trx.selectFrom('identity.roles').select('id').where('code', '=', role).executeTakeFirstOrThrow();
      try {
        const row = await trx
          .insertInto('identity.role_assignments')
          .values({ user_id: userId, role_id: roleRow.id, scope_type: input.scope_type, scope_id: input.scope_id ?? null, granted_by: actor.userId })
          .returning('id')
          .executeTakeFirstOrThrow();
        await this.audit.record(trx, { actorUserId: actor.userId, action: 'role.assigned', entityType: 'user', entityId: userId, after: { assignment_id: row.id, ...input }, meta });
        return { assignment_id: row.id };
      } catch (err) {
        if (isUniqueViolation(err)) throw new AppError('VALIDATION_FAILED', 409, 'This role is already assigned with this scope');
        throw err;
      }
    });
  }

  async revokeRole(actor: Actor, userId: string, assignmentId: string, meta: RequestMeta) {
    this.authz.require(actor, 'identity.role.assign');
    if (userId === actor.userId) throw Errors.forbidden('You cannot change your own roles');
    return this.db.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom('identity.role_assignments as ra')
        .innerJoin('identity.roles as r', 'r.id', 'ra.role_id')
        .select(['ra.id', 'r.code', 'ra.scope_type', 'ra.scope_id'])
        .where('ra.id', '=', assignmentId)
        .where('ra.user_id', '=', userId)
        .where('ra.revoked_at', 'is', null)
        .executeTakeFirst();
      if (!row) throw Errors.notFound('Role assignment');
      if (PRIVILEGED_ROLES.includes(row.code as Role)) this.authz.require(actor, 'identity.role.assign_privileged');
      await trx.updateTable('identity.role_assignments').set({ revoked_at: sql`now()`, revoked_by: actor.userId }).where('id', '=', assignmentId).execute();
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'role.revoked', entityType: 'user', entityId: userId, before: row, meta });
      return { ok: true };
    });
  }

  async deactivate(actor: Actor, userId: string, meta: RequestMeta) {
    this.authz.require(actor, 'identity.staff.manage');
    if (userId === actor.userId) throw Errors.forbidden('You cannot deactivate yourself');
    return this.db.transaction().execute(async (trx) => {
      const res = await trx.updateTable('identity.users').set({ status: 'suspended' }).where('id', '=', userId).executeTakeFirst();
      if (Number(res.numUpdatedRows) === 0) throw Errors.notFound('User');
      await trx.updateTable('identity.staff_profiles').set({ active: false }).where('user_id', '=', userId).execute();
      const revoked = await this.sessions.revokeAllForUser(trx, userId);
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'staff.deactivated', entityType: 'user', entityId: userId, after: { revoked_sessions: revoked }, meta });
      return { revoked_sessions: revoked };
    });
  }

  // ---------------------------------------------------------------- devices
  async registerDevice(
    actor: Actor,
    input: { device_fingerprint: string; platform: 'android' | 'ios'; model?: string; app_version?: string; push_token?: string },
  ): Promise<DeviceView> {
    if (!actor.isStaff) throw Errors.forbidden('Only staff devices can be registered');
    const existing = await this.db
      .selectFrom('identity.staff_devices')
      .selectAll()
      .where('user_id', '=', actor.userId)
      .where('device_fingerprint', '=', input.device_fingerprint)
      .where('status', '<>', 'revoked')
      .executeTakeFirst();
    if (existing) {
      await this.db
        .updateTable('identity.staff_devices')
        .set({ app_version: input.app_version ?? existing.app_version, push_token: input.push_token ?? existing.push_token })
        .where('id', '=', existing.id)
        .execute();
      return this.toDevice({ ...existing, app_version: input.app_version ?? existing.app_version });
    }
    const row = await this.db
      .insertInto('identity.staff_devices')
      .values({
        user_id: actor.userId,
        device_fingerprint: input.device_fingerprint,
        platform: input.platform,
        model: input.model ?? null,
        app_version: input.app_version ?? null,
        push_token: input.push_token ?? null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return this.toDevice(row);
  }

  async listDevices(actor: Actor, status?: string): Promise<StaffDeviceView[]> {
    this.authz.require(actor, 'identity.device.manage');
    if (status && !['pending', 'approved', 'revoked'].includes(status)) throw Errors.validation('status must be pending, approved or revoked');
    let q = this.db
      .selectFrom('identity.staff_devices as d')
      .innerJoin('identity.users as u', 'u.id', 'd.user_id')
      .leftJoin('identity.users as a', 'a.id', 'd.approved_by')
      .selectAll('d')
      .select(['u.name as user_name', 'u.phone_e164 as user_phone', 'a.name as approved_by_name'])
      .select((eb) =>
        eb
          .selectFrom('identity.role_assignments as ra')
          .innerJoin('identity.roles as r', 'r.id', 'ra.role_id')
          .select(sql<string[]>`coalesce(array_agg(distinct r.code::text order by r.code::text), '{}')`.as('codes'))
          .whereRef('ra.user_id', '=', 'd.user_id')
          .where('ra.revoked_at', 'is', null)
          .where('r.code', '<>', 'customer')
          .as('roles'),
      )
      .orderBy(sql`case d.status when 'pending' then 0 when 'approved' then 1 else 2 end`)
      .orderBy('d.created_at', 'desc')
      .limit(200);
    if (status) q = q.where('d.status', '=', status as 'pending');
    return (await q.execute()).map((d) => ({
      ...this.toDevice(d),
      user_name: d.user_name,
      user_phone_masked: maskPhone(d.user_phone),
      roles: d.roles ?? [],
      approved_by_name: d.approved_by_name,
      approved_at: d.approved_at ? d.approved_at.toISOString() : null,
      revoked_at: d.revoked_at ? d.revoked_at.toISOString() : null,
    }));
  }

  /** A customer's full phone number. Only an admin may look, only at customers (never staff or dealers), and every look is audited. */
  async revealCustomerPhone(actor: Actor, userId: string, meta: RequestMeta): Promise<{ phone: string }> {
    if (!actor.roles.some((r) => r.role === 'admin')) throw Errors.forbidden();
    return this.db.transaction().execute(async (trx) => {
      const u = await trx.selectFrom('identity.users').select('phone_e164').where('id', '=', userId).executeTakeFirst();
      const staffOrDealer = await trx
        .selectFrom('identity.role_assignments as ra')
        .innerJoin('identity.roles as r', 'r.id', 'ra.role_id')
        .select('r.code')
        .where('ra.user_id', '=', userId)
        .where('r.code', '!=', 'customer')
        .executeTakeFirst();
      if (!u || staffOrDealer) throw Errors.notFound('Customer');
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'customer.phone_revealed', entityType: 'user', entityId: userId, meta });
      return { phone: u.phone_e164 };
    });
  }

  async decideDevice(actor: Actor, deviceId: string, event: 'approve' | 'revoke', version: number, meta: RequestMeta) {
    this.authz.require(actor, 'identity.device.manage');
    return this.db.transaction().execute(async (trx) => {
      const device = await trx.selectFrom('identity.staff_devices').select(['user_id']).where('id', '=', deviceId).executeTakeFirst();
      if (!device) throw Errors.notFound('Device');
      if (device.user_id === actor.userId) throw Errors.forbidden('You cannot approve your own device');
      const result = await this.transitions.apply(trx, {
        machine: staffDeviceMachine,
        table: ['identity', 'staff_devices'],
        id: deviceId,
        event,
        actorUserId: actor.userId,
        expectedVersion: version,
        set: event === 'approve' ? { approved_by: actor.userId, approved_at: new Date() } : { revoked_at: new Date() },
      });
      await this.audit.record(trx, { actorUserId: actor.userId, action: `device.${event}`, entityType: 'staff_device', entityId: deviceId, after: result, meta });
      return result;
    });
  }

  private toDevice(d: {
    id: string;
    user_id: string;
    platform: string;
    model: string | null;
    app_version: string | null;
    status: 'pending' | 'approved' | 'revoked';
    created_at: Date;
    version: number;
  }): DeviceView {
    return {
      id: d.id,
      user_id: d.user_id,
      platform: d.platform,
      model: d.model,
      app_version: d.app_version,
      status: d.status,
      created_at: d.created_at.toISOString(),
      version: d.version,
    };
  }
}
