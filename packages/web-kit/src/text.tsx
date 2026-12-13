'use client';

import type { InvoiceView, NotificationCategory, RtoTransferView } from '@trust-drive/contracts';
import { createContext, useContext, type ReactNode } from 'react';
import { errorMessage } from './api';

/**
 * The words used by the shared screens (sign-in, inbox, invoices, RC transfers). The default is English, as the
 * TrustDrive and Admin sites show it. A site in another language wraps its pages in KitTextProvider.
 */
export interface KitText {
  /** Locale used to write dates. */
  locale: string;
  loading: string;
  back: string;
  /** What to tell the person when a request fails. */
  error: (err: unknown) => string;
  login: {
    title: string;
    mobile: string;
    mobileHint: string;
    sendCode: string;
    sending: string;
    codeLabel: string;
    sentTo: (phone: string) => string;
    devCode: string;
    verify: string;
    checking: string;
    changeNumber: string;
    resend: string;
  };
  notifications: {
    title: string;
    bell: (unread: number) => string;
    markAll: string;
    all: string;
    unread: string;
    empty: string;
    categories: Record<NotificationCategory, string>;
    justNow: string;
    minutesAgo: (n: number) => string;
    hoursAgo: (n: number) => string;
  };
  invoices: {
    kinds: Record<InvoiceView['kind'], string>;
    status: Record<'paid' | 'due' | 'overdue' | 'cancelled', string>;
    paidOn: (day: string) => string;
    dueOn: (day: string) => string;
    print: string;
    company: string;
    heading: string;
    billTo: string;
    issued: string;
    due: string;
    paid: string;
    description: string;
    amount: string;
    paymentReceived: (day: string) => string;
    balanceDue: string;
    howToPayBefore: string;
    howToPayAfter: string;
    paused: string;
  };
  rto: {
    title: string;
    statuses: Record<RtoTransferView['status'], string>;
    overdue: string;
    noLongerYours: string;
    inYourName: string;
    challansWarning: string;
    weAreFiling: string;
    mustFileBy: (name: string, day: string) => string;
    filingForYou: string;
    transferBy: (day: string) => string;
    sendNewRc: string;
    regNumber: string;
    issuedOn: string;
    photo: string;
    send: string;
  };
}

export const EN_KIT_TEXT: KitText = {
  locale: 'en-IN',
  loading: 'Loading',
  back: 'Back',
  error: errorMessage,
  login: {
    title: 'Sign in',
    mobile: 'Mobile number',
    mobileHint: "We'll send a 6-digit code by SMS",
    sendCode: 'Send code',
    sending: 'Sending…',
    codeLabel: 'Enter the 6-digit code',
    sentTo: (phone) => `Sent to ${phone}`,
    devCode: 'Development mode: your code is',
    verify: 'Verify and continue',
    checking: 'Checking…',
    changeNumber: 'Change number',
    resend: 'Resend code',
  },
  notifications: {
    title: 'Notifications',
    bell: (n) => (n ? `Notifications, ${n} unread` : 'Notifications'),
    markAll: 'Mark all read',
    all: 'All',
    unread: 'unread',
    empty: "Nothing here yet. We'll tell you about offers, auctions, bookings and payments.",
    categories: { selling: 'Selling', buying: 'Buying', dealer: 'Dealer', payments: 'Payments', account: 'Account' },
    justNow: 'just now',
    minutesAgo: (n) => `${n} min ago`,
    hoursAgo: (n) => `${n} h ago`,
  },
  invoices: {
    kinds: { dealer_fee: "Buyer's premium", seller_fee: 'Success fee', vehicle_sale: 'Vehicle' },
    status: { paid: 'Paid', due: 'Due', overdue: 'Overdue', cancelled: 'Cancelled' },
    paidOn: (day) => `paid ${day}`,
    dueOn: (day) => `due ${day}`,
    print: 'Print or save as PDF',
    company: 'Trust Drive · Bengaluru',
    heading: 'Statement of amount due',
    billTo: 'Bill to',
    issued: 'Issued',
    due: 'Due',
    paid: 'Paid',
    description: 'Description',
    amount: 'Amount',
    paymentReceived: (day) => `Payment received ${day} · ref`,
    balanceDue: 'Balance due',
    howToPayBefore: 'Pay by bank transfer (NEFT/RTGS/IMPS) to the Trust Drive account in your agreement, quoting',
    howToPayAfter: 'Our finance team records it against this invoice.',
    paused: 'Bidding and buying are paused until it is paid.',
  },
  rto: {
    title: 'RC transfers',
    statuses: { documents_pending: 'Papers pending', submitted: 'With the RTO', approved: 'New RC issued', rejected: 'Sent back', cancelled: 'Cancelled' },
    overdue: 'Overdue',
    noLongerYours: 'The car is no longer in your name.',
    inYourName: 'The RC is in your name.',
    challansWarning: 'Until the new RC is issued, challans for this car can still reach you.',
    weAreFiling: 'We are filing the transfer.',
    mustFileBy: (name, day) => `${name} must file it by ${day}.`,
    filingForYou: 'Trust Drive is filing the transfer for you.',
    transferBy: (day) => `Transfer the RC to your name at the RTO by ${day}, then send us a copy.`,
    sendNewRc: 'Send the new RC',
    regNumber: 'Registration number on the new RC',
    issuedOn: 'Issued on',
    photo: 'Photo or PDF of the new RC',
    send: 'Send',
  },
};

const KitTextContext = createContext<KitText>(EN_KIT_TEXT);

export function KitTextProvider({ text, children }: { text: KitText; children: ReactNode }) {
  return <KitTextContext.Provider value={text}>{children}</KitTextContext.Provider>;
}

export const useKitText = () => useContext(KitTextContext);
