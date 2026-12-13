import { policyFor } from '../common/category-policy';
import { Inject, Injectable } from '@nestjs/common';
import type { DealerCounterOfferView, NegotiationEventView, NegotiationView } from '@trust-drive/contracts';
import { AUCTION_POLICY, auctionMachine, negotiationMachine, type NegotiationEvent } from '@trust-drive/domain';
import { sql } from 'kysely';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, type Db, type Trx } from '../db/database';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { OpsTaskService } from '../ops/ops.module';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';
import { TransitionService } from '../platform/transition.service';
import { AuctionCore, type AuctionRow } from './auction-core.service';

type NegRow = {
  id: string;
  auction_id: string;
  status: 'open' | 'countered' | 'seller_asked' | 'pending_approval' | 'agreed' | 'failed';
  top_bid_paise: number;
  reserve_price_paise: number;
  deadline: Date;
  offer_rank: number | null;
  offer_bid_id: string | null;
  offer_dealer_org_id: string | null;
  offer_amount_paise: number | null;
  offer_deadline: Date | null;
  proposed_by: string | null;
  version: number;
};

/**
 * Below-reserve negotiation (ADR 0017). When bidding ends with the top bid under the seller's reserve, the auction waits
 * in `negotiation` instead of going to the seller. Staff may: ask the seller to accept a bid, send a counter-price to
 * one of the top three dealers (who answer within 2 hours), or (for our own stock) propose accepting a bid. Anything
 * agreed below the reserve needs a second staff member's approval (unless SINGLE_OPERATOR_MODE). Every step is an
 * append-only event; the whole negotiation has a deadline (24 h). Seller and dealer never learn who the other is.
 */
@Injectable()
export class NegotiationService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly transitions: TransitionService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly tasks: OpsTaskService,
    private readonly core: AuctionCore,
  ) {}

  // ---------------------------------------------------------------- start (called by the close loop)
  /** Top bid below the reserve: open the negotiation inside the closing transaction. */
  async start(trx: Trx, a: AuctionRow, topBidPaise: number): Promise<void> {
    const rules = (await policyFor(trx, a.vehicle_id)).auction;
    const n = await trx
      .insertInto('auction.negotiations')
      .values({ auction_id: a.id, top_bid_paise: topBidPaise, reserve_price_paise: Number(a.reserve_price_paise), deadline: sql<Date>`now() + ${rules.negotiationHours}::int * interval '1 hour'` })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.log(trx, n.id, { event: 'negotiation_started', actorType: 'system', amountPaise: topBidPaise, note: 'Top bid is below the reserve' });
    await this.tasks.create(trx, { type: 'auction_negotiation', entityType: 'auction', entityId: a.id, title: `${a.auction_number}: top bid is below the reserve. Negotiate`, dueInMinutes: rules.negotiationHours * 60, priority: 1 });
    await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: a.id, eventType: 'auction.negotiation_started', payload: { auction_id: a.id, case_id: a.case_id } });
  }

  // ---------------------------------------------------------------- views
  async list(actor: Actor, openOnly = true): Promise<NegotiationView[]> {
    this.authz.require(actor, 'auction.negotiate');
    let q = this.db.selectFrom('auction.negotiations').select('auction_id');
    if (openOnly) q = q.where('status', 'not in', ['agreed', 'failed']);
    const rows = await q.orderBy('deadline').limit(100).execute();
    return Promise.all(rows.map((r) => this.view(actor, r.auction_id)));
  }

  async view(actor: Actor, auctionId: string): Promise<NegotiationView> {
    this.authz.require(actor, 'auction.negotiate');
    const n = await this.db.selectFrom('auction.negotiations').selectAll().where('auction_id', '=', auctionId).executeTakeFirst();
    if (!n) throw Errors.notFound('Negotiation');
    const [a, cands, events, offerDealer, proposer] = await Promise.all([
      this.db
        .selectFrom('auction.auctions as a')
        .innerJoin('vehicle.vehicles as v', 'v.id', 'a.vehicle_id')
        .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
        .leftJoin('vehicle.models as md', 'md.id', 'v.model_id')
        .select(['a.auction_number', 'v.mfg_year', 'mk.name as make', 'md.name as model'])
        .where('a.id', '=', auctionId)
        .executeTakeFirstOrThrow(),
      this.candidates(this.db, auctionId),
      this.db
        .selectFrom('auction.negotiation_events as e')
        .leftJoin('identity.organisations as o', 'o.id', 'e.dealer_org_id')
        .leftJoin('identity.users as u', 'u.id', 'e.actor_user_id')
        .select(['e.event', 'e.actor_type', 'u.name as actor', 'o.trade_name', 'o.legal_name', 'e.amount_paise', 'e.note', 'e.occurred_at'])
        .where('e.negotiation_id', '=', n.id)
        .orderBy('e.occurred_at')
        .execute(),
      n.offer_dealer_org_id ? this.db.selectFrom('identity.organisations').select(['trade_name', 'legal_name']).where('id', '=', n.offer_dealer_org_id).executeTakeFirst() : null,
      n.proposed_by ? this.db.selectFrom('identity.users').select('name').where('id', '=', n.proposed_by).executeTakeFirst() : null,
    ]);
    const evs: NegotiationEventView[] = events.map((e) => ({ event: e.event, actor_type: e.actor_type, actor: e.actor, dealer: e.trade_name ?? e.legal_name ?? null, amount_paise: e.amount_paise === null ? null : Number(e.amount_paise), note: e.note, occurred_at: e.occurred_at.toISOString() }));
    return {
      id: n.id,
      auction_id: auctionId,
      auction_number: a.auction_number,
      title: [a.mfg_year, a.make, a.model].filter(Boolean).join(' ') || 'Car',
      status: n.status,
      top_bid_paise: Number(n.top_bid_paise),
      reserve_price_paise: Number(n.reserve_price_paise),
      gap_paise: Number(n.reserve_price_paise) - Number(n.top_bid_paise),
      deadline: n.deadline.toISOString(),
      offer: n.offer_dealer_org_id && ['countered', 'seller_asked', 'pending_approval'].includes(n.status) ? { rank: n.offer_rank ?? 0, dealer: offerDealer?.trade_name ?? offerDealer?.legal_name ?? '', amount_paise: Number(n.offer_amount_paise), deadline: n.offer_deadline?.toISOString() ?? null } : null,
      proposed_by: proposer?.name ?? (n.proposed_by ? 'Staff' : null),
      candidates: cands.map((c) => ({ rank: c.rank, dealer: c.dealer, amount_paise: c.amount_paise })),
      events: evs,
      version: n.version,
    };
  }

  /** The top three dealers by their current bid (one bid per dealer). Staff only: names. */
  private async candidates(db: Db | Trx, auctionId: string) {
    const car = await db.selectFrom('auction.auctions').select('vehicle_id').where('id', '=', auctionId).executeTakeFirstOrThrow();
    const rows = await db
      .selectFrom('auction.bids as b')
      .innerJoin('identity.organisations as o', 'o.id', 'b.dealer_org_id')
      .select(['b.id', 'b.dealer_org_id', 'b.amount_paise', 'o.trade_name', 'o.legal_name'])
      .where('b.auction_id', '=', auctionId)
      .where('b.status', '=', 'active')
      .orderBy('b.amount_paise', 'desc')
      .orderBy('b.placed_at')
      .limit((await policyFor(db, car.vehicle_id)).auction.negotiationMaxDealers)
      .execute();
    return rows.map((r, i) => ({ rank: i + 1, bidId: r.id, orgId: r.dealer_org_id, dealer: r.trade_name ?? r.legal_name, amount_paise: Number(r.amount_paise) }));
  }

  // ---------------------------------------------------------------- staff actions
  private async lock(trx: Trx, actor: Actor | null, auctionId: string, version?: number) {
    const a = await this.core.lock(trx, auctionId);
    const n = (await trx.selectFrom('auction.negotiations').selectAll().where('auction_id', '=', auctionId).forUpdate().executeTakeFirst()) as NegRow | undefined;
    if (!n) throw Errors.notFound('Negotiation');
    if (version !== undefined && n.version !== version) throw Errors.versionConflict(n.version);
    void actor;
    return { a, n };
  }

  private async step(trx: Trx, n: NegRow, event: NegotiationEvent, actorUserId: string | null, set: Record<string, unknown> = {}, reason?: string) {
    await this.transitions.apply(trx, { machine: negotiationMachine, table: ['auction', 'negotiations'], id: n.id, event, actorUserId, expectedVersion: undefined, reason, set });
  }

  /** Ops send a counter-price to the dealer at `rank` (1 = top bid). Above their bid, up to the reserve. */
  async counter(actor: Actor, auctionId: string, input: { version: number; rank: number; amount_paise: number; note?: string }, meta: RequestMeta): Promise<NegotiationView> {
    this.authz.require(actor, 'auction.negotiate');
    await this.db.transaction().execute(async (trx) => {
      const { a, n } = await this.lock(trx, actor, auctionId, input.version);
      if (n.status !== 'open') throw Errors.invalidTransition(n.status, 'counter');
      if (a.status !== 'negotiation') throw Errors.invalidTransition(a.status, 'counter');
      const cand = (await this.candidates(trx, auctionId))[input.rank - 1];
      if (!cand) throw Errors.validation('There is no bidder at that rank');
      if (input.amount_paise % (await policyFor(trx, a.vehicle_id)).auction.bidStepPaise !== 0) throw Errors.validation('The price must be in whole thousands of rupees');
      if (input.amount_paise <= cand.amount_paise) throw Errors.validation('A counter-price must be above the dealer’s bid');
      if (input.amount_paise > Number(n.reserve_price_paise)) throw Errors.validation('A counter-price cannot be above the seller’s target');
      await this.step(trx, n, 'counter', actor.userId, {
        offer_rank: input.rank,
        offer_bid_id: cand.bidId,
        offer_dealer_org_id: cand.orgId,
        offer_amount_paise: input.amount_paise,
        offer_deadline: sql`now() + ${(await policyFor(trx, a.vehicle_id)).auction.counterOfferHours}::int * interval '1 hour'`,
        proposed_by: actor.userId,
      });
      await this.log(trx, n.id, { event: 'counter_sent', actorType: 'staff', actorUserId: actor.userId, dealerOrgId: cand.orgId, amountPaise: input.amount_paise, note: input.note ?? `Rank ${input.rank}` });
      await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: a.id, eventType: 'auction.counter_offered', payload: { auction_id: a.id, dealer_org_id: cand.orgId, counter_paise: input.amount_paise } });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.counter_offered', entityType: 'auction', entityId: a.id, after: { rank: input.rank, amount_paise: input.amount_paise }, meta });
    });
    return this.view(actor, auctionId);
  }

  /** Seller's car: put the bid at `rank` (at its own amount) to the seller. The auction returns to the existing seller decision. */
  async askSeller(actor: Actor, auctionId: string, input: { version: number; rank: number; note?: string }, meta: RequestMeta): Promise<NegotiationView> {
    this.authz.require(actor, 'auction.negotiate');
    await this.db.transaction().execute(async (trx) => {
      const { a, n } = await this.lock(trx, actor, auctionId, input.version);
      if (!a.case_id) throw Errors.validation('This is our own stock: use "propose accept" instead of asking a seller');
      if (n.status !== 'open' || a.status !== 'negotiation') throw Errors.invalidTransition(n.status, 'ask_seller');
      const cand = (await this.candidates(trx, auctionId))[input.rank - 1];
      if (!cand) throw Errors.validation('There is no bidder at that rank');
      await this.step(trx, n, 'ask_seller', actor.userId, { offer_rank: input.rank, offer_bid_id: cand.bidId, offer_dealer_org_id: cand.orgId, offer_amount_paise: cand.amount_paise, offer_deadline: null, proposed_by: actor.userId });
      // The seller decides within the usual window, through the usual OTP step.
      await this.transitions.apply(trx, { machine: auctionMachine, table: ['auction', 'auctions'], id: a.id, event: 'present', actorUserId: actor.userId, set: { decision_deadline: sql`now() + ${(await policyFor(trx, a.vehicle_id)).auction.sellerDecisionHours}::int * interval '1 hour'` } });
      await this.log(trx, n.id, { event: 'seller_asked', actorType: 'staff', actorUserId: actor.userId, dealerOrgId: cand.orgId, amountPaise: cand.amount_paise, note: input.note ?? `Rank ${input.rank}` });
      await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: a.id, eventType: 'auction.seller_decision_needed', payload: { auction_id: a.id, case_id: a.case_id } });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.seller_asked', entityType: 'auction', entityId: a.id, after: { rank: input.rank, amount_paise: cand.amount_paise }, meta });
    });
    return this.view(actor, auctionId);
  }

  /** Trust Drive's own stock: staff propose accepting the bid at `rank`; a second person approves. */
  async proposeAccept(actor: Actor, auctionId: string, input: { version: number; rank: number; note?: string }, meta: RequestMeta): Promise<NegotiationView> {
    this.authz.require(actor, 'auction.negotiate');
    this.authz.require(actor, 'commerce.sale.manage');
    await this.db.transaction().execute(async (trx) => {
      const { a, n } = await this.lock(trx, actor, auctionId, input.version);
      if (a.case_id) throw Errors.forbidden('The seller decides on their own car: ask the seller');
      if (n.status !== 'open' || a.status !== 'negotiation') throw Errors.invalidTransition(n.status, 'propose_accept');
      const cand = (await this.candidates(trx, auctionId))[input.rank - 1];
      if (!cand) throw Errors.validation('There is no bidder at that rank');
      await this.step(trx, n, 'propose_accept', actor.userId, { offer_rank: input.rank, offer_bid_id: cand.bidId, offer_dealer_org_id: cand.orgId, offer_amount_paise: cand.amount_paise, offer_deadline: null, proposed_by: actor.userId });
      await this.log(trx, n.id, { event: 'accept_proposed', actorType: 'staff', actorUserId: actor.userId, dealerOrgId: cand.orgId, amountPaise: cand.amount_paise, note: input.note ?? `Rank ${input.rank}` });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.accept_proposed', entityType: 'auction', entityId: a.id, after: { rank: input.rank, amount_paise: cand.amount_paise }, meta });
    });
    return this.view(actor, auctionId);
  }

  /** Second staff member approves the below-reserve deal: the auction is awarded at the agreed price. */
  async approve(actor: Actor, auctionId: string, input: { version: number; note?: string }, meta: RequestMeta): Promise<NegotiationView> {
    this.authz.require(actor, 'auction.negotiate');
    await this.db.transaction().execute(async (trx) => {
      const { a, n } = await this.lock(trx, actor, auctionId, input.version);
      if (n.status !== 'pending_approval') throw Errors.invalidTransition(n.status, 'approve');
      this.authz.requireSecondPerson(actor, n.proposed_by, 'A second person must approve a deal below the reserve');
      await this.step(trx, n, 'approve', actor.userId, { approved_by: actor.userId, approved_at: new Date() });
      await this.log(trx, n.id, { event: 'approved', actorType: 'staff', actorUserId: actor.userId, dealerOrgId: n.offer_dealer_org_id, amountPaise: Number(n.offer_amount_paise), note: input.note });
      await this.award(trx, a, n, actor.userId, meta);
    });
    return this.view(actor, auctionId);
  }

  async rejectApproval(actor: Actor, auctionId: string, input: { version: number; note?: string }, meta: RequestMeta): Promise<NegotiationView> {
    this.authz.require(actor, 'auction.negotiate');
    await this.db.transaction().execute(async (trx) => {
      const { a, n } = await this.lock(trx, actor, auctionId, input.version);
      if (n.status !== 'pending_approval') throw Errors.invalidTransition(n.status, 'reject_approval');
      this.authz.requireSecondPerson(actor, n.proposed_by, 'A second person must review a deal below the reserve');
      await this.step(trx, n, 'reject_approval', actor.userId);
      await this.log(trx, n.id, { event: 'approval_rejected', actorType: 'staff', actorUserId: actor.userId, dealerOrgId: n.offer_dealer_org_id, amountPaise: Number(n.offer_amount_paise), note: input.note });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.approval_rejected', entityType: 'auction', entityId: a.id, meta });
    });
    return this.view(actor, auctionId);
  }

  /** Give up: the auction ends without a sale (then re-auction rules apply). */
  async failByStaff(actor: Actor, auctionId: string, input: { version: number; note?: string }, meta: RequestMeta): Promise<NegotiationView> {
    this.authz.require(actor, 'auction.negotiate');
    await this.db.transaction().execute(async (trx) => {
      const { a, n } = await this.lock(trx, actor, auctionId, input.version);
      if (['agreed', 'failed'].includes(n.status)) throw Errors.invalidTransition(n.status, 'fail');
      await this.failIn(trx, a, n, actor.userId, input.note ?? 'Ended by staff');
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.negotiation_failed', entityType: 'auction', entityId: a.id, after: { note: input.note }, meta });
    });
    return this.view(actor, auctionId);
  }

  // ---------------------------------------------------------------- dealer
  private async dealerOrg(actor: Actor): Promise<string> {
    const m = await this.db.selectFrom('identity.organisation_members').select('organisation_id').where('user_id', '=', actor.userId).executeTakeFirst();
    if (!m || !this.authz.can(actor, 'auction.bid.place', { organisationId: m.organisation_id })) throw Errors.forbidden('Only active dealers can do this');
    return m.organisation_id;
  }

  /** Counter-offers waiting for this dealer. The dealer sees the price and the time left: never the reserve or the seller. */
  async myCounterOffers(actor: Actor): Promise<DealerCounterOfferView[]> {
    const org = await this.dealerOrg(actor);
    const rows = await this.db
      .selectFrom('auction.negotiations as n')
      .innerJoin('auction.auctions as a', 'a.id', 'n.auction_id')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'a.vehicle_id')
      .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
      .leftJoin('vehicle.models as md', 'md.id', 'v.model_id')
      .innerJoin('auction.bids as b', 'b.id', 'n.offer_bid_id')
      .select(['a.id as auction_id', 'a.auction_number', 'v.mfg_year', 'mk.name as make', 'md.name as model', 'b.amount_paise as bid', 'n.offer_amount_paise', 'n.offer_deadline', sql<Date>`clock_timestamp()`.as('now')])
      .where('n.status', '=', 'countered')
      .where('n.offer_dealer_org_id', '=', org)
      .execute();
    return rows.map((r) => ({
      auction_id: r.auction_id,
      auction_number: r.auction_number,
      title: [r.mfg_year, r.make, r.model].filter(Boolean).join(' ') || 'Car',
      your_bid_paise: Number(r.bid),
      counter_paise: Number(r.offer_amount_paise),
      deadline: r.offer_deadline!.toISOString(),
      server_time: new Date(r.now).toISOString(),
    }));
  }

  async dealerAnswer(actor: Actor, auctionId: string, accept: boolean, meta: RequestMeta): Promise<void> {
    const org = await this.dealerOrg(actor);
    const expired = await this.db.transaction().execute(async (trx) => {
      const { a, n } = await this.lock(trx, null, auctionId);
      if (n.status !== 'countered' || n.offer_dealer_org_id !== org) throw Errors.notFound('Counter-offer');
      const [{ late }] = (await sql<{ late: boolean }>`select ${n.offer_deadline}::timestamptz <= clock_timestamp() as late`.execute(trx)).rows as [{ late: boolean }];
      if (late) {
        // Record the lapse (and commit it), then tell the dealer.
        await this.expireCounter(trx, n);
        return true;
      }
      if (!accept) {
        await this.step(trx, n, 'dealer_decline', actor.userId);
        await this.log(trx, n.id, { event: 'counter_declined', actorType: 'dealer', actorUserId: actor.userId, dealerOrgId: org, amountPaise: Number(n.offer_amount_paise) });
        await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.counter_declined', entityType: 'auction', entityId: a.id, meta });
        return false;
      }
      await this.step(trx, n, 'dealer_accept', actor.userId);
      await this.log(trx, n.id, { event: 'counter_accepted', actorType: 'dealer', actorUserId: actor.userId, dealerOrgId: org, amountPaise: Number(n.offer_amount_paise) });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.counter_accepted', entityType: 'auction', entityId: a.id, after: { amount_paise: Number(n.offer_amount_paise) }, meta });
      // At or above the reserve there is nothing to approve: award now. Below it, a second staff member must approve.
      if (Number(n.offer_amount_paise) >= Number(n.reserve_price_paise)) {
        await this.step(trx, n, 'approve', null);
        await this.log(trx, n.id, { event: 'approved', actorType: 'system', amountPaise: Number(n.offer_amount_paise), note: 'At or above the reserve' });
        await this.award(trx, a, n, actor.userId, meta);
      } else {
        await this.tasks.create(trx, { type: 'auction_negotiation', entityType: 'auction', entityId: a.id, title: `${a.auction_number}: counter-offer accepted below the reserve. A second person must approve`, dueInMinutes: 12 * 60, priority: 1 });
      }
      return false;
    });
    if (expired) throw new AppError('OFFER_EXPIRED', 410, 'This counter-offer has expired');
  }

  // ---------------------------------------------------------------- seller (called by the seller service)
  /** The negotiation of an auction the seller is being asked about, or null. */
  async askedOf(trx: Db | Trx, auctionId: string): Promise<NegRow | null> {
    return ((await trx.selectFrom('auction.negotiations').selectAll().where('auction_id', '=', auctionId).where('status', '=', 'seller_asked').executeTakeFirst()) as NegRow | undefined) ?? null;
  }

  /** The seller accepted the asked bid: below the reserve a second staff member still approves. */
  async sellerAccepted(trx: Trx, a: AuctionRow, n: NegRow, sellerUserId: string): Promise<void> {
    await this.step(trx, n, 'seller_accept', sellerUserId);
    await this.log(trx, n.id, { event: 'seller_accepted', actorType: 'seller', actorUserId: sellerUserId, dealerOrgId: n.offer_dealer_org_id, amountPaise: Number(n.offer_amount_paise) });
    await this.transitions.apply(trx, { machine: auctionMachine, table: ['auction', 'auctions'], id: a.id, event: 'negotiation_resume', actorUserId: sellerUserId });
    await this.tasks.create(trx, { type: 'auction_negotiation', entityType: 'auction', entityId: a.id, title: `${a.auction_number}: the seller accepted below the reserve. A second person must approve`, dueInMinutes: 12 * 60, priority: 1 });
  }

  /** The seller declined, or did not answer in time: back to the desk. */
  async sellerDeclined(trx: Trx, a: AuctionRow, n: NegRow, sellerUserId: string | null, event: 'seller_declined' | 'seller_no_answer'): Promise<void> {
    await this.step(trx, n, 'seller_decline', sellerUserId);
    await this.log(trx, n.id, { event, actorType: sellerUserId ? 'seller' : 'system', actorUserId: sellerUserId, dealerOrgId: n.offer_dealer_org_id, amountPaise: Number(n.offer_amount_paise) });
    await this.transitions.apply(trx, { machine: auctionMachine, table: ['auction', 'auctions'], id: a.id, event: 'negotiation_resume', actorUserId: sellerUserId });
  }

  // ---------------------------------------------------------------- clock
  /** Job: lapse counter-offers after 2 h and fail negotiations after 24 h. */
  async sweep(): Promise<{ countersExpired: number; failed: number }> {
    const out = { countersExpired: 0, failed: 0 };
    const counters = await this.db.selectFrom('auction.negotiations').select('auction_id').where('status', '=', 'countered').where('offer_deadline', '<=', sql<Date>`clock_timestamp()`).execute();
    for (const r of counters) {
      await this.db.transaction().execute(async (trx) => {
        const { n } = await this.lock(trx, null, r.auction_id);
        if (n.status === 'countered' && n.offer_deadline && n.offer_deadline <= new Date(Date.now() + 1000)) {
          await this.expireCounter(trx, n);
          out.countersExpired++;
        }
      });
    }
    const overdue = await this.db.selectFrom('auction.negotiations').select('auction_id').where('status', 'not in', ['agreed', 'failed']).where('deadline', '<=', sql<Date>`clock_timestamp()`).execute();
    for (const r of overdue) {
      await this.db.transaction().execute(async (trx) => {
        const { a, n } = await this.lock(trx, null, r.auction_id);
        if (['agreed', 'failed'].includes(n.status)) return;
        if (a.status === 'awaiting_seller') await this.transitions.apply(trx, { machine: auctionMachine, table: ['auction', 'auctions'], id: a.id, event: 'negotiation_resume', actorUserId: null });
        const fresh = await this.core.lock(trx, a.id);
        await this.failIn(trx, fresh, n, null, 'The negotiation time ran out');
        out.failed++;
      });
    }
    return out;
  }

  private async expireCounter(trx: Trx, n: NegRow) {
    await this.step(trx, n, 'counter_expired', null);
    await this.log(trx, n.id, { event: 'counter_expired', actorType: 'system', dealerOrgId: n.offer_dealer_org_id, amountPaise: Number(n.offer_amount_paise) });
  }

  // ---------------------------------------------------------------- internals
  private async award(trx: Trx, a: AuctionRow, n: NegRow, decidedBy: string, meta: RequestMeta) {
    const bid = await trx.selectFrom('auction.bids').select(['id', 'dealer_org_id']).where('id', '=', n.offer_bid_id!).executeTakeFirstOrThrow();
    const fresh = await this.core.lock(trx, a.id);
    await this.core.awardBid(trx, fresh, { bidId: bid.id, dealerOrgId: bid.dealer_org_id, amountPaise: Number(n.offer_amount_paise) }, decidedBy, meta, true);
    await this.tasks.closeOpen(trx, a.id, ['auction_negotiation'], decidedBy);
  }

  private async failIn(trx: Trx, a: AuctionRow, n: NegRow, actorUserId: string | null, note: string) {
    await this.step(trx, n, 'fail', actorUserId);
    await this.log(trx, n.id, { event: 'negotiation_failed', actorType: actorUserId ? 'staff' : 'system', actorUserId, note });
    await this.core.endWithoutSale(trx, a, 'negotiation_failed', actorUserId, note);
    await this.tasks.closeOpen(trx, a.id, ['auction_negotiation'], actorUserId);
  }

  private async log(trx: Trx, negotiationId: string, e: { event: string; actorType: 'staff' | 'seller' | 'dealer' | 'system'; actorUserId?: string | null; dealerOrgId?: string | null; amountPaise?: number | null; note?: string }) {
    await trx
      .insertInto('auction.negotiation_events')
      .values({ negotiation_id: negotiationId, event: e.event, actor_type: e.actorType, actor_user_id: e.actorUserId ?? null, dealer_org_id: e.dealerOrgId ?? null, amount_paise: e.amountPaise ?? null, note: e.note?.slice(0, 500) ?? null })
      .execute();
  }
}
