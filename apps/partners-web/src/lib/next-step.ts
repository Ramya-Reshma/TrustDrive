import type { DealerAuctionView, InvoiceView, PostWinView } from '@trust-drive/contracts';

export interface Situation {
  status: string;
  /** Won cars that are not finished. */
  purchases: PostWinView[];
  myBids: DealerAuctionView[];
  /** Cars the dealer has won. */
  wins: DealerAuctionView[];
  invoices: InvoiceView[];
  depositHeld: number;
  depositRequired: number;
  live: number;
  now: number;
}

export type NextStep =
  | { kind: 'confirm' | 'check' | 'pay'; purchase: PostWinView; deadline: string }
  | { kind: 'confirm_win'; auction: DealerAuctionView; deadline: string }
  | { kind: 'offer'; auction: DealerAuctionView }
  | { kind: 'onboarding' | 'applied' | 'rejected' | 'suspended' }
  | { kind: 'overdue'; invoice: InvoiceView }
  | { kind: 'deposit'; required: number }
  | { kind: 'waiting'; auction: DealerAuctionView }
  | { kind: 'ready'; live: number };

/** The one step a purchase is waiting for the dealer to take, with its time limit. */
function purchaseAction(p: PostWinView): Extract<NextStep, { purchase: PostWinView }> | null {
  if (p.status === 'awarded') return { kind: 'confirm', purchase: p, deadline: p.confirm_deadline };
  if (p.status === 'pdi_scheduled' && p.pdi_deadline) return { kind: 'check', purchase: p, deadline: p.pdi_deadline };
  if (p.status === 'payment_pending' && p.payment_deadline) return { kind: 'pay', purchase: p, deadline: p.payment_deadline };
  return null;
}

/** The home screen shows one thing to do. Time limits that cost money come first. */
export function nextStep(s: Situation): NextStep {
  const toConfirm = s.wins.flatMap((a) =>
    a.award && !a.award.tracked && !a.award.confirmed && Date.parse(a.award.confirm_deadline) > s.now
      ? [{ kind: 'confirm_win' as const, auction: a, deadline: a.award.confirm_deadline }]
      : [],
  );
  const actions = [...s.purchases.map(purchaseAction).filter((a) => a !== null), ...toConfirm];
  actions.sort((a, b) => Date.parse(a.deadline) - Date.parse(b.deadline));
  if (actions[0]) return actions[0];
  const offered = s.myBids.find((a) => a.counter_offer && Date.parse(a.counter_offer.deadline) > s.now);
  if (offered) return { kind: 'offer', auction: offered };
  if (s.status === 'onboarding' || s.status === 'applied' || s.status === 'rejected' || s.status === 'suspended') return { kind: s.status };
  const late = s.invoices.find((i) => i.status === 'issued' && i.overdue);
  if (late) return { kind: 'overdue', invoice: late };
  if (s.depositHeld < s.depositRequired) return { kind: 'deposit', required: s.depositRequired };
  // Nothing to do about these, but a dealer whose bid is highest needs to see that the car is not lost.
  const waiting = s.myBids.find((a) => ['closed', 'awaiting_seller', 'negotiation'].includes(a.status) && a.my_status === 'winning');
  if (waiting) return { kind: 'waiting', auction: waiting };
  return { kind: 'ready', live: s.live };
}
