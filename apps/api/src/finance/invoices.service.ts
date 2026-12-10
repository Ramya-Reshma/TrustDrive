import { Inject, Injectable } from '@nestjs/common';
import type { InvoiceView } from '@trust-drive/contracts';
import { maskPhone } from '@trust-drive/domain';
import { sql } from 'kysely';
import { Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, isUniqueViolation, type Db, type DbOrTrx, type Trx } from '../db/database';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';
import { LedgerService } from './ledger.service';

export const INVOICE_POLICY = {
  /** Days to pay: fees and stock sold to dealers. */
  dueDays: 7,
  /** Overdue reminders at most this often. */
  reminderEveryDays: 3,
};

type Kind = 'dealer_fee' | 'seller_fee' | 'vehicle_sale';
const TAX_NOTE =
  'Statement of amount due. GST details (GSTIN, SAC/HSN, tax) will be added once the GST treatment is confirmed by our chartered accountant; a tax invoice will follow where applicable.';

/**
 * Invoices for money owed to Trust Drive: dealer fees (auction / trade premium), owner success fees and stock
 * sold to dealers. Issued in the same transaction as the receivable is posted, so every receivable has a document.
 * Payments are allocated to invoices; overdue dealer invoices block bidding and buying (credit control).
 */
@Injectable()
export class InvoicesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly ledger: LedgerService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
  ) {}

  /** Idempotent per (source, kind). Call inside the transaction that posts the receivable. */
  async issue(
    trx: Trx,
    i: { kind: Kind; partyId: string; sourceType: string; sourceId: string; vehicleId: string | null; description: string; amountPaise: number; journalEntryId: string | null },
  ): Promise<string> {
    const existing = await trx.selectFrom('finance.invoices').select('id').where('source_type', '=', i.sourceType).where('source_id', '=', i.sourceId).where('kind', '=', i.kind).executeTakeFirst();
    if (existing) return existing.id;
    const n = (await sql<{ n: string }>`select platform.next_number('INV') as n`.execute(trx)).rows[0]!.n;
    const inv = await trx
      .insertInto('finance.invoices')
      .values({
        invoice_number: n,
        kind: i.kind,
        party_id: i.partyId,
        source_type: i.sourceType,
        source_id: i.sourceId,
        vehicle_id: i.vehicleId,
        description: i.description,
        amount_paise: i.amountPaise,
        due_at: new Date(Date.now() + INVOICE_POLICY.dueDays * 86_400_000),
        journal_entry_id: i.journalEntryId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.outbox.add(trx, { aggregateType: 'invoice', aggregateId: inv.id, eventType: 'invoice.issued', payload: { invoice_id: inv.id } });
    return inv.id;
  }

  /** Allocates a receipt to the party's open invoices of the given kinds, oldest due first. Returns what is left. */
  async allocateFifo(trx: Trx, partyId: string, kinds: Kind[], receiptType: 'dealer_receipt' | 'customer_receipt', receiptId: string, amountPaise: number): Promise<number> {
    let left = amountPaise;
    const open = await trx
      .selectFrom('finance.invoices')
      .select(['id', 'amount_paise', 'paid_paise'])
      .where('party_id', '=', partyId)
      .where('kind', 'in', kinds)
      .where('status', '=', 'issued')
      .orderBy('due_at')
      .orderBy('issued_at')
      .forUpdate()
      .execute();
    for (const inv of open) {
      if (left <= 0) break;
      const take = Math.min(left, Number(inv.amount_paise) - Number(inv.paid_paise));
      if (take <= 0) continue;
      await this.applyAllocation(trx, inv.id, Number(inv.amount_paise), Number(inv.paid_paise), receiptType, receiptId, take);
      left -= take;
    }
    return left;
  }

  /** Pays one specific invoice (found by what it was issued for), up to what is still open on it. Returns the amount allocated. */
  async allocateToSource(trx: Trx, kind: Kind, sourceType: string, sourceId: string, receiptType: 'dealer_receipt' | 'customer_receipt', receiptId: string, amountPaise: number): Promise<number> {
    const inv = await trx.selectFrom('finance.invoices').select(['id', 'amount_paise', 'paid_paise', 'status']).where('source_type', '=', sourceType).where('source_id', '=', sourceId).where('kind', '=', kind).forUpdate().executeTakeFirst();
    if (!inv || inv.status !== 'issued') return 0;
    const take = Math.min(amountPaise, Number(inv.amount_paise) - Number(inv.paid_paise));
    if (take <= 0) return 0;
    await this.applyAllocation(trx, inv.id, Number(inv.amount_paise), Number(inv.paid_paise), receiptType, receiptId, take);
    return take;
  }

  private async applyAllocation(trx: Trx, invoiceId: string, amount: number, paid: number, receiptType: 'dealer_receipt' | 'customer_receipt', receiptId: string, take: number) {
    await trx.insertInto('finance.invoice_allocations').values({ invoice_id: invoiceId, receipt_type: receiptType, receipt_id: receiptId, amount_paise: take }).execute();
    const newPaid = paid + take;
    await trx
      .updateTable('finance.invoices')
      .set({ paid_paise: newPaid, ...(newPaid >= amount ? { status: 'paid' as const, paid_at: new Date() } : {}), version: sql`version + 1` })
      .where('id', '=', invoiceId)
      .execute();
  }

  /** Finance records a bank transfer against one invoice (dealer or person); posts it and allocates it. */
  async recordPayment(actor: Actor, invoiceId: string, input: { amount_paise: number; bank_reference: string }, meta: RequestMeta): Promise<InvoiceView> {
    this.authz.require(actor, 'commerce.payment.record');
    await this.db.transaction().execute(async (trx) => {
      const inv = await trx
        .selectFrom('finance.invoices as i')
        .innerJoin('identity.parties as p', 'p.id', 'i.party_id')
        .select(['i.id', 'i.invoice_number', 'i.kind', 'i.status', 'i.amount_paise', 'i.paid_paise', 'i.party_id', 'i.vehicle_id', 'p.organisation_id'])
        .where('i.id', '=', invoiceId)
        .forUpdate('i')
        .executeTakeFirst();
      if (!inv) throw Errors.notFound('Invoice');
      if (inv.status !== 'issued') throw Errors.invalidTransition(inv.status, 'pay');
      const balance = Number(inv.amount_paise) - Number(inv.paid_paise);
      if (input.amount_paise > balance) throw Errors.validation(`Only ${(balance / 100).toFixed(2)} rupees are due on this invoice`);
      const ref = input.bank_reference.toUpperCase();
      const isOrg = !!inv.organisation_id;
      const receivable = isOrg ? '1310' : '1300';
      const n = (await sql<{ n: string }>`select platform.next_number(${isOrg ? 'DRC' : 'CRC'}) as n`.execute(trx)).rows[0]!.n;
      const entryId = await this.ledger.post(trx, {
        entryType: isOrg ? 'dealer_payment' : 'customer_payment',
        sourceType: isOrg ? 'dealer_receipt' : 'customer_receipt',
        sourceId: inv.id,
        idempotencyKey: `receipt:${ref}`,
        description: `${n}: payment for invoice ${inv.invoice_number}, ref ${ref}`,
        postedBy: actor.userId,
        lines: [
          { account: '1110', debit: input.amount_paise, partyId: inv.party_id, vehicleId: inv.vehicle_id },
          { account: receivable, credit: input.amount_paise, partyId: inv.party_id, vehicleId: inv.vehicle_id },
        ],
      });
      let receiptId: string;
      try {
        if (isOrg) {
          receiptId = (
            await trx
              .insertInto('finance.dealer_receipts')
              .values({ receipt_number: n, organisation_id: inv.organisation_id!, purpose: inv.kind === 'vehicle_sale' ? 'vehicle_payment' : 'commission', amount_paise: input.amount_paise, bank_reference: ref, recorded_by: actor.userId, journal_entry_id: entryId })
              .returning('id')
              .executeTakeFirstOrThrow()
          ).id;
        } else {
          receiptId = (
            await trx
              .insertInto('finance.customer_receipts')
              .values({ receipt_number: n, party_id: inv.party_id, amount_paise: input.amount_paise, bank_reference: ref, recorded_by: actor.userId, journal_entry_id: entryId })
              .returning('id')
              .executeTakeFirstOrThrow()
          ).id;
        }
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.validation('This bank reference has already been recorded');
        throw err;
      }
      await this.applyAllocation(trx, inv.id, Number(inv.amount_paise), Number(inv.paid_paise), isOrg ? 'dealer_receipt' : 'customer_receipt', receiptId, input.amount_paise);
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'invoice.payment_recorded', entityType: 'invoice', entityId: inv.id, after: input, meta });
    });
    return this.view(invoiceId);
  }

  // ---------------------------------------------------------------- reading
  async view(id: string): Promise<InvoiceView> {
    const i = await this.db
      .selectFrom('finance.invoices as i')
      .innerJoin('identity.parties as p', 'p.id', 'i.party_id')
      .leftJoin('identity.organisations as o', 'o.id', 'p.organisation_id')
      .leftJoin('identity.users as u', 'u.id', 'p.user_id')
      .leftJoin('vehicle.vehicles as v', 'v.id', 'i.vehicle_id')
      .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
      .leftJoin('vehicle.models as md', 'md.id', 'v.model_id')
      .select([
        'i.id',
        'i.invoice_number',
        'i.kind',
        'i.description',
        'i.amount_paise',
        'i.paid_paise',
        'i.status',
        'i.issued_at',
        'i.due_at',
        'i.paid_at',
        'p.display_name',
        'o.legal_name',
        'o.gstin',
        'o.address',
        'u.name as user_name',
        'u.phone_e164',
        'v.registration_normalized as reg',
        sql<string>`trim(concat_ws(' ', v.mfg_year::text, mk.name, md.name))`.as('car'),
      ])
      .where('i.id', '=', id)
      .executeTakeFirst();
    if (!i) throw Errors.notFound('Invoice');
    const allocations = await sql<{ amount: string; reference: string; at: Date }>`
      select a.amount_paise::text as amount, coalesce(d.bank_reference, c.bank_reference) as reference, a.created_at as at
      from finance.invoice_allocations a
      left join finance.dealer_receipts d on a.receipt_type = 'dealer_receipt' and d.id = a.receipt_id
      left join finance.customer_receipts c on a.receipt_type = 'customer_receipt' and c.id = a.receipt_id
      where a.invoice_id = ${id} order by a.created_at`.execute(this.db);
    const amount = Number(i.amount_paise);
    const paid = Number(i.paid_paise);
    return {
      id: i.id,
      invoice_number: i.invoice_number,
      kind: i.kind,
      bill_to: {
        name: i.legal_name ?? i.display_name ?? i.user_name ?? (i.phone_e164 ? maskPhone(i.phone_e164) : 'Customer'),
        gstin: i.gstin,
        address: i.address,
      },
      description: i.description,
      vehicle: i.reg || i.car ? { registration: i.reg, title: i.car || 'Car' } : null,
      amount_paise: amount,
      paid_paise: paid,
      balance_paise: amount - paid,
      status: i.status,
      overdue: i.status === 'issued' && i.due_at.getTime() < Date.now(),
      issued_at: i.issued_at.toISOString(),
      due_at: i.due_at.toISOString(),
      paid_at: i.paid_at?.toISOString() ?? null,
      payments: allocations.rows.map((a) => ({ amount_paise: Number(a.amount), reference: a.reference, at: new Date(a.at).toISOString() })),
      tax_note: TAX_NOTE,
    };
  }

  /** The actor's own invoices: as a person, and as a member of a dealer organisation. */
  private async actorParties(db: DbOrTrx, actor: Actor): Promise<string[]> {
    const rows = await db
      .selectFrom('identity.parties as p')
      .select('p.id')
      .where((eb) =>
        eb.or([
          eb('p.user_id', '=', actor.userId),
          eb('p.organisation_id', 'in', eb.selectFrom('identity.organisation_members').select('organisation_id').where('user_id', '=', actor.userId)),
        ]),
      )
      .execute();
    return rows.map((r) => r.id);
  }

  async mine(actor: Actor): Promise<InvoiceView[]> {
    const parties = await this.actorParties(this.db, actor);
    if (!parties.length) return [];
    const rows = await this.db.selectFrom('finance.invoices').select('id').where('party_id', 'in', parties).orderBy('issued_at', 'desc').limit(100).execute();
    return Promise.all(rows.map((r) => this.view(r.id)));
  }

  async viewForActor(actor: Actor, id: string): Promise<InvoiceView> {
    const inv = await this.db.selectFrom('finance.invoices').select('party_id').where('id', '=', id).executeTakeFirst();
    const staff = this.authz.hasAnywhere(actor, 'finance.ledger.read') || this.authz.hasAnywhere(actor, 'commerce.payment.record');
    if (!inv || (!staff && !(await this.actorParties(this.db, actor)).includes(inv.party_id))) throw Errors.notFound('Invoice');
    return this.view(id);
  }

  async list(actor: Actor, filter: { status?: string; overdue?: boolean }): Promise<InvoiceView[]> {
    if (!this.authz.hasAnywhere(actor, 'finance.ledger.read') && !this.authz.hasAnywhere(actor, 'commerce.payment.record')) throw Errors.forbidden();
    let q = this.db.selectFrom('finance.invoices').select('id');
    if (filter.status) q = q.where('status', '=', filter.status as 'issued');
    if (filter.overdue) q = q.where('status', '=', 'issued').where('due_at', '<', sql<Date>`now()`);
    const rows = await q.orderBy('due_at').limit(200).execute();
    return Promise.all(rows.map((r) => this.view(r.id)));
  }

  /** Job: reminders for overdue invoices, at most every few days per invoice. */
  async remindOverdue(): Promise<number> {
    const due = await this.db
      .selectFrom('finance.invoices')
      .select(['id'])
      .where('status', '=', 'issued')
      .where('due_at', '<', sql<Date>`now()`)
      .where((eb) => eb.or([eb('last_reminder_at', 'is', null), eb('last_reminder_at', '<', sql<Date>`now() - make_interval(days => ${INVOICE_POLICY.reminderEveryDays})`)]))
      .limit(200)
      .execute();
    for (const d of due) {
      await this.db.transaction().execute(async (trx) => {
        await trx.updateTable('finance.invoices').set({ last_reminder_at: new Date() }).where('id', '=', d.id).execute();
        await this.outbox.add(trx, { aggregateType: 'invoice', aggregateId: d.id, eventType: 'invoice.overdue', payload: { invoice_id: d.id } });
      });
    }
    return due.length;
  }
}
