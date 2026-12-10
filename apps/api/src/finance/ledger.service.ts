import { Inject, Injectable } from '@nestjs/common';
import type { JournalEntryView, VehiclePnlView } from '@trust-drive/contracts';
import { sql } from 'kysely';
import { DB, type Db, type DbOrTrx, type Trx } from '../db/database';
import { AppError, Errors } from '../common/errors';

export interface PostLine {
  account: string;
  debit?: number;
  credit?: number;
  vehicleId?: string | null;
  caseId?: string | null;
  route?: string | null;
  partyId?: string | null;
  inventoryUnitId?: string | null;
  memo?: string | null;
}

export interface PostEntry {
  entryType: string;
  sourceType: string;
  sourceId: string;
  /** e.g. `purchase.committed:<poId>`: replaying the same business event never posts twice. */
  idempotencyKey: string;
  description: string;
  postedBy: string | null;
  lines: PostLine[];
  reversesEntryId?: string;
}

/**
 * Double-entry, append-only ledger (docs/architecture/07-finance.md). Business modules post inside
 * their own transaction, so money records exist if and only if the business change committed.
 * The database also enforces balance (deferred constraint trigger) and append-only (grants + triggers).
 */
@Injectable()
export class LedgerService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async post(trx: Trx, e: PostEntry): Promise<string> {
    let debit = 0;
    let credit = 0;
    for (const l of e.lines) {
      const d = l.debit ?? 0;
      const c = l.credit ?? 0;
      if (!Number.isSafeInteger(d) || !Number.isSafeInteger(c) || d < 0 || c < 0 || (d > 0) === (c > 0)) {
        throw new AppError('LEDGER_UNBALANCED', 500, `Invalid journal line for ${l.account}`);
      }
      debit += d;
      credit += c;
    }
    if (e.lines.length < 2 || debit !== credit) {
      throw new AppError('LEDGER_UNBALANCED', 500, `Journal entry does not balance (${debit} vs ${credit})`);
    }
    const existing = await trx.selectFrom('finance.journal_entries').select('id').where('idempotency_key', '=', e.idempotencyKey).executeTakeFirst();
    if (existing) return existing.id;

    const n = (await sql<{ n: string }>`select platform.next_number('JE') as n`.execute(trx)).rows[0]!.n;
    const entry = await trx
      .insertInto('finance.journal_entries')
      .values({
        entry_number: n,
        entry_type: e.entryType,
        source_type: e.sourceType,
        source_id: e.sourceId,
        description: e.description,
        reverses_entry_id: e.reversesEntryId ?? null,
        posted_by: e.postedBy,
        idempotency_key: e.idempotencyKey,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('finance.journal_lines')
      .values(
        e.lines.map((l) => ({
          entry_id: entry.id,
          account_code: l.account,
          debit_paise: l.debit ?? 0,
          credit_paise: l.credit ?? 0,
          vehicle_id: l.vehicleId ?? null,
          case_id: l.caseId ?? null,
          route: l.route ?? null,
          party_id: l.partyId ?? null,
          inventory_unit_id: l.inventoryUnitId ?? null,
          memo: l.memo ?? null,
        })),
      )
      .execute();
    return entry.id;
  }

  /** Correction = a new entry with debits and credits swapped. The original is never edited. */
  async reverse(trx: Trx, entryId: string, postedBy: string | null, reason: string): Promise<string> {
    const entry = await trx.selectFrom('finance.journal_entries').selectAll().where('id', '=', entryId).executeTakeFirst();
    if (!entry) throw Errors.notFound('Journal entry');
    const already = await trx.selectFrom('finance.journal_entries').select('id').where('reverses_entry_id', '=', entryId).executeTakeFirst();
    if (already) throw new AppError('INVALID_TRANSITION', 409, 'This entry has already been reversed');
    const lines = await trx.selectFrom('finance.journal_lines').selectAll().where('entry_id', '=', entryId).execute();
    return this.post(trx, {
      entryType: 'reversal',
      sourceType: entry.source_type,
      sourceId: entry.source_id,
      idempotencyKey: `reversal:${entryId}`,
      description: `Reversal of ${entry.entry_number}: ${reason}`,
      postedBy,
      reversesEntryId: entryId,
      lines: lines.map((l) => ({
        account: l.account_code,
        debit: l.credit_paise,
        credit: l.debit_paise,
        vehicleId: l.vehicle_id,
        caseId: l.case_id,
        route: l.route,
        partyId: l.party_id,
        inventoryUnitId: l.inventory_unit_id,
        memo: l.memo,
      })),
    });
  }

  async entries(db: DbOrTrx, filter: { sourceId?: string; vehicleId?: string; limit: number }): Promise<JournalEntryView[]> {
    let q = db.selectFrom('finance.journal_entries as e').selectAll('e');
    if (filter.sourceId) q = q.where('e.source_id', '=', filter.sourceId);
    if (filter.vehicleId) {
      q = q.where('e.id', 'in', db.selectFrom('finance.journal_lines').select('entry_id').where('vehicle_id', '=', filter.vehicleId));
    }
    const rows = await q.orderBy('e.posted_at', 'desc').limit(filter.limit).execute();
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const [lines, reversals] = await Promise.all([
      db
        .selectFrom('finance.journal_lines as l')
        .innerJoin('finance.ledger_accounts as a', 'a.code', 'l.account_code')
        .select(['l.entry_id', 'l.account_code', 'a.name', 'l.debit_paise', 'l.credit_paise', 'l.vehicle_id', 'l.memo'])
        .where('l.entry_id', 'in', ids)
        .orderBy('l.debit_paise', 'desc')
        .execute(),
      db.selectFrom('finance.journal_entries').select(['id', 'reverses_entry_id']).where('reverses_entry_id', 'in', ids).execute(),
    ]);
    return rows.map((e) => ({
      id: e.id,
      entry_number: e.entry_number,
      fiscal_date: localYmd(e.fiscal_date),
      entry_type: e.entry_type,
      source_type: e.source_type,
      source_id: e.source_id,
      description: e.description,
      reverses_entry_id: e.reverses_entry_id,
      reversed_by: reversals.find((r) => r.reverses_entry_id === e.id)?.id ?? null,
      posted_at: e.posted_at.toISOString(),
      lines: lines
        .filter((l) => l.entry_id === e.id)
        .map((l) => ({ account_code: l.account_code, account_name: l.name, debit_paise: l.debit_paise, credit_paise: l.credit_paise, vehicle_id: l.vehicle_id, memo: l.memo })),
    }));
  }

  /** Per-vehicle P&L is a query over vehicle-tagged journal lines (docs/architecture/07-finance.md §4). */
  async vehiclePnl(vehicleId: string): Promise<VehiclePnlView> {
    const v = await this.db.selectFrom('vehicle.vehicles').select(['id', 'registration_normalized']).where('id', '=', vehicleId).executeTakeFirst();
    if (!v) throw Errors.notFound('Vehicle');
    const rows = await this.db
      .selectFrom('finance.journal_lines as l')
      .innerJoin('finance.ledger_accounts as a', 'a.code', 'l.account_code')
      .select(['l.account_code', 'a.name', 'a.type', sql<number>`sum(l.debit_paise)::bigint`.as('debit'), sql<number>`sum(l.credit_paise)::bigint`.as('credit')])
      .where('l.vehicle_id', '=', vehicleId)
      .groupBy(['l.account_code', 'a.name', 'a.type'])
      .orderBy('l.account_code')
      .execute();
    const net = (code: string, side: 'debit' | 'credit') => {
      const r = rows.find((x) => x.account_code === code);
      if (!r) return 0;
      return side === 'debit' ? Number(r.debit) - Number(r.credit) : Number(r.credit) - Number(r.debit);
    };
    const expenseDebits = rows
      .filter((r) => r.type === 'expense' && r.account_code !== '5100')
      .reduce((s, r) => s + Number(r.debit) - Number(r.credit), 0);
    const revenue = rows.filter((r) => r.type === 'income').reduce((s, r) => s + Number(r.credit) - Number(r.debit), 0);
    const cogs = net('5100', 'debit');
    // Acquisition cost and capitalised refurb = debits to 1200/1210 minus reversals. Credits that move
    // cost to COGS when the car is sold (Phase 4) are not reversals, so the figures survive the sale.
    const capitalised = await this.db
      .selectFrom('finance.journal_lines as l')
      .innerJoin('finance.journal_entries as e', 'e.id', 'l.entry_id')
      .select([
        'l.account_code',
        sql<number>`sum(case when e.entry_type = 'reversal' then l.debit_paise - l.credit_paise else l.debit_paise end)::bigint`.as('cost'),
      ])
      .where('l.vehicle_id', '=', vehicleId)
      .where('l.account_code', 'in', ['1200', '1210'])
      .groupBy('l.account_code')
      .execute();
    const costOf = (code: string) => Number(capitalised.find((c) => c.account_code === code)?.cost ?? 0);
    return {
      vehicle_id: vehicleId,
      registration: v.registration_normalized,
      purchase_cost_paise: costOf('1200'),
      capitalised_refurb_paise: costOf('1210'),
      direct_expenses_paise: expenseDebits,
      revenue_paise: revenue,
      cost_of_sale_paise: cogs,
      contribution_paise: revenue - cogs - expenseDebits,
      sold: revenue > 0,
      by_account: rows.map((r) => ({ account_code: r.account_code, account_name: r.name, debit_paise: Number(r.debit), credit_paise: Number(r.credit) })),
    };
  }
}

/** A DATE column comes back from pg as local midnight; read it with local calendar parts (toISOString would shift it a day east of UTC). */
function localYmd(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
