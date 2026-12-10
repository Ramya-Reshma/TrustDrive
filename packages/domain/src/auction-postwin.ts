/**
 * Dealer auction v2 state machines (ADR 0017): below-reserve negotiation, the post-win journey (confirm → PDI →
 * payment → delivery) and mismatch claims raised at the pre-delivery inspection.
 */
import { defineMachine } from './state-machine';

// ------------------------------------------------------------------ negotiation (top bid below the reserve)
export const NEGOTIATION_STATES = ['open', 'countered', 'seller_asked', 'pending_approval', 'agreed', 'failed'] as const;
export type NegotiationStatus = (typeof NEGOTIATION_STATES)[number];
export type NegotiationEvent =
  | 'counter'
  | 'dealer_accept'
  | 'dealer_decline'
  | 'counter_expired'
  | 'ask_seller'
  | 'propose_accept'
  | 'seller_accept'
  | 'seller_decline'
  | 'approve'
  | 'reject_approval'
  | 'fail';
export const negotiationMachine = defineMachine<NegotiationStatus, NegotiationEvent>({
  name: 'negotiation',
  initial: 'open',
  states: NEGOTIATION_STATES,
  terminal: ['agreed', 'failed'],
  transitions: [
    // Ops send a counter-price to one of the top dealers (1st, then 2nd, then 3rd).
    { from: 'open', event: 'counter', to: 'countered', permission: 'auction.negotiate' },
    { from: 'countered', event: 'dealer_accept', to: 'pending_approval' },
    { from: 'countered', event: 'dealer_decline', to: 'open' },
    { from: 'countered', event: 'counter_expired', to: 'open' },
    // Ops ask the seller to accept a dealer's standing offer (the top bid or an accepted counter).
    { from: 'open', event: 'ask_seller', to: 'seller_asked', permission: 'auction.negotiate' },
    // Trust Drive's own stock: staff accept a bid below the reserve on the company's behalf (a second person approves).
    { from: 'open', event: 'propose_accept', to: 'pending_approval', permission: 'auction.negotiate' },
    { from: 'seller_asked', event: 'seller_accept', to: 'pending_approval' },
    { from: 'seller_asked', event: 'seller_decline', to: 'open' },
    // Accepting below the reserve needs a second staff member (four-eyes) unless SINGLE_OPERATOR_MODE.
    { from: 'pending_approval', event: 'approve', to: 'agreed', permission: 'auction.negotiate' },
    { from: 'pending_approval', event: 'reject_approval', to: 'open', permission: 'auction.negotiate' },
    { from: ['open', 'countered', 'seller_asked', 'pending_approval'], event: 'fail', to: 'failed' },
  ],
});

// ------------------------------------------------------------------ post-win journey
export const POST_WIN_STATES = [
  'awarded',
  'pdi_scheduled',
  'mismatch_claimed',
  'pdi_done',
  'payment_pending',
  'paid',
  'delivered',
  'completed',
  'defaulted',
  'cancelled',
] as const;
export type PostWinStatus = (typeof POST_WIN_STATES)[number];
export type PostWinEvent =
  | 'confirm'
  | 'raise_claim'
  | 'pdi_passed'
  | 'claim_rejected'
  | 'repriced'
  | 'cancel_deal'
  | 'request_payment'
  | 'payment_received'
  | 'deliver'
  | 'complete'
  | 'default';
export const postWinMachine = defineMachine<PostWinStatus, PostWinEvent>({
  name: 'post_win',
  initial: 'awarded',
  states: POST_WIN_STATES,
  terminal: ['completed', 'defaulted', 'cancelled'],
  transitions: [
    // The winner confirms within the confirm window; the PDI is then due within AUCTION_POLICY.pdiHours.
    { from: 'awarded', event: 'confirm', to: 'pdi_scheduled' },
    { from: 'pdi_scheduled', event: 'pdi_passed', to: 'pdi_done' },
    { from: 'pdi_scheduled', event: 'raise_claim', to: 'mismatch_claimed' },
    { from: 'mismatch_claimed', event: 'claim_rejected', to: 'pdi_done', permission: 'auction.claim.review' },
    { from: 'mismatch_claimed', event: 'repriced', to: 'pdi_done', permission: 'auction.claim.review' },
    { from: 'mismatch_claimed', event: 'cancel_deal', to: 'cancelled', permission: 'auction.claim.review' },
    { from: 'pdi_done', event: 'request_payment', to: 'payment_pending' },
    { from: 'payment_pending', event: 'payment_received', to: 'paid', permission: 'auction.postwin.manage' },
    { from: 'paid', event: 'deliver', to: 'delivered', permission: 'auction.postwin.manage' },
    { from: 'delivered', event: 'complete', to: 'completed' },
    // Missed confirm / PDI / payment deadline → penalty + strike, next bidder offered.
    { from: ['awarded', 'pdi_scheduled', 'pdi_done', 'payment_pending'], event: 'default', to: 'defaulted' },
  ],
});

// ------------------------------------------------------------------ mismatch claims
export const CLAIM_STATES = ['open', 'rejected', 'repriced', 'deal_cancelled'] as const;
export type ClaimStatus = (typeof CLAIM_STATES)[number];
export const claimMachine = defineMachine<ClaimStatus, 'reject' | 'reprice' | 'cancel_deal'>({
  name: 'mismatch_claim',
  initial: 'open',
  states: CLAIM_STATES,
  terminal: ['rejected', 'repriced', 'deal_cancelled'],
  transitions: [
    { from: 'open', event: 'reject', to: 'rejected', permission: 'auction.claim.review' },
    { from: 'open', event: 'reprice', to: 'repriced', permission: 'auction.claim.review' },
    { from: 'open', event: 'cancel_deal', to: 'deal_cancelled', permission: 'auction.claim.review' },
  ],
});
