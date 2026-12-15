import type { DealerAuctionView, InvoiceView, PostWinView } from '@trust-drive/contracts';
import { describe, expect, it } from 'vitest';
import { nextStep, type Situation } from './next-step';

const NOW = Date.parse('2026-12-13T10:00:00Z');
const car = (status: string, deadline: string, id = status) =>
  ({ id, result_id: id, status, confirm_deadline: deadline, pdi_deadline: deadline, payment_deadline: deadline }) as PostWinView;
const offer = (deadline: string) => ({ id: 'a1', counter_offer: { counter_paise: 1, deadline } }) as DealerAuctionView;
const invoice = (overdue: boolean, status = 'issued') => ({ id: 'i1', overdue, status }) as InvoiceView;
const base: Situation = { status: 'active', purchases: [], myBids: [], wins: [], invoices: [], depositHeld: 100, depositRequired: 100, live: 3, now: NOW };

describe('what the dealer should do next', () => {
  it('is bidding when nothing else is waiting', () => {
    expect(nextStep(base)).toEqual({ kind: 'ready', live: 3 });
  });

  it('puts a won car needing action first, the earliest deadline winning', () => {
    const later = car('awarded', '2026-12-14T10:00:00Z', 'later');
    const sooner = car('payment_pending', '2026-12-13T12:00:00Z', 'sooner');
    expect(nextStep({ ...base, purchases: [later, sooner], depositHeld: 0 })).toEqual({ kind: 'pay', purchase: sooner, deadline: '2026-12-13T12:00:00Z' });
    expect(nextStep({ ...base, purchases: [later] })).toMatchObject({ kind: 'confirm' });
    expect(nextStep({ ...base, purchases: [car('pdi_scheduled', '2026-12-14T10:00:00Z')] })).toMatchObject({ kind: 'check' });
  });

  it('does not ask for action on a car that is waiting for Trust Drive', () => {
    const waiting = [car('mismatch_claimed', '2026-12-14T10:00:00Z'), car('paid', '2026-12-14T10:00:00Z')];
    expect(nextStep({ ...base, purchases: waiting })).toMatchObject({ kind: 'ready' });
  });

  it('asks to confirm a win that has no purchase page, before its time runs out', () => {
    const win = (over: object) => ({ id: 'a3', award: { tracked: false, confirmed: false, confirm_deadline: '2026-12-14T09:00:00Z', ...over } }) as DealerAuctionView;
    const open = win({});
    expect(nextStep({ ...base, wins: [open], depositHeld: 0 })).toEqual({ kind: 'confirm_win', auction: open, deadline: '2026-12-14T09:00:00Z' });
    expect(nextStep({ ...base, wins: [win({ confirmed: true })] })).toMatchObject({ kind: 'ready' });
    expect(nextStep({ ...base, wins: [win({ tracked: true })] })).toMatchObject({ kind: 'ready' });
    expect(nextStep({ ...base, wins: [win({ confirm_deadline: '2026-12-13T09:00:00Z' })] })).toMatchObject({ kind: 'ready' });
    const sooner = car('payment_pending', '2026-12-13T12:00:00Z');
    expect(nextStep({ ...base, wins: [open], purchases: [sooner] })).toMatchObject({ kind: 'pay' });
  });

  it('then an open price offer, ignoring one whose time has passed', () => {
    const open = offer('2026-12-13T11:00:00Z');
    expect(nextStep({ ...base, myBids: [open], depositHeld: 0 })).toEqual({ kind: 'offer', auction: open });
    expect(nextStep({ ...base, myBids: [offer('2026-12-13T09:00:00Z')] })).toMatchObject({ kind: 'ready' });
  });

  it('says a closed car the dealer leads is waiting for the seller, after money matters', () => {
    const led = { id: 'a2', status: 'awaiting_seller', my_status: 'winning', counter_offer: null } as DealerAuctionView;
    expect(nextStep({ ...base, myBids: [led] })).toEqual({ kind: 'waiting', auction: led });
    expect(nextStep({ ...base, myBids: [led], depositHeld: 0 })).toMatchObject({ kind: 'deposit' });
    expect(nextStep({ ...base, myBids: [{ ...led, status: 'live' }] })).toMatchObject({ kind: 'ready' });
    expect(nextStep({ ...base, myBids: [{ ...led, my_status: 'outbid' }] })).toMatchObject({ kind: 'ready' });
  });

  it('then the application state when the account is not active', () => {
    expect(nextStep({ ...base, status: 'applied', depositHeld: 0 })).toEqual({ kind: 'applied' });
    expect(nextStep({ ...base, status: 'suspended' })).toEqual({ kind: 'suspended' });
  });

  it('then an overdue invoice, then a short deposit', () => {
    const late = invoice(true);
    expect(nextStep({ ...base, invoices: [invoice(false), late], depositHeld: 0 })).toEqual({ kind: 'overdue', invoice: late });
    expect(nextStep({ ...base, invoices: [invoice(true, 'paid')], depositHeld: 40 })).toEqual({ kind: 'deposit', required: 100 });
  });
});
