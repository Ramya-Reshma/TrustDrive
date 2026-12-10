import { Inject, Injectable } from '@nestjs/common';
import type { AuctionRunView } from '@trust-drive/contracts';
import { AUCTION_POLICY } from '@trust-drive/domain';
import { sql } from 'kysely';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, type Db } from '../db/database';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { AuditService } from '../platform/audit.service';
import { AuctionsService } from './auctions.service';

/**
 * Auction runs: a batch of cars with a start time and a city (or pan-India) scope, ending a couple of minutes apart so
 * dealers can follow them one by one (for example "Chennai 11 AM run"). All cars in a run start together; the n-th car
 * ends n × stagger seconds after the first.
 */
@Injectable()
export class RunsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
    private readonly auctions: AuctionsService,
  ) {}

  async create(actor: Actor, b: { name: string; city_slug?: string; starts_at: string; stagger_seconds: number; duration_minutes: number }, meta: RequestMeta): Promise<AuctionRunView> {
    this.authz.require(actor, 'auction.manage');
    if (new Date(b.starts_at).getTime() < Date.now() - 5 * 60_000) throw Errors.validation('The start time is in the past');
    if (b.duration_minutes < AUCTION_POLICY.live.minDurationMinutes || b.duration_minutes > AUCTION_POLICY.live.maxDurationMinutes) throw Errors.validation('Duration is out of range');
    let cityId: string | null = null;
    if (b.city_slug) {
      const c = await this.db.selectFrom('vehicle.cities').select('id').where('slug', '=', b.city_slug).where('active', '=', true).executeTakeFirst();
      if (!c) throw Errors.validation('Unknown city');
      cityId = c.id;
    }
    const id = await this.db.transaction().execute(async (trx) => {
      const n = (await sql<{ n: string }>`select platform.next_number('RUN') as n`.execute(trx)).rows[0]!.n;
      const r = await trx
        .insertInto('auction.auction_runs')
        .values({ run_number: n, name: b.name, city_id: cityId, starts_at: new Date(b.starts_at), stagger_seconds: b.stagger_seconds, duration_minutes: b.duration_minutes, created_by: actor.userId })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.run_created', entityType: 'auction_run', entityId: r.id, after: b, meta });
      return r.id;
    });
    return this.view(actor, id);
  }

  /** Adds a car: a live auction in this run with the next staggered end time. */
  async addAuction(actor: Actor, runId: string, b: { case_id?: string; inventory_unit_id?: string; start_price_paise: number; reserve_price_paise?: number }, meta: RequestMeta): Promise<AuctionRunView> {
    this.authz.require(actor, 'auction.manage');
    await this.db.transaction().execute(async (trx) => {
      const run = await trx.selectFrom('auction.auction_runs').selectAll().where('id', '=', runId).forUpdate().executeTakeFirst();
      if (!run) throw Errors.notFound('Run');
      if (!['draft', 'scheduled'].includes(run.status)) throw Errors.invalidTransition(run.status, 'add_auction');
      const position = Number((await trx.selectFrom('auction.auctions').select(sql<number>`count(*)::int`.as('n')).where('run_id', '=', runId).where('status', '<>', 'cancelled').executeTakeFirstOrThrow()).n);
      const id = await this.auctions.createIn(
        trx,
        actor,
        { ...b, format: 'live', start_at: run.starts_at.toISOString(), duration_minutes: run.duration_minutes, scope: run.city_id ? 'city' : 'pan_india' },
        meta,
        { runId, endOffsetSeconds: position * run.stagger_seconds },
      );
      if (run.city_id) {
        const a = await trx.selectFrom('auction.auctions').select('city_id').where('id', '=', id).executeTakeFirstOrThrow();
        if (a.city_id !== run.city_id) throw Errors.validation('This car is not in the run’s city');
      }
    });
    return this.view(actor, runId);
  }

  /** Schedules every draft car in the run (each in its own transaction; one failing car does not stop the others). */
  async schedule(actor: Actor, runId: string, version: number, meta: RequestMeta): Promise<{ run: AuctionRunView; failed: { auction_number: string; reason: string }[] }> {
    this.authz.require(actor, 'auction.manage');
    const run = await this.db.selectFrom('auction.auction_runs').selectAll().where('id', '=', runId).executeTakeFirst();
    if (!run) throw Errors.notFound('Run');
    if (run.version !== version) throw Errors.versionConflict(run.version);
    if (run.status !== 'draft') throw Errors.invalidTransition(run.status, 'schedule');
    const drafts = await this.db.selectFrom('auction.auctions').select(['id', 'version', 'auction_number']).where('run_id', '=', runId).where('status', '=', 'draft').orderBy('end_at').execute();
    if (!drafts.length) throw Errors.validation('Add at least one car to the run first');
    const failed: { auction_number: string; reason: string }[] = [];
    for (const d of drafts) {
      try {
        await this.auctions.schedule(actor, d.id, d.version, meta);
      } catch (err) {
        failed.push({ auction_number: d.auction_number, reason: (err as AppError).message });
      }
    }
    await this.db.updateTable('auction.auction_runs').set({ status: 'scheduled', version: sql`version + 1` }).where('id', '=', runId).execute();
    await this.audit.record(this.db, { actorUserId: actor.userId, action: 'auction.run_scheduled', entityType: 'auction_run', entityId: runId, after: { scheduled: drafts.length - failed.length, failed }, meta });
    return { run: await this.view(actor, runId), failed };
  }

  async cancel(actor: Actor, runId: string, reason: string, meta: RequestMeta): Promise<AuctionRunView> {
    this.authz.require(actor, 'auction.manage');
    const run = await this.db.selectFrom('auction.auction_runs').select(['id', 'status']).where('id', '=', runId).executeTakeFirst();
    if (!run) throw Errors.notFound('Run');
    if (['closed', 'cancelled'].includes(run.status)) throw Errors.invalidTransition(run.status, 'cancel');
    const open = await this.db.selectFrom('auction.auctions').select(['id', 'version']).where('run_id', '=', runId).where('status', 'in', ['draft', 'scheduled', 'live']).execute();
    for (const a of open) await this.auctions.cancel(actor, a.id, { version: a.version, reason }, meta);
    await this.db.updateTable('auction.auction_runs').set({ status: 'cancelled', version: sql`version + 1` }).where('id', '=', runId).execute();
    return this.view(actor, runId);
  }

  async list(actor: Actor): Promise<AuctionRunView[]> {
    this.authz.require(actor, 'auction.manage');
    const rows = await this.db.selectFrom('auction.auction_runs').select('id').orderBy('starts_at', 'desc').limit(50).execute();
    return Promise.all(rows.map((r) => this.view(actor, r.id)));
  }

  async view(actor: Actor, id: string): Promise<AuctionRunView> {
    this.authz.require(actor, 'auction.manage');
    const r = await this.db
      .selectFrom('auction.auction_runs as r')
      .leftJoin('vehicle.cities as c', 'c.id', 'r.city_id')
      .select(['r.id', 'r.run_number', 'r.name', 'c.name as city', 'r.starts_at', 'r.stagger_seconds', 'r.duration_minutes', 'r.status', 'r.version'])
      .where('r.id', '=', id)
      .executeTakeFirst();
    if (!r) throw Errors.notFound('Run');
    const autos = await this.db
      .selectFrom('auction.auctions as a')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'a.vehicle_id')
      .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
      .leftJoin('vehicle.models as md', 'md.id', 'v.model_id')
      .select(['a.id', 'a.auction_number', 'a.status', 'a.start_price_paise', 'a.end_at', 'v.mfg_year', 'mk.name as make', 'md.name as model'])
      .where('a.run_id', '=', id)
      .orderBy('a.end_at')
      .execute();
    const live = autos.some((a) => a.status === 'live');
    const allDone = autos.length > 0 && autos.every((a) => ['completed', 'no_sale', 'cancelled', 'closed', 'awaiting_seller', 'negotiation', 'awarded'].includes(a.status));
    const status = r.status === 'scheduled' ? (live ? 'live' : allDone ? 'closed' : 'scheduled') : r.status;
    return {
      id: r.id,
      run_number: r.run_number,
      name: r.name,
      city: r.city,
      starts_at: r.starts_at.toISOString(),
      stagger_seconds: r.stagger_seconds,
      duration_minutes: r.duration_minutes,
      status,
      auctions: autos.map((a) => ({ id: a.id, auction_number: a.auction_number, title: [a.mfg_year, a.make, a.model].filter(Boolean).join(' ') || 'Car', status: a.status, start_price_paise: Number(a.start_price_paise), end_at: a.end_at.toISOString() })),
      version: r.version,
    };
  }
}
