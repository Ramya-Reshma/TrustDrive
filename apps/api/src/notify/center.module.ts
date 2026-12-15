import { Body, Controller, Delete, Get, HttpCode, Inject, Injectable, Module, OnModuleInit, Post, Put, Query } from '@nestjs/common';
import { markReadBody, preferencesBody, registerPhoneBody, type InboxItem, type NotificationCategory, type PreferencesView } from '@trust-drive/contracts';
import { formatINR, pushLifeSeconds, pushText, type PushKind } from '@trust-drive/domain';
import { sql } from 'kysely';
import { z } from 'zod';
import { CurrentActor } from '../common/request-context';
import { zp } from '../common/zod.pipe';
import { DB, type Db, type DbOrTrx } from '../db/database';
import type { Actor } from '../identity/actor';
import { OutboxService } from '../platform/outbox.service';
import { NotifyService, signedInPhones } from './notify.module';

export interface Message {
  userId: string;
  category: NotificationCategory;
  title: string;
  body: string;
  link: string | null;
  /** Time-critical (decision windows, confirmations, overdue money): also sent by SMS. */
  essential?: boolean;
  /** Also alert the person's phone. The words come from the kind (domain `pushText`), never from the title or body. */
  push?: { kind: PushKind; car?: string };
}

const ist = (d: Date | string) =>
  new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const day = (d: Date | string) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });

/**
 * One place that turns business events into messages for the people involved (ADR 0009).
 * Every message lands in the in-app inbox; WhatsApp when the person allows it; SMS for deadline-critical
 * messages and for people who switched WhatsApp off but kept SMS. Idempotent per event + person + channel.
 */
@Injectable()
export class NotificationCenter {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly notify: NotifyService,
  ) {}

  async send(db: DbOrTrx, eventKey: string, messages: Message[]): Promise<void> {
    const seen = new Set<string>();
    for (const m of messages) {
      if (seen.has(m.userId)) continue;
      seen.add(m.userId);
      const user = await db
        .selectFrom('identity.users as u')
        .leftJoin('notify.preferences as p', 'p.user_id', 'u.id')
        .select(['u.phone_e164', 'u.locale', 'p.whatsapp', 'p.sms'])
        .where('u.id', '=', m.userId)
        .executeTakeFirst();
      if (!user) continue;
      await db
        .insertInto('notify.notifications')
        .values({
          dedupe_key: `${eventKey}:${m.userId}:in_app`,
          template_code: eventKey.split(':')[0]!,
          channel: 'in_app',
          recipient_user_id: m.userId,
          to_address: 'in_app',
          payload: JSON.stringify({}),
          status: 'sent',
          sent_at: new Date(),
          category: m.category,
          title: m.title,
          body: m.body,
          link: m.link,
        })
        .onConflict((oc) => oc.column('dedupe_key').doNothing())
        .execute();
      if (m.push) {
        const payload = { ...pushText(m.push.kind, user.locale, m.push.car ?? ''), link: m.link, life_seconds: pushLifeSeconds(m.push.kind) };
        for (const d of await signedInPhones(db).where('d.user_id', '=', m.userId).select('d.id').execute()) {
          await this.notify.enqueue(db, { dedupeKey: `${eventKey}:${m.userId}:push:${d.id}`, templateCode: eventKey.split(':')[0]!, channel: 'push', recipientUserId: m.userId, to: d.id, payload });
        }
      }
      const whatsapp = user.whatsapp ?? true;
      const smsPref = user.sms ?? true;
      const payload = { title: m.title, body: m.body, link: m.link };
      if (whatsapp) {
        await this.notify.enqueue(db, { dedupeKey: `${eventKey}:${m.userId}:whatsapp`, templateCode: eventKey.split(':')[0]!, channel: 'whatsapp', recipientUserId: m.userId, to: user.phone_e164, payload });
      }
      if (m.essential || (!whatsapp && smsPref)) {
        await this.notify.enqueue(db, { dedupeKey: `${eventKey}:${m.userId}:sms`, templateCode: eventKey.split(':')[0]!, channel: 'sms', recipientUserId: m.userId, to: user.phone_e164, payload });
      }
    }
  }

  // ---------------------------------------------------------------- recipients
  async caseSeller(caseId: string): Promise<string | null> {
    const r = await this.db
      .selectFrom('acquisition.acquisition_cases as c')
      .innerJoin('identity.parties as p', 'p.id', 'c.seller_party_id')
      .select('p.user_id')
      .where('c.id', '=', caseId)
      .executeTakeFirst();
    return r?.user_id ?? null;
  }

  async orgMembers(orgId: string): Promise<string[]> {
    const rows = await this.db.selectFrom('identity.organisation_members').select('user_id').where('organisation_id', '=', orgId).execute();
    return rows.map((r) => r.user_id);
  }

  /** People who receive mail for a party: the person, or every member of the organisation. */
  async partyUsers(partyId: string): Promise<string[]> {
    const p = await this.db.selectFrom('identity.parties').select(['user_id', 'organisation_id']).where('id', '=', partyId).executeTakeFirst();
    if (!p) return [];
    if (p.user_id) return [p.user_id];
    return p.organisation_id ? this.orgMembers(p.organisation_id) : [];
  }
}

/** Event → messages. Each handler reads what it needs; replays are harmless (dedupe keys). */
@Injectable()
export class NotificationRules implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly outbox: OutboxService,
    private readonly center: NotificationCenter,
  ) {}

  private on(eventType: string, build: (p: Record<string, unknown>, eventId: string) => Promise<Message[]>) {
    this.outbox.on(eventType, async (e) => {
      const messages = await build(e.payload as Record<string, unknown>, e.id);
      // Keyed by the outbox row: replays of the same event are no-ops, a second award (after a default) is not.
      if (messages.length) await this.center.send(this.db, `${eventType}:${e.id}`, messages);
    });
  }

  private async auction(id: string) {
    return this.db
      .selectFrom('auction.auctions as a')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'a.vehicle_id')
      .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
      .leftJoin('vehicle.models as md', 'md.id', 'v.model_id')
      .select(['a.id', 'a.case_id', 'a.format', 'a.start_price_paise', 'a.end_at', 'a.decision_deadline', 'v.registration_normalized as reg', sql<string>`trim(concat_ws(' ', v.mfg_year::text, mk.name, md.name))`.as('title')])
      .where('a.id', '=', id)
      .executeTakeFirstOrThrow();
  }

  private async listing(id: string) {
    return this.db
      .selectFrom('listing.listings as l')
      .leftJoin('identity.parties as p', 'p.id', 'l.seller_party_id')
      .select(['l.id', 'l.title', 'l.slug', 'l.channel', 'l.expires_at', 'p.user_id as seller_user'])
      .where('l.id', '=', id)
      .executeTakeFirstOrThrow();
  }

  onModuleInit(): void {
    this.on('case.evaluated', async (p) => {
      const seller = await this.center.caseSeller(String(p.case_id));
      return seller ? [{ userId: seller, category: 'selling', title: 'Inspection report ready', body: 'Your car’s inspection is complete. Our team will share the next step shortly.', link: '/account' }] : [];
    });

    this.on('offer.sent', async (p) => {
      const o = await this.db
        .selectFrom('acquisition.purchase_offers as o')
        .innerJoin('acquisition.acquisition_cases as c', 'c.id', 'o.case_id')
        .innerJoin('vehicle.vehicles as v', 'v.id', 'c.vehicle_id')
        .select(['o.id', 'o.amount_paise', 'o.valid_until', 'o.case_id', 'v.registration_normalized as reg'])
        .where('o.id', '=', String(p.offer_id))
        .executeTakeFirstOrThrow();
      const seller = await this.center.caseSeller(o.case_id);
      return seller
        ? [{ userId: seller, category: 'selling', title: `Offer for ${o.reg}: ${formatINR(Number(o.amount_paise))}`, body: `Valid until ${ist(o.valid_until)}. Accept or reject in your account.`, link: `/offers/${o.id}`, essential: true }]
        : [];
    });

    this.on('auction.scheduled', async (p) => {
      const a = await this.auction(String(p.auction_id));
      const users = (await Promise.all(((p.invited as string[]) ?? []).map((org) => this.center.orgMembers(org)))).flat();
      return users.map((u) => ({
        userId: u,
        category: 'dealer' as const,
        title: `New auction: ${a.title}`,
        body: a.format === 'live' ? `Live auction from ${formatINR(Number(a.start_price_paise))}. Bidding ends about ${ist(a.end_at)}.` : `Starts at ${formatINR(Number(a.start_price_paise))}. Sealed bids close ${ist(a.end_at)}.`,
        link: `/dealer/auctions/${a.id}`,
      }));
    });

    this.on('auction.seller_decision_needed', async (p) => {
      const a = await this.auction(String(p.auction_id));
      const seller = a.case_id ? await this.center.caseSeller(a.case_id) : null;
      const top = await this.db.selectFrom('auction.bids').select(sql<string>`max(amount_paise)::text`.as('top')).where('auction_id', '=', a.id).where('status', '=', 'active').executeTakeFirst();
      return seller
        ? [{ userId: seller, category: 'selling', title: `Best bid for ${a.reg}: ${formatINR(Number(top?.top ?? 0))}`, body: `Accept or reject by ${ist(a.decision_deadline)}.`, link: `/auctions/${a.id}`, essential: true }]
        : [];
    });

    this.on('auction.awarded', async (p) => {
      const a = await this.auction(String(p.auction_id));
      const r = await this.db.selectFrom('auction.auction_results').select(['amount_paise', 'confirm_deadline']).where('id', '=', String(p.result_id)).executeTakeFirstOrThrow();
      const dealers = await this.center.orgMembers(String(p.dealer_org_id));
      const out: Message[] = dealers.map((u) => ({
        userId: u,
        category: 'dealer',
        title: `You won ${a.title} at ${formatINR(Number(r.amount_paise))}`,
        body: `Confirm the purchase by ${ist(r.confirm_deadline)}, or part of your deposit is forfeited.`,
        link: `/dealer/auctions/${a.id}`,
        essential: true,
        push: { kind: 'won', car: a.title },
      }));
      const seller = a.case_id ? await this.center.caseSeller(a.case_id) : null;
      if (seller) out.push({ userId: seller, category: 'selling', title: 'Bid accepted', body: 'The dealer is confirming the purchase. We’ll call you to arrange handover and payment.', link: `/auctions/${a.id}` });
      return out;
    });

    this.on('auction.no_sale', async (p) => {
      const a = await this.auction(String(p.auction_id));
      const seller = a.case_id ? await this.center.caseSeller(a.case_id) : null;
      return seller ? [{ userId: seller, category: 'selling', title: `Auction for ${a.reg} ended without a sale`, body: 'Our team will call you about the next step for your car.', link: `/auctions/${a.id}` }] : [];
    });

    this.on('auction.completed', async (p) => {
      const a = await this.auction(String(p.auction_id));
      const r = await this.db.selectFrom('auction.auction_results').select(['dealer_org_id']).where('id', '=', String(p.result_id)).executeTakeFirstOrThrow();
      const out: Message[] = (await this.center.orgMembers(r.dealer_org_id)).map((u) => ({ userId: u, category: 'dealer', title: `Handover complete: ${a.title}`, body: 'The car is yours. Thank you for buying through Trust Drive.', link: `/dealer/auctions/${a.id}` }));
      const seller = a.case_id ? await this.center.caseSeller(a.case_id) : null;
      if (seller) out.push({ userId: seller, category: 'selling', title: 'Your car is sold', body: 'Ownership has moved to the buying dealer. Thank you for selling with Trust Drive.', link: `/auctions/${a.id}` });
      return out;
    });

    this.on('reservation.confirmed', async (p) => {
      const r = await this.db
        .selectFrom('commerce.reservations as r')
        .innerJoin('listing.listings as l', 'l.id', 'r.listing_id')
        .select(['r.id', 'r.customer_user_id', 'r.price_snapshot_paise', 'l.title'])
        .where('r.id', '=', String(p.reservation_id))
        .executeTakeFirstOrThrow();
      return [{ userId: r.customer_user_id, category: 'buying', title: `${r.title} is reserved for you`, body: `Price locked at ${formatINR(Number(r.price_snapshot_paise))}. We’ll call to arrange paperwork and delivery.`, link: `/reservations/${r.id}` }];
    });

    this.on('test_drive.confirmed', async (p) => {
      const t = await this.db
        .selectFrom('commerce.test_drives as t')
        .innerJoin('listing.listings as l', 'l.id', 't.listing_id')
        .leftJoin('vehicle.hubs as h', 'h.id', 't.hub_id')
        .select(['t.customer_user_id', 'l.title', 'h.name as hub', sql<Date>`lower(t.slot)`.as('start')])
        .where('t.id', '=', String(p.test_drive_id))
        .executeTakeFirstOrThrow();
      return [{ userId: t.customer_user_id, category: 'buying', title: 'Test drive confirmed', body: `${t.title}, ${ist(t.start)}${t.hub ? ` at ${t.hub}` : ''}.`, link: '/account', essential: true }];
    });

    this.on('sale.delivered', async (p) => {
      const s = await this.db.selectFrom('commerce.sale_orders as s').innerJoin('listing.listings as l', 'l.id', 's.listing_id').select(['s.buyer_user_id', 'l.title']).where('s.id', '=', String(p.sale_order_id)).executeTakeFirstOrThrow();
      return [{ userId: s.buyer_user_id, category: 'buying', title: `Congratulations on your ${s.title}`, body: 'Delivery is complete. Registration transfer papers follow from our team.', link: '/account' }];
    });

    this.on('refund.processed', async (p) => {
      const r = await this.db.selectFrom('commerce.refunds as f').innerJoin('commerce.payments as p', 'p.id', 'f.payment_id').select(['p.payer_user_id', 'f.amount_paise']).where('f.id', '=', String(p.refund_id)).executeTakeFirstOrThrow();
      return [{ userId: r.payer_user_id, category: 'payments', title: `Refund of ${formatINR(Number(r.amount_paise))} sent`, body: 'It usually reaches your account in 3–5 working days.', link: '/account', essential: true }];
    });

    this.on('listing.published', async (p) => {
      const l = await this.listing(String(p.listing_id));
      return l.channel === 'owner' && l.seller_user
        ? [{ userId: l.seller_user, category: 'selling', title: 'Your car is live on Trust Drive', body: `${l.title} is listed until ${l.expires_at ? day(l.expires_at) : 'further notice'}.`, link: `/my-listings/${l.id}` }]
        : [];
    });

    this.on('listing.expired', async (p) => {
      const l = await this.listing(String(p.listing_id));
      return l.channel === 'owner' && l.seller_user
        ? [{ userId: l.seller_user, category: 'selling', title: 'Your listing has ended', body: `${l.title} is no longer shown to buyers. Reply to us to renew it.`, link: `/my-listings/${l.id}` }]
        : [];
    });

    this.on('trade.purchased', async (p) => {
      const l = await this.listing(String(p.listing_id));
      return (await this.center.orgMembers(String(p.dealer_org_id))).map((u) => ({ userId: u, category: 'dealer' as const, title: `Purchase confirmed: ${l.title}`, body: 'Our team will contact you for payment and handover.', link: `/dealer/trade/${l.id}` }));
    });

    this.on('owner_sale.recorded', async (p) => {
      const l = await this.listing(String(p.listing_id));
      return l.seller_user ? [{ userId: l.seller_user, category: 'selling', title: 'Congratulations on selling your car', body: 'We’ve recorded the sale. Our success-fee invoice is in your account.', link: '/account' }] : [];
    });

    this.on('invoice.issued', async (p) => {
      const i = await this.db.selectFrom('finance.invoices').select(['id', 'invoice_number', 'amount_paise', 'due_at', 'party_id']).where('id', '=', String(p.invoice_id)).executeTakeFirstOrThrow();
      return (await this.center.partyUsers(i.party_id)).map((u) => ({
        userId: u,
        category: 'payments' as const,
        title: `Invoice ${i.invoice_number}: ${formatINR(Number(i.amount_paise))}`,
        body: `Due by ${day(i.due_at)}. Bank details are on the invoice.`,
        link: `/invoices/${i.id}`,
      }));
    });

    // Payouts to people (sellers): money sent, money not sent, money returned by their bank.
    const payout = async (id: string) =>
      this.db
        .selectFrom('finance.payouts as p')
        .leftJoin('finance.bank_accounts as b', 'b.id', 'p.bank_account_id')
        .select(['p.id', 'p.amount_paise', 'p.utr', 'p.payee_party_id', 'b.account_last4'])
        .where('p.id', '=', id)
        .executeTakeFirst();
    this.on('payout.paid', async (p) => {
      const po = await payout(String(p.payout_id));
      if (!po?.payee_party_id) return [];
      return (await this.center.partyUsers(po.payee_party_id)).map((u) => ({
        userId: u,
        category: 'payments' as const,
        title: `${formatINR(Number(po.amount_paise))} sent to your bank account`,
        body: `${po.account_last4 ? `Account ending ${po.account_last4}. ` : ''}${po.utr ? `Bank reference ${po.utr}.` : ''}`.trim() || 'Paid by bank transfer.',
        link: '/account',
        essential: true,
      }));
    });
    this.on('payout.failed', async (p) => {
      const po = await payout(String(p.payout_id));
      if (!po?.payee_party_id) return [];
      return (await this.center.partyUsers(po.payee_party_id)).map((u) => ({
        userId: u,
        category: 'payments' as const,
        title: 'We could not send your payment yet',
        body: `The transfer of ${formatINR(Number(po.amount_paise))} did not go through. Our finance team will retry or call you; check your bank details in your account.`,
        link: '/account',
        essential: true,
      }));
    });
    this.on('payout.reversed', async (p) => {
      const po = await payout(String(p.payout_id));
      if (!po?.payee_party_id) return [];
      return (await this.center.partyUsers(po.payee_party_id)).map((u) => ({
        userId: u,
        category: 'payments' as const,
        title: 'Your bank returned our payment',
        body: `${formatINR(Number(po.amount_paise))} came back from account ending ${po.account_last4 ?? '••••'}. Please update your bank details; we will pay again.`,
        link: '/account',
        essential: true,
      }));
    });
    this.on('bank_account.checked', async (p) => {
      const b = await this.db
        .selectFrom('finance.bank_accounts')
        .select(['added_via', 'party_id', 'account_last4', 'status'])
        .where('id', '=', String(p.bank_account_id))
        .executeTakeFirst();
      if (!b || b.added_via !== 'self' || !b.party_id) return [];
      const ok = b.status === 'verified';
      return (await this.center.partyUsers(b.party_id)).map((u) => ({
        userId: u,
        category: 'account' as const,
        title: ok ? `Bank account ending ${b.account_last4} verified` : `We could not verify the bank account ending ${b.account_last4}`,
        body: ok
          ? 'Payments from Trust Drive will go to this account.'
          : b.status === 'name_mismatch'
            ? 'The bank’s name for this account does not match yours. Add an account in your own name, or our team will call you.'
            : 'The bank could not confirm this account. Check the number and IFSC and add it again.',
        link: '/account',
        essential: !ok,
      }));
    });

    // RTO transfers: the new owner and the old one both care when the RC changes names.
    const rto = async (id: string) =>
      this.db
        .selectFrom('vehicle.rto_transfers as t')
        .innerJoin('vehicle.vehicles as v', 'v.id', 't.vehicle_id')
        .select(['t.id', 't.transfer_number', 't.from_party_id', 't.to_party_id', 't.responsible', 't.due_at', 't.rejection_reason', 't.new_rc_number', 'v.registration_normalized as reg'])
        .where('t.id', '=', id)
        .executeTakeFirst();
    this.on('rto_transfer.approved', async (p) => {
      const t = await rto(String(p.rto_transfer_id));
      if (!t) return [];
      const [from, to] = await Promise.all([this.center.partyUsers(t.from_party_id), this.center.partyUsers(t.to_party_id)]);
      return [
        ...from.map((u) => ({ userId: u, category: 'account' as const, title: `${t.reg ?? 'Your old car'} is no longer in your name`, body: 'The RTO has issued the RC to the new owner. Challans and insurance claims for this car no longer reach you.', link: '/account', essential: true })),
        ...to.map((u) => ({ userId: u, category: 'account' as const, title: `RC for ${t.reg ?? 'your car'} is now in your name`, body: t.new_rc_number ? `RC ${t.new_rc_number}.` : 'Keep the new RC with the car papers.', link: '/account' })),
      ];
    });
    this.on('rto_transfer.rejected', async (p) => {
      const t = await rto(String(p.rto_transfer_id));
      if (!t || t.responsible === 'trust_drive') return [];
      return (await this.center.partyUsers(t.to_party_id)).map((u) => ({
        userId: u,
        category: 'account' as const,
        title: `We could not accept the RC proof for ${t.reg ?? 'your car'}`,
        body: t.rejection_reason ?? 'Send a clear copy of the new RC.',
        link: '/account',
        essential: true,
      }));
    });
    this.on('rto_transfer.overdue', async (p) => {
      const t = await rto(String(p.rto_transfer_id));
      if (!t || t.responsible === 'trust_drive') return [];
      return (await this.center.partyUsers(t.to_party_id)).map((u) => ({
        userId: u,
        category: 'account' as const,
        title: `RTO transfer for ${t.reg ?? 'your car'} is overdue`,
        body: `The law gives 30 days (until ${day(t.due_at)}). Transfer the RC to your name and send us a copy.`,
        link: t.responsible === 'dealer' ? '/dealer' : '/account',
        essential: true,
      }));
    });

    this.on('invoice.overdue', async (p) => {
      const i = await this.db.selectFrom('finance.invoices').select(['id', 'invoice_number', 'amount_paise', 'paid_paise', 'due_at', 'party_id', 'kind']).where('id', '=', String(p.invoice_id)).executeTakeFirstOrThrow();
      const dealer = i.kind !== 'seller_fee';
      return (await this.center.partyUsers(i.party_id)).map((u) => ({
        userId: u,
        category: 'payments' as const,
        title: `Invoice ${i.invoice_number} is overdue`,
        body: `${formatINR(Number(i.amount_paise) - Number(i.paid_paise))} was due on ${day(i.due_at)}.${dealer ? ' Bidding and buying are paused until it is paid.' : ''}`,
        link: `/invoices/${i.id}`,
        essential: true,
        ...(dealer ? { push: { kind: 'invoice_overdue' as const } } : {}),
      }));
    });
  }
}

// ---------------------------------------------------------------- inbox & preferences
@Injectable()
export class InboxService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async list(actor: Actor, unreadOnly: boolean): Promise<{ items: InboxItem[]; unread: number }> {
    let q = this.db
      .selectFrom('notify.notifications')
      .select(['id', 'category', 'title', 'body', 'link', 'created_at', 'read_at'])
      .where('recipient_user_id', '=', actor.userId)
      .where('channel', '=', 'in_app');
    if (unreadOnly) q = q.where('read_at', 'is', null);
    const [rows, unread] = await Promise.all([q.orderBy('created_at', 'desc').limit(100).execute(), this.unread(actor)]);
    return {
      items: rows.map((r) => ({ id: r.id, category: r.category as NotificationCategory | null, title: r.title ?? '', body: r.body ?? '', link: r.link, created_at: r.created_at.toISOString(), read: !!r.read_at })),
      unread,
    };
  }

  async unread(actor: Actor): Promise<number> {
    const r = await this.db
      .selectFrom('notify.notifications')
      .select(sql<number>`count(*)::int`.as('n'))
      .where('recipient_user_id', '=', actor.userId)
      .where('channel', '=', 'in_app')
      .where('read_at', 'is', null)
      .executeTakeFirstOrThrow();
    return Number(r.n);
  }

  async markRead(actor: Actor, input: { ids?: string[]; all?: boolean }): Promise<{ unread: number }> {
    let q = this.db.updateTable('notify.notifications').set({ read_at: new Date() }).where('recipient_user_id', '=', actor.userId).where('channel', '=', 'in_app').where('read_at', 'is', null);
    if (!input.all) {
      if (!input.ids?.length) return { unread: await this.unread(actor) };
      q = q.where('id', 'in', input.ids);
    }
    await q.execute();
    return { unread: await this.unread(actor) };
  }

  /** The phone of this sign-in. The same phone under another person moves to the one signed in now. */
  async registerDevice(actor: Actor, input: { push_token: string; platform: 'android' | 'ios' }): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await trx
        .deleteFrom('identity.user_devices')
        .where((eb) => eb.or([eb('push_token', '=', input.push_token), eb('session_id', '=', actor.sessionId)]))
        .execute();
      await trx
        .insertInto('identity.user_devices')
        .values({ user_id: actor.userId, session_id: actor.sessionId, app: 'partners', platform: input.platform, push_token: input.push_token })
        .onConflict((oc) => oc.column('push_token').doUpdateSet({ user_id: actor.userId, session_id: actor.sessionId, last_seen_at: new Date() }))
        .execute();
    });
  }

  async removeDevice(actor: Actor): Promise<void> {
    await this.db.deleteFrom('identity.user_devices').where('session_id', '=', actor.sessionId).execute();
  }

  async preferences(actor: Actor): Promise<PreferencesView> {
    const p = await this.db.selectFrom('notify.preferences').select(['whatsapp', 'sms']).where('user_id', '=', actor.userId).executeTakeFirst();
    return { whatsapp: p?.whatsapp ?? true, sms: p?.sms ?? true, in_app: true };
  }

  async setPreferences(actor: Actor, input: { whatsapp: boolean; sms: boolean }): Promise<PreferencesView> {
    await this.db
      .insertInto('notify.preferences')
      .values({ user_id: actor.userId, whatsapp: input.whatsapp, sms: input.sms })
      .onConflict((oc) => oc.column('user_id').doUpdateSet({ whatsapp: input.whatsapp, sms: input.sms, updated_at: new Date() }))
      .execute();
    return this.preferences(actor);
  }
}

@Controller('me')
export class InboxController {
  constructor(private readonly inbox: InboxService) {}

  @Get('notifications')
  async list(@CurrentActor() a: Actor, @Query('unread') unread?: string) {
    return { data: await this.inbox.list(a, unread === 'true') };
  }

  @Get('notifications/unread-count')
  async count(@CurrentActor() a: Actor) {
    return { data: { unread: await this.inbox.unread(a) } };
  }

  @Post('notifications/read')
  @HttpCode(200)
  async read(@CurrentActor() a: Actor, @Body(zp(markReadBody)) b: z.infer<typeof markReadBody>) {
    return { data: await this.inbox.markRead(a, b) };
  }

  @Put('devices')
  async registerDevice(@CurrentActor() a: Actor, @Body(zp(registerPhoneBody)) b: z.infer<typeof registerPhoneBody>) {
    await this.inbox.registerDevice(a, b);
    return { data: { ok: true } };
  }

  @Delete('devices')
  async removeDevice(@CurrentActor() a: Actor) {
    await this.inbox.removeDevice(a);
    return { data: { ok: true } };
  }

  @Get('notification-preferences')
  async prefs(@CurrentActor() a: Actor) {
    return { data: await this.inbox.preferences(a) };
  }

  @Put('notification-preferences')
  async setPrefs(@CurrentActor() a: Actor, @Body(zp(preferencesBody)) b: z.infer<typeof preferencesBody>) {
    return { data: await this.inbox.setPreferences(a, b) };
  }
}

@Module({ controllers: [InboxController], providers: [NotificationCenter, NotificationRules, InboxService], exports: [NotificationCenter] })
export class NotificationCenterModule {}
