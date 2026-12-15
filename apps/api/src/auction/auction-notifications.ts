import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { formatINR } from '@trust-drive/domain';
import { sql } from 'kysely';
import { DB, type Db } from '../db/database';
import { NotificationCenter, type Message } from '../notify/center.module';
import { OutboxService } from '../platform/outbox.service';

const ist = (d: Date | string) => new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });

/**
 * Auction v2 messages (ADR 0017), through the outbox and the notification centre: each person's channel preferences
 * apply, deadlines always also go by SMS (`essential`), and every message is keyed by its outbox event so a replay never
 * sends twice. Dealers hear about outbid, auto-bid limits, counter-offers, inspection / payment deadlines and delivery;
 * sellers hear that their car is negotiated, live and sold: never who the dealer is.
 */
@Injectable()
export class AuctionNotifications implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly outbox: OutboxService,
    private readonly center: NotificationCenter,
  ) {}

  private on(eventType: string, keyPrefix: string, build: (p: Record<string, unknown>) => Promise<Message[]>) {
    this.outbox.on(eventType, async (e) => {
      const messages = await build(e.payload as Record<string, unknown>);
      if (messages.length) await this.center.send(this.db, `${keyPrefix}:${e.id}`, messages);
    });
  }

  private async auction(id: string) {
    return this.db
      .selectFrom('auction.auctions as a')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'a.vehicle_id')
      .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
      .leftJoin('vehicle.models as md', 'md.id', 'v.model_id')
      .select(['a.id', 'a.case_id', 'a.end_at', 'v.registration_normalized as reg', sql<string>`coalesce(nullif(trim(concat_ws(' ', v.mfg_year::text, mk.name, md.name)), ''), 'the car')`.as('title')])
      .where('a.id', '=', id)
      .executeTakeFirstOrThrow();
  }

  private async post(postWinId: string) {
    return this.db
      .selectFrom('auction.post_win as pw')
      .select(['pw.id', 'pw.auction_id', 'pw.dealer_org_id', 'pw.pdi_deadline', 'pw.payment_deadline', 'pw.final_price_paise', 'pw.delivery_slot_at', 'pw.result_id'])
      .where('pw.id', '=', postWinId)
      .executeTakeFirstOrThrow();
  }

  private toDealer(orgId: string, m: Omit<Message, 'userId' | 'category'>): Promise<Message[]> {
    return this.center.orgMembers(orgId).then((users) => users.map((u) => ({ userId: u, category: 'dealer' as const, ...m })));
  }

  onModuleInit(): void {
    // ---- dealer: bidding
    this.on('auction.bid_placed', 'auction.outbid', async (p) => {
      if (!p.outbid_dealer_org_id) return [];
      const a = await this.auction(String(p.auction_id));
      const top = await this.db.selectFrom('auction.bids').select(sql<string>`max(amount_paise)::text`.as('top')).where('auction_id', '=', a.id).where('status', '=', 'active').executeTakeFirst();
      return this.toDealer(String(p.outbid_dealer_org_id), { title: `Outbid on ${a.title}`, body: `The highest bid is now ${formatINR(Number(top?.top ?? 0))}. Bid again or set an auto-bid.`, link: `/dealer/auctions/${a.id}`, push: { kind: 'outbid', car: a.title } });
    });
    this.on('auction.proxy_exhausted', 'auction.proxy_exhausted', async (p) => {
      const a = await this.auction(String(p.auction_id));
      return this.toDealer(String(p.dealer_org_id), { title: `Your auto-bid maximum was reached on ${a.title}`, body: `Your limit of ${formatINR(Number(p.max_paise))} is no longer enough. Raise it to stay in.`, link: `/dealer/auctions/${a.id}`, push: { kind: 'auto_bid_passed', car: a.title } });
    });

    // ---- dealer: lost (everyone who bid and did not win)
    this.on('auction.awarded', 'auction.lost', async (p) => {
      const a = await this.auction(String(p.auction_id));
      const losers = await this.db.selectFrom('auction.bids').select('dealer_org_id').distinct().where('auction_id', '=', a.id).where('dealer_org_id', '<>', String(p.dealer_org_id)).where('status', '<>', 'void').execute();
      return (await Promise.all(losers.map((l) => this.toDealer(l.dealer_org_id, { title: `Auction ended: ${a.title}`, body: 'Your bid did not win this time. New cars are listed every day.', link: `/dealer/auctions/${a.id}` })))).flat();
    });

    // ---- dealer: negotiation
    this.on('auction.counter_offered', 'auction.counter_offered', async (p) => {
      const a = await this.auction(String(p.auction_id));
      return this.toDealer(String(p.dealer_org_id), { title: `Counter-offer for ${a.title}: ${formatINR(Number(p.counter_paise))}`, body: 'Accept or decline within 2 hours.', link: `/dealer/auctions/${a.id}`, essential: true, push: { kind: 'offer', car: a.title } });
    });

    // ---- dealer: after the win
    this.on('auction.pdi_scheduled', 'auction.pdi_scheduled', async (p) => {
      const pw = await this.post(String(p.post_win_id));
      const a = await this.auction(pw.auction_id);
      return this.toDealer(pw.dealer_org_id, { title: `Inspect ${a.title} before ${ist(pw.pdi_deadline!)}`, body: 'Check the car against its report. Raise a claim if anything does not match.', link: `/dealer/won/${pw.result_id}`, essential: true, push: { kind: 'check', car: a.title } });
    });
    this.on('auction.pdi_reminder', 'auction.pdi_reminder', async (p) => {
      const pw = await this.post(String(p.post_win_id));
      const a = await this.auction(pw.auction_id);
      return this.toDealer(pw.dealer_org_id, { title: `Inspection due soon: ${a.title}`, body: `Confirm or claim by ${ist(pw.pdi_deadline!)}, or part of your deposit is forfeited.`, link: `/dealer/won/${pw.result_id}`, essential: true, push: { kind: 'check_soon', car: a.title } });
    });
    this.on('auction.payment_due', 'auction.payment_due', async (p) => {
      const pw = await this.post(String(p.post_win_id));
      const a = await this.auction(pw.auction_id);
      const who = p.pays === 'seller' ? 'Pay the seller directly; our team will record it.' : 'Pay Trust Drive online or by bank transfer.';
      return this.toDealer(pw.dealer_org_id, { title: `Payment due for ${a.title}: ${formatINR(Number(pw.final_price_paise))}`, body: `${who} Due by ${ist(pw.payment_deadline!)}.`, link: `/dealer/won/${pw.result_id}`, essential: true, push: { kind: 'pay', car: a.title } });
    });
    this.on('auction.payment_reminder', 'auction.payment_reminder', async (p) => {
      const pw = await this.post(String(p.post_win_id));
      const a = await this.auction(pw.auction_id);
      return this.toDealer(pw.dealer_org_id, { title: `Payment due soon: ${a.title}`, body: `Pay by ${ist(pw.payment_deadline!)} or part of your deposit is forfeited.`, link: `/dealer/won/${pw.result_id}`, essential: true, push: { kind: 'pay_soon', car: a.title } });
    });
    this.on('auction.delivery_scheduled', 'auction.delivery_scheduled', async (p) => {
      const pw = await this.post(String(p.post_win_id));
      const a = await this.auction(pw.auction_id);
      return this.toDealer(pw.dealer_org_id, { title: `Delivery booked: ${a.title}`, body: `${p.mode === 'doorstep' ? 'Doorstep delivery' : 'Pick-up at the hub'} on ${ist(String(p.slot_at))}.`, link: `/dealer/won/${pw.result_id}`, push: { kind: 'delivery', car: a.title } });
    });
    this.on('auction.claim_decided', 'auction.claim_decided', async (p) => {
      const a = await this.auction(String(p.auction_id));
      const pw = await this.db.selectFrom('auction.post_win').select(['dealer_org_id', 'result_id']).where('auction_id', '=', a.id).orderBy('created_at', 'desc').limit(1).executeTakeFirstOrThrow();
      const what = p.decision === 'reject' ? 'Your claim was not upheld. Payment is now due.' : p.decision === 'reprice' ? 'Your claim was upheld: the price was reduced. Payment is now due.' : 'Your claim was upheld: the deal is cancelled at no cost to you.';
      return this.toDealer(pw.dealer_org_id, { title: `Claim decided: ${a.title}`, body: what, link: `/dealer/won/${pw.result_id}`, essential: true, push: { kind: 'claim', car: a.title } });
    });

    // ---- dealer: wallet
    this.on('dealer.deposit_topped_up', 'dealer.deposit_topped_up', async (p) => this.toDealer(String(p.organisation_id), { title: `Deposit received: ${formatINR(Number(p.amount_paise))}`, body: 'Your buying limit has been updated.', link: '/dealer/wallet' }));
    this.on('dealer.deposit_low', 'dealer.deposit_low', async (p) => this.toDealer(String(p.organisation_id), { title: 'Your deposit is low', body: 'Top up your deposit to keep bidding.', link: '/dealer/wallet', essential: true, push: { kind: 'deposit_low' } }));

    // ---- seller
    this.on('auction.negotiation_started', 'auction.negotiation_started', async (p) => {
      if (!p.case_id) return [];
      const seller = await this.center.caseSeller(String(p.case_id));
      const a = await this.auction(String(p.auction_id));
      return seller ? [{ userId: seller, category: 'selling' as const, title: `We are negotiating a better price for you: ${a.reg}`, body: 'The best bid was below your target. We will come back to you with the result.', link: `/auctions/${a.id}` }] : [];
    });
    this.on('auction.went_live', 'auction.went_live', async (p) => {
      if (!p.case_id) return [];
      const seller = await this.center.caseSeller(String(p.case_id));
      const a = await this.auction(String(p.auction_id));
      return seller ? [{ userId: seller, category: 'selling' as const, title: `Your car's auction is live: ${a.reg}`, body: `Watch the bids as they come in. Bidding ends about ${ist(a.end_at)}.`, link: `/auctions/${a.id}` }] : [];
    });
  }
}
