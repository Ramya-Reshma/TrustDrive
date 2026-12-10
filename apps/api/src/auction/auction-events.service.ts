import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import type { DealerAuctionEvent, OpsAuctionEvent, SellerAuctionEvent } from '@trust-drive/contracts';
import { dealerViewOfAuction } from '@trust-drive/domain';
import { Observable } from 'rxjs';
import pg from 'pg';
import { APP_CONFIG, type AppConfig } from '../config/env';
import { DB, type Db } from '../db/database';
import { AUCTION_EVENTS_CHANNEL, type AuctionNoticeKind } from '../platform/auction-notify';
import { AuctionCore } from './auction-core.service';

interface Notice {
  auction_id: string;
  kinds: AuctionNoticeKind[];
  bid_ids?: string[];
}

type Audience = 'dealer' | 'seller' | 'ops';
interface Subscriber {
  audience: Audience;
  orgId?: string;
  auctionIds: Set<string>;
  send(event: unknown): void;
}

const CLOSED_STATES = ['closed', 'awaiting_seller', 'negotiation'];
const RESULT_STATES = ['awarded', 'completed', 'no_sale', 'cancelled'];

/**
 * Server-Sent Events for auctions. Each API instance holds one LISTEN connection (opened with the first subscriber) and
 * fans a notice out to its own subscribers, each with a view tailored to their audience: dealers get dealerViewOfAuction
 * (never another dealer's identity or maximum), sellers get the price and count, staff get names. Every event carries
 * the database time so the client's countdown can be corrected. Clients re-fetch state on (re)connect and poll as a
 * fallback.
 */
@Injectable()
export class AuctionEventsService implements OnModuleDestroy {
  private readonly log = new Logger('AuctionEvents');
  private readonly subs = new Set<Subscriber>();
  private client: pg.Client | null = null;
  private connecting: Promise<void> | null = null;
  private retry: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly core: AuctionCore,
  ) {}

  async onModuleDestroy() {
    this.closed = true;
    if (this.retry) clearTimeout(this.retry);
    this.subs.clear();
    const c = this.client;
    this.client = null;
    if (c) await c.end().catch(() => undefined);
  }

  // ---------------------------------------------------------------- subscribing
  stream(audience: Audience, auctionIds: string[], opts: { orgId?: string } = {}): Observable<{ data: unknown }> {
    return new Observable((observer) => {
      const sub: Subscriber = { audience, orgId: opts.orgId, auctionIds: new Set(auctionIds), send: (event) => observer.next({ data: event }) };
      this.subs.add(sub);
      void this.ensureListening().then(() => sub.send({ type: 'hello', server_time: new Date().toISOString() }));
      // A comment-like ping every 15 s keeps proxies from closing an idle stream and lets the client check its clock.
      const ping = setInterval(() => sub.send({ type: 'ping', server_time: new Date().toISOString() }), 15_000);
      return () => {
        clearInterval(ping);
        this.subs.delete(sub);
        if (!this.subs.size) void this.stopListening();
      };
    });
  }

  get subscriberCount() {
    return this.subs.size;
  }

  // ---------------------------------------------------------------- LISTEN connection
  private ensureListening(): Promise<void> {
    if (this.client) return Promise.resolve();
    this.connecting ??= this.connect().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async connect(): Promise<void> {
    if (this.closed) return;
    const client = new pg.Client({ connectionString: this.cfg.DATABASE_URL, application_name: 'trust-drive-auction-events' });
    client.on('notification', (msg) => {
      if (msg.channel !== AUCTION_EVENTS_CHANNEL || !msg.payload) return;
      void this.dispatch(JSON.parse(msg.payload) as Notice).catch((err) => this.log.warn(`dispatch: ${(err as Error).message}`));
    });
    const lost = (err?: Error) => {
      if (this.client !== client) return;
      this.client = null;
      if (err) this.log.warn(`LISTEN connection lost: ${err.message}`);
      void client.end().catch(() => undefined);
      if (!this.closed && this.subs.size) {
        this.retry = setTimeout(() => {
          this.retry = null;
          // Missed notices are covered by the client: a hello on reconnect makes every stream re-fetch its state.
          void this.ensureListening().then(() => this.broadcastHello());
        }, 1000);
      }
    };
    client.on('error', lost);
    client.on('end', () => lost());
    await client.connect();
    await client.query(`LISTEN ${AUCTION_EVENTS_CHANNEL}`);
    this.client = client;
  }

  private async stopListening() {
    const c = this.client;
    this.client = null;
    if (c) await c.end().catch(() => undefined);
  }

  private broadcastHello() {
    const event = { type: 'hello', server_time: new Date().toISOString() };
    for (const s of this.subs) s.send(event);
  }

  // ---------------------------------------------------------------- fan-out
  private async dispatch(n: Notice) {
    const watchers = [...this.subs].filter((s) => s.auctionIds.has(n.auction_id));
    if (!watchers.length) return;
    const f = await this.core.facts(this.db, n.auction_id);
    const serverTime = f.serverTime.toISOString();
    const endAt = f.endAt.toISOString();

    const dealers = watchers.filter((s) => s.audience === 'dealer' && s.orgId);
    if (dealers.length) {
      const orgIds = [...new Set(dealers.map((s) => s.orgId!))];
      const [bids, proxies, winner] = await Promise.all([
        this.db.selectFrom('auction.bids').select(['dealer_org_id', 'amount_paise']).where('auction_id', '=', n.auction_id).where('dealer_org_id', 'in', orgIds).where('status', 'in', ['active', 'won']).execute(),
        this.db.selectFrom('auction.proxy_bids').select(['dealer_org_id', 'max_paise']).where('auction_id', '=', n.auction_id).where('dealer_org_id', 'in', orgIds).where('status', 'in', ['active', 'exhausted']).orderBy('seq').execute(),
        this.db.selectFrom('auction.auction_results').select('dealer_org_id').where('auction_id', '=', n.auction_id).where('status', '<>', 'defaulted').executeTakeFirst(),
      ]);
      const myBid = new Map(bids.map((b) => [b.dealer_org_id, Number(b.amount_paise)]));
      const myMax = new Map(proxies.map((p) => [p.dealer_org_id, Number(p.max_paise)])); // later rows (newer) win
      for (const s of dealers) {
        const state = dealerViewOfAuction(f, { dealerId: s.orgId!, myBidPaise: myBid.get(s.orgId!) ?? null, myMaxPaise: myMax.get(s.orgId!) ?? null });
        const out: DealerAuctionEvent[] = [];
        if (n.kinds.includes('bid')) {
          out.push({ type: 'bid_placed', auction_id: n.auction_id, current_bid_paise: state.current_bid_paise, bid_count: state.bid_count, bidder_count: state.bidder_count, my_status: state.my_status, min_next_bid_paise: state.min_next_bid_paise, end_at: state.end_at, server_time: serverTime });
        }
        if (n.kinds.includes('extended')) out.push({ type: 'extended', auction_id: n.auction_id, end_at: state.end_at, extension_count: state.extension_count, server_time: serverTime });
        if (n.kinds.includes('status')) {
          if (CLOSED_STATES.includes(f.status)) out.push({ type: 'closed', auction_id: n.auction_id, status: f.status, server_time: serverTime });
          if (RESULT_STATES.includes(f.status)) {
            const outcome = f.status === 'no_sale' || f.status === 'cancelled' ? 'no_sale' : winner ? (winner.dealer_org_id === s.orgId ? 'won' : 'lost') : 'pending';
            out.push({ type: 'result', auction_id: n.auction_id, outcome, server_time: serverTime });
          }
        }
        for (const e of out) s.send(e);
      }
    }

    for (const s of watchers.filter((w) => w.audience === 'seller')) {
      const out: SellerAuctionEvent[] = [];
      // Sealed auctions show the seller nothing until bidding closes: only live ones stream the price.
      if (f.format === 'live' && n.kinds.includes('bid')) out.push({ type: 'bid_placed', auction_id: n.auction_id, top_bid_paise: f.top?.amountPaise ?? null, bid_count: f.bidCount, end_at: endAt, server_time: serverTime });
      if (n.kinds.includes('extended')) out.push({ type: 'extended', auction_id: n.auction_id, end_at: endAt, server_time: serverTime });
      if (n.kinds.includes('status')) {
        if (CLOSED_STATES.includes(f.status)) out.push({ type: 'closed', auction_id: n.auction_id, status: f.status, server_time: serverTime });
        if (RESULT_STATES.includes(f.status)) out.push({ type: 'result', auction_id: n.auction_id, status: f.status, server_time: serverTime });
      }
      for (const e of out) s.send(e);
    }

    const staff = watchers.filter((s) => s.audience === 'ops');
    if (staff.length) {
      const bids = n.bid_ids?.length
        ? await this.db
            .selectFrom('auction.bids as b')
            .innerJoin('identity.organisations as o', 'o.id', 'b.dealer_org_id')
            .select(['o.trade_name', 'o.legal_name', 'b.amount_paise', 'b.source', 'b.placed_at'])
            .where('b.id', 'in', n.bid_ids)
            .orderBy('b.placed_at')
            .execute()
        : [];
      for (const s of staff) {
        const out: OpsAuctionEvent[] = [];
        if (n.kinds.includes('bid')) for (const b of bids) out.push({ type: 'bid_placed', auction_id: n.auction_id, dealer: b.trade_name ?? b.legal_name, amount_paise: Number(b.amount_paise), source: b.source, bid_count: f.bidCount, end_at: endAt, server_time: serverTime });
        if (n.kinds.includes('extended')) out.push({ type: 'extended', auction_id: n.auction_id, end_at: endAt, extension_count: f.extensionCount, server_time: serverTime });
        if (n.kinds.includes('status')) {
          if (CLOSED_STATES.includes(f.status)) out.push({ type: 'closed', auction_id: n.auction_id, status: f.status, server_time: serverTime });
          if (RESULT_STATES.includes(f.status)) out.push({ type: 'result', auction_id: n.auction_id, status: f.status, server_time: serverTime });
        }
        for (const e of out) s.send(e);
      }
    }
  }
}
