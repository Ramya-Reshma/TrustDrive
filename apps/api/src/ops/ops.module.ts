import { Body, Controller, Get, Global, HttpCode, Inject, Injectable, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { taskListQuery, type ApiPage, type OpsTaskView } from '@trust-drive/contracts';
import { opsTaskMachine } from '@trust-drive/domain';
import { sql } from 'kysely';
import { z } from 'zod';
import { DB, type Db, type DbOrTrx } from '../db/database';
import { decodeCursor, toPage } from '../common/pagination';
import { CurrentActor, Meta, RequirePermission, type RequestMeta } from '../common/request-context';
import { zp } from '../common/zod.pipe';
import { Errors } from '../common/errors';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { AuditService } from '../platform/audit.service';
import { TransitionService } from '../platform/transition.service';

export interface NewTask {
  type: string;
  entityType: string;
  entityId: string;
  title: string;
  cityId?: string | null;
  assigneeId?: string | null;
  dueInMinutes?: number;
  priority?: number;
}

/** Generic staff work queue (docs/architecture/02-modules.md §3.12). */
@Injectable()
export class OpsTaskService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly transitions: TransitionService,
    private readonly audit: AuditService,
  ) {}

  /** Creates a task unless an open one of the same type already exists for the entity. */
  async create(db: DbOrTrx, t: NewTask): Promise<void> {
    await db
      .insertInto('ops.ops_tasks')
      .values({
        type: t.type,
        entity_type: t.entityType,
        entity_id: t.entityId,
        title: t.title,
        city_id: t.cityId ?? null,
        assignee_id: t.assigneeId ?? null,
        due_at: t.dueInMinutes ? new Date(Date.now() + t.dueInMinutes * 60_000) : null,
        priority: t.priority ?? 3,
      })
      .onConflict((oc) => oc.columns(['type', 'entity_id']).where('status', '=', 'open').doNothing())
      .execute();
  }

  async list(actor: Actor, q: z.infer<typeof taskListQuery>): Promise<ApiPage<OpsTaskView>> {
    const scope = this.authz.cityScope(actor, 'ops.task.read');
    if (scope !== 'all' && scope.length === 0) throw Errors.forbidden();
    let query = this.db.selectFrom('ops.ops_tasks').selectAll().where('status', '=', q.status);
    if (q.assignee === 'me') query = query.where('assignee_id', '=', actor.userId);
    if (q.assignee === 'unassigned') query = query.where('assignee_id', 'is', null);
    if (scope !== 'all') query = query.where((eb) => eb.or([eb('city_id', 'in', scope), eb('assignee_id', '=', actor.userId)]));
    const cursor = decodeCursor(q.cursor);
    if (cursor) query = query.where(sql<boolean>`(created_at, id) < (${new Date(cursor.t)}, ${cursor.id})`);
    const rows = await query.orderBy('created_at', 'desc').orderBy('id', 'desc').limit(q.limit + 1).execute();
    return toPage(rows, q.limit, (r) => ({
      id: r.id,
      type: r.type,
      entity_type: r.entity_type,
      entity_id: r.entity_id,
      title: r.title,
      assignee_id: r.assignee_id,
      due_at: r.due_at?.toISOString() ?? null,
      status: r.status,
      priority: r.priority,
      created_at: r.created_at.toISOString(),
    }));
  }

  async complete(actor: Actor, taskId: string, meta: RequestMeta): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const task = await trx.selectFrom('ops.ops_tasks').select(['city_id', 'assignee_id']).where('id', '=', taskId).executeTakeFirst();
      if (!task) throw Errors.notFound('Task');
      if (task.assignee_id !== actor.userId) this.authz.require(actor, 'ops.task.manage', { cityId: task.city_id });
      await this.transitions.apply(trx, {
        machine: opsTaskMachine,
        table: ['ops', 'ops_tasks'],
        id: taskId,
        event: 'complete',
        actorUserId: actor.userId,
        set: { completed_at: new Date(), completed_by: actor.userId },
      });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'task.completed', entityType: 'ops_task', entityId: taskId, meta });
    });
  }

  /** Closes open tasks of a type for an entity (e.g. "call seller" when the case is qualified). */
  async closeOpen(db: DbOrTrx, entityId: string, types: string[], actorUserId: string | null): Promise<void> {
    await db
      .updateTable('ops.ops_tasks')
      .set({ status: 'done', completed_at: sql`now()`, completed_by: actorUserId, version: sql`version + 1` })
      .where('entity_id', '=', entityId)
      .where('type', 'in', types)
      .where('status', '=', 'open')
      .execute();
  }
}

@Controller('ops/tasks')
export class OpsTaskController {
  constructor(private readonly tasks: OpsTaskService) {}

  @RequirePermission('ops.task.read')
  @Get()
  async list(@CurrentActor() actor: Actor, @Query(zp(taskListQuery)) q: z.infer<typeof taskListQuery>) {
    return this.tasks.list(actor, q);
  }

  @Post(':id/complete')
  @HttpCode(200)
  async complete(@CurrentActor() actor: Actor, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta, @Body() _b: unknown) {
    await this.tasks.complete(actor, id, meta);
    return { data: { ok: true } };
  }
}

@Global()
@Module({ controllers: [OpsTaskController], providers: [OpsTaskService], exports: [OpsTaskService] })
export class OpsModule {}
