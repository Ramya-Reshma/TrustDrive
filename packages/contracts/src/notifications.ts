/** Notification centre (inbox, preferences) and invoices. */
import { z } from 'zod';

const uuid = z.string().uuid();
const paise = z.number().int().min(1).max(100_00_00_000_00);

// ---------------------------------------------------------------- inbox
export const NOTIFICATION_CATEGORIES = ['selling', 'buying', 'dealer', 'payments', 'account'] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export interface InboxItem {
  id: string;
  category: NotificationCategory | null;
  title: string;
  body: string;
  link: string | null;
  created_at: string;
  read: boolean;
}

export const markReadBody = z.object({ ids: z.array(uuid).max(200).optional(), all: z.boolean().optional() }).strict();
/** The phone this sign-in is on, for alerts (Partners app). Sent again whenever the phone's token changes. */
export const registerPhoneBody = z.object({ push_token: z.string().min(20).max(4096), platform: z.enum(['android', 'ios']) }).strict();
export const preferencesBody = z.object({ whatsapp: z.boolean(), sms: z.boolean() }).strict();
export interface PreferencesView {
  whatsapp: boolean;
  sms: boolean;
  /** Always on; cannot be switched off. */
  in_app: true;
}

// ---------------------------------------------------------------- invoices
export interface InvoiceView {
  id: string;
  invoice_number: string;
  kind: 'dealer_fee' | 'seller_fee' | 'vehicle_sale';
  bill_to: { name: string; gstin: string | null; address: string | null };
  description: string;
  vehicle: { registration: string | null; title: string } | null;
  amount_paise: number;
  paid_paise: number;
  balance_paise: number;
  status: 'issued' | 'paid' | 'cancelled';
  overdue: boolean;
  issued_at: string;
  due_at: string;
  paid_at: string | null;
  payments: { amount_paise: number; reference: string; at: string }[];
  /** Until the GST treatment is confirmed (decision D2) this is a statement of amount due, not a tax invoice. */
  tax_note: string;
}

export const invoicePaymentBody = z.object({ amount_paise: paise, bank_reference: z.string().trim().min(6).max(40) }).strict();
