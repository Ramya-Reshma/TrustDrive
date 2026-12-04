import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AuctionOpsView, AuctionResultView, DealerAuctionView, OtpRequestResult, SellerAuctionView } from '@trust-drive/contracts';
import {
  acquisitionCaseMachine,
  AUCTION_POLICY,
  auctionMachine,
  bidRejection,
  commissionFor,
  dealerIneligibility,
  dealerMachine,
  inventoryUnitMachine,
  minimumBid,
  NON_PUBLIC_SHOTS,
  type AuctionEvent,
  type CommissionRule,
} from '@trust-drive/domain';
import { sql } from 'kysely';
import { RoutingService } from '../acquisition/routing.service';
import { TRUST_DRIVE_PARTY_ID } from '../acquisition/purchase-orders.service';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, isUniqueViolation, type Db, type DbOrTrx, type Trx } from '../db/database';
import { dealerFacts, eligibleDealers } from '../dealer/eligibility';
import { InvoicesService } from '../finance/invoices.service';
import { RegistrationService } from '../vehicle/registration.service';
import { LedgerService } from '../finance/ledger.service';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { OtpService } from '../identity/otp.service';
import { STORAGE, type Storage } from '../media/storage';
import { OpsTaskService } from '../ops/ops.module';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';
import { TransitionService } from '../platform/transition.service';
import { VehicleService } from '../vehicle/vehicle.module';

type AuctionRow = {
  id: string;
  auction_number: string;
  status: string;
  vehicle_id: string;
  case_id: string | null;
  inventory_unit_id: string | null;
  route_decision_id: string | null;
  city_id: string;
  start_price_paise: number;
  reserve_price_paise: number | null;
  min_increment_paise: number;
  start_at: Date;
  end_at: Date;
  decision_deadline: Date;
  confirm_hours: number;
  commission_rule_id: string;
  version: number;
};

/**
 * Sealed-bid dealer auctions (docs/architecture/03-lifecycle-and-routing.md §5). Invariants:
 *  - bids are validated against the database clock while the auction row is locked;
 *  - one current bid per dealer (partial unique index); history is kept, amounts are immutable;
 *  - no API response shows a dealer another dealer's identity or amount, nor the seller a dealer's identity;
 *  - one live auction / sales channel per vehicle; commission calculated once from the snapshotted rule.
 * Route 2 money flow (decision D3 default): the dealer pays the seller directly; Trust Drive invoices the
 * buyer's premium. Trust Drive stock sold this way is paid to Trust Drive.
 */
@Injectable()
export class AuctionsService {
  private readonly log = new Logger(AuctionsService.name);
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE) private readonly storage: Storage,
    private readonly authz: AuthzService,
    private readonly transitions: TransitionService,
    private readonly ledger: LedgerService,
    private readonly routing: RoutingService,
    private readonly vehicles: VehicleService,
    private readonly otp: OtpService,
    private readonly tasks: OpsTaskService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly invoices: InvoicesService,
    private readonly registration: RegistrationService,
  ) {}

  // ================================================================ ops
  async create(
    actor: Actor,
    input: { case_id?: string; inventory_unit_id?: string; start_price_paise: number; reserve_price_paise?: number; min_increment_paise: number; start_at: string; duration_hours: number },
    meta: RequestMeta,
  ): Promise<AuctionOpsView> {
    this.authz.require(actor, 'auction.manage');
    const startAt = new Date(input.start_at);
    if (startAt.getTime() < Date.now() - 5 * 60_000) throw Errors.validation('The start time is in the past');
    if (input.start_price_paise % AUCTION_POLICY.bidStepPaise !== 0 || input.min_increment_paise % AUCTION_POLICY.bidStepPaise !== 0) {
      throw Errors.validation('Prices must be whole thousands of rupees');
    }
    if (input.reserve_price_paise !== undefined && input.reserve_price_paise < input.start_price_paise) throw Errors.validation('The reserve cannot be below the start price');
    const endAt = new Date(startAt.getTime() + input.duration_hours * 3_600_000);
    const id = await this.db.transaction().execute(async (trx) => {
      let src: { vehicleId: string; cityId: string; reportId: string; routeDecisionId: string | null };
      if (input.case_id) {
        const c = await trx.selectFrom('acquisition.acquisition_cases').select(['id', 'status', 'vehicle_id', 'city_id']).where('id', '=', input.case_id).forUpdate().executeTakeFirst();
        if (!c) throw Errors.notFound('Case');
        const decision = await trx.selectFrom('acquisition.route_decisions').select(['id', 'route']).where('case_id', '=', c.id).where('status', '=', 'active').executeTakeFirst();
        if (c.status !== 'route_active' || decision?.route !== 'dealer_auction') throw new AppError('INVALID_TRANSITION', 409, 'Choose the dealer auction route for this case first');
        const report = await trx.selectFrom('inspection.inspection_reports').select('id').where('case_id', '=', c.id).where('superseded_by', 'is', null).orderBy('generated_at', 'desc').limit(1).executeTakeFirst();
        if (!report) throw Errors.validation('The case has no approved inspection report');
        src = { vehicleId: c.vehicle_id, cityId: c.city_id, reportId: report.id, routeDecisionId: decision.id };
      } else {
        const u = await trx
          .selectFrom('inventory.inventory_units as u')
          .innerJoin('vehicle.hubs as h', 'h.id', 'u.hub_id')
          .select(['u.id', 'u.status', 'u.vehicle_id', 'h.city_id'])
          .where('u.id', '=', input.inventory_unit_id!)
          .executeTakeFirst();
        if (!u) throw Errors.notFound('Stock unit');
        if (u.status !== 'ready') throw new AppError('INVALID_TRANSITION', 409, 'Only stock that is ready (not listed) can go to auction');
        const report = await trx.selectFrom('inspection.inspection_reports').select('id').where('vehicle_id', '=', u.vehicle_id).where('superseded_by', 'is', null).orderBy('generated_at', 'desc').limit(1).executeTakeFirst();
        if (!report) throw Errors.validation('The car has no approved inspection report');
        src = { vehicleId: u.vehicle_id, cityId: u.city_id, reportId: report.id, routeDecisionId: null };
      }
      const rule = await trx.selectFrom('finance.commission_rules').select('id').where('route', '=', 'dealer_auction').where('payer_side', '=', 'buyer').where('active', '=', true).executeTakeFirstOrThrow();
      const n = (await sql<{ n: string }>`select platform.next_number('AUC') as n`.execute(trx)).rows[0]!.n;
      try {
        const a = await trx
          .insertInto('auction.auctions')
          .values({
            auction_number: n,
            vehicle_id: src.vehicleId,
            case_id: input.case_id ?? null,
            inventory_unit_id: input.inventory_unit_id ?? null,
            route_decision_id: src.routeDecisionId,
            inspection_report_id: src.reportId,
            city_id: src.cityId,
            start_price_paise: input.start_price_paise,
            reserve_price_paise: input.reserve_price_paise ?? null,
            min_increment_paise: input.min_increment_paise,
            start_at: startAt,
            end_at: endAt,
            decision_deadline: new Date(endAt.getTime() + AUCTION_POLICY.sellerDecisionHours * 3_600_000),
            confirm_hours: AUCTION_POLICY.confirmHours,
            commission_rule_id: rule.id,
            created_by: actor.userId,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        await this.transitions.recordInitial(trx, auctionMachine.name, a.id, 'draft', actor.userId);
        await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.created', entityType: 'auction', entityId: a.id, after: input, meta });
        return a.id;
      } catch (err) {
        if (isUniqueViolation(err, 'auctions_live_vehicle_uq')) throw new AppError('INVALID_TRANSITION', 409, 'This car already has an open auction');
        throw err;
      }
    });
    return this.opsView(actor, id);
  }

  /** Freezes the invitation list (eligible dealers now) and takes the vehicle's sales-channel lock. */
  async schedule(actor: Actor, id: string, version: number, meta: RequestMeta): Promise<AuctionOpsView> {
    this.authz.require(actor, 'auction.manage');
    await this.db.transaction().execute(async (trx) => {
      const a = await this.lock(trx, id);
      const regBlock = await this.registration.saleBlocker(trx, a.vehicle_id);
      if (regBlock) throw new AppError('REGISTRATION_BLOCKED', 409, regBlock);
      const dealers = await eligibleDealers(trx, a.city_id);
      if (!dealers.length) throw new AppError('DEALER_NOT_ELIGIBLE', 422, 'No eligible dealers in this city yet');
      await this.transitions.apply(trx, { machine: auctionMachine, table: ['auction', 'auctions'], id, event: 'schedule', actorUserId: actor.userId, expectedVersion: version });
      await trx
        .insertInto('auction.auction_invitations')
        .values(dealers.map((d) => ({ auction_id: id, dealer_org_id: d.orgId, eligibility_snapshot: JSON.stringify({ ...d.facts, owed_paise: d.owedPaise }) })))
        .execute();
      try {
        await trx.insertInto('vehicle.vehicle_channel_locks').values({ vehicle_id: a.vehicle_id, holder_type: 'auction', holder_id: id }).execute();
      } catch (err) {
        if (isUniqueViolation(err, 'vehicle_channel_locks_active_uq')) throw new AppError('VEHICLE_CHANNEL_LOCKED', 409, 'This car is already live on another sales channel');
        throw err;
      }
      if (a.inventory_unit_id) {
        await this.transitions.apply(trx, { machine: inventoryUnitMachine, table: ['inventory', 'inventory_units'], id: a.inventory_unit_id, event: 'auction', actorUserId: actor.userId });
      }
      await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: id, eventType: 'auction.scheduled', payload: { auction_id: id, invited: dealers.map((d) => d.orgId) } });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.scheduled', entityType: 'auction', entityId: id, after: { invited: dealers.length }, meta });
    });
    return this.opsView(actor, id);
  }

  async cancel(actor: Actor, id: string, input: { version: number; reason?: string }, meta: RequestMeta): Promise<AuctionOpsView> {
    this.authz.require(actor, 'auction.manage');
    if (!input.reason) throw Errors.validation('Give a reason');
    await this.db.transaction().execute(async (trx) => {
      const a = await this.lock(trx, id);
      const wasScheduled = a.status !== 'draft';
      await this.transitions.apply(trx, {
        machine: auctionMachine,
        table: ['auction', 'auctions'],
        id,
        event: 'cancel',
        actorUserId: actor.userId,
        expectedVersion: input.version,
        reason: input.reason,
        set: { cancel_reason: input.reason },
      });
      await trx.updateTable('auction.bids').set({ status: 'void' }).where('auction_id', '=', id).where('status', '=', 'active').execute();
      if (wasScheduled) await this.releaseVehicle(trx, a, actor.userId);
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.cancelled', entityType: 'auction', entityId: id, after: { reason: input.reason }, meta });
    });
    return this.opsView(actor, id);
  }

  /** Trust Drive is the seller of its own stock: ops accepts or rejects the top bid. */
  async decideForStock(actor: Actor, id: string, accept: boolean, meta: RequestMeta): Promise<AuctionOpsView> {
    this.authz.require(actor, 'auction.manage');
    this.authz.require(actor, 'commerce.sale.manage');
    await this.db.transaction().execute(async (trx) => {
      const a = await this.lock(trx, id);
      if (!a.inventory_unit_id) throw Errors.forbidden('The seller decides on their own car');
      await this.decide(trx, a, accept, actor.userId, meta);
    });
    return this.opsView(actor, id);
  }

  /** Winner did not confirm/complete: penalty from the deposit, a strike, and the next bidder goes to the seller. */
  async markDefault(actor: Actor | null, id: string, reason: string, meta?: RequestMeta) {
    if (actor) this.authz.require(actor, 'auction.manage');
    await this.db.transaction().execute(async (trx) => {
      const a = await this.lock(trx, id);
      if (a.status !== 'awarded') throw Errors.invalidTransition(a.status, 'winner_defaulted');
      const r = await trx.selectFrom('auction.auction_results').selectAll().where('auction_id', '=', id).where('status', '=', 'awarded').executeTakeFirstOrThrow();
      await trx.updateTable('auction.auction_results').set({ status: 'defaulted', version: sql`version + 1` }).where('id', '=', r.id).execute();
      await trx.updateTable('auction.bids').set({ status: 'void' }).where('id', '=', r.winning_bid_id).execute();

      const [f] = await dealerFacts(trx, [r.dealer_org_id]);
      const penalty = Math.min(AUCTION_POLICY.defaultPenaltyPaise, Math.max(0, f!.facts.depositHeldPaise));
      if (penalty > 0) {
        await this.ledger.post(trx, {
          entryType: 'dealer_default_penalty',
          sourceType: 'auction_result',
          sourceId: r.id,
          idempotencyKey: `auction.default_penalty:${r.id}`,
          description: `${a.auction_number}: winner defaulted (${reason})`,
          postedBy: actor?.userId ?? null,
          lines: [
            { account: '2400', debit: penalty, partyId: f!.partyId, vehicleId: a.vehicle_id },
            { account: '4400', credit: penalty, partyId: f!.partyId, vehicleId: a.vehicle_id },
          ],
        });
      }
      const prof = await trx
        .updateTable('identity.dealer_profiles')
        .set({ strikes: sql`strikes + 1` })
        .where('organisation_id', '=', r.dealer_org_id)
        .returning(['strikes', 'status'])
        .executeTakeFirstOrThrow();
      if (prof.strikes >= AUCTION_POLICY.maxStrikes && prof.status === 'active') {
        await this.transitions.apply(trx, {
          machine: dealerMachine,
          table: ['identity', 'dealer_profiles'],
          id: r.dealer_org_id,
          event: 'suspend',
          actorUserId: null,
          reason: `${prof.strikes} strikes`,
          set: { status_reason: `Suspended automatically after ${prof.strikes} strikes` },
        });
      }
      const next = await this.topBid(trx, id);
      if (next) {
        await this.transitions.apply(trx, {
          machine: auctionMachine,
          table: ['auction', 'auctions'],
          id,
          event: 'winner_defaulted',
          actorUserId: actor?.userId ?? null,
          reason,
          set: { decision_deadline: new Date(Date.now() + AUCTION_POLICY.sellerDecisionHours * 3_600_000) },
        });
      } else {
        await this.endWithoutSale(trx, a, 'no_bids', actor?.userId ?? null, 'Winner defaulted and no other bids');
      }
      await this.audit.record(trx, { actorUserId: actor?.userId ?? null, actorType: actor ? 'user' : 'system', action: 'auction.winner_defaulted', entityType: 'auction', entityId: id, after: { result_id: r.id, penalty_paise: penalty, reason }, meta });
    });
  }

  /**
   * Handover done. Case auction: the dealer paid the seller directly (reference recorded), ownership
   * seller → dealer, case completed. Stock auction: the dealer owes Trust Drive the price (1310),
   * revenue and cost of sale are posted. Both: buyer's premium invoiced (Dr 1310 / Cr 4200).
   */
  async complete(actor: Actor, id: string, input: { version: number; handover_km: number; payment_reference: string }, meta: RequestMeta): Promise<AuctionOpsView> {
    this.authz.require(actor, 'auction.manage');
    await this.db.transaction().execute(async (trx) => {
      const a = await this.lock(trx, id);
      const r = await trx.selectFrom('auction.auction_results').selectAll().where('auction_id', '=', id).where('status', '=', 'awarded').executeTakeFirst();
      if (!r) throw Errors.invalidTransition(a.status, 'complete');
      if (!r.dealer_confirmed_at) throw new AppError('INVALID_TRANSITION', 409, 'The winning dealer has not confirmed the purchase yet');
      const now = new Date();
      await this.transitions.apply(trx, { machine: auctionMachine, table: ['auction', 'auctions'], id, event: 'complete', actorUserId: actor.userId, expectedVersion: input.version });
      await trx
        .updateTable('auction.auction_results')
        .set({ status: 'completed', completed_at: now, payment_reference: input.payment_reference, version: sql`version + 1` })
        .where('id', '=', r.id)
        .execute();
      await trx.updateTable('auction.bids').set({ status: 'lost' }).where('auction_id', '=', id).where('status', '=', 'active').execute();
      const dealerParty = await trx.selectFrom('identity.parties').select('id').where('organisation_id', '=', r.dealer_org_id).executeTakeFirstOrThrow();
      const tag = { vehicleId: a.vehicle_id, partyId: dealerParty.id };

      // Buyer's premium, calculated at award from the snapshotted rule.
      const entryId = await this.ledger.post(trx, {
        entryType: 'auction_commission',
        sourceType: 'auction_result',
        sourceId: r.id,
        idempotencyKey: `auction.commission:${r.id}`,
        description: `${a.auction_number}: buyer's premium`,
        postedBy: actor.userId,
        lines: [
          { account: '1310', debit: r.buyer_premium_paise, ...tag },
          { account: '4200', credit: r.buyer_premium_paise, ...tag },
        ],
      });
      await trx
        .insertInto('finance.commission_postings')
        .values({ source_type: 'auction_result', source_id: r.id, rule_id: a.commission_rule_id, base_paise: r.amount_paise, commission_paise: r.buyer_premium_paise, payer_party_id: dealerParty.id, journal_entry_id: entryId })
        .execute();
      if (Number(r.buyer_premium_paise) > 0)
        await this.invoices.issue(trx, { kind: 'dealer_fee', partyId: dealerParty.id, sourceType: 'auction_result', sourceId: r.id, vehicleId: a.vehicle_id, description: `Buyer's premium, auction ${a.auction_number}`, amountPaise: Number(r.buyer_premium_paise), journalEntryId: entryId });

      let fromParty: string;
      if (a.case_id) {
        const c = await trx.selectFrom('acquisition.acquisition_cases').select(['seller_party_id']).where('id', '=', a.case_id).executeTakeFirstOrThrow();
        fromParty = c.seller_party_id;
        await trx.updateTable('acquisition.route_decisions').set({ status: 'succeeded', ended_at: now, ended_reason: 'auction completed' }).where('case_id', '=', a.case_id).where('status', '=', 'active').execute();
        await this.transitions.apply(trx, {
          machine: acquisitionCaseMachine,
          table: ['acquisition', 'acquisition_cases'],
          id: a.case_id,
          event: 'route_succeeded',
          actorUserId: actor.userId,
          set: { updated_at: now, closed_at: now, closed_reason: 'sold at dealer auction' },
        });
      } else {
        fromParty = TRUST_DRIVE_PARTY_ID;
        const saleEntryId = await this.ledger.post(trx, {
          entryType: 'vehicle_sale',
          sourceType: 'auction_result',
          sourceId: r.id,
          idempotencyKey: `auction.sale:${r.id}`,
          description: `${a.auction_number}: stock sold to dealer`,
          postedBy: actor.userId,
          lines: [
            { account: '1310', debit: r.amount_paise, ...tag, inventoryUnitId: a.inventory_unit_id },
            { account: '4100', credit: r.amount_paise, ...tag, inventoryUnitId: a.inventory_unit_id },
          ],
        });
        await this.invoices.issue(trx, { kind: 'vehicle_sale', partyId: dealerParty.id, sourceType: 'auction_result', sourceId: r.id, vehicleId: a.vehicle_id, description: `Vehicle sold at auction ${a.auction_number}`, amountPaise: Number(r.amount_paise), journalEntryId: saleEntryId });
        const cost = await trx
          .selectFrom('finance.journal_lines')
          .select(['account_code', sql<number>`sum(debit_paise - credit_paise)::bigint`.as('bal')])
          .where('vehicle_id', '=', a.vehicle_id)
          .where('account_code', 'in', ['1200', '1210'])
          .groupBy('account_code')
          .execute();
        const costLines = cost.filter((c) => Number(c.bal) > 0).map((c) => ({ account: c.account_code, credit: Number(c.bal), vehicleId: a.vehicle_id, inventoryUnitId: a.inventory_unit_id }));
        const total = costLines.reduce((s, c) => s + c.credit, 0);
        if (total > 0) {
          await this.ledger.post(trx, {
            entryType: 'cost_of_sale',
            sourceType: 'auction_result',
            sourceId: r.id,
            idempotencyKey: `auction.cogs:${r.id}`,
            description: `${a.auction_number}: cost of vehicle sold`,
            postedBy: actor.userId,
            lines: [{ account: '5100', debit: total, vehicleId: a.vehicle_id, inventoryUnitId: a.inventory_unit_id }, ...costLines],
          });
        }
        await this.transitions.apply(trx, { machine: inventoryUnitMachine, table: ['inventory', 'inventory_units'], id: a.inventory_unit_id!, event: 'sell_to_dealer', actorUserId: actor.userId });
      }
      await this.vehicles.transferOwnership(trx, a.vehicle_id, fromParty, dealerParty.id, 'auction_result', r.id, now);
      await this.vehicles.recordOdometer(trx, a.vehicle_id, input.handover_km, 'document', r.id);
      await this.releaseLock(trx, id);
      await this.tasks.closeOpen(trx, id, ['auction_handover'], actor.userId);
      await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: id, eventType: 'auction.completed', payload: { auction_id: id, result_id: r.id } });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.completed', entityType: 'auction', entityId: id, after: input, meta });
    });
    return this.opsView(actor, id);
  }

  async opsList(actor: Actor, status?: string): Promise<AuctionOpsView[]> {
    this.authz.require(actor, 'auction.manage');
    let q = this.db.selectFrom('auction.auctions').select('id');
    if (status) q = q.where('status', '=', status);
    const rows = await q.orderBy('created_at', 'desc').limit(100).execute();
    return Promise.all(rows.map((r) => this.opsView(actor, r.id)));
  }

  /** Staff see every bid, with the dealer's trade name. */
  async opsView(actor: Actor, id: string): Promise<AuctionOpsView> {
    this.authz.require(actor, 'auction.manage');
    const a = await this.db
      .selectFrom('auction.auctions as a')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'a.vehicle_id')
      .innerJoin('vehicle.cities as c', 'c.id', 'a.city_id')
      .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
      .leftJoin('vehicle.models as md', 'md.id', 'v.model_id')
      .selectAll('a')
      .select(['v.registration_normalized', 'v.mfg_year', 'mk.name as make', 'md.name as model', 'c.name as city'])
      .where('a.id', '=', id)
      .executeTakeFirst();
    if (!a) throw Errors.notFound('Auction');
    const [bids, invited, result] = await Promise.all([
      this.db
        .selectFrom('auction.bids as b')
        .innerJoin('identity.organisations as o', 'o.id', 'b.dealer_org_id')
        .select(['o.trade_name', 'o.legal_name', 'b.amount_paise', 'b.placed_at', 'b.status'])
        .where('b.auction_id', '=', id)
        .orderBy('b.amount_paise', 'desc')
        .orderBy('b.placed_at')
        .execute(),
      this.db.selectFrom('auction.auction_invitations').select(sql<number>`count(*)::int`.as('n')).where('auction_id', '=', id).executeTakeFirstOrThrow(),
      this.resultView(this.db, id),
    ]);
    return {
      id: a.id,
      auction_number: a.auction_number,
      status: a.status,
      source: a.case_id ? 'seller_case' : 'trust_drive_stock',
      case_id: a.case_id,
      inventory_unit_id: a.inventory_unit_id,
      vehicle_id: a.vehicle_id,
      title: [a.mfg_year, a.make, a.model].filter(Boolean).join(' ') || 'Car',
      registration: a.registration_normalized,
      city: a.city,
      start_price_paise: Number(a.start_price_paise),
      reserve_price_paise: a.reserve_price_paise === null ? null : Number(a.reserve_price_paise),
      min_increment_paise: Number(a.min_increment_paise),
      start_at: a.start_at.toISOString(),
      end_at: a.end_at.toISOString(),
      decision_deadline: a.decision_deadline.toISOString(),
      invited: Number(invited.n),
      bids: bids.map((b) => ({ dealer: b.trade_name ?? b.legal_name, amount_paise: Number(b.amount_paise), placed_at: b.placed_at.toISOString(), status: b.status })),
      result,
      version: a.version,
    };
  }

  private async resultView(db: DbOrTrx, auctionId: string): Promise<AuctionResultView | null> {
    const r = await db
      .selectFrom('auction.auction_results as r')
      .innerJoin('identity.organisations as o', 'o.id', 'r.dealer_org_id')
      .select(['r.id', 'o.trade_name', 'o.legal_name', 'r.amount_paise', 'r.below_reserve', 'r.status', 'r.buyer_premium_paise', 'r.confirm_deadline', 'r.dealer_confirmed_at', 'r.completed_at'])
      .where('r.auction_id', '=', auctionId)
      .orderBy('r.created_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (!r) return null;
    return {
      id: r.id,
      dealer: r.trade_name ?? r.legal_name,
      amount_paise: Number(r.amount_paise),
      below_reserve: r.below_reserve,
      status: r.status,
      buyer_premium_paise: Number(r.buyer_premium_paise),
      confirm_deadline: r.confirm_deadline.toISOString(),
      dealer_confirmed_at: r.dealer_confirmed_at?.toISOString() ?? null,
      completed_at: r.completed_at?.toISOString() ?? null,
    };
  }

  // ================================================================ dealer portal
  private async dealerOrg(actor: Actor): Promise<string> {
    const m = await this.db.selectFrom('identity.organisation_members').select('organisation_id').where('user_id', '=', actor.userId).executeTakeFirst();
    if (!m || !this.authz.can(actor, 'auction.bid.place', { organisationId: m.organisation_id })) throw Errors.forbidden('Only active dealers can do this');
    return m.organisation_id;
  }

  async dealerList(actor: Actor): Promise<DealerAuctionView[]> {
    const org = await this.dealerOrg(actor);
    const rows = await this.db
      .selectFrom('auction.auctions as a')
      .innerJoin('auction.auction_invitations as i', (j) => j.onRef('i.auction_id', '=', 'a.id').on('i.dealer_org_id', '=', org))
      .select('a.id')
      .where((eb) =>
        eb.or([
          eb('a.status', 'in', ['scheduled', 'live', 'closed', 'awaiting_seller']),
          eb.exists(eb.selectFrom('auction.auction_results as r').select('r.id').whereRef('r.auction_id', '=', 'a.id').where('r.dealer_org_id', '=', org)),
        ]),
      )
      .orderBy('a.end_at')
      .limit(100)
      .execute();
    return Promise.all(rows.map((r) => this.dealerView(actor, r.id, org)));
  }

  /** Only this dealer's own bid and whether it is currently the highest: never other dealers' amounts or names. */
  async dealerView(actor: Actor, id: string, orgId?: string): Promise<DealerAuctionView> {
    const org = orgId ?? (await this.dealerOrg(actor));
    const a = await this.db
      .selectFrom('auction.auctions as a')
      .innerJoin('auction.auction_invitations as i', (j) => j.onRef('i.auction_id', '=', 'a.id').on('i.dealer_org_id', '=', org))
      .innerJoin('vehicle.vehicles as v', 'v.id', 'a.vehicle_id')
      .innerJoin('vehicle.cities as c', 'c.id', 'a.city_id')
      .innerJoin('inspection.inspection_reports as rep', 'rep.id', 'a.inspection_report_id')
      .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
      .leftJoin('vehicle.models as md', 'md.id', 'v.model_id')
      .select([
        'a.id',
        'a.auction_number',
        'a.status',
        'a.vehicle_id',
        'a.case_id',
        'a.inventory_unit_id',
        'a.start_price_paise',
        'a.min_increment_paise',
        'a.start_at',
        'a.end_at',
        'a.decision_deadline',
        'a.city_id',
        'c.name as city',
        'v.mfg_year',
        'v.fuel',
        'v.transmission',
        'mk.name as make',
        'md.name as model',
        'rep.inspection_id',
        'rep.public_payload',
        'rep.overall_score',
        sql<Date>`now()`.as('server_time'),
      ])
      .where('a.id', '=', id)
      .executeTakeFirst();
    if (!a) throw Errors.notFound('Auction');
    const [mine, top, result, km, photos] = await Promise.all([
      this.db.selectFrom('auction.bids').select(['amount_paise']).where('auction_id', '=', id).where('dealer_org_id', '=', org).where('status', 'in', ['active', 'won']).executeTakeFirst(),
      this.topBid(this.db, id),
      this.db.selectFrom('auction.auction_results').selectAll().where('auction_id', '=', id).where('dealer_org_id', '=', org).where('status', '<>', 'defaulted').executeTakeFirst(),
      this.vehicles.latestKm(this.db, a.vehicle_id),
      this.dealerPhotos(a.inspection_id),
    ]);
    const myBid = mine ? Number(mine.amount_paise) : null;
    const pickup = a.inventory_unit_id
      ? await this.db
          .selectFrom('inventory.inventory_units as u')
          .innerJoin('vehicle.hubs as h', 'h.id', 'u.hub_id')
          .select(['h.name', 'h.address'])
          .where('u.id', '=', a.inventory_unit_id)
          .executeTakeFirst()
      : null;
    const p = a.public_payload as { sections?: { code: string; label: string; score: number }[]; red_flags?: string[] };
    return {
      id: a.id,
      auction_number: a.auction_number,
      title: [a.mfg_year, a.make, a.model].filter(Boolean).join(' ') || 'Car',
      year: a.mfg_year,
      km,
      fuel: a.fuel,
      transmission: a.transmission,
      city: a.city,
      status: a.status,
      start_price_paise: Number(a.start_price_paise),
      min_increment_paise: Number(a.min_increment_paise),
      start_at: a.start_at.toISOString(),
      end_at: a.end_at.toISOString(),
      decision_deadline: a.decision_deadline.toISOString(),
      my_bid_paise: myBid,
      my_rank: myBid === null || !top ? null : top.dealer_org_id === org ? 'highest' : 'not_highest',
      min_next_bid_paise: minimumBid(Number(a.start_price_paise), Number(a.min_increment_paise), myBid),
      photos,
      report: { overall_score: Number(a.overall_score), sections: p.sections ?? [], red_flags: p.red_flags ?? [] },
      award: result
        ? {
            amount_paise: Number(result.amount_paise),
            buyer_premium_paise: Number(result.buyer_premium_paise),
            confirm_deadline: result.confirm_deadline.toISOString(),
            confirmed: !!result.dealer_confirmed_at,
            pickup: pickup ? `${pickup.name}${pickup.address ? `, ${pickup.address}` : ''}` : 'Seller location (our team will share details after confirmation)',
          }
        : null,
      server_time: new Date(a.server_time).toISOString(),
    };
  }

  /** Inspection photos via short-lived signed URLs (documents, plates and keys excluded). */
  private async dealerPhotos(inspectionId: string) {
    const rows = await this.db
      .selectFrom('inspection.inspection_media as im')
      .innerJoin('media.media_objects as m', 'm.id', 'im.media_id')
      .select(['m.bucket', 'm.object_key', 'im.shot_code', 'im.item_code'])
      .where('im.inspection_id', '=', inspectionId)
      .where('m.status', 'in', ['uploaded', 'processed'])
      .where('m.mime', 'like', 'image/%')
      .orderBy('im.captured_at')
      .limit(30)
      .execute();
    const visible = rows.filter((r) => !r.shot_code || !NON_PUBLIC_SHOTS.includes(r.shot_code));
    return Promise.all(visible.map(async (r) => ({ url: await this.storage.presignDownload(r.bucket, r.object_key, 15 * 60), label: (r.shot_code ?? r.item_code ?? 'photo').replace(/_/g, ' ') })));
  }

  async placeBid(actor: Actor, id: string, amountPaise: number, idempotencyKey: string | undefined, meta: RequestMeta): Promise<DealerAuctionView> {
    const org = await this.dealerOrg(actor);
    await this.db.transaction().execute(async (trx) => {
      // Serialise bids per auction; time comes from the database inside this transaction.
      const a = await trx
        .selectFrom('auction.auctions')
        .select(['id', 'status', 'start_at', 'end_at', 'start_price_paise', 'min_increment_paise', 'city_id', sql<Date>`clock_timestamp()`.as('now')])
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      const invited = a && (await trx.selectFrom('auction.auction_invitations').select('dealer_org_id').where('auction_id', '=', id).where('dealer_org_id', '=', org).executeTakeFirst());
      if (!a || !invited) throw Errors.notFound('Auction');
      if (idempotencyKey) {
        const replay = await trx.selectFrom('auction.bids').select('id').where('auction_id', '=', id).where('dealer_org_id', '=', org).where('idempotency_key', '=', idempotencyKey).executeTakeFirst();
        if (replay) return;
      }
      const [f] = await dealerFacts(trx, [org]);
      const reasons = dealerIneligibility({ ...f!.facts, openAwards: 0 }, a.city_id);
      if (reasons.length) throw new AppError('DEALER_NOT_ELIGIBLE', 403, reasons.join('; '));
      const own = await trx.selectFrom('auction.bids').select(['id', 'amount_paise']).where('auction_id', '=', id).where('dealer_org_id', '=', org).where('status', '=', 'active').executeTakeFirst();
      const rejection = bidRejection({
        now: new Date(a.now),
        startAt: a.start_at,
        endAt: a.end_at,
        status: a.status,
        startPricePaise: Number(a.start_price_paise),
        minIncrementPaise: Number(a.min_increment_paise),
        ownPreviousPaise: own ? Number(own.amount_paise) : null,
        amountPaise,
      });
      if (rejection) throw new AppError(rejection.code, rejection.code === 'AUCTION_NOT_LIVE' ? 409 : 422, rejection.message);
      if (own) await trx.updateTable('auction.bids').set({ status: 'outbid' }).where('id', '=', own.id).execute();
      const bid = await trx
        .insertInto('auction.bids')
        .values({ auction_id: id, dealer_org_id: org, placed_by_user_id: actor.userId, amount_paise: amountPaise, idempotency_key: idempotencyKey ?? null })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.bid_placed', entityType: 'auction', entityId: id, after: { bid_id: bid.id, amount_paise: amountPaise }, meta });
    });
    return this.dealerView(actor, id, org);
  }

  async confirmWin(actor: Actor, id: string, meta: RequestMeta): Promise<DealerAuctionView> {
    const org = await this.dealerOrg(actor);
    await this.db.transaction().execute(async (trx) => {
      const r = await trx
        .selectFrom('auction.auction_results')
        .select(['id', 'dealer_confirmed_at', sql<boolean>`confirm_deadline <= now()`.as('late')])
        .where('auction_id', '=', id)
        .where('dealer_org_id', '=', org)
        .where('status', '=', 'awarded')
        .forUpdate()
        .executeTakeFirst();
      if (!r) throw Errors.notFound('Award');
      if (r.dealer_confirmed_at) return;
      if (r.late) throw new AppError('OFFER_EXPIRED', 410, 'The confirmation window has passed');
      await trx.updateTable('auction.auction_results').set({ dealer_confirmed_at: new Date(), dealer_confirmed_by: actor.userId, version: sql`version + 1` }).where('id', '=', r.id).execute();
      await this.tasks.create(trx, { type: 'auction_handover', entityType: 'auction', entityId: id, title: 'Dealer confirmed: arrange handover and payment proof', dueInMinutes: 48 * 60, priority: 1 });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.win_confirmed', entityType: 'auction', entityId: id, meta });
    });
    return this.dealerView(actor, id, org);
  }

  // ================================================================ seller (Route 2)
  private async sellerAuction(actor: Actor, id: string) {
    const a = await this.db
      .selectFrom('auction.auctions as a')
      .innerJoin('acquisition.acquisition_cases as c', 'c.id', 'a.case_id')
      .innerJoin('identity.parties as p', 'p.id', 'c.seller_party_id')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'a.vehicle_id')
      .select(['a.id', 'a.auction_number', 'a.status', 'a.end_at', 'a.decision_deadline', 'a.reserve_price_paise', 'p.user_id', 'v.registration_normalized'])
      .where('a.id', '=', id)
      .executeTakeFirst();
    if (!a || a.user_id !== actor.userId || a.status === 'draft') throw Errors.notFound('Auction');
    return a;
  }

  async sellerView(actor: Actor, id: string): Promise<SellerAuctionView> {
    const a = await this.sellerAuction(actor, id);
    const [count, top, result] = await Promise.all([
      this.db.selectFrom('auction.bids').select(sql<number>`count(distinct dealer_org_id)::int`.as('n')).where('auction_id', '=', id).executeTakeFirstOrThrow(),
      this.topBid(this.db, id),
      this.db.selectFrom('auction.auction_results').select(['amount_paise', 'status']).where('auction_id', '=', id).where('status', '<>', 'defaulted').executeTakeFirst(),
    ]);
    const showTop = ['awaiting_seller', 'awarded', 'completed'].includes(a.status);
    const topAmount = showTop && top ? Number(top.amount_paise) : null;
    return {
      id: a.id,
      auction_number: a.auction_number,
      registration: a.registration_normalized,
      status: a.status,
      end_at: a.end_at.toISOString(),
      decision_deadline: a.decision_deadline.toISOString(),
      bids_received: ['scheduled', 'live'].includes(a.status) ? 0 : Number(count.n),
      top_bid_paise: result ? Number(result.amount_paise) : topAmount,
      below_reserve: topAmount !== null && a.reserve_price_paise !== null && topAmount < Number(a.reserve_price_paise),
      result: result ? { amount_paise: Number(result.amount_paise), status: result.status } : null,
    };
  }

  async sellerList(actor: Actor): Promise<SellerAuctionView[]> {
    const rows = await this.db
      .selectFrom('auction.auctions as a')
      .innerJoin('acquisition.acquisition_cases as c', 'c.id', 'a.case_id')
      .innerJoin('identity.parties as p', 'p.id', 'c.seller_party_id')
      .select('a.id')
      .where('p.user_id', '=', actor.userId)
      .where('a.status', '<>', 'draft')
      .orderBy('a.created_at', 'desc')
      .limit(20)
      .execute();
    return Promise.all(rows.map((r) => this.sellerView(actor, r.id)));
  }

  async requestDecisionCode(actor: Actor, id: string, meta: RequestMeta): Promise<OtpRequestResult> {
    const a = await this.sellerAuction(actor, id);
    if (a.status !== 'awaiting_seller') throw Errors.invalidTransition(a.status, 'award');
    return this.otp.requestAction(actor.userId, `auction.accept:${id}`, meta);
  }

  /** Seller accepts the top bid with a step-up OTP bound to this auction, before the decision deadline (DB time). */
  async sellerAccept(actor: Actor, id: string, confirmation: { challenge_id: string; code: string }, meta: RequestMeta): Promise<SellerAuctionView> {
    await this.sellerAuction(actor, id);
    await this.otp.verifyAction(actor.userId, `auction.accept:${id}`, confirmation.challenge_id, confirmation.code);
    const error = await this.db.transaction().execute(async (trx) => {
      const a = await this.lock(trx, id);
      const [{ late }] = (await sql<{ late: boolean }>`select ${a.decision_deadline}::timestamptz <= now() as late`.execute(trx)).rows as [{ late: boolean }];
      if (a.status === 'awaiting_seller' && late) {
        await this.endWithoutSale(trx, a, 'decision_expired', null, 'Seller decision window passed');
        return new AppError('OFFER_EXPIRED', 410, 'The decision window has passed. Our team will contact you.');
      }
      await this.decide(trx, a, true, actor.userId, meta);
      return null;
    });
    if (error) throw error;
    return this.sellerView(actor, id);
  }

  async sellerReject(actor: Actor, id: string, meta: RequestMeta): Promise<SellerAuctionView> {
    await this.sellerAuction(actor, id);
    await this.db.transaction().execute(async (trx) => {
      const a = await this.lock(trx, id);
      await this.decide(trx, a, false, actor.userId, meta);
    });
    return this.sellerView(actor, id);
  }

  /** Award the top bid (or end without a sale). Premium is calculated now from the auction's rule and snapshotted. */
  private async decide(trx: Trx, a: AuctionRow, accept: boolean, decidedBy: string, meta: RequestMeta) {
    if (a.status !== 'awaiting_seller') throw Errors.invalidTransition(a.status, accept ? 'award' : 'seller_reject');
    if (!accept) {
      await this.endWithoutSale(trx, a, 'seller_reject', decidedBy, 'Seller rejected the top bid');
      await this.audit.record(trx, { actorUserId: decidedBy, action: 'auction.seller_rejected', entityType: 'auction', entityId: a.id, meta });
      return;
    }
    const top = await this.topBid(trx, a.id);
    if (!top) throw Errors.invalidTransition(a.status, 'award');
    const rule = await trx.selectFrom('finance.commission_rules').selectAll().where('id', '=', a.commission_rule_id).executeTakeFirstOrThrow();
    const commissionRule: CommissionRule = {
      id: rule.id,
      code: rule.code,
      version: rule.version,
      basis: rule.basis,
      slabs: rule.slabs as CommissionRule['slabs'],
      rate_bps: rule.rate_bps,
      flat_paise: rule.flat_paise === null ? null : Number(rule.flat_paise),
      min_paise: rule.min_paise === null ? null : Number(rule.min_paise),
      max_paise: rule.max_paise === null ? null : Number(rule.max_paise),
      gst_rate_bps: rule.gst_rate_bps,
    };
    const amount = Number(top.amount_paise);
    const premium = commissionFor(commissionRule, amount);
    const result = await trx
      .insertInto('auction.auction_results')
      .values({
        auction_id: a.id,
        winning_bid_id: top.id,
        dealer_org_id: top.dealer_org_id,
        amount_paise: amount,
        below_reserve: a.reserve_price_paise !== null && amount < Number(a.reserve_price_paise),
        seller_decided_by: decidedBy,
        confirm_deadline: new Date(Date.now() + a.confirm_hours * 3_600_000),
        buyer_premium_paise: premium,
        rule_snapshot: JSON.stringify(commissionRule),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx.updateTable('auction.bids').set({ status: 'won' }).where('id', '=', top.id).execute();
    await this.transitions.apply(trx, { machine: auctionMachine, table: ['auction', 'auctions'], id: a.id, event: 'award', actorUserId: decidedBy, metadata: { result_id: result.id } });
    await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: a.id, eventType: 'auction.awarded', payload: { auction_id: a.id, result_id: result.id, dealer_org_id: top.dealer_org_id } });
    await this.audit.record(trx, { actorUserId: decidedBy, action: 'auction.awarded', entityType: 'auction', entityId: a.id, after: { amount_paise: amount, buyer_premium_paise: premium }, meta });
  }

  // ================================================================ scheduler (worker job, every minute)
  /** Moves auctions along by the clock: go live, close, present/no-sale, decision expiry, winner default. */
  async tick(): Promise<{ live: number; closed: number; expired: number; defaulted: number }> {
    const out = { live: 0, closed: 0, expired: 0, defaulted: 0 };
    const starting = await this.db.selectFrom('auction.auctions').select('id').where('status', '=', 'scheduled').where('start_at', '<=', sql<Date>`now()`).where('end_at', '>', sql<Date>`now()`).execute();
    for (const r of starting) {
      await this.db.transaction().execute(async (trx) => {
        const a = await this.lock(trx, r.id);
        if (a.status === 'scheduled') {
          await this.transitions.apply(trx, { machine: auctionMachine, table: ['auction', 'auctions'], id: a.id, event: 'go_live', actorUserId: null });
          out.live++;
        }
      });
    }
    const ending = await this.db.selectFrom('auction.auctions').select('id').where('status', 'in', ['scheduled', 'live']).where('end_at', '<=', sql<Date>`now()`).execute();
    for (const r of ending) {
      await this.db.transaction().execute(async (trx) => {
        const a = await this.lock(trx, r.id);
        if (a.status !== 'scheduled' && a.status !== 'live') return;
        await this.transitions.apply(trx, { machine: auctionMachine, table: ['auction', 'auctions'], id: a.id, event: 'close', actorUserId: null });
        if (await this.topBid(trx, a.id)) {
          await this.transitions.apply(trx, { machine: auctionMachine, table: ['auction', 'auctions'], id: a.id, event: 'present', actorUserId: null });
          if (a.case_id) {
            await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: a.id, eventType: 'auction.seller_decision_needed', payload: { auction_id: a.id, case_id: a.case_id } });
          } else {
            await this.tasks.create(trx, { type: 'auction_stock_decision', entityType: 'auction', entityId: a.id, title: `${a.auction_number}: accept or reject the top bid for our stock car`, dueInMinutes: 12 * 60, priority: 1 });
          }
        } else {
          await this.transitions.apply(trx, { machine: auctionMachine, table: ['auction', 'auctions'], id: a.id, event: 'no_bids', actorUserId: null });
          await this.finishNoSale(trx, a, null, 'No bids');
        }
        out.closed++;
      });
    }
    const undecided = await this.db.selectFrom('auction.auctions').select('id').where('status', '=', 'awaiting_seller').where('decision_deadline', '<=', sql<Date>`now()`).execute();
    for (const r of undecided) {
      await this.db.transaction().execute(async (trx) => {
        const a = await this.lock(trx, r.id);
        if (a.status !== 'awaiting_seller') return;
        await this.endWithoutSale(trx, a, 'decision_expired', null, 'Seller decision window passed');
        out.expired++;
      });
    }
    const unconfirmed = await this.db
      .selectFrom('auction.auction_results')
      .select('auction_id')
      .where('status', '=', 'awarded')
      .where('dealer_confirmed_at', 'is', null)
      .where('confirm_deadline', '<=', sql<Date>`now()`)
      .execute();
    for (const r of unconfirmed) {
      try {
        await this.markDefault(null, r.auction_id, 'Winner did not confirm in time');
        out.defaulted++;
      } catch (err) {
        this.log.warn(`Default ${r.auction_id}: ${(err as Error).message}`);
      }
    }
    return out;
  }

  // ================================================================ helpers
  private async lock(trx: Trx, id: string): Promise<AuctionRow> {
    const a = await trx
      .selectFrom('auction.auctions')
      .select([
        'id',
        'auction_number',
        'status',
        'vehicle_id',
        'case_id',
        'inventory_unit_id',
        'route_decision_id',
        'city_id',
        'start_price_paise',
        'reserve_price_paise',
        'min_increment_paise',
        'start_at',
        'end_at',
        'decision_deadline',
        'confirm_hours',
        'commission_rule_id',
        'version',
      ])
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!a) throw Errors.notFound('Auction');
    return a;
  }

  /** Highest current bid (earliest wins a tie). */
  private async topBid(db: DbOrTrx, auctionId: string) {
    return db
      .selectFrom('auction.bids')
      .select(['id', 'dealer_org_id', 'amount_paise'])
      .where('auction_id', '=', auctionId)
      .where('status', '=', 'active')
      .orderBy('amount_paise', 'desc')
      .orderBy('placed_at')
      .limit(1)
      .executeTakeFirst();
  }

  private async endWithoutSale(trx: Trx, a: AuctionRow, event: AuctionEvent, actorUserId: string | null, reason: string) {
    await this.transitions.apply(trx, { machine: auctionMachine, table: ['auction', 'auctions'], id: a.id, event, actorUserId, reason });
    await this.finishNoSale(trx, a, actorUserId, reason);
  }

  /** No sale: bids lost, channel freed, stock back to ready, the seller's case returns to route decision. */
  private async finishNoSale(trx: Trx, a: AuctionRow, actorUserId: string | null, reason: string) {
    await trx.updateTable('auction.bids').set({ status: 'lost' }).where('auction_id', '=', a.id).where('status', '=', 'active').execute();
    await this.releaseVehicle(trx, a, actorUserId);
    if (a.case_id) {
      const c = await trx.selectFrom('acquisition.acquisition_cases').select('status').where('id', '=', a.case_id).forUpdate().executeTakeFirstOrThrow();
      if (c.status === 'route_active') await this.routing.endActiveRoute(trx, actorUserId, a.case_id, c.status, 'failed', `Auction ${a.auction_number}: ${reason}`);
    }
    await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: a.id, eventType: 'auction.no_sale', payload: { auction_id: a.id, reason } });
  }

  private async releaseVehicle(trx: Trx, a: AuctionRow, actorUserId: string | null) {
    await this.releaseLock(trx, a.id);
    if (a.inventory_unit_id) {
      const u = await trx.selectFrom('inventory.inventory_units').select('status').where('id', '=', a.inventory_unit_id).executeTakeFirstOrThrow();
      if (u.status === 'in_auction') {
        await this.transitions.apply(trx, { machine: inventoryUnitMachine, table: ['inventory', 'inventory_units'], id: a.inventory_unit_id, event: 'auction_ended', actorUserId });
      }
    }
  }

  private async releaseLock(trx: Trx, auctionId: string) {
    await trx.updateTable('vehicle.vehicle_channel_locks').set({ released_at: new Date() }).where('holder_type', '=', 'auction').where('holder_id', '=', auctionId).where('released_at', 'is', null).execute();
  }
}
