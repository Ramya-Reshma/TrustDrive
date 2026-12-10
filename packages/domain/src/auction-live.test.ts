import { describe, expect, it } from 'vitest';
import {
  applyAntiSniping,
  AUCTION_POLICY,
  auctionMachine,
  buyingLimit,
  buyingPowerCheck,
  canRelaunch,
  claimMachine,
  dealerViewOfAuction,
  findTransition,
  incrementFor,
  liveBidRejection,
  minimumNextBid,
  negotiationMachine,
  postWinMachine,
  resolveProxyBids,
  suggestRelaunchPrice,
  type AuctionFacts,
  type ProxyIn,
} from './index';

const L = (lakh: number) => Math.round(lakh * 1_00_000_00);
const R = (rupees: number) => rupees * 100;
const proxy = (dealerId: string, maxPaise: number, seq: number, capPaise?: number): ProxyIn => ({ proxyId: `p-${dealerId}`, dealerId, maxPaise, seq, capPaise });

describe('increment ladder', () => {
  it.each([
    [L(1), R(1_000)],
    [L(1.99), R(1_000)],
    [L(2), R(2_000)],
    [L(4.99), R(2_000)],
    [L(5), R(5_000)],
    [L(9.99), R(5_000)],
    [L(10), R(10_000)],
    [L(40), R(10_000)],
  ])('incrementFor(%i) = %i', (amount, step) => {
    expect(incrementFor(amount)).toBe(step);
  });

  it('uses a snapshotted ladder when given one', () => {
    expect(incrementFor(L(3), [{ belowPaise: null, stepPaise: R(3_000) }])).toBe(R(3_000));
  });

  it('first bid is the start price, then current + increment, crossing ladder boundaries', () => {
    expect(minimumNextBid(L(3), null)).toBe(L(3));
    expect(minimumNextBid(L(1), L(1.99))).toBe(L(1.99) + R(1_000));
    expect(minimumNextBid(L(1), L(2))).toBe(L(2) + R(2_000));
    expect(minimumNextBid(L(1), L(9.99))).toBe(L(9.99) + R(5_000));
    expect(minimumNextBid(L(1), L(10))).toBe(L(10) + R(10_000));
  });
});

describe('resolveProxyBids', () => {
  it('a single auto-bidder opens at the start price', () => {
    const r = resolveProxyBids({ startPricePaise: L(3), current: null, proxies: [proxy('A', L(4), 1)] });
    expect(r.leader).toEqual({ dealerId: 'A', amountPaise: L(3) });
    expect(r.bids).toEqual([{ dealerId: 'A', amountPaise: L(3), source: 'auto', proxyId: 'p-A' }]);
  });

  it('two maximums: lower max + one increment, the loser recorded at their max', () => {
    const r = resolveProxyBids({ startPricePaise: L(3), current: null, proxies: [proxy('A', L(5), 1), proxy('B', L(4), 2)] });
    expect(r.leader).toEqual({ dealerId: 'A', amountPaise: L(4) + R(2_000) });
    expect(r.bids.map((b) => [b.dealerId, b.amountPaise])).toEqual([
      ['B', L(4)],
      ['A', L(4.02)],
    ]);
    expect(r.exhaustedProxyIds).toEqual(['p-B']);
  });

  it('the price is capped at the winner’s maximum', () => {
    const r = resolveProxyBids({ startPricePaise: L(3), current: null, proxies: [proxy('A', L(4.01), 1), proxy('B', L(4), 2)] });
    expect(r.leader).toEqual({ dealerId: 'A', amountPaise: L(4.01) });
  });

  it('equal maximums: the earlier proxy wins at that maximum, the later one is not recorded', () => {
    const r = resolveProxyBids({ startPricePaise: L(3), current: null, proxies: [proxy('B', L(4), 2), proxy('A', L(4), 1)] });
    expect(r.leader).toEqual({ dealerId: 'A', amountPaise: L(4) });
    expect(r.bids).toEqual([{ dealerId: 'A', amountPaise: L(4), source: 'auto', proxyId: 'p-A' }]);
    expect(r.exhaustedProxyIds).toContain('p-B');
  });

  it('a maximum equal to the current price cannot bid', () => {
    const r = resolveProxyBids({ startPricePaise: L(3), current: { dealerId: 'X', amountPaise: L(3.5) }, proxies: [proxy('A', L(3.5), 1)] });
    expect(r.leader).toEqual({ dealerId: 'X', amountPaise: L(3.5) });
    expect(r.bids).toEqual([]);
    expect(r.exhaustedProxyIds).toEqual(['p-A']);
  });

  it('a maximum of exactly the minimum next bid takes the lead at that amount', () => {
    const r = resolveProxyBids({ startPricePaise: L(3), current: { dealerId: 'X', amountPaise: L(3.5) }, proxies: [proxy('A', L(3.52), 1)] });
    expect(r.leader).toEqual({ dealerId: 'A', amountPaise: L(3.52) });
  });

  it('three auto-bidders: the top two decide the price, losers recorded lowest first', () => {
    const r = resolveProxyBids({ startPricePaise: L(3), current: null, proxies: [proxy('A', L(6), 1), proxy('B', L(4.5), 2), proxy('C', L(5.2), 3)] });
    expect(r.leader).toEqual({ dealerId: 'A', amountPaise: L(5.2) + R(5_000) });
    expect(r.bids.map((b) => b.dealerId)).toEqual(['B', 'C', 'A']);
    expect(new Set(r.exhaustedProxyIds)).toEqual(new Set(['p-B', 'p-C']));
  });

  it('a manual bid above every maximum leads at its own amount; proxies are exhausted', () => {
    const r = resolveProxyBids({ startPricePaise: L(3), current: { dealerId: 'A', amountPaise: L(3.2) }, proxies: [proxy('A', L(4), 1), proxy('B', L(3.8), 2)], manual: { dealerId: 'M', amountPaise: L(4.5) } });
    expect(r.leader).toEqual({ dealerId: 'M', amountPaise: L(4.5) });
    expect(r.bids).toEqual([{ dealerId: 'M', amountPaise: L(4.5), source: 'manual', proxyId: null }]);
    expect(new Set(r.exhaustedProxyIds)).toEqual(new Set(['p-A', 'p-B']));
  });

  it('a manual bid below a standing maximum is answered by that auto-bidder in the same resolution', () => {
    const r = resolveProxyBids({ startPricePaise: L(3), current: { dealerId: 'A', amountPaise: L(3) }, proxies: [proxy('A', L(5), 1)], manual: { dealerId: 'M', amountPaise: L(3.5) } });
    expect(r.bids.map((b) => [b.dealerId, b.amountPaise, b.source])).toEqual([
      ['M', L(3.5), 'manual'],
      ['A', L(3.52), 'auto'],
    ]);
    expect(r.leader).toEqual({ dealerId: 'A', amountPaise: L(3.52) });
  });

  it('a manual bid equal to a standing maximum wins: the auto-bidder cannot exceed it', () => {
    const r = resolveProxyBids({ startPricePaise: L(3), current: { dealerId: 'A', amountPaise: L(3) }, proxies: [proxy('A', L(3.5), 1)], manual: { dealerId: 'M', amountPaise: L(3.5) } });
    expect(r.leader).toEqual({ dealerId: 'M', amountPaise: L(3.5) });
    expect(r.exhaustedProxyIds).toEqual(['p-A']);
  });

  it('the leader with a maximum defends against a new proxy, raising only as needed', () => {
    const r = resolveProxyBids({ startPricePaise: L(3), current: { dealerId: 'A', amountPaise: L(3) }, proxies: [proxy('A', L(5), 1), proxy('B', L(3.4), 2)] });
    expect(r.bids.map((b) => [b.dealerId, b.amountPaise])).toEqual([
      ['B', L(3.4)],
      ['A', L(3.42)],
    ]);
  });

  it('the leader with no maximum is overtaken at the minimum next bid', () => {
    const r = resolveProxyBids({ startPricePaise: L(3), current: { dealerId: 'X', amountPaise: L(3) }, proxies: [proxy('A', L(5), 1)] });
    expect(r.leader).toEqual({ dealerId: 'A', amountPaise: L(3.02) });
  });

  it('a leader whose own maximum ties a challenger keeps the lead when their proxy is earlier', () => {
    const r = resolveProxyBids({ startPricePaise: L(3), current: { dealerId: 'A', amountPaise: L(3) }, proxies: [proxy('A', L(4), 1), proxy('B', L(4), 2)] });
    expect(r.leader).toEqual({ dealerId: 'A', amountPaise: L(4) });
  });

  it('an increment crossing a ladder boundary is taken from the runner-up’s band', () => {
    const r = resolveProxyBids({ startPricePaise: L(1.9), current: null, proxies: [proxy('A', L(3), 1), proxy('B', L(1.99), 2)] });
    // runner-up ₹1.99 L is in the ₹1,000 band → ₹2 L; the next minimum is then in the ₹2,000 band
    expect(r.leader).toEqual({ dealerId: 'A', amountPaise: L(2) });
    expect(minimumNextBid(L(1.9), r.leader!.amountPaise)).toBe(L(2.02));
  });

  it('a maximum that is not a whole thousand is rounded down', () => {
    const r = resolveProxyBids({ startPricePaise: L(3), current: null, proxies: [proxy('A', L(5), 1), proxy('B', R(399_500), 2)] });
    expect(r.bids[0]).toMatchObject({ dealerId: 'B', amountPaise: R(399_000) });
  });

  it('buying power caps the effective maximum', () => {
    const r = resolveProxyBids({ startPricePaise: L(3), current: null, proxies: [proxy('A', L(9), 1, L(3.3)), proxy('B', L(4), 2)] });
    expect(r.leader).toEqual({ dealerId: 'B', amountPaise: L(3.32) });
  });

  it('nothing to do with no proxies and no manual bid', () => {
    expect(resolveProxyBids({ startPricePaise: L(3), current: null, proxies: [] })).toEqual({ bids: [], leader: null, exhaustedProxyIds: [] });
  });

  it('every generated amount is a whole thousand of rupees and the leader is strictly highest', () => {
    for (let i = 0; i < 200; i++) {
      const proxies = Array.from({ length: 1 + (i % 5) }, (_, k) => proxy(`D${k}`, L(3) + Math.floor(Math.random() * 300) * R(1_000), k));
      const r = resolveProxyBids({ startPricePaise: L(3), current: null, proxies });
      for (const b of r.bids) expect(b.amountPaise % R(1_000)).toBe(0);
      const others = r.bids.filter((b) => b !== r.bids[r.bids.length - 1]);
      for (const o of others) expect(o.amountPaise).toBeLessThan(r.leader!.amountPaise);
      const top = Math.max(...proxies.map((p) => p.maxPaise));
      expect(r.leader!.amountPaise).toBeLessThanOrEqual(top);
    }
  });
});

describe('anti-sniping', () => {
  const end = new Date('2026-12-10T10:30:00Z');
  const hard = new Date('2026-12-10T10:50:00Z');
  it('a bid in the last two minutes extends to now + 2 minutes', () => {
    const now = new Date('2026-12-10T10:29:00Z');
    expect(applyAntiSniping({ now, endAt: end, hardEndAt: hard, extensionCount: 0 })).toEqual({ endAt: new Date('2026-12-10T10:31:00Z'), extensionCount: 1, extended: true });
  });
  it('an earlier bid does not extend', () => {
    expect(applyAntiSniping({ now: new Date('2026-12-10T10:20:00Z'), endAt: end, hardEndAt: hard, extensionCount: 0 }).extended).toBe(false);
  });
  it('never more than the maximum number of extensions', () => {
    expect(applyAntiSniping({ now: new Date('2026-12-10T10:29:30Z'), endAt: end, hardEndAt: hard, extensionCount: AUCTION_POLICY.live.maxExtensions }).extended).toBe(false);
  });
  it('never past the hard stop', () => {
    const r = applyAntiSniping({ now: new Date('2026-12-10T10:49:30Z'), endAt: new Date('2026-12-10T10:50:00Z'), hardEndAt: hard, extensionCount: 3 });
    expect(r.endAt).toEqual(hard);
    expect(r.extended).toBe(false);
  });
  it('partly capped by the hard stop still extends', () => {
    const r = applyAntiSniping({ now: new Date('2026-12-10T10:48:30Z'), endAt: new Date('2026-12-10T10:49:00Z'), hardEndAt: hard, extensionCount: 3 });
    expect(r).toEqual({ endAt: hard, extensionCount: 4, extended: true });
  });
  it('a bid at or after the end never extends', () => {
    expect(applyAntiSniping({ now: end, endAt: end, hardEndAt: hard, extensionCount: 0 }).extended).toBe(false);
  });
});

describe('buying power', () => {
  it('limit = deposit × 40 by default, or the dealer override', () => {
    expect(buyingLimit(R(25_000))).toBe(L(10));
    expect(buyingLimit(R(25_000), 60)).toBe(L(15));
    expect(buyingLimit(-100)).toBe(0);
  });
  it('allows a bid within the limit and refuses one above it', () => {
    expect(buyingPowerCheck({ depositHeldPaise: R(25_000), otherExposurePaise: L(6), amountPaise: L(4) }).ok).toBe(true);
    const no = buyingPowerCheck({ depositHeldPaise: R(25_000), otherExposurePaise: L(6), amountPaise: L(4.01) });
    expect(no).toMatchObject({ ok: false, availablePaise: L(4), message: 'Top up your deposit to bid more' });
  });
  it('no deposit, no buying power', () => {
    expect(buyingPowerCheck({ depositHeldPaise: 0, otherExposurePaise: 0, amountPaise: L(1) }).ok).toBe(false);
  });
});

describe('relaunch', () => {
  it('suggests the last top bid when there was one', () => {
    expect(suggestRelaunchPrice(L(4), L(3.6))).toBe(L(3.6));
  });
  it('else the previous start − 5%, rounded down to whole thousands', () => {
    expect(suggestRelaunchPrice(L(4), null)).toBe(L(3.8));
    expect(suggestRelaunchPrice(R(333_333), null)).toBe(R(316_000));
  });
  it('allows at most three attempts', () => {
    expect(canRelaunch(1)).toBe(true);
    expect(canRelaunch(2)).toBe(true);
    expect(canRelaunch(3)).toBe(false);
  });
});

describe('dealerViewOfAuction (redaction)', () => {
  const facts = (over: Partial<AuctionFacts> = {}): AuctionFacts => ({
    format: 'live',
    status: 'live',
    startPricePaise: L(3),
    minIncrementPaise: R(2_000),
    endAt: new Date('2026-12-10T10:30:00Z'),
    extensionCount: 0,
    top: { dealerId: 'rival-org-id', amountPaise: L(3.5) },
    bidCount: 7,
    bidderCount: 3,
    serverTime: new Date('2026-12-10T10:20:00Z'),
    ...over,
  });
  it('live: shows the price, counts and my status, never the rival’s id', () => {
    const v = dealerViewOfAuction(facts(), { dealerId: 'me', myBidPaise: L(3.4), myMaxPaise: null });
    expect(v).toMatchObject({ current_bid_paise: L(3.5), bid_count: 7, bidder_count: 3, my_status: 'outbid', min_next_bid_paise: L(3.52) });
    expect(JSON.stringify(v)).not.toContain('rival-org-id');
  });
  it('winning when I hold the top bid; my maximum is visible only to me', () => {
    const v = dealerViewOfAuction(facts({ top: { dealerId: 'me', amountPaise: L(3.5) } }), { dealerId: 'me', myBidPaise: L(3.5), myMaxPaise: L(4) });
    expect(v).toMatchObject({ my_status: 'winning', my_max_paise: L(4) });
  });
  it('not bidding when I have neither a bid nor a maximum', () => {
    expect(dealerViewOfAuction(facts(), { dealerId: 'me', myBidPaise: null, myMaxPaise: null }).my_status).toBe('not_bidding');
  });
  it('sealed: no price or counts, minimum is my own bid + increment', () => {
    const v = dealerViewOfAuction(facts({ format: 'sealed' }), { dealerId: 'me', myBidPaise: L(3.4), myMaxPaise: null });
    expect(v).toMatchObject({ current_bid_paise: null, bid_count: null, bidder_count: null, min_next_bid_paise: L(3.42) });
  });
  it('has no key that could carry another dealer’s identity or maximum', () => {
    const v = dealerViewOfAuction(facts(), { dealerId: 'me', myBidPaise: null, myMaxPaise: null });
    for (const k of Object.keys(v)) expect(k).not.toMatch(/dealer|org|name|leader|winner/);
    expect(Object.keys(v).filter((k) => k.includes('max'))).toEqual(['my_max_paise']);
  });
});

describe('v2 machines', () => {
  it('auction: below reserve → negotiation → award, present or fail', () => {
    expect(findTransition(auctionMachine, 'closed', 'below_reserve')?.to).toBe('negotiation');
    expect(findTransition(auctionMachine, 'negotiation', 'award')?.to).toBe('awarded');
    expect(findTransition(auctionMachine, 'negotiation', 'present')?.to).toBe('awaiting_seller');
    expect(findTransition(auctionMachine, 'negotiation', 'negotiation_failed')?.to).toBe('no_sale');
    expect(findTransition(auctionMachine, 'awarded', 'deal_cancelled')?.to).toBe('no_sale');
  });
  it('negotiation: counter accepted needs approval; declined or expired returns to open', () => {
    expect(findTransition(negotiationMachine, 'countered', 'dealer_accept')?.to).toBe('pending_approval');
    expect(findTransition(negotiationMachine, 'countered', 'counter_expired')?.to).toBe('open');
    expect(findTransition(negotiationMachine, 'pending_approval', 'approve')?.to).toBe('agreed');
    expect(findTransition(negotiationMachine, 'agreed', 'fail')).toBeUndefined();
  });
  it('post-win: confirm → PDI → payment → delivery → completed; claims branch; defaults only before payment', () => {
    const path = ['confirm', 'pdi_passed', 'request_payment', 'payment_received', 'deliver', 'complete'] as const;
    let s: string = 'awarded';
    for (const e of path) s = findTransition(postWinMachine, s as never, e)!.to;
    expect(s).toBe('completed');
    expect(findTransition(postWinMachine, 'pdi_scheduled', 'raise_claim')?.to).toBe('mismatch_claimed');
    expect(findTransition(postWinMachine, 'mismatch_claimed', 'cancel_deal')?.to).toBe('cancelled');
    expect(findTransition(postWinMachine, 'paid', 'default')).toBeUndefined();
    expect(findTransition(postWinMachine, 'payment_pending', 'default')?.to).toBe('defaulted');
  });
  it('claims end in exactly one outcome', () => {
    expect(findTransition(claimMachine, 'open', 'reprice')?.to).toBe('repriced');
    expect(findTransition(claimMachine, 'repriced', 'reject')).toBeUndefined();
  });
});

describe('liveBidRejection', () => {
  const base = { now: new Date('2026-12-10T10:10:00Z'), startAt: new Date('2026-12-10T10:00:00Z'), endAt: new Date('2026-12-10T10:30:00Z'), status: 'live', startPricePaise: L(3), currentHighPaise: L(3.5), amountPaise: L(3.52) };
  it('accepts the minimum next bid', () => expect(liveBidRejection(base)).toBeNull());
  it('refuses a bid below current + increment', () => expect(liveBidRejection({ ...base, amountPaise: L(3.51) })).toMatchObject({ code: 'BID_TOO_LOW' }));
  it('refuses at or after the end by the database clock', () => {
    expect(liveBidRejection({ ...base, now: base.endAt })).toMatchObject({ code: 'AUCTION_NOT_LIVE' });
    expect(liveBidRejection({ ...base, now: new Date('2026-12-10T10:30:01Z') })).toMatchObject({ code: 'AUCTION_NOT_LIVE' });
  });
  it('refuses before the start and in other states', () => {
    expect(liveBidRejection({ ...base, now: new Date('2026-12-10T09:59:00Z') })).toMatchObject({ code: 'AUCTION_NOT_LIVE' });
    expect(liveBidRejection({ ...base, status: 'closed' })).toMatchObject({ code: 'AUCTION_NOT_LIVE' });
  });
  it('refuses amounts that are not whole thousands', () => expect(liveBidRejection({ ...base, amountPaise: L(3.52) + 50 })).toMatchObject({ code: 'BID_INVALID' }));
  it('the first bid must reach the start price', () => {
    expect(liveBidRejection({ ...base, currentHighPaise: null, amountPaise: L(2.99) })).toMatchObject({ code: 'BID_TOO_LOW' });
    expect(liveBidRejection({ ...base, currentHighPaise: null, amountPaise: L(3) })).toBeNull();
  });
});
