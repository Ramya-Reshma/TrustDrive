import { describe, expect, it } from 'vitest';
import { requiredRtoDocuments, rtoOverdue, rtoResponsible, rtoSubmitBlockers, rtoTransferMachine } from './rto';
import { findTransition } from './state-machine';

describe('RTO transfers', () => {
  it('documents: hypothecated cars also need the NOC and Form 35', () => {
    expect(requiredRtoDocuments({ hypothecated: false })).toHaveLength(7);
    expect(requiredRtoDocuments({ hypothecated: true })).toEqual(expect.arrayContaining(['noc_financier', 'form_35']));
  });

  it('who files the transfer', () => {
    expect(rtoResponsible({ source: 'purchase_order', toIsTrustDrive: true, fromIsTrustDrive: false, toIsOrganisation: false })).toBe('trust_drive');
    expect(rtoResponsible({ source: 'sale_order', toIsTrustDrive: false, fromIsTrustDrive: true, toIsOrganisation: false })).toBe('trust_drive');
    expect(rtoResponsible({ source: 'auction_result', toIsTrustDrive: false, fromIsTrustDrive: true, toIsOrganisation: true })).toBe('dealer');
    expect(rtoResponsible({ source: 'auction_result', toIsTrustDrive: false, fromIsTrustDrive: false, toIsOrganisation: true })).toBe('dealer');
    expect(rtoResponsible({ source: 'owner_sale', toIsTrustDrive: false, fromIsTrustDrive: false, toIsOrganisation: false })).toBe('buyer');
  });

  it('submission needs every required document verified', () => {
    const req = requiredRtoDocuments({ hypothecated: false });
    expect(rtoSubmitBlockers(req, [])).toHaveLength(7);
    const docs = req.map((d) => ({ doc_type: d, status: 'verified' }));
    expect(rtoSubmitBlockers(req, docs)).toEqual([]);
    docs[0]!.status = 'rejected';
    docs[1]!.status = 'uploaded';
    expect(rtoSubmitBlockers(req, docs)).toEqual(['Form 29 (notice of transfer, signed by the seller) was rejected; upload it again', 'Form 30 (application for transfer, signed by both) is not verified yet']);
  });

  it('lifecycle and overdue', () => {
    const can = (from: string, ev: string) => !!findTransition(rtoTransferMachine, from as never, ev as never);
    expect(can('documents_pending', 'submit')).toBe(true);
    expect(can('submitted', 'approve')).toBe(true);
    expect(can('rejected', 'reopen')).toBe(true);
    expect(can('submitted', 'cancel')).toBe(false);
    const now = new Date('2026-12-02');
    expect(rtoOverdue({ status: 'submitted', dueAt: new Date('2026-12-01') }, now)).toBe(true);
    expect(rtoOverdue({ status: 'approved', dueAt: new Date('2026-12-01') }, now)).toBe(false);
  });
});
