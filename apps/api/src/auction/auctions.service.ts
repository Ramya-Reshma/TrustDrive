import { policyFor } from '../common/category-policy';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { AuctionOpsView } from '@trust-drive/contracts';
import { acquisitionCaseMachine, AUCTION_POLICY, auctionMachine, dealerIneligibility, dealerMachine, inventoryUnitMachine } from '@trust-drive/domain';
import { sql } from 'kysely';
import { TRUST_DRIVE_PARTY_ID } from '../acquisition/purchase-orders.service';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, isUniqueViolation, type Db, type Trx } from '../db/database';
import { dealerFacts, eligibleDealers } from '../dealer/eligibility';
import { InvoicesService } from '../finance/invoices.service';
import { LedgerService } from '../finance/ledger.service';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { OpsTaskService } from '../ops/ops.module';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';
import { TransitionService } from '../platform/transition.service';
import { RegistrationService } from '../vehicle/registration.service';
import { VehicleService } from '../vehicle/vehicle.module';
import { AuctionCore } from './auction-core.service';
import { IntegrityService } from './integrity.service';
import { NegotiationService } from './negotiation.service';

export interface CreateAuctionInput {
  case_id?: string;
  inventory_unit_id?: string;
  format?: 'live' | 'sealed';
  start_price_paise: number;
  reserve_price_paise?: number;
  min_increment_paise?: number;
  start_at: string;
  duration_hours?: number;
  duration_minutes?: number;
  increment_ladder?: { belowPaise: number | null; stepPaise: number }[];
  scope?: 'city' | 'pan_india';
}

/**
 * Dealer auctions, ops side and clock (docs/architecture/03-lifecycle-and-routing.md §5). Invariants:
 *  - bids are validated against the database clock while the auction row is locked;
 *  - one current bid per dealer (partial unique index); history is kept, amounts are immutable;
 *  - no API response shows a dealer another dealer's identity or amount, nor the seller a dealer's identity;
 *  - one live auction / sales channel per vehicle; commission calculated once from the snapshotted rule.
 * Route 2 money flow (decision D3 default): the dealer pays the seller directly; Trust Drive invoices the
 * buyer's premium. Trust Drive stock sold this way is paid to Trust Drive.
 * Dealer portal: DealerAuctionsService. Seller decision: SellerAuctionsService. Shared internals: AuctionCore.
 */
@Injectable()
export class AuctionsService implements OnModuleInit {
  private readonly log = new Logger(AuctionsService.name);
  /** Set by PostWinService (which depends on this service) to avoid a circular constructor dependency. */
  postWinHook: { closeOnDefault(trx: Trx, resultId: string, actorUserId: string | null, reason: string): Promise<void> } | null = null;
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly transitions: TransitionService,
    private readonly ledger: LedgerService,
    private readonly vehicles: VehicleService,
    private readonly tasks: OpsTaskService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly invoices: InvoicesService,
    private readonly registration: RegistrationService,
    private readonly core: AuctionCore,
    private readonly negotiations: NegotiationService,
    private readonly integrity: IntegrityService,
  ) {}

  onModuleInit() {
    // A dealer who starts the free trial joins the auctions already scheduled or live in their cities.
    this.outbox.on('dealer.trial_started', async (e) => {
      const { organisation_id } = e.payload as { organisation_id: string };
      await this.inviteToOpenAuctions(organisation_id);
    });
  }

  /** Invites one dealer to every scheduled or live auction it is eligible for (same screening as at scheduling). */
  async inviteToOpenAuctions(orgId: string): Promise<number> {
    return this.db.transaction().execute(async (trx) => {
      const [f] = await dealerFacts(trx, [orgId]);
      if (!f) return 0;
      const open = await trx
        .selectFrom('auction.auctions as a')
        .select(['a.id', 'a.scope', 'a.city_id'])
        .where('a.status', 'in', ['scheduled', 'live'])
        .where(({ not, exists, selectFrom }) => not(exists(selectFrom('auction.auction_invitations as i').select('i.auction_id').whereRef('i.auction_id', '=', 'a.id').where('i.dealer_org_id', '=', orgId))))
        .execute();
      let n = 0;
      for (const a of open) {
        if (dealerIneligibility(f.facts, a.scope === 'pan_india' ? null : a.city_id).length) continue;
        const screen = await this.integrity.screenInvitations(trx, a.id, [orgId]);
        if (!screen.allowed.length) continue;
        await trx
          .insertInto('auction.auction_invitations')
          .values({ auction_id: a.id, dealer_org_id: orgId, eligibility_snapshot: JSON.stringify({ ...f.facts, owed_paise: f.owedPaise }) })
          .onConflict((oc) => oc.columns(['auction_id', 'dealer_org_id']).doNothing())
          .execute();
        n++;
      }
      return n;
    });
  }

  // ================================================================ ops
  async create(
    actor: Actor,
    input: CreateAuctionInput,
    meta: RequestMeta,
    extra: { runId?: string; previousAuctionId?: string; attemptNumber?: number; endOffsetSeconds?: number } = {},
  ): Promise<AuctionOpsView> {
    this.authz.require(actor, 'auction.manage');
    const id = await this.db.transaction().execute((trx) => this.createIn(trx, actor, input, meta, extra));
    return this.opsView(actor, id);
  }

  /** Creates a draft auction inside the caller's transaction (also used by runs and relaunches). */
  async createIn(trx: Trx, actor: Actor, input: CreateAuctionInput, meta: RequestMeta, extra: { runId?: string; previousAuctionId?: string; attemptNumber?: number; endOffsetSeconds?: number } = {}): Promise<string> {
    // The rules come from the category of the vehicle being sold.
    const source = input.case_id
      ? await trx.selectFrom('acquisition.acquisition_cases').select('vehicle_id').where('id', '=', input.case_id).executeTakeFirst()
      : await trx.selectFrom('inventory.inventory_units').select('vehicle_id').where('id', '=', input.inventory_unit_id!).executeTakeFirst();
    if (!source) throw Errors.notFound(input.case_id ? 'Case' : 'Stock unit');
    const rules = (await policyFor(trx, source.vehicle_id)).auction;
    const format = input.format ?? 'live';
    const startAt = new Date(input.start_at);
    if (startAt.getTime() < Date.now() - 5 * 60_000) throw Errors.validation('The start time is in the past');
    const minIncrement = input.min_increment_paise ?? 2_000_00;
    if (input.start_price_paise % rules.bidStepPaise !== 0 || minIncrement % rules.bidStepPaise !== 0) {
      throw Errors.validation('Prices must be whole thousands of rupees');
    }
    if (input.reserve_price_paise !== undefined && input.reserve_price_paise < input.start_price_paise) throw Errors.validation('The reserve cannot be below the start price');
    let endAt: Date;
    let hardEndAt: Date | null = null;
    if (format === 'live') {
      const minutes = input.duration_minutes ?? rules.live.defaultDurationMinutes;
      if (minutes < rules.live.minDurationMinutes || minutes > rules.live.maxDurationMinutes) {
        throw Errors.validation(`A live auction runs ${rules.live.minDurationMinutes}–${rules.live.maxDurationMinutes} minutes`);
      }
      // Cars in a run end a few minutes apart (staggered), each with its own full duration and hard stop.
      endAt = new Date(startAt.getTime() + minutes * 60_000 + (extra.endOffsetSeconds ?? 0) * 1000);
      hardEndAt = new Date(endAt.getTime() + rules.live.hardStopMinutes * 60_000);
    } else {
      if (!input.duration_hours) throw Errors.validation('A sealed auction needs duration_hours');
      endAt = new Date(startAt.getTime() + input.duration_hours * 3_600_000);
    }
    // Bidding is binding until the seller decides: 24 h after the latest possible end.
    const decisionDeadline = new Date((hardEndAt ?? endAt).getTime() + rules.sellerDecisionHours * 3_600_000);
    {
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
            min_increment_paise: minIncrement,
            start_at: startAt,
            end_at: endAt,
            decision_deadline: decisionDeadline,
            confirm_hours: rules.confirmHours,
            commission_rule_id: rule.id,
            created_by: actor.userId,
            format,
            hard_end_at: hardEndAt,
            max_extensions: rules.live.maxExtensions,
            extension_seconds: rules.live.extensionSeconds,
            increment_ladder: format === 'live' ? JSON.stringify(input.increment_ladder ?? rules.incrementLadder) : null,
            scope: input.scope ?? 'city',
            run_id: extra.runId ?? null,
            previous_auction_id: extra.previousAuctionId ?? null,
            attempt_number: extra.attemptNumber ?? 1,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        await this.transitions.recordInitial(trx, auctionMachine.name, a.id, 'draft', actor.userId);
        await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.created', entityType: 'auction', entityId: a.id, after: { ...input, ...extra }, meta });
        return a.id;
      } catch (err) {
        if (isUniqueViolation(err, 'auctions_live_vehicle_uq')) throw new AppError('INVALID_TRANSITION', 409, 'This car already has an open auction');
        throw err;
      }
    }
  }

  /** Freezes the invitation list (eligible dealers now) and takes the vehicle's sales-channel lock. */
  async schedule(actor: Actor, id: string, version: number, meta: RequestMeta): Promise<AuctionOpsView> {
    this.authz.require(actor, 'auction.manage');
    await this.db.transaction().execute(async (trx) => {
      const a = await this.core.lock(trx, id);
      const regBlock = await this.registration.saleBlocker(trx, a.vehicle_id);
      if (regBlock) throw new AppError('REGISTRATION_BLOCKED', 409, regBlock);
      const eligible = await eligibleDealers(trx, a.scope === 'pan_india' ? null : a.city_id);
      // Dealers linked to the seller are left out (and flagged); a shared PAN or GSTIN only raises a flag for review.
      const screen = await this.integrity.screenInvitations(trx, id, eligible.map((d) => d.orgId));
      const dealers = eligible.filter((d) => screen.allowed.includes(d.orgId));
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
      const a = await this.core.lock(trx, id);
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
      await trx.updateTable('auction.proxy_bids').set({ status: 'closed', updated_at: sql<Date>`clock_timestamp()` }).where('auction_id', '=', id).where('status', '=', 'active').execute();
      if (wasScheduled) await this.core.releaseVehicle(trx, a, actor.userId);
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.cancelled', entityType: 'auction', entityId: id, after: { reason: input.reason }, meta });
    });
    return this.opsView(actor, id);
  }

  /** Trust Drive is the seller of its own stock: ops accepts or rejects the top bid. */
  async decideForStock(actor: Actor, id: string, accept: boolean, meta: RequestMeta): Promise<AuctionOpsView> {
    this.authz.require(actor, 'auction.manage');
    this.authz.require(actor, 'commerce.sale.manage');
    await this.db.transaction().execute(async (trx) => {
      const a = await this.core.lock(trx, id);
      if (!a.inventory_unit_id) throw Errors.forbidden('The seller decides on their own car');
      await this.core.decide(trx, a, accept, actor.userId, meta);
    });
    return this.opsView(actor, id);
  }

  /** Winner did not confirm/complete: penalty from the deposit, a strike, and the next bidder goes to the seller. */
  async markDefault(actor: Actor | null, id: string, reason: string, meta?: RequestMeta) {
    if (actor) this.authz.require(actor, 'auction.manage');
    await this.db.transaction().execute(async (trx) => {
      const a = await this.core.lock(trx, id);
      if (a.status !== 'awarded') throw Errors.invalidTransition(a.status, 'winner_defaulted');
      const r = await trx.selectFrom('auction.auction_results').selectAll().where('auction_id', '=', id).where('status', '=', 'awarded').executeTakeFirstOrThrow();
      await trx.updateTable('auction.auction_results').set({ status: 'defaulted', version: sql`version + 1` }).where('id', '=', r.id).execute();
      await trx.updateTable('auction.bids').set({ status: 'void' }).where('id', '=', r.winning_bid_id).execute();
      // Live auctions: close the post-win journey, take back a stock sale posted at payment time.
      await this.postWinHook?.closeOnDefault(trx, r.id, actor?.userId ?? null, reason);

      const rules = (await policyFor(trx, a.vehicle_id)).auction;
      const [f] = await dealerFacts(trx, [r.dealer_org_id]);
      const penalty = Math.min(rules.defaultPenaltyPaise, Math.max(0, f!.facts.depositHeldPaise));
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
      if (penalty > 0) {
        const [after] = await dealerFacts(trx, [r.dealer_org_id]);
        if (after && after.facts.depositHeldPaise < after.facts.depositRequiredPaise) {
          await this.outbox.add(trx, { aggregateType: 'dealer', aggregateId: r.dealer_org_id, eventType: 'dealer.deposit_low', payload: { organisation_id: r.dealer_org_id } });
        }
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
      const next = await this.core.topBid(trx, id);
      if (next) {
        await this.transitions.apply(trx, {
          machine: auctionMachine,
          table: ['auction', 'auctions'],
          id,
          event: 'winner_defaulted',
          actorUserId: actor?.userId ?? null,
          reason,
          set: { decision_deadline: new Date(Date.now() + rules.sellerDecisionHours * 3_600_000) },
        });
      } else {
        await this.core.endWithoutSale(trx, a, 'no_bids', actor?.userId ?? null, 'Winner defaulted and no other bids');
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
      const a = await this.core.lock(trx, id);
      const r = await trx.selectFrom('auction.auction_results').selectAll().where('auction_id', '=', id).where('status', '=', 'awarded').executeTakeFirst();
      if (!r) throw Errors.invalidTransition(a.status, 'complete');
      if (!r.dealer_confirmed_at) throw new AppError('INVALID_TRANSITION', 409, 'The winning dealer has not confirmed the purchase yet');
      await this.completeIn(trx, a, r, actor.userId, { handover_km: input.handover_km, payment_reference: input.payment_reference, expectedVersion: input.version }, meta);
    });
    return this.opsView(actor, id);
  }

  /**
   * Completion inside the caller's transaction (ops "complete" for sealed auctions, delivery for live ones): the
   * buyer's premium is posted and invoiced, ownership moves (which opens the RTO transfer with the dealer as new
   * owner), stock revenue and cost of sale are posted. Every posting is idempotent per result.
   */
  async completeIn(
    trx: Trx,
    a: Awaited<ReturnType<AuctionCore['lock']>>,
    r: { id: string; dealer_org_id: string; amount_paise: number; buyer_premium_paise: number },
    actorUserId: string,
    input: { handover_km: number; payment_reference: string; expectedVersion?: number },
    meta: RequestMeta,
  ): Promise<void> {
    const id = a.id;
    const actor = { userId: actorUserId };
    {
      const now = new Date();
      await this.transitions.apply(trx, { machine: auctionMachine, table: ['auction', 'auctions'], id, event: 'complete', actorUserId: actor.userId, expectedVersion: input.expectedVersion });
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
      await this.core.releaseLock(trx, id);
      await this.tasks.closeOpen(trx, id, ['auction_handover'], actor.userId);
      await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: id, eventType: 'auction.completed', payload: { auction_id: id, result_id: r.id } });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.completed', entityType: 'auction', entityId: id, after: input, meta });
    }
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
    const serverTime = await sql<{ t: Date }>`select clock_timestamp() as t`.execute(this.db);
    const [bids, invited, result] = await Promise.all([
      this.db
        .selectFrom('auction.bids as b')
        .innerJoin('identity.organisations as o', 'o.id', 'b.dealer_org_id')
        .select(['o.trade_name', 'o.legal_name', 'b.amount_paise', 'b.placed_at', 'b.status', 'b.source'])
        .where('b.auction_id', '=', id)
        .orderBy('b.amount_paise', 'desc')
        .orderBy('b.placed_at')
        .execute(),
      this.db.selectFrom('auction.auction_invitations').select(sql<number>`count(*)::int`.as('n')).where('auction_id', '=', id).executeTakeFirstOrThrow(),
      this.core.resultView(this.db, id),
    ]);
    return {
      id: a.id,
      auction_number: a.auction_number,
      format: a.format,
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
      hard_end_at: a.hard_end_at?.toISOString() ?? null,
      extension_count: a.extension_count,
      max_extensions: a.max_extensions,
      increment_ladder: (a.increment_ladder as { belowPaise: number | null; stepPaise: number }[] | null) ?? null,
      scope: a.scope,
      run_id: a.run_id,
      attempt_number: a.attempt_number,
      previous_auction_id: a.previous_auction_id,
      closed_at: a.closed_at?.toISOString() ?? null,
      decision_deadline: a.decision_deadline.toISOString(),
      invited: Number(invited.n),
      bids: bids.map((b) => ({ dealer: b.trade_name ?? b.legal_name, amount_paise: Number(b.amount_paise), placed_at: b.placed_at.toISOString(), status: b.status, source: b.source })),
      result,
      server_time: new Date(serverTime.rows[0]!.t).toISOString(),
      version: a.version,
    };
  }

  // ================================================================ close loop (worker, every few seconds)
  /**
   * Starts auctions whose start time has come and closes those whose end has passed. Safe to run as often as
   * you like, from several workers at once: every step locks the auction row and re-checks its status and its
   * end time against the database clock (anti-sniping may have moved the end since the list was read).
   * Lateness is never decided here: a bid at or after end_at is refused by the bid transaction itself, so a
   * delayed or stopped loop cannot let a late bid in.
   */
  async closeDue(): Promise<{ live: number; closed: number }> {
    const out = { live: 0, closed: 0 };
    const starting = await this.db.selectFrom('auction.auctions').select('id').where('status', '=', 'scheduled').where('start_at', '<=', sql<Date>`clock_timestamp()`).where('end_at', '>', sql<Date>`clock_timestamp()`).execute();
    for (const r of starting) {
      await this.db.transaction().execute(async (trx) => {
        const a = await this.core.lock(trx, r.id);
        if (a.status === 'scheduled') {
          await this.transitions.apply(trx, { machine: auctionMachine, table: ['auction', 'auctions'], id: a.id, event: 'go_live', actorUserId: null });
          await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: a.id, eventType: 'auction.went_live', payload: { auction_id: a.id, case_id: a.case_id } });
          out.live++;
        }
      });
    }
    const ending = await this.db.selectFrom('auction.auctions').select('id').where('status', 'in', ['scheduled', 'live']).where('end_at', '<=', sql<Date>`clock_timestamp()`).execute();
    for (const r of ending) {
      await this.db.transaction().execute(async (trx) => {
        const a = await this.core.lock(trx, r.id);
        if (a.status !== 'scheduled' && a.status !== 'live') return;
        const [{ over }] = (await sql<{ over: boolean }>`select ${a.end_at}::timestamptz <= clock_timestamp() as over`.execute(trx)).rows as [{ over: boolean }];
        if (!over) return; // extended by a late-moment bid
        await this.transitions.apply(trx, { machine: auctionMachine, table: ['auction', 'auctions'], id: a.id, event: 'close', actorUserId: null, set: { closed_at: sql`clock_timestamp()` } });
        await trx.updateTable('auction.proxy_bids').set({ status: 'closed', updated_at: sql<Date>`clock_timestamp()` }).where('auction_id', '=', a.id).where('status', '=', 'active').execute();
        const topBid = await this.core.topBid(trx, a.id);
        if (topBid && a.reserve_price_paise !== null && Number(topBid.amount_paise) < Number(a.reserve_price_paise)) {
          // Below the seller's target: negotiate instead of going straight to the seller (ADR 0017).
          await this.transitions.apply(trx, { machine: auctionMachine, table: ['auction', 'auctions'], id: a.id, event: 'below_reserve', actorUserId: null });
          await this.negotiations.start(trx, a, Number(topBid.amount_paise));
        } else if (topBid) {
          await this.transitions.apply(trx, { machine: auctionMachine, table: ['auction', 'auctions'], id: a.id, event: 'present', actorUserId: null });
          if (a.case_id) {
            await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: a.id, eventType: 'auction.seller_decision_needed', payload: { auction_id: a.id, case_id: a.case_id } });
          } else {
            await this.tasks.create(trx, { type: 'auction_stock_decision', entityType: 'auction', entityId: a.id, title: `${a.auction_number}: accept or reject the top bid for our stock car`, dueInMinutes: 12 * 60, priority: 1 });
          }
        } else {
          await this.transitions.apply(trx, { machine: auctionMachine, table: ['auction', 'auctions'], id: a.id, event: 'no_bids', actorUserId: null });
          await this.core.finishNoSale(trx, a, null, 'No bids');
        }
        out.closed++;
      });
    }
    return out;
  }

  // ================================================================ scheduler (worker job, every minute)
  /** Moves auctions along by the clock: go live, close, present/no-sale, decision expiry, winner default. */
  async tick(): Promise<{ live: number; closed: number; expired: number; defaulted: number }> {
    const out = { live: 0, closed: 0, expired: 0, defaulted: 0 };
    const c = await this.closeDue();
    out.live = c.live;
    out.closed = c.closed;
    const undecided = await this.db.selectFrom('auction.auctions').select('id').where('status', '=', 'awaiting_seller').where('decision_deadline', '<=', sql<Date>`now()`).execute();
    for (const r of undecided) {
      await this.db.transaction().execute(async (trx) => {
        const a = await this.core.lock(trx, r.id);
        if (a.status !== 'awaiting_seller') return;
        const asked = await this.negotiations.askedOf(trx, a.id);
        if (asked) {
          // The seller did not answer a negotiated offer: back to the desk, not the end of the car's auction.
          await this.negotiations.sellerDeclined(trx, a, asked, null, 'seller_no_answer');
        } else {
          await this.core.endWithoutSale(trx, a, 'decision_expired', null, 'Seller decision window passed');
        }
        out.expired++;
      });
    }
    await this.negotiations.sweep();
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
  }}
