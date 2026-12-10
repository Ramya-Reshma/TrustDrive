import { Inject, Injectable } from '@nestjs/common';
import type { AuctionIntegrityFlagView } from '@trust-drive/contracts';
import { sql } from 'kysely';
import { Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, type Db, type DbOrTrx } from '../db/database';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { AuditService } from '../platform/audit.service';

/**
 * Integrity of the auction market (ADR 0017). Two different responses:
 *  - A dealer who is the seller (same account, so the same phone) or a member of the seller's organisation cannot bid:
 *    a hard block, applied when invitations are frozen and again at every bid.
 *  - Softer signals (a shared PAN last-4 or GSTIN with the seller, two dealers who only ever bid against each other, a
 *    dealer who keeps winning and defaulting, or winning and then claiming) are recorded as flags for ops to review.
 *    They never punish anyone automatically.
 */
@Injectable()
export class IntegrityService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
  ) {}

  // ---------------------------------------------------------------- the hard block
  /** Why this dealer organisation may not bid on this auction, or null. Only seller cars have a seller to be linked to. */
  async blockedReason(db: DbOrTrx, auctionId: string, orgId: string): Promise<string | null> {
    const s = await this.seller(db, auctionId);
    if (!s) return null;
    if (s.organisationId && s.organisationId === orgId) return 'Your organisation is the seller of this car';
    const members = await db.selectFrom('identity.organisation_members as m').innerJoin('identity.users as u', 'u.id', 'm.user_id').select(['m.user_id', 'u.phone_e164']).where('m.organisation_id', '=', orgId).execute();
    if (s.userId && members.some((m) => m.user_id === s.userId)) return 'You are the seller of this car';
    if (s.phone && members.some((m) => m.phone_e164 === s.phone)) return 'A member of your organisation has the seller’s phone number';
    if (s.organisationId) {
      // The seller is an organisation: any member of it is linked to it.
      const sellerMembers = await db.selectFrom('identity.organisation_members').select('user_id').where('organisation_id', '=', s.organisationId).execute();
      const ids = new Set(sellerMembers.map((m) => m.user_id));
      if (members.some((m) => ids.has(m.user_id))) return 'A member of your organisation belongs to the seller’s organisation';
    }
    return null;
  }

  private async seller(db: DbOrTrx, auctionId: string) {
    const r = await db
      .selectFrom('auction.auctions as a')
      .innerJoin('acquisition.acquisition_cases as c', 'c.id', 'a.case_id')
      .innerJoin('identity.parties as p', 'p.id', 'c.seller_party_id')
      .leftJoin('identity.users as u', 'u.id', 'p.user_id')
      .select(['p.user_id', 'p.organisation_id', 'u.phone_e164'])
      .where('a.id', '=', auctionId)
      .executeTakeFirst();
    return r ? { userId: r.user_id, organisationId: r.organisation_id, phone: r.phone_e164 } : null;
  }

  /**
   * When invitations are frozen: dealers blocked from this car are removed from the list and every dealer sharing the
   * seller's PAN last-4 or GSTIN is flagged for review (but still invited).
   */
  async screenInvitations(trx: DbOrTrx, auctionId: string, orgIds: string[]): Promise<{ allowed: string[]; blocked: { orgId: string; reason: string }[] }> {
    const allowed: string[] = [];
    const blocked: { orgId: string; reason: string }[] = [];
    const s = await this.seller(trx, auctionId);
    const sellerOrg = s?.organisationId ? await trx.selectFrom('identity.organisations').select(['pan_last4', 'gstin']).where('id', '=', s.organisationId).executeTakeFirst() : null;
    for (const orgId of orgIds) {
      const reason = await this.blockedReason(trx, auctionId, orgId);
      if (reason) {
        blocked.push({ orgId, reason });
        await this.flag(trx, { kind: 'linked_dealer', dealerOrgId: orgId, auctionId, fingerprint: `linked:${auctionId}:${orgId}`, details: { reason, blocked: true } });
        continue;
      }
      allowed.push(orgId);
      if (sellerOrg) {
        const o = await trx.selectFrom('identity.organisations').select(['id', 'pan_last4', 'gstin']).where('id', '=', orgId).executeTakeFirst();
        const sameGstin = !!o?.gstin && o.gstin === sellerOrg.gstin;
        const samePan = !!o?.pan_last4 && o.pan_last4 === sellerOrg.pan_last4;
        if (sameGstin || samePan) {
          await this.flag(trx, { kind: 'linked_dealer', dealerOrgId: orgId, auctionId, fingerprint: `linked:${auctionId}:${orgId}`, details: { reason: sameGstin ? 'Same GSTIN as the seller' : 'Same PAN last 4 as the seller', blocked: false } });
        }
      }
    }
    return { allowed, blocked };
  }

  // ---------------------------------------------------------------- flags
  private async flag(db: DbOrTrx, f: { kind: 'linked_dealer' | 'bid_pair' | 'win_then_default' | 'bid_then_claim'; dealerOrgId: string; otherOrgId?: string; auctionId?: string; fingerprint: string; details: Record<string, unknown> }): Promise<boolean> {
    const r = await db
      .insertInto('auction.integrity_flags')
      .values({ kind: f.kind, dealer_org_id: f.dealerOrgId, other_dealer_org_id: f.otherOrgId ?? null, auction_id: f.auctionId ?? null, details: JSON.stringify(f.details), fingerprint: f.fingerprint })
      .onConflict((oc) => oc.column('fingerprint').doNothing())
      .returning('id')
      .executeTakeFirst();
    return !!r;
  }

  /** Nightly job: look for patterns and flag them (once each). Never acts on a dealer. */
  async scan(): Promise<{ flagged: number }> {
    let flagged = 0;
    // Two dealers who, in at least three auctions of the last 60 days, were the only two bidders.
    const pairs = await sql<{ a: string; b: string; n: number }>`
      select least(x.d1, x.d2)::text as a, greatest(x.d1, x.d2)::text as b, count(*)::int as n
        from (select au.id, min(b.dealer_org_id::text) as d1, max(b.dealer_org_id::text) as d2, count(distinct b.dealer_org_id) as dealers
                from auction.auctions au join auction.bids b on b.auction_id = au.id and b.status <> 'void'
               where au.start_at > now() - interval '60 days' group by au.id) x
       where x.dealers = 2 group by 1, 2 having count(*) >= 3`.execute(this.db);
    for (const p of pairs.rows) if (await this.flag(this.db, { kind: 'bid_pair', dealerOrgId: p.a, otherOrgId: p.b, fingerprint: `bid_pair:${p.a}:${p.b}`, details: { auctions_in_common: p.n, window_days: 60 } })) flagged++;

    // A dealer who won and then defaulted at least twice in 90 days.
    const defaulters = await sql<{ org: string; n: number }>`select dealer_org_id::text as org, count(*)::int as n from auction.auction_results where status = 'defaulted' and created_at > now() - interval '90 days' group by 1 having count(*) >= 2`.execute(this.db);
    for (const d of defaulters.rows) if (await this.flag(this.db, { kind: 'win_then_default', dealerOrgId: d.org, fingerprint: `win_default:${d.org}`, details: { defaults: d.n, window_days: 90 } })) flagged++;

    // A dealer who won at least three times and claimed on at least two thirds of the wins (bid low, claim later).
    const claimers = await sql<{ org: string; wins: number; claims: number }>`
      select pw.dealer_org_id::text as org, count(*)::int as wins, count(c.id)::int as claims
        from auction.post_win pw left join auction.mismatch_claims c on c.post_win_id = pw.id
       where pw.created_at > now() - interval '120 days'
       group by 1 having count(*) >= 3 and count(c.id) * 3 >= count(*) * 2`.execute(this.db);
    for (const c of claimers.rows) if (await this.flag(this.db, { kind: 'bid_then_claim', dealerOrgId: c.org, fingerprint: `bid_claim:${c.org}`, details: { wins: c.wins, claims: c.claims, window_days: 120 } })) flagged++;
    return { flagged };
  }

  // ---------------------------------------------------------------- ops review
  async list(actor: Actor, status = 'open'): Promise<AuctionIntegrityFlagView[]> {
    this.authz.require(actor, 'auction.integrity.review');
    const rows = await this.db
      .selectFrom('auction.integrity_flags as f')
      .innerJoin('identity.organisations as o', 'o.id', 'f.dealer_org_id')
      .leftJoin('identity.organisations as o2', 'o2.id', 'f.other_dealer_org_id')
      .leftJoin('auction.auctions as a', 'a.id', 'f.auction_id')
      .select(['f.id', 'f.kind', 'o.trade_name as t1', 'o.legal_name as l1', 'o2.trade_name as t2', 'o2.legal_name as l2', 'a.auction_number', 'f.details', 'f.status', 'f.created_at', 'f.note', 'f.version'])
      .where('f.status', '=', status as 'open')
      .orderBy('f.created_at', 'desc')
      .limit(100)
      .execute();
    return rows.map((r) => ({ id: r.id, kind: r.kind, dealer: r.t1 ?? r.l1, other_dealer: r.t2 ?? r.l2 ?? null, auction_number: r.auction_number, details: r.details as Record<string, unknown>, status: r.status, created_at: r.created_at.toISOString(), note: r.note, version: r.version }));
  }

  async review(actor: Actor, id: string, input: { version: number; status: 'dismissed' | 'actioned'; note?: string }, meta: RequestMeta): Promise<AuctionIntegrityFlagView[]> {
    this.authz.require(actor, 'auction.integrity.review');
    await this.db.transaction().execute(async (trx) => {
      const f = await trx.selectFrom('auction.integrity_flags').select(['status', 'version', 'dealer_org_id']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!f) throw Errors.notFound('Flag');
      if (f.version !== input.version) throw Errors.versionConflict(f.version);
      if (f.status !== 'open') throw Errors.invalidTransition(f.status, input.status);
      await trx.updateTable('auction.integrity_flags').set({ status: input.status, reviewed_by: actor.userId, reviewed_at: new Date(), note: input.note ?? null, version: sql`version + 1` }).where('id', '=', id).execute();
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'auction.flag_reviewed', entityType: 'dealer', entityId: f.dealer_org_id, after: { flag_id: id, status: input.status, note: input.note }, meta });
    });
    return this.list(actor);
  }
}
