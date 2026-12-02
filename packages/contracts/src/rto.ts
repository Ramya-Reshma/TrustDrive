/** RTO (registration) transfer tracking after a change of ownership. */
import { z } from 'zod';

const uuid = z.string().uuid();
const version = z.number().int().min(1);
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const RTO_DOCUMENT_TYPES = ['form_29', 'form_30', 'rc_original', 'insurance', 'puc', 'buyer_id', 'buyer_address', 'noc_financier', 'form_35'] as const;

export interface RtoTransferView {
  id: string;
  transfer_number: string;
  vehicle: { id: string; registration: string | null; title: string };
  from_name: string;
  to_name: string;
  /** For a person's own view: is the car coming to them or leaving them. Null in the back office. */
  direction: 'incoming' | 'outgoing' | null;
  source_type: string;
  responsible: 'trust_drive' | 'dealer' | 'buyer';
  hypothecated: boolean;
  status: 'documents_pending' | 'submitted' | 'approved' | 'rejected' | 'cancelled';
  overdue: boolean;
  due_at: string;
  rto_office: string | null;
  application_number: string | null;
  fees_paise: number | null;
  submitted_at: string | null;
  new_rc_number: string | null;
  rc_issued_on: string | null;
  rc_media_id: string | null;
  approved_at: string | null;
  rejection_reason: string | null;
  cancel_reason: string | null;
  documents: { doc_type: string; label: string; status: 'missing' | 'uploaded' | 'verified' | 'rejected'; media_id: string | null; note: string | null; uploaded_by: string | null }[];
  submit_blockers: string[];
  version: number;
}

// ---------------------------------------------------------------- registration (VAHAN) lookup
export interface RegistrationLookupView {
  id: string;
  provider: string;
  checked_at: string;
  found: boolean;
  record: {
    found: boolean;
    registration: string;
    maker: string | null;
    model: string | null;
    fuel: string | null;
    color: string | null;
    mfgYear: number | null;
    registeredOn: string | null;
    rtoOffice: string | null;
    ownerSerial: number | null;
    ownerNameMasked: string | null;
    chassisLast5: string | null;
    status: string | null;
    hypothecated: boolean;
    financier: string | null;
    insuranceValidUntil: string | null;
    insurer: string | null;
    fitnessValidUntil: string | null;
    pucValidUntil: string | null;
    blacklisted: boolean;
    blacklistReason: string | null;
    theftReported: boolean;
  };
  flags: { code: string; severity: 'critical' | 'warning' | 'info'; message: string }[];
  blocking: boolean;
  accepted: { by: string; reason: string; at: string } | null;
}
export const acceptRegistrationBody = z.object({ reason: z.string().trim().min(10).max(500) }).strict();

export const rtoDocumentBody = z.object({ media_id: uuid }).strict();
export const rtoVerifyDocumentBody = z.object({ status: z.enum(['verified', 'rejected']), note: z.string().trim().max(300).optional() }).strict();
export const rtoSubmitBody = z
  .object({ version, rto_office: z.string().trim().min(2).max(80), application_number: z.string().trim().min(4).max(40), fees_paise: z.number().int().min(0).max(10_00_000_00) })
  .strict();
export const rtoApproveBody = z.object({ version, new_rc_number: z.string().trim().min(4).max(20), rc_issued_on: ymd, rc_media_id: uuid }).strict();
export const rtoRejectBody = z.object({ version, reason: z.string().trim().min(5).max(500) }).strict();
export const rtoCommandBody = z.object({ version, reason: z.string().trim().max(500).optional() }).strict();
export const rtoProofBody = z
  .object({
    new_rc_number: z.string().trim().min(4).max(20),
    rc_issued_on: ymd,
    media_id: uuid,
    application_number: z.string().trim().min(4).max(40).optional(),
    rto_office: z.string().trim().min(2).max(80).optional(),
  })
  .strict();
