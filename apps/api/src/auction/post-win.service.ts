import { policyFor } from '../common/category-policy';
import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { PostWinView, TopUpOrderView } from '@trust-drive/contracts';
import { AUCTION_POLICY, claimMachine, commissionFor, postWinMachine, type CommissionRule, type PostWinEvent } from '@trust-drive/domain';
import { sql } from 'kysely';
import { PAYMENT_PROVIDER, SimulatedProvider, type PaymentProvider } from '../commerce/payment-provider';
import { AppError, Errors } from '../common/errors';
import { APP_CONFIG, type AppConfig } from '../config/env';
import type { RequestMeta } from '../common/request-context';
import { DB, type Db, type Trx } from '../db/database';
import { InvoicesService } from '../finance/invoices.service';
import { LedgerService } from '../finance/ledger.service';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { OpsTaskService } from '../ops/ops.module';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';
import { TransitionService } from '../platform/transition.service';
import { AuctionCore } from './auction-core.service';
import { AuctionsService } from './auctions.service';

type PwRow = {
  id: string;
  result_id: string;
  auction_id: string;
  dealer_org_id: string;
  status: string;
  final_price_paise: number;
  buyer_premium_paise: number;
  version: number;
};

const TERMINAL = ['completed', 'defaulted', 'cancelled'];

/**
 * After the award (live auctions): confirm → pre-delivery inspection (PDI) → payment → delivery → RTO (ADR 0017).
 * Every step runs through the post-win state machine with the auction row locked first (same order everywhere, so
 * steps never deadlock), with an audit row and an outbox event. Money rules (D3): for a seller's car the dealer pays
 * the seller directly and ops records the reference; for Trust Drive stock the dealer pays Trust Drive (online or by
 * bank transfer with a UTR). The buyer's premium is invoiced at completion, as for every auction.
 */
@Injectable()
export class PostWinService implements OnModuleInit {
  private readonly log = new Logger('PostWin');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly authz: AuthzService,
    private readonly transitions: TransitionService,
    private readonly ledger: LedgerService,
    private readonly invoices: InvoicesService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly tasks: OpsTaskService,
    private readonly core: AuctionCore,
    private readonly auctions: AuctionsService,
  ) {}

  onModuleInit() {
    this.auctions.postWinHook = this;
  }

  // ---------------------------------------------------------------- access
  private async dealerOrg(actor: Actor): Promise<string> {
    const m = await this.db.selectFrom('identity.organisation_members').select('organisation_id').where('user_id', '=', actor.userId).executeTakeFirst();
    if (!m || !this.authz.can(actor, 'auction.bid.place', { organisationId: m.organisation_id })) throw Errors.forbidden('Only active dealers can do this');
    return m.organisation_id;
  }

  /** Locks the auction first, then the post-win row (the one lock order used everywhere). */
  private async lockByResult(trx: Trx, resultId: string, orgId?: string) {
    const r = await trx.selectFrom('auction.post_win').select(['id', 'auction_id', 'dealer_org_id']).where('result_id', '=', resultId).executeTakeFirst();
    if (!r || (orgId && r.dealer_org_id !== orgId)) throw Errors.notFound('Purchase');
    return this.lockPw(trx, r.id, r.auction_id);
  }

  private async lockById(trx: Trx, postWinId: string) {
    const r = await trx.selectFrom('auction.post_win').select(['id', 'auction_id']).where('id', '=', postWinId).executeTakeFirst();
    if (!r) throw Errors.notFound('Purchase');
    return this.lockPw(trx, r.id, r.auction_id);
  }

  private async lockPw(trx: Trx, id: string, auctionId: string) {
    const a = await this.core.lock(trx, auctionId);
    const pw = (await trx.selectFrom('auction.post_win').selectAll().where('id', '=', id).forUpdate().executeTakeFirstOrThrow()) as PwRow & Record<string, unknown>;
    const r = await trx.selectFrom('auction.auction_results').selectAll().where('id', '=', pw.result_id).executeTakeFirstOrThrow();
    return { a, pw, r };
  }

  private async step(trx: Trx, pwId: string, event: PostWinEvent, actorUserId: string | null, set: Record<string, unknown> = {}, reason?: string) {
    return this.transitions.apply(trx, { machine: postWinMachine, table: ['auction', 'post_win'], id: pwId, event, actorUserId, reason, set });
  }

  // ---------------------------------------------------------------- confirm (called by the dealer service)
  /** The winner confirmed: the physical inspection is due within 24 h. */
  async onConfirmed(trx: Trx, resultId: string, actorUserId: string): Promise<void> {
    const pw = await trx.selectFrom('auction.post_win').select(['id', 'status']).where('result_id', '=', resultId).forUpdate().executeTakeFirst();
    if (!pw || pw.status !== 'awarded') return;
    const car = await trx.selectFrom('auction.auction_results as r').innerJoin('auction.auctions as a', 'a.id', 'r.auction_id').select('a.vehicle_id').where('r.id', '=', resultId).executeTakeFirstOrThrow();
    const rules = (await policyFor(trx, car.vehicle_id)).auction;
    await this.step(trx, pw.id, 'confirm', actorUserId, { pdi_deadline: sql`now() + ${rules.pdiHours}::int * interval '1 hour'` });
    await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: pw.id, eventType: 'auction.pdi_scheduled', payload: { post_win_id: pw.id, result_id: resultId } });
  }

  // ---------------------------------------------------------------- PDI
  /** The dealer (or Trust Drive staff on their behalf) confirms the car matches its inspection report. Payment is then due. */
  async pdi(actor: Actor, resultId: string, notes: string | undefined, onBehalf: boolean, meta: RequestMeta): Promise<PostWinView> {
    const org = onBehalf ? null : await this.dealerOrg(actor);
    if (onBehalf) this.authz.require(actor, 'auction.postwin.manage');
    const id = await this.db.transaction().execute(async (trx) => {
      const { a, pw, r } = await this.lockByResult(trx, resultId, org ?? undefined);
      if (pw.status !== 'pdi_scheduled') throw Errors.invalidTransition(pw.status, 'pdi_passed');
      const [{ late }] = (await sql<{ late: boolean }>`select ${pw.pdi_deadline as Date}::timestamptz <= clock_timestamp() as late`.execute(trx)).rows as [{ late: boolean }];
      if (late) throw new AppError('OFFER_EXPIRED', 410, 'The inspection window has passed');
      await this.step(trx, pw.id, 'pdi_passed', actor.userId, { pdi_at: sql`clock_timestamp()`, pdi_by: actor.userId, pdi_notes: notes ?? null });
      await this.requestPayment(trx, a, pw, r, actor.userId);
      await this.audit.record(trx, { actorUserId: actor.userId, action: onBehalf ? 'auction.pdi_recorded_by_staff' : 'auction.pdi_passed', entityType: 'auction', entityId: a.id, after: { notes }, meta });
      return pw.id;
    });
    return this.viewById(id, onBehalf ? 'staff' : 'dealer');
  }

  /** pdi_done → payment_pending: the payment deadline starts; for our own stock the sale is invoiced now. */
  private async requestPayment(trx: Trx, a: Awaited<ReturnType<AuctionCore['lock']>>, pw: PwRow, r: { id: string; dealer_org_id: string; amount_paise: number }, actorUserId: string | null) {
    const rules = (await policyFor(trx, a.vehicle_id)).auction;
    await this.step(trx, pw.id, 'request_payment', actorUserId, { payment_deadline: sql`now() + ${rules.paymentHours}::int * interval '1 hour'` });
    if (!a.case_id) {
      // Trust Drive stock: the dealer owes the price. Dr 1310 dealer receivable / Cr 4100 sales revenue (cost of sale follows at delivery).
      const party = await trx.selectFrom('identity.parties').select('id').where('organisation_id', '=', r.dealer_org_id).executeTakeFirstOrThrow();
      const price = Number((await trx.selectFrom('auction.post_win').select('final_price_paise').where('id', '=', pw.id).executeTakeFirstOrThrow()).final_price_paise);
      const entryId = await this.ledger.post(trx, {
        entryType: 'vehicle_sale',
        sourceType: 'auction_result',
        sourceId: r.id,
        idempotencyKey: `auction.sale:${r.id}`,
        description: `${a.auction_number}: stock sold to dealer`,
        postedBy: actorUserId,
        lines: [
          { account: '1310', debit: price, vehicleId: a.vehicle_id, partyId: party.id, inventoryUnitId: a.inventory_unit_id },
          { account: '4100', credit: price, vehicleId: a.vehicle_id, partyId: party.id, inventoryUnitId: a.inventory_unit_id },
        ],
      });
      await this.invoices.issue(trx, { kind: 'vehicle_sale', partyId: party.id, sourceType: 'auction_result', sourceId: r.id, vehicleId: a.vehicle_id, description: `Vehicle sold at auction ${a.auction_number}`, amountPaise: price, journalEntryId: entryId });
    }
    await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: pw.id, eventType: 'auction.payment_due', payload: { post_win_id: pw.id, auction_id: a.id, pays: a.case_id ? 'seller' : 'trustdrive' } });
  }

  // ---------------------------------------------------------------- mismatch claims
  async raiseClaim(actor: Actor, resultId: string, body: { items: { code: string; label: string; note?: string }[]; description: string; requested_reduction_paise?: number; media_ids: string[] }, meta: RequestMeta): Promise<PostWinView> {
    const org = await this.dealerOrg(actor);
    const id = await this.db.transaction().execute(async (trx) => {
      const { a, pw } = await this.lockByResult(trx, resultId, org);
      if (pw.status !== 'pdi_scheduled') throw Errors.invalidTransition(pw.status, 'raise_claim');
      if (body.requested_reduction_paise !== undefined && body.requested_reduction_paise >= Number(pw.final_price_paise)) throw Errors.validation('The reduction must be less than the price');
      if (body.media_ids.length) {
        const own = await trx.selectFrom('media.media_objects').select('id').where('id', 'in', body.media_ids).where('uploaded_by', '=', actor.userId).execute();
        if (own.length !== new Set(body.media_ids).size) throw Errors.validation('One of the photos is not yours or was not uploaded');
      }
      await this.step(trx, pw.id, 'raise_claim', actor.userId);
      const claim = await trx
        .insertInto('auction.mismatch_claims')
        .values({ post_win_id: pw.id, raised_by: actor.userId, items: JSON.stringify(body.items), description: body.description, requested_reduction_paise: body.requested_reduction_paise ?? null })
        .returning('id')
        .executeTakeFirstOrThrow();
      if (body.media_ids.length) await trx.insertInto('auction.mismatch_claim_media').values([...new Set(body.media_ids)].map((m) => ({ claim_id: claim.id, media_id: m }))).execute();
      await this.tasks.create(trx, { type: 'auction_claim', entityType: 'auction', entityId: a.id, title: `${a.auction_number}: the dealer says the car does not match its report. Review the claim`, dueInMinutes: 12 * 60, priority: 1 });
      await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: a.id, eventType: 'auction.claim_raised', payload: { auction_id: a.id, claim_id: claim.id } });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.claim_raised', entityType: 'auction', entityId: a.id, after: { claim_id: claim.id, items: body.items.length }, meta });
      return pw.id;
    });
    return this.viewById(id, 'dealer');
  }

  /** The QC lead reviews a claim: reject it, re-price (a reduction), or cancel the deal without penalty to the dealer. */
  async decideClaim(actor: Actor, claimId: string, input: { version: number; decision: 'reject' | 'reprice' | 'cancel_deal'; note: string; new_price_paise?: number }, meta: RequestMeta): Promise<PostWinView> {
    this.authz.require(actor, 'auction.claim.review');
    const c = await this.db.selectFrom('auction.mismatch_claims').select(['post_win_id']).where('id', '=', claimId).executeTakeFirst();
    if (!c) throw Errors.notFound('Claim');
    const id = await this.db.transaction().execute(async (trx) => {
      const { a, pw, r } = await this.lockById(trx, c.post_win_id);
      const claim = await trx.selectFrom('auction.mismatch_claims').selectAll().where('id', '=', claimId).forUpdate().executeTakeFirstOrThrow();
      if (claim.version !== input.version) throw Errors.versionConflict(claim.version);
      if (claim.status !== 'open' || pw.status !== 'mismatch_claimed') throw Errors.invalidTransition(claim.status, input.decision);
      const event = input.decision === 'reject' ? 'reject' : input.decision === 'reprice' ? 'reprice' : 'cancel_deal';
      const set: Record<string, unknown> = { decided_by: actor.userId, decided_at: new Date(), decision_note: input.note };
      if (input.decision === 'reprice') {
        const np = input.new_price_paise!;
        if (np % (await policyFor(trx, a.vehicle_id)).auction.bidStepPaise !== 0 || np >= Number(pw.final_price_paise) || np <= 0) throw Errors.validation('The new price must be a lower amount in whole thousands of rupees');
        set.new_price_paise = np;
      }
      await this.transitions.apply(trx, { machine: claimMachine, table: ['auction', 'mismatch_claims'], id: claimId, event, actorUserId: actor.userId, set, reason: input.note });
      if (input.decision === 'cancel_deal') {
        await this.step(trx, pw.id, 'cancel_deal', actor.userId, {}, input.note);
        await this.cancelDeal(trx, a, r, actor.userId, input.note);
      } else {
        if (input.decision === 'reprice') await this.reprice(trx, a, pw, r, input.new_price_paise!, actor.userId);
        await this.step(trx, pw.id, input.decision === 'reject' ? 'claim_rejected' : 'repriced', actor.userId, {}, input.note);
        const fresh = await trx.selectFrom('auction.auction_results').select(['id', 'dealer_org_id', 'amount_paise']).where('id', '=', r.id).executeTakeFirstOrThrow();
        await this.requestPayment(trx, a, pw, fresh, actor.userId);
      }
      await this.tasks.closeOpen(trx, a.id, ['auction_claim'], actor.userId);
      await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: a.id, eventType: 'auction.claim_decided', payload: { auction_id: a.id, claim_id: claimId, decision: input.decision } });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.claim_decided', entityType: 'auction', entityId: a.id, after: { claim_id: claimId, decision: input.decision, note: input.note, new_price_paise: input.new_price_paise }, meta });
      return pw.id;
    });
    return this.viewById(id, 'staff');
  }

  /** The price drops; the premium is recalculated from the final price with the rule snapshotted at award. */
  private async reprice(trx: Trx, a: Awaited<ReturnType<AuctionCore['lock']>>, pw: PwRow, r: { id: string; rule_snapshot: unknown }, newPrice: number, actorUserId: string) {
    const rule = r.rule_snapshot as CommissionRule;
    const premium = commissionFor(rule, newPrice);
    await trx.updateTable('auction.post_win').set({ final_price_paise: newPrice, buyer_premium_paise: premium }).where('id', '=', pw.id).execute();
    await trx.updateTable('auction.auction_results').set({ amount_paise: newPrice, buyer_premium_paise: premium, version: sql`version + 1` }).where('id', '=', r.id).execute();
    if (a.case_id) {
      // The seller agreed a higher price: they are told, and ops follow up (seller consent to a re-price is not automated).
      await this.tasks.create(trx, { type: 'auction_reprice_seller', entityType: 'auction', entityId: a.id, title: `${a.auction_number}: the price was reduced after a claim. Tell the seller and note their agreement`, dueInMinutes: 24 * 60, priority: 1 });
      await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: a.id, eventType: 'auction.repriced', payload: { auction_id: a.id, case_id: a.case_id, new_price_paise: newPrice } });
    }
    await this.audit.record(trx, { actorUserId, action: 'auction.repriced', entityType: 'auction', entityId: a.id, after: { new_price_paise: newPrice, buyer_premium_paise: premium } });
  }

  /** Cancelled without penalty: the dealer's bid is released, the car goes back to its sales route. */
  private async cancelDeal(trx: Trx, a: Awaited<ReturnType<AuctionCore['lock']>>, r: { id: string; winning_bid_id: string }, actorUserId: string, reason: string) {
    await trx.updateTable('auction.auction_results').set({ status: 'cancelled', version: sql`version + 1` }).where('id', '=', r.id).execute();
    await trx.updateTable('auction.bids').set({ status: 'lost' }).where('id', '=', r.winning_bid_id).execute();
    await this.core.endWithoutSale(trx, a, 'deal_cancelled', actorUserId, `Deal cancelled after a mismatch claim: ${reason}`);
  }

  // ---------------------------------------------------------------- payment
  /** Staff record the payment: the dealer paid the seller directly (seller's car) or paid Trust Drive by bank transfer (our stock). */
  async recordPayment(actor: Actor, postWinId: string, input: { version: number; method: 'direct_to_seller' | 'bank_transfer'; reference: string }, meta: RequestMeta): Promise<PostWinView> {
    this.authz.require(actor, 'auction.postwin.manage');
    await this.db.transaction().execute(async (trx) => {
      const { a, pw, r } = await this.lockById(trx, postWinId);
      if (pw.version !== input.version) throw Errors.versionConflict(pw.version);
      if (pw.status !== 'payment_pending') throw Errors.invalidTransition(pw.status, 'payment_received');
      if (a.case_id && input.method !== 'direct_to_seller') throw Errors.validation('For a seller’s car the dealer pays the seller directly: record the reference');
      if (!a.case_id && input.method !== 'bank_transfer') throw Errors.validation('For our own stock the dealer pays Trust Drive: record the bank transfer');
      if (!a.case_id) await this.receivePayment(trx, a, pw, r, 'bank', input.reference.toUpperCase(), actor.userId);
      await this.step(trx, pw.id, 'payment_received', actor.userId, { payment_method: input.method, payment_reference: input.reference, paid_at: sql`clock_timestamp()`, paid_recorded_by: actor.userId });
      await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: pw.id, eventType: 'auction.payment_received', payload: { post_win_id: pw.id, auction_id: a.id } });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.payment_recorded', entityType: 'auction', entityId: a.id, after: { method: input.method, reference: input.reference }, meta });
    });
    return this.viewById(postWinId, 'staff');
  }

  /** Dr bank (or the gateway clearing account) / Cr 1310, applied to the vehicle invoice. Idempotent per post-win. */
  private async receivePayment(trx: Trx, a: { vehicle_id: string; auction_number: string }, pw: PwRow, r: { id: string; dealer_org_id: string }, via: 'bank' | 'gateway', ref: string, actorUserId: string | null) {
    const party = await trx.selectFrom('identity.parties').select('id').where('organisation_id', '=', r.dealer_org_id).executeTakeFirstOrThrow();
    const price = Number(pw.final_price_paise);
    await this.ledger.post(trx, {
      entryType: 'dealer_vehicle_payment',
      sourceType: 'auction_result',
      sourceId: r.id,
      idempotencyKey: `postwin.payment:${pw.id}`,
      description: `${a.auction_number}: vehicle payment received from the dealer (${ref})`,
      postedBy: actorUserId,
      lines: [
        { account: via === 'bank' ? '1110' : '1100', debit: price, partyId: party.id, vehicleId: a.vehicle_id },
        { account: '1310', credit: price, partyId: party.id, vehicleId: a.vehicle_id },
      ],
    });
    await this.invoices.allocateToSource(trx, 'vehicle_sale', 'auction_result', r.id, 'dealer_receipt', pw.id, price);
  }

  /** Online payment for Trust Drive stock: a gateway order for the price. */
  async startOnlinePayment(actor: Actor, resultId: string): Promise<TopUpOrderView> {
    const org = await this.dealerOrg(actor);
    return this.db.transaction().execute(async (trx) => {
      const { a, pw } = await this.lockByResult(trx, resultId, org);
      if (a.case_id) throw Errors.validation('For a seller’s car you pay the seller directly');
      if (pw.status !== 'payment_pending') throw Errors.invalidTransition(pw.status, 'payment_received');
      let orderId = pw.gateway_order_id as string | null;
      if (!orderId) {
        orderId = (await this.provider.createOrder(Number(pw.final_price_paise), a.auction_number, { purpose: 'auction_vehicle_payment', post_win_id: pw.id })).orderId;
        await trx.updateTable('auction.post_win').set({ gateway_order_id: orderId }).where('id', '=', pw.id).execute();
      }
      return { topup_id: pw.id, provider: this.provider.name, provider_order_id: orderId, amount_paise: Number(pw.final_price_paise), key_id: this.provider.publicKeyId ?? null };
    });
  }

  async confirmOnlinePayment(actor: Actor, resultId: string, body: { razorpay_payment_id: string; razorpay_signature: string }): Promise<PostWinView> {
    const org = await this.dealerOrg(actor);
    const pw = await this.db.selectFrom('auction.post_win').select(['id', 'gateway_order_id']).where('result_id', '=', resultId).where('dealer_org_id', '=', org).executeTakeFirst();
    if (!pw?.gateway_order_id) throw Errors.notFound('Payment');
    if (!this.provider.verifyCheckoutSignature(pw.gateway_order_id, body.razorpay_payment_id, body.razorpay_signature)) {
      throw new AppError('PAYMENT_FAILED', 422, 'Payment could not be verified. If money was taken, it will be matched automatically.');
    }
    await this.captureOnline(pw.id, body.razorpay_payment_id, actor.userId);
    return this.viewById(pw.id, 'dealer');
  }

  async simulateOnlinePayment(actor: Actor, resultId: string): Promise<PostWinView> {
    if (!(this.provider instanceof SimulatedProvider) || this.cfg.isProduction) throw Errors.notFound('Route');
    const order = await this.startOnlinePayment(actor, resultId);
    const paid = this.provider.pay(order.provider_order_id, order.amount_paise);
    return this.confirmOnlinePayment(actor, resultId, paid);
  }

  private async captureOnline(postWinId: string, providerPaymentId: string, actorUserId: string | null) {
    await this.db.transaction().execute(async (trx) => {
      const { a, pw, r } = await this.lockById(trx, postWinId);
      if (pw.status !== 'payment_pending') return; // already recorded
      await this.receivePayment(trx, a, pw, r, 'gateway', providerPaymentId, actorUserId);
      await this.step(trx, pw.id, 'payment_received', actorUserId, { payment_method: 'razorpay', payment_reference: providerPaymentId, paid_at: sql`clock_timestamp()` });
      await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: pw.id, eventType: 'auction.payment_received', payload: { post_win_id: pw.id, auction_id: a.id } });
      await this.audit.record(trx, { actorUserId, action: 'auction.payment_captured', entityType: 'auction', entityId: a.id, after: { provider_payment_id: providerPaymentId } });
    });
  }

  // ---------------------------------------------------------------- delivery
  async scheduleDelivery(actor: Actor, postWinId: string, input: { version: number; mode: 'hub' | 'doorstep'; slot_at: string; address?: string; person?: string; phone?: string }, meta: RequestMeta): Promise<PostWinView> {
    this.authz.require(actor, 'auction.postwin.manage');
    await this.db.transaction().execute(async (trx) => {
      const { a, pw } = await this.lockById(trx, postWinId);
      if (pw.version !== input.version) throw Errors.versionConflict(pw.version);
      if (pw.status !== 'paid') throw new AppError('INVALID_TRANSITION', 409, 'Delivery can be scheduled once the payment is recorded');
      await trx
        .updateTable('auction.post_win')
        .set({ delivery_mode: input.mode, delivery_slot_at: new Date(input.slot_at), delivery_address: input.address ?? null, delivery_person: input.person ?? null, delivery_phone: input.phone ?? null, version: sql`version + 1` })
        .where('id', '=', pw.id)
        .execute();
      await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: pw.id, eventType: 'auction.delivery_scheduled', payload: { post_win_id: pw.id, auction_id: a.id, mode: input.mode, slot_at: input.slot_at } });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.delivery_scheduled', entityType: 'auction', entityId: a.id, after: { mode: input.mode, slot_at: input.slot_at }, meta });
    });
    return this.viewById(postWinId, 'staff');
  }

  /** Handover done: documents and checklist recorded, then the deal completes (premium, ownership transfer → RTO, stock cost of sale). */
  async deliver(
    actor: Actor,
    postWinId: string,
    input: { version: number; handover_km: number; documents: string[]; checklist: { item: string; ok: boolean; note?: string }[]; photo_media_ids: string[] },
    meta: RequestMeta,
  ): Promise<PostWinView> {
    this.authz.require(actor, 'auction.postwin.manage');
    await this.db.transaction().execute(async (trx) => {
      const { a, pw, r } = await this.lockById(trx, postWinId);
      if (pw.version !== input.version) throw Errors.versionConflict(pw.version);
      if (pw.status !== 'paid') throw Errors.invalidTransition(pw.status, 'deliver');
      if (!input.documents.includes('rc')) throw Errors.validation('The RC must be handed over');
      await this.step(trx, pw.id, 'deliver', actor.userId, {
        delivered_at: sql`clock_timestamp()`,
        delivered_by: actor.userId,
        handover_km: input.handover_km,
        documents_handed: input.documents,
        handover_checklist: JSON.stringify(input.checklist),
        handover_photo_ids: input.photo_media_ids,
      });
      await this.auctions.completeIn(trx, a, r, actor.userId, { handover_km: input.handover_km, payment_reference: String(pw.payment_reference ?? 'post-win') }, meta);
      await this.step(trx, pw.id, 'complete', actor.userId, { completed_at: sql`clock_timestamp()` });
      await this.tasks.closeOpen(trx, a.id, ['auction_handover'], actor.userId);
      await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: pw.id, eventType: 'auction.delivered', payload: { post_win_id: pw.id, auction_id: a.id } });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.delivered', entityType: 'auction', entityId: a.id, after: { handover_km: input.handover_km, documents: input.documents }, meta });
    });
    return this.viewById(postWinId, 'staff');
  }

  // ---------------------------------------------------------------- defaults (called by AuctionsService.markDefault)
  /** The winner defaulted (or the deal was cancelled): close the post-win, take back the stock sale and cancel its invoice. */
  async closeOnDefault(trx: Trx, resultId: string, actorUserId: string | null, reason: string): Promise<void> {
    const pw = await trx.selectFrom('auction.post_win').select(['id', 'status']).where('result_id', '=', resultId).forUpdate().executeTakeFirst();
    if (!pw) return;
    await this.step(trx, pw.id, 'default', actorUserId, {}, reason);
    const sale = await trx.selectFrom('finance.journal_entries').select('id').where('idempotency_key', '=', `auction.sale:${resultId}`).executeTakeFirst();
    if (sale) {
      const done = await trx.selectFrom('finance.journal_entries').select('id').where('reverses_entry_id', '=', sale.id).executeTakeFirst();
      if (!done) await this.ledger.reverse(trx, sale.id, actorUserId, `winner defaulted: ${reason}`);
      await trx.updateTable('finance.invoices').set({ status: 'cancelled' }).where('source_type', '=', 'auction_result').where('source_id', '=', resultId).where('kind', '=', 'vehicle_sale').where('status', '=', 'issued').execute();
    }
  }

  // ---------------------------------------------------------------- the clock
  /** Job: missed PDI or payment deadlines default the dealer; one reminder before each deadline; open gateway orders are matched. */
  async sweep(): Promise<{ defaulted: number; reminded: number; captured: number }> {
    const out = { defaulted: 0, reminded: 0, captured: 0 };
    const due = await this.db
      .selectFrom('auction.post_win')
      .select(['auction_id', 'status'])
      .where((eb) =>
        eb.or([
          eb.and([eb('status', '=', 'pdi_scheduled'), eb('pdi_deadline', '<=', sql<Date>`clock_timestamp()`)]),
          eb.and([eb('status', '=', 'payment_pending'), eb('payment_deadline', '<=', sql<Date>`clock_timestamp()`)]),
        ]),
      )
      .execute();
    for (const r of due) {
      try {
        await this.auctions.markDefault(null, r.auction_id, r.status === 'pdi_scheduled' ? 'The pre-delivery inspection was not done in time' : 'Payment was not made in time');
        out.defaulted++;
      } catch (err) {
        this.log.warn(`Default ${r.auction_id}: ${(err as Error).message}`);
      }
    }
    for (const kind of ['pdi', 'payment'] as const) {
      const status = kind === 'pdi' ? 'pdi_scheduled' : 'payment_pending';
      const dl = kind === 'pdi' ? 'pdi_deadline' : 'payment_deadline';
      const flag = kind === 'pdi' ? 'pdi_reminded_at' : 'payment_reminded_at';
      const rows = await this.db
        .selectFrom('auction.post_win')
        .select(['id', 'auction_id'])
        .where('status', '=', status)
        .where(dl, '<=', sql<Date>`clock_timestamp() + interval '4 hours'`)
        .where(dl, '>', sql<Date>`clock_timestamp()`)
        .where(flag, 'is', null)
        .execute();
      for (const r of rows) {
        await this.db.transaction().execute(async (trx) => {
          const upd = await trx.updateTable('auction.post_win').set({ [flag]: sql`clock_timestamp()` }).where('id', '=', r.id).where(flag, 'is', null).returning('id').executeTakeFirst();
          if (!upd) return;
          await this.outbox.add(trx, { aggregateType: 'auction', aggregateId: r.id, eventType: kind === 'pdi' ? 'auction.pdi_reminder' : 'auction.payment_reminder', payload: { post_win_id: r.id, auction_id: r.auction_id } });
          out.reminded++;
        });
      }
    }
    const open = await this.db.selectFrom('auction.post_win').select(['id', 'gateway_order_id', 'final_price_paise']).where('status', '=', 'payment_pending').where('gateway_order_id', 'is not', null).execute();
    for (const p of open) {
      try {
        const got = (await this.provider.capturedPayments(p.gateway_order_id!)).find((x) => x.amountPaise === Number(p.final_price_paise));
        if (got) {
          await this.captureOnline(p.id, got.paymentId, null);
          out.captured++;
        }
      } catch (err) {
        this.log.warn(`Reconcile ${p.gateway_order_id}: ${(err as Error).message}`);
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- views
  async dealerList(actor: Actor): Promise<PostWinView[]> {
    const org = await this.dealerOrg(actor);
    const rows = await this.db.selectFrom('auction.post_win').select('id').where('dealer_org_id', '=', org).orderBy('created_at', 'desc').limit(50).execute();
    return Promise.all(rows.map((r) => this.viewById(r.id, 'dealer')));
  }

  async dealerView(actor: Actor, resultId: string): Promise<PostWinView> {
    const org = await this.dealerOrg(actor);
    const pw = await this.db.selectFrom('auction.post_win').select('id').where('result_id', '=', resultId).where('dealer_org_id', '=', org).executeTakeFirst();
    if (!pw) throw Errors.notFound('Purchase');
    return this.viewById(pw.id, 'dealer');
  }

  /** Ops board: every open deal, overdue ones first. */
  async board(actor: Actor, filter: { status?: string; overdue?: boolean } = {}): Promise<PostWinView[]> {
    if (!this.authz.hasAnywhere(actor, 'auction.postwin.manage') && !this.authz.hasAnywhere(actor, 'auction.claim.review')) throw Errors.forbidden();
    let q = this.db.selectFrom('auction.post_win').select('id');
    if (filter.status) q = q.where('status', '=', filter.status);
    else q = q.where('status', 'not in', TERMINAL);
    const rows = await q.orderBy('created_at', 'desc').limit(200).execute();
    const views = await Promise.all(rows.map((r) => this.viewById(r.id, 'staff')));
    const overdue = (v: PostWinView) => [v.confirm_deadline, v.pdi_deadline, v.payment_deadline].some((d) => d && new Date(d).getTime() < Date.now() && !['paid', 'delivered', 'completed'].includes(v.status));
    const list = filter.overdue ? views.filter(overdue) : views;
    return list.sort((a, b) => Number(overdue(b)) - Number(overdue(a)));
  }

  async staffView(actor: Actor, postWinId: string): Promise<PostWinView> {
    if (!this.authz.hasAnywhere(actor, 'auction.postwin.manage') && !this.authz.hasAnywhere(actor, 'auction.claim.review')) throw Errors.forbidden();
    return this.viewById(postWinId, 'staff');
  }

  private async viewById(id: string, audience: 'dealer' | 'staff'): Promise<PostWinView> {
    const p = await this.db
      .selectFrom('auction.post_win as pw')
      .innerJoin('auction.auction_results as r', 'r.id', 'pw.result_id')
      .innerJoin('auction.auctions as a', 'a.id', 'pw.auction_id')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'a.vehicle_id')
      .innerJoin('identity.organisations as o', 'o.id', 'pw.dealer_org_id')
      .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
      .leftJoin('vehicle.models as md', 'md.id', 'v.model_id')
      .selectAll('pw')
      .select(['a.auction_number', 'a.case_id', 'v.mfg_year', 'mk.name as make', 'md.name as model', 'o.trade_name', 'o.legal_name', sql<Date>`clock_timestamp()`.as('now')])
      .where('pw.id', '=', id)
      .executeTakeFirst();
    if (!p) throw Errors.notFound('Purchase');
    const [claim, rto] = await Promise.all([
      this.db.selectFrom('auction.mismatch_claims').select(['id', 'status', 'description', 'requested_reduction_paise', 'new_price_paise', 'decision_note']).where('post_win_id', '=', id).orderBy('created_at', 'desc').limit(1).executeTakeFirst(),
      this.db.selectFrom('vehicle.rto_transfers').select('id').where('source_type', '=', 'auction_result').where('source_id', '=', p.result_id).executeTakeFirst(),
    ]);
    const st = p.status;
    const order = ['awarded', 'pdi_scheduled', 'mismatch_claimed', 'pdi_done', 'payment_pending', 'paid', 'delivered', 'completed'];
    const at = order.indexOf(st);
    const mk = (done: boolean, current: boolean): 'done' | 'current' | 'todo' => (done ? 'done' : current ? 'current' : 'todo');
    return {
      id: p.id,
      result_id: p.result_id,
      auction_id: p.auction_id,
      auction_number: p.auction_number,
      title: [p.mfg_year, p.make, p.model].filter(Boolean).join(' ') || 'Car',
      dealer: audience === 'staff' ? (p.trade_name ?? p.legal_name) : null,
      status: st,
      price_paise: Number(p.final_price_paise),
      original_price_paise: Number(p.original_price_paise ?? p.final_price_paise),
      buyer_premium_paise: Number(p.buyer_premium_paise),
      pays: p.case_id ? 'seller' : 'trustdrive',
      confirm_deadline: p.confirm_deadline.toISOString(),
      pdi_deadline: p.pdi_deadline?.toISOString() ?? null,
      payment_deadline: p.payment_deadline?.toISOString() ?? null,
      payment_method: p.payment_method,
      payment_reference: p.payment_reference,
      delivery: p.delivery_mode ? { mode: p.delivery_mode, slot_at: p.delivery_slot_at?.toISOString() ?? null, address: p.delivery_address, person: p.delivery_person, phone: p.delivery_phone } : null,
      documents_handed: p.documents_handed,
      delivered_at: p.delivered_at?.toISOString() ?? null,
      claim: claim ? { id: claim.id, status: claim.status, description: claim.description, requested_reduction_paise: claim.requested_reduction_paise === null ? null : Number(claim.requested_reduction_paise), new_price_paise: claim.new_price_paise === null ? null : Number(claim.new_price_paise), decision_note: claim.decision_note } : null,
      rto_transfer_id: rto?.id ?? null,
      steps: [
        { key: 'confirm', label: 'Confirm', state: mk(at >= 1 || st === 'defaulted', st === 'awarded') },
        { key: 'pdi', label: 'Inspect the car', state: mk(at >= 3, st === 'pdi_scheduled' || st === 'mismatch_claimed') },
        { key: 'payment', label: 'Pay', state: mk(at >= 5, st === 'payment_pending') },
        { key: 'delivery', label: 'Delivery', state: mk(at >= 6, st === 'paid') },
        { key: 'rto', label: 'RTO transfer', state: mk(st === 'completed' && !!rto, st === 'delivered' || (st === 'completed' && !rto) || false) },
      ],
      can_pay_online: !p.case_id && st === 'payment_pending',
      server_time: new Date(p.now).toISOString(),
      version: p.version,
    };
  }
}
