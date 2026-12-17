import type { DealerAuctionEvent, DealerAuctionView } from '@trust-drive/contracts';

type Message<T extends DealerAuctionEvent['type']> = Extract<DealerAuctionEvent, { type: T }>;

/**
 * The price on the screen comes from two sides: live messages, and the answers to what the app asks. An answer can be slower
 * than a message. Both carry the server's time, so the newest price stays and an old one never comes back.
 */
export function withAnswer(shown: DealerAuctionView | null, answer: DealerAuctionView): DealerAuctionView {
  if (!shown || answer.server_time >= shown.server_time) return answer;
  const { current_bid_paise, bid_count, bidder_count, my_status, my_rank, min_next_bid_paise, end_at, extension_count, server_time } = shown;
  return { ...answer, current_bid_paise, bid_count, bidder_count, my_status, my_rank, min_next_bid_paise, end_at, extension_count, server_time };
}

const isNews = (shown: DealerAuctionView, e: { auction_id: string; server_time: string }) => e.auction_id === shown.id && e.server_time >= shown.server_time;

/** Somebody bid: the new price, who is ahead, and the end time if the bid moved it. */
export function withBid(shown: DealerAuctionView, e: Message<'bid_placed'>): DealerAuctionView {
  if (!isNews(shown, e)) return shown;
  const { current_bid_paise, bid_count, bidder_count, my_status, min_next_bid_paise, end_at, server_time } = e;
  return { ...shown, current_bid_paise, bid_count, bidder_count, my_status, min_next_bid_paise, end_at, server_time, my_rank: my_status === 'winning' ? 'highest' : shown.my_bid_paise !== null ? 'not_highest' : null };
}

/** A late bid moved the end. */
export function withMoreTime(shown: DealerAuctionView, e: Message<'extended'>): DealerAuctionView {
  return isNews(shown, e) ? { ...shown, end_at: e.end_at, extension_count: e.extension_count, server_time: e.server_time } : shown;
}
