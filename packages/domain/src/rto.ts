/**
 * RTO (registration) transfer after a change of ownership. Until the RTO issues the RC in the new owner's
 * name, traffic challans, accident liability and tax notices still reach the old owner, so every ownership
 * change in Trust Drive opens a transfer to track to the new RC.
 */
import { defineMachine } from './state-machine';

export const RTO_POLICY = {
  /** Motor Vehicles Act: the new owner reports the transfer within 30 days (same state). */
  dueDays: 30,
  /** Reminders for overdue transfers at most this often. */
  reminderEveryDays: 3,
} as const;

export const RTO_DOCUMENTS = ['form_29', 'form_30', 'rc_original', 'insurance', 'puc', 'buyer_id', 'buyer_address', 'noc_financier', 'form_35'] as const;
export type RtoDocument = (typeof RTO_DOCUMENTS)[number];
export const RTO_DOCUMENT_LABELS: Record<RtoDocument, string> = {
  form_29: 'Form 29 (notice of transfer, signed by the seller)',
  form_30: 'Form 30 (application for transfer, signed by both)',
  rc_original: 'Original RC',
  insurance: 'Valid insurance',
  puc: 'Pollution certificate (PUC)',
  buyer_id: 'New owner’s ID (PAN / Aadhaar)',
  buyer_address: 'New owner’s address proof',
  noc_financier: 'NOC from the financier',
  form_35: 'Form 35 (termination of hypothecation)',
};

/** Hypothecated cars also need the lender's NOC and Form 35 to remove the loan from the RC. */
export function requiredRtoDocuments(f: { hypothecated: boolean }): RtoDocument[] {
  const base: RtoDocument[] = ['form_29', 'form_30', 'rc_original', 'insurance', 'puc', 'buyer_id', 'buyer_address'];
  return f.hypothecated ? [...base, 'noc_financier', 'form_35'] : base;
}

export type RtoResponsible = 'trust_drive' | 'dealer' | 'buyer';

/**
 * Who files the transfer: Trust Drive for cars it buys or sells; the dealer for cars it buys from us or
 * through our auctions and trade marketplace; the buyer for a private sale through an owner listing.
 */
export function rtoResponsible(f: { source: string; toIsTrustDrive: boolean; fromIsTrustDrive: boolean; toIsOrganisation: boolean }): RtoResponsible {
  if (f.toIsTrustDrive || (f.fromIsTrustDrive && !f.toIsOrganisation)) return 'trust_drive';
  if (f.toIsOrganisation) return 'dealer';
  return 'buyer';
}

export function rtoSubmitBlockers(required: RtoDocument[], docs: { doc_type: string; status: string }[]): string[] {
  const out: string[] = [];
  for (const d of required) {
    const doc = docs.find((x) => x.doc_type === d);
    if (!doc) out.push(`${RTO_DOCUMENT_LABELS[d]} is missing`);
    else if (doc.status === 'rejected') out.push(`${RTO_DOCUMENT_LABELS[d]} was rejected; upload it again`);
    else if (doc.status !== 'verified') out.push(`${RTO_DOCUMENT_LABELS[d]} is not verified yet`);
  }
  return out;
}

export const rtoTransferMachine = defineMachine<
  'documents_pending' | 'submitted' | 'approved' | 'rejected' | 'cancelled',
  'submit' | 'approve' | 'reject' | 'reopen' | 'cancel'
>({
  name: 'rto_transfer',
  initial: 'documents_pending',
  states: ['documents_pending', 'submitted', 'approved', 'rejected', 'cancelled'],
  terminal: ['approved', 'cancelled'],
  transitions: [
    { from: 'documents_pending', event: 'submit', to: 'submitted', permission: 'rto.transfer.manage' },
    { from: 'submitted', event: 'approve', to: 'approved', permission: 'rto.transfer.manage' },
    { from: 'submitted', event: 'reject', to: 'rejected', permission: 'rto.transfer.manage' },
    { from: 'rejected', event: 'reopen', to: 'documents_pending', permission: 'rto.transfer.manage' },
    { from: ['documents_pending', 'rejected'], event: 'cancel', to: 'cancelled', permission: 'rto.transfer.manage' },
  ],
});

/** Overdue: past the legal window and still not approved. */
export function rtoOverdue(t: { status: string; dueAt: Date }, now: Date): boolean {
  return (t.status === 'documents_pending' || t.status === 'submitted' || t.status === 'rejected') && t.dueAt.getTime() < now.getTime();
}
