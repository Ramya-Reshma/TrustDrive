import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import type { TopUpOrderView, WalletStatementView, WalletView } from '@trust-drive/contracts';
import { AUCTION_POLICY, buyingLimit } from '@trust-drive/domain';
import { sql } from 'kysely';
import { PAYMENT_PROVIDER, SimulatedProvider, type PaymentProvider } from '../commerce/payment-provider';
import { AppError, Errors } from '../common/errors';
import { APP_CONFIG, type AppConfig } from '../config/env';
import type { RequestMeta } from '../common/request-context';
import { DB, type Db, type Trx } from '../db/database';
import { captureDepositTopUp } from '../finance/deposit-topups';
import { FinanceService } from '../finance/finance.service';
import { LedgerService } from '../finance/ledger.service';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';
import { dealerExposures, dealerFacts } from './eligibility';

/**
 * The dealer's wallet: the refundable security deposit (derived from the ledger, account 2400) that sets the buying
 * limit. Top-ups go through the payment gateway (same port as reservations); refunds are requested by the dealer,
 * decided by finance and paid through the payouts module. A refund is refused while the dealer has open bids,
 * awards or unpaid invoices.
 */
@Injectable()
export class WalletService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly authz: AuthzService,
    private readonly ledger: LedgerService,
    private readonly finance: FinanceService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  onModuleInit() {
    // A paid refund payout closes the refund request.
    this.outbox.on('payout.paid', async (event) => {
      const { payout_id } = event.payload as { payout_id: string };
      const p = await this.db.selectFrom('finance.payouts').select('deposit_refund_id').where('id', '=', payout_id).executeTakeFirst();
      if (p?.deposit_refund_id) await this.db.updateTable('finance.deposit_refunds').set({ status: 'paid', version: sql`version + 1` }).where('id', '=', p.deposit_refund_id).where('status', '=', 'approved').execute();
    });
  }

  private async org(actor: Actor): Promise<string> {
    const m = await this.db.selectFrom('identity.organisation_members').select('organisation_id').where('user_id', '=', actor.userId).executeTakeFirst();
    if (!m || !this.authz.can(actor, 'auction.bid.place', { organisationId: m.organisation_id })) throw Errors.forbidden('Only active dealers can do this');
    return m.organisation_id;
  }

  // ---------------------------------------------------------------- view
  async view(actor: Actor): Promise<WalletView> {
    return this.viewOf(await this.org(actor));
  }

  async viewOf(orgId: string): Promise<WalletView> {
    const [[f], exposure] = await Promise.all([dealerFacts(this.db, [orgId]), dealerExposures(this.db, [orgId], null)]);
    if (!f) throw Errors.notFound('Dealer');
    const multiplier = f.multiplier ?? AUCTION_POLICY.buyingLimitMultiplier;
    const limit = buyingLimit(f.facts.depositHeldPaise, f.multiplier, f.trialLimitPaise);
    const used = exposure.get(orgId) ?? 0;
    const [blockers, refund, topups, kam, profile] = await Promise.all([
      this.refundBlockers(this.db, orgId, f.partyId),
      this.db.selectFrom('finance.deposit_refunds').selectAll().where('organisation_id', '=', orgId).orderBy('created_at', 'desc').limit(1).executeTakeFirst(),
      this.db.selectFrom('finance.deposit_topups').select(['id', 'topup_number', 'amount_paise', 'status', 'created_at']).where('organisation_id', '=', orgId).orderBy('created_at', 'desc').limit(10).execute(),
      this.db
        .selectFrom('identity.dealer_profiles as d')
        .innerJoin('identity.users as u', 'u.id', 'd.kam_user_id')
        .select(['u.name', 'u.phone_e164'])
        .where('d.organisation_id', '=', orgId)
        .executeTakeFirst(),
      this.db.selectFrom('identity.dealer_profiles').select('deposit_required_paise').where('organisation_id', '=', orgId).executeTakeFirstOrThrow(),
    ]);
    return {
      deposit_held_paise: f.facts.depositHeldPaise,
      deposit_required_paise: Number(profile.deposit_required_paise),
      buying_limit_paise: limit,
      exposure_paise: used,
      available_paise: Math.max(0, limit - used),
      multiplier,
      open_bids: blockers.openBids,
      open_awards: blockers.openAwards,
      unpaid_invoices: blockers.unpaidInvoices,
      refund: refund ? { id: refund.id, refund_number: refund.refund_number, amount_paise: Number(refund.amount_paise), status: refund.status, requested_at: refund.requested_at.toISOString() } : null,
      refund_blocked_reason: blockers.reason,
      topups: topups.map((t) => ({ id: t.id, topup_number: t.topup_number, amount_paise: Number(t.amount_paise), status: t.status, created_at: t.created_at.toISOString() })),
      kam: kam ? { name: kam.name, phone: kam.phone_e164 } : null,
    };
  }

  /** Every change to the deposit (ledger account 2400), newest first, with the deposit after each one. */
  async statement(actor: Actor): Promise<WalletStatementView> {
    const org = await this.org(actor);
    const party = await this.db.selectFrom('identity.parties').select('id').where('organisation_id', '=', org).executeTakeFirstOrThrow();
    const { rows } = await sql<{ id: string; posted_at: Date; entry_type: string; source_type: string; amount_paise: string; balance_paise: string; reference: string | null; car: string | null }>`
      with moves as (
        select e.id, e.posted_at, e.entry_number, e.entry_type, e.source_type, e.source_id,
               sum(l.credit_paise - l.debit_paise) as amount_paise,
               (array_agg(l.vehicle_id) filter (where l.vehicle_id is not null))[1] as vehicle_id
          from finance.journal_lines l
          join finance.journal_entries e on e.id = l.entry_id
         where l.account_code = '2400' and l.party_id = ${party.id}
         group by e.id
      ), running as (
        select m.*, sum(m.amount_paise) over (order by m.posted_at, m.entry_number) as balance_paise from moves m
      )
      select r.id, r.posted_at, r.entry_type, r.source_type, r.amount_paise, r.balance_paise,
             coalesce(tu.topup_number, dr.receipt_number, rf.refund_number, au.auction_number) as reference,
             nullif(trim(concat_ws(' ', v.mfg_year::text, mk.name, md.name)), '') as car
        from running r
        left join finance.deposit_topups tu on r.source_type = 'deposit_topup' and tu.id = r.source_id
        left join finance.dealer_receipts dr on dr.journal_entry_id = r.id
        left join finance.payouts p on r.source_type = 'payout' and p.id = r.source_id
        left join finance.deposit_refunds rf on rf.id = p.deposit_refund_id
        left join auction.auction_results ar on r.source_type = 'auction_result' and ar.id = r.source_id
        left join auction.auctions au on au.id = ar.auction_id
        left join vehicle.vehicles v on v.id = r.vehicle_id
        left join vehicle.makes mk on mk.id = v.make_id
        left join vehicle.models md on md.id = v.model_id
       order by r.posted_at desc, r.entry_number desc
       limit 100
    `.execute(this.db);
    const kindOf = (r: { entry_type: string; source_type: string }): WalletStatementView['entries'][number]['kind'] => {
      if (r.entry_type === 'reversal') return 'correction';
      if (r.entry_type === 'dealer_default_penalty') return 'penalty';
      if (r.source_type === 'deposit_topup') return 'top_up';
      if (r.source_type === 'dealer_receipt') return 'bank_transfer';
      return r.source_type === 'payout' ? 'refund' : 'correction';
    };
    return {
      balance_paise: Number(rows[0]?.balance_paise ?? 0),
      entries: rows.map((r) => ({
        id: r.id,
        at: r.posted_at.toISOString(),
        kind: kindOf(r),
        amount_paise: Number(r.amount_paise),
        balance_paise: Number(r.balance_paise),
        reference: r.reference,
        car: r.car,
      })),
    };
  }

  // ---------------------------------------------------------------- top-up
  async createTopUp(actor: Actor, amountPaise: number, meta: RequestMeta): Promise<TopUpOrderView> {
    const org = await this.org(actor);
    const id = await this.db.transaction().execute(async (trx) => {
      const n = (await sql<{ n: string }>`select platform.next_number('TOP') as n`.execute(trx)).rows[0]!.n;
      const order = await this.provider.createOrder(amountPaise, n, { purpose: 'dealer_deposit_topup', organisation_id: org });
      const row = await trx
        .insertInto('finance.deposit_topups')
        .values({ topup_number: n, organisation_id: org, amount_paise: amountPaise, provider: this.provider.name, provider_order_id: order.orderId, created_by: actor.userId })
        .returning(['id', 'provider_order_id'])
        .executeTakeFirstOrThrow();
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'dealer.topup_started', entityType: 'dealer', entityId: org, after: { topup_id: row.id, amount_paise: amountPaise }, meta });
      return row;
    });
    return { topup_id: id.id, provider: this.provider.name, provider_order_id: id.provider_order_id, amount_paise: amountPaise, key_id: this.provider.publicKeyId ?? null };
  }

  /** Checkout callback: the signature is verified on the server before any money is recorded. */
  async confirmTopUp(actor: Actor, topupId: string, body: { razorpay_payment_id: string; razorpay_signature: string }): Promise<WalletView> {
    const org = await this.org(actor);
    const t = await this.db.selectFrom('finance.deposit_topups').select(['id', 'provider_order_id']).where('id', '=', topupId).where('organisation_id', '=', org).executeTakeFirst();
    if (!t) throw Errors.notFound('Top-up');
    if (!this.provider.verifyCheckoutSignature(t.provider_order_id, body.razorpay_payment_id, body.razorpay_signature)) {
      throw new AppError('PAYMENT_FAILED', 422, 'Payment could not be verified. If money was taken, it will be matched automatically.');
    }
    await captureDepositTopUp(this.deps(), t.id, body.razorpay_payment_id, 'checkout');
    return this.viewOf(org);
  }

  /** Development only: behaves like a successful checkout on the simulated gateway. */
  async simulateTopUp(actor: Actor, topupId: string): Promise<WalletView> {
    if (!(this.provider instanceof SimulatedProvider) || this.cfg.isProduction) throw Errors.notFound('Route');
    const org = await this.org(actor);
    const t = await this.db.selectFrom('finance.deposit_topups').select(['id', 'provider_order_id', 'amount_paise']).where('id', '=', topupId).where('organisation_id', '=', org).executeTakeFirst();
    if (!t) throw Errors.notFound('Top-up');
    const paid = this.provider.pay(t.provider_order_id, Number(t.amount_paise));
    return this.confirmTopUp(actor, topupId, paid);
  }

  /** Job: ask the gateway about top-ups still open. (Webhooks and the reservations job also cover this.) */
  async reconcile(): Promise<number> {
    let n = 0;
    const open = await this.db.selectFrom('finance.deposit_topups').select(['id', 'provider_order_id', 'amount_paise']).where('status', '=', 'created').where('created_at', '<', new Date(Date.now() - 60_000)).limit(100).execute();
    for (const t of open) {
      const got = (await this.provider.capturedPayments(t.provider_order_id)).find((x) => x.amountPaise === Number(t.amount_paise));
      if (got && (await captureDepositTopUp(this.deps(), t.id, got.paymentId, 'reconciliation'))) n++;
    }
    return n;
  }

  private deps() {
    return { db: this.db, ledger: this.ledger, audit: this.audit, outbox: this.outbox };
  }

  // ---------------------------------------------------------------- refunds
  private async refundBlockers(db: Db | Trx, orgId: string, partyId: string) {
    const [bids, proxies, awards, invoices] = await Promise.all([
      db
        .selectFrom('auction.bids as b')
        .innerJoin('auction.auctions as a', 'a.id', 'b.auction_id')
        .select(sql<number>`count(*)::int`.as('n'))
        .where('b.dealer_org_id', '=', orgId)
        .where('b.status', '=', 'active')
        .where('a.status', 'in', ['scheduled', 'live', 'closed', 'awaiting_seller', 'negotiation'])
        .executeTakeFirstOrThrow(),
      db
        .selectFrom('auction.proxy_bids')
        .select(sql<number>`count(*)::int`.as('n'))
        .where('dealer_org_id', '=', orgId)
        .where('status', '=', 'active')
        .executeTakeFirstOrThrow(),
      db.selectFrom('auction.auction_results').select(sql<number>`count(*)::int`.as('n')).where('dealer_org_id', '=', orgId).where('status', '=', 'awarded').executeTakeFirstOrThrow(),
      db.selectFrom('finance.invoices').select(sql<number>`count(*)::int`.as('n')).where('party_id', '=', partyId).where('status', '=', 'issued').executeTakeFirstOrThrow(),
    ]);
    const openBids = Number(bids.n) + Number(proxies.n);
    const openAwards = Number(awards.n);
    const unpaidInvoices = Number(invoices.n);
    const parts = [openBids ? `${openBids} open bid${openBids > 1 ? 's' : ''}` : '', openAwards ? `${openAwards} car${openAwards > 1 ? 's' : ''} won and not completed` : '', unpaidInvoices ? `${unpaidInvoices} unpaid invoice${unpaidInvoices > 1 ? 's' : ''}` : ''].filter(Boolean);
    return { openBids, openAwards, unpaidInvoices, reason: parts.length ? `A refund is not possible while you have ${parts.join(', ')}.` : null };
  }

  async requestRefund(actor: Actor, note: string | undefined, meta: RequestMeta): Promise<WalletView> {
    const org = await this.org(actor);
    await this.db.transaction().execute(async (trx) => {
      await trx.selectFrom('identity.dealer_profiles').select('organisation_id').where('organisation_id', '=', org).forUpdate().executeTakeFirstOrThrow();
      const [f] = await dealerFacts(trx, [org]);
      const blockers = await this.refundBlockers(trx, org, f!.partyId);
      if (blockers.reason) throw new AppError('DEPOSIT_LOCKED', 409, blockers.reason);
      if (f!.facts.depositHeldPaise <= 0) throw Errors.validation('There is no deposit to refund');
      const open = await trx.selectFrom('finance.deposit_refunds').select('id').where('organisation_id', '=', org).where('status', 'in', ['requested', 'approved']).executeTakeFirst();
      if (open) throw new AppError('INVALID_TRANSITION', 409, 'A refund is already in progress');
      const n = (await sql<{ n: string }>`select platform.next_number('RFD') as n`.execute(trx)).rows[0]!.n;
      const row = await trx
        .insertInto('finance.deposit_refunds')
        .values({ refund_number: n, organisation_id: org, amount_paise: f!.facts.depositHeldPaise, requested_by: actor.userId, note: note ?? null })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.outbox.add(trx, { aggregateType: 'dealer', aggregateId: org, eventType: 'dealer.refund_requested', payload: { organisation_id: org, refund_id: row.id, amount_paise: f!.facts.depositHeldPaise } });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'dealer.refund_requested', entityType: 'dealer', entityId: org, after: { refund_id: row.id, amount_paise: f!.facts.depositHeldPaise }, meta });
    });
    return this.viewOf(org);
  }

  /** Finance staff: every request, newest first. */
  async listRefunds(actor: Actor) {
    this.authz.require(actor, 'finance.payout.manage');
    const rows = await this.db
      .selectFrom('finance.deposit_refunds as r')
      .innerJoin('identity.organisations as o', 'o.id', 'r.organisation_id')
      .select(['r.id', 'r.refund_number', 'r.amount_paise', 'r.status', 'r.requested_at', 'r.note', 'r.payout_id', 'r.version', 'o.trade_name', 'o.legal_name'])
      .orderBy('r.created_at', 'desc')
      .limit(100)
      .execute();
    return rows.map((r) => ({ id: r.id, refund_number: r.refund_number, dealer: r.trade_name ?? r.legal_name, amount_paise: Number(r.amount_paise), status: r.status, requested_at: r.requested_at.toISOString(), note: r.note, payout_id: r.payout_id, version: r.version }));
  }

  /** Finance approves (a payout is created for the second approver and the bank step) or rejects. The block rules are re-checked. */
  async decideRefund(actor: Actor, id: string, input: { version: number; approve: boolean; note?: string }, meta: RequestMeta) {
    this.authz.require(actor, 'finance.payout.manage');
    await this.db.transaction().execute(async (trx) => {
      const r = await trx.selectFrom('finance.deposit_refunds').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!r) throw Errors.notFound('Refund');
      if (r.version !== input.version) throw Errors.versionConflict(r.version);
      if (r.status !== 'requested') throw Errors.invalidTransition(r.status, input.approve ? 'approve' : 'reject');
      if (!input.approve) {
        await trx.updateTable('finance.deposit_refunds').set({ status: 'rejected', decided_by: actor.userId, decided_at: new Date(), note: input.note ?? r.note, version: sql`version + 1` }).where('id', '=', id).execute();
        await this.audit.record(trx, { actorUserId: actor.userId, action: 'dealer.refund_rejected', entityType: 'dealer', entityId: r.organisation_id, after: { refund_id: id, note: input.note }, meta });
        return;
      }
      const [f] = await dealerFacts(trx, [r.organisation_id]);
      const blockers = await this.refundBlockers(trx, r.organisation_id, f!.partyId);
      if (blockers.reason) throw new AppError('DEPOSIT_LOCKED', 409, blockers.reason);
      const amount = Math.min(Number(r.amount_paise), f!.facts.depositHeldPaise);
      if (amount <= 0) throw Errors.validation('There is no deposit left to refund');
      const org = await trx.selectFrom('identity.organisations').select(['trade_name', 'legal_name']).where('id', '=', r.organisation_id).executeTakeFirstOrThrow();
      const payoutId = await this.finance.insertPayout(trx, { purpose: 'deposit_refund', depositRefundId: id, payeePartyId: f!.partyId, payeeName: org.trade_name ?? org.legal_name, amountPaise: amount, createdBy: actor.userId }, meta);
      await trx.updateTable('finance.deposit_refunds').set({ status: 'approved', amount_paise: amount, decided_by: actor.userId, decided_at: new Date(), payout_id: payoutId, note: input.note ?? r.note, version: sql`version + 1` }).where('id', '=', id).execute();
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'dealer.refund_approved', entityType: 'dealer', entityId: r.organisation_id, after: { refund_id: id, payout_id: payoutId, amount_paise: amount }, meta });
    });
    return (await this.listRefunds(actor)).find((x) => x.id === id)!;
  }
}
