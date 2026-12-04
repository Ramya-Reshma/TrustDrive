import { Body, Controller, Get, HttpCode, Inject, Injectable, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { inventoryCommandBody, type InventoryUnitView } from '@trust-drive/contracts';
import { inventoryUnitMachine } from '@trust-drive/domain';
import { sql } from 'kysely';
import { DB, type Db } from '../db/database';
import { Errors } from '../common/errors';
import { CurrentActor, Meta, RequirePermission, type RequestMeta } from '../common/request-context';
import { zp } from '../common/zod.pipe';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { AuditService } from '../platform/audit.service';
import { TransitionService } from '../platform/transition.service';

/** Trust Drive-owned stock (docs/architecture/02-modules.md §3.6). */
@Injectable()
export class InventoryService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly transitions: TransitionService,
    private readonly audit: AuditService,
  ) {}

  async list(actor: Actor, status?: string): Promise<InventoryUnitView[]> {
    if (!this.authz.hasAnywhere(actor, 'inventory.manage') && !this.authz.hasAnywhere(actor, 'finance.ledger.read')) throw Errors.forbidden();
    let q = this.db
      .selectFrom('inventory.inventory_units as u')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'u.vehicle_id')
      .innerJoin('vehicle.hubs as h', 'h.id', 'u.hub_id')
      .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
      .leftJoin('vehicle.models as md', 'md.id', 'v.model_id')
      .select([
        'u.id',
        'u.unit_number',
        'u.vehicle_id',
        'u.status',
        'u.acquired_at',
        'u.version',
        'v.registration_normalized',
        'v.mfg_year',
        'mk.name as make',
        'md.name as model',
        'h.name as hub',
        // Cost to date = purchase + capitalised refurbishment (net of reversals) from the ledger.
        sql<number>`coalesce((select sum(l.debit_paise - l.credit_paise) from finance.journal_lines l
                     where l.vehicle_id = u.vehicle_id and l.account_code in ('1200', '1210')), 0)::bigint`.as('cost'),
      ]);
    if (status) q = q.where('u.status', '=', status);
    const rows = await q.orderBy('u.acquired_at', 'desc').limit(200).execute();
    return rows.map((r) => ({
      id: r.id,
      unit_number: r.unit_number,
      vehicle_id: r.vehicle_id,
      registration: r.registration_normalized,
      make_model: r.make ? `${r.mfg_year ?? ''} ${r.make} ${r.model ?? ''}`.trim() : null,
      hub: r.hub,
      status: r.status,
      acquired_at: r.acquired_at.toISOString(),
      cost_paise: Number(r.cost),
      version: r.version,
    }));
  }

  async transition(actor: Actor, id: string, event: 'start_refurb' | 'mark_ready' | 'reopen_refurb', version: number, meta: RequestMeta) {
    this.authz.require(actor, 'inventory.manage');
    await this.db.transaction().execute(async (trx) => {
      await this.transitions.apply(trx, {
        machine: inventoryUnitMachine,
        table: ['inventory', 'inventory_units'],
        id,
        event,
        actorUserId: actor.userId,
        expectedVersion: version,
        ...(event === 'mark_ready' ? { set: { ready_at: new Date() } } : {}),
      });
      await this.audit.record(trx, { actorUserId: actor.userId, action: `inventory.${event}`, entityType: 'inventory_unit', entityId: id, meta });
    });
    return (await this.list(actor)).find((u) => u.id === id)!;
  }
}

@Controller('ops/inventory')
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Get()
  async list(@CurrentActor() a: Actor, @Query('status') status?: string) {
    return { data: await this.inventory.list(a, status) };
  }

  @RequirePermission('inventory.manage')
  @Post(':id/actions/:event')
  @HttpCode(200)
  async transition(@CurrentActor() a: Actor, @Param('id', ParseUUIDPipe) id: string, @Param('event') event: string, @Body(zp(inventoryCommandBody)) b: { version: number }, @Meta() m: RequestMeta) {
    const map: Record<string, 'start_refurb' | 'mark_ready' | 'reopen_refurb'> = { 'start-refurb': 'start_refurb', 'mark-ready': 'mark_ready', 'reopen-refurb': 'reopen_refurb' };
    const e = map[event];
    if (!e) throw Errors.notFound('Action');
    return { data: await this.inventory.transition(a, id, e, b.version, m) };
  }
}

@Module({ controllers: [InventoryController], providers: [InventoryService] })
export class InventoryModule {}
