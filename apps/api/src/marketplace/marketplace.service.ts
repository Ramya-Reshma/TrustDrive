import { policyFor } from '../common/category-policy';
import { APP_CONFIG, type AppConfig } from '../config/env';
import { Inject, Injectable } from '@nestjs/common';
import type { ListingAdminView, OtpRequestResult, SellerListingView, TradeListingView, VehicleHistoryEvent, VehicleHistoryView } from '@trust-drive/contracts';
import {
  acquisitionCaseMachine,
  AUCTION_POLICY,
  commissionFor,
  dealerIneligibility,
  dealerMachine,
  formatINR,
  inventoryUnitMachine,
  needsPlateMask,
  listingMachine,
  listingSlug,
  MARKETPLACE_POLICY,
  maskPhone,
  normalizeIndianMobile,
  tradePurchaseMachine,
  type CommissionRule,
} from '@trust-drive/domain';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { TRUST_DRIVE_PARTY_ID } from '../acquisition/purchase-orders.service';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, isUniqueViolation, type Db, type DbOrTrx, type Trx } from '../db/database';
import { dealerFacts } from '../dealer/eligibility';
import { InvoicesService } from '../finance/invoices.service';
import { LedgerService } from '../finance/ledger.service';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { OtpService } from '../identity/otp.service';
import { ListingsService } from '../listing/listings.service';
import { approvedMasks, outsiderFile } from '../plate-masking/approved';
import { STORAGE, type Storage } from '../media/storage';
import { OpsTaskService } from '../ops/ops.module';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';
import { TransitionService } from '../platform/transition.service';
import { VehicleService } from '../vehicle/vehicle.module';

function toRule(r: {
  id: string;
  code: string;
  version: number;
  basis: 'slab' | 'percent' | 'flat';
  slabs: unknown;
  rate_bps: number | null;
  flat_paise: number | null;
  min_paise: number | null;
  max_paise: number | null;
  gst_rate_bps: number;
}): CommissionRule {
  return {
    id: r.id,
    code: r.code,
    version: r.version,
    basis: r.basis,
    slabs: r.slabs as CommissionRule['slabs'],
    rate_bps: r.rate_bps,
    flat_paise: r.flat_paise === null ? null : Number(r.flat_paise),
    min_paise: r.min_paise === null ? null : Number(r.min_paise),
    max_paise: r.max_paise === null ? null : Number(r.max_paise),
    gst_rate_bps: r.gst_rate_bps,
  };
}

/**
 * Route 3 (owner listings) and Route 4 (dealer trade marketplace) on the same listing infrastructure
 * (docs/architecture/03-lifecycle-and-routing.md §6–7). Decision D3 default: no buyer money passes
 * through Trust Drive for cars we do not own; we charge a fee (seller success fee / dealer premium).
 */
@Injectable()
export class MarketplaceService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE) private readonly storage: Storage,
    private readonly authz: AuthzService,
    private readonly transitions: TransitionService,
    private readonly ledger: LedgerService,
    private readonly listings: ListingsService,
    private readonly vehicles: VehicleService,
    private readonly otp: OtpService,
    private readonly tasks: OpsTaskService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly invoices: InvoicesService,
    @Inject(APP_CONFIG) private readonly cfg: Pick<AppConfig, 'tradeMarketplace'>,
  ) {}

  private async activeRule(db: DbOrTrx, route: 'owner_listing' | 'trade_listing', side: 'buyer' | 'seller') {
    const r = await db.selectFrom('finance.commission_rules').selectAll().where('route', '=', route).where('payer_side', '=', side).where('active', '=', true).executeTakeFirstOrThrow();
    return toRule(r);
  }

  // ================================================================ creating owner / trade listings
  async createOwnerListing(actor: Actor, input: { case_id: string; price_paise: number; highlights: string[] }, meta: RequestMeta): Promise<ListingAdminView> {
    this.authz.require(actor, 'listing.manage');
    const id = await this.db.transaction().execute(async (trx) => {
      const c = await this.caseForRoute(trx, input.case_id, 'owner_listing');
      return this.insertListing(trx, actor, {
        channel: 'owner',
        audience: 'public',
        vehicleId: c.vehicle_id,
        caseId: c.id,
        sellerPartyId: c.seller_party_id,
        inventoryUnitId: null,
        reportId: c.reportId,
        cityId: c.city_id,
        hubId: null,
        price: input.price_paise,
        highlights: input.highlights,
      }, meta);
    });
    return this.listings.adminView(id);
  }

  async createTradeListing(actor: Actor, input: { case_id?: string; inventory_unit_id?: string; price_paise: number }, meta: RequestMeta): Promise<ListingAdminView> {
    this.authz.require(actor, 'listing.manage');
    // Second line of defence behind TradeMarketplaceGuard: never create a fixed-price dealer sale while Route 4 is off.
    if (!this.cfg.tradeMarketplace) throw new AppError('ROUTE_NOT_AVAILABLE', 422, 'The trade marketplace is switched off: dealers buy only at auction');
    const id = await this.db.transaction().execute(async (trx) => {
      if (input.case_id) {
        const c = await this.caseForRoute(trx, input.case_id, 'trade_listing');
        return this.insertListing(trx, actor, {
          channel: 'trade',
          audience: 'dealers',
          vehicleId: c.vehicle_id,
          caseId: c.id,
          sellerPartyId: c.seller_party_id,
          inventoryUnitId: null,
          reportId: c.reportId,
          cityId: c.city_id,
          hubId: null,
          price: input.price_paise,
          highlights: [],
        }, meta);
      }
      const u = await trx
        .selectFrom('inventory.inventory_units as u')
        .innerJoin('vehicle.hubs as h', 'h.id', 'u.hub_id')
        .select(['u.id', 'u.status', 'u.vehicle_id', 'u.hub_id', 'h.city_id'])
        .where('u.id', '=', input.inventory_unit_id!)
        .forUpdate('u')
        .executeTakeFirst();
      if (!u) throw Errors.notFound('Stock unit');
      if (u.status !== 'ready') throw new AppError('LISTING_NOT_ELIGIBLE', 409, 'Only stock that is ready (not listed or in an auction) can go to the trade marketplace');
      const report = await this.latestReport(trx, u.vehicle_id, null);
      return this.insertListing(trx, actor, {
        channel: 'trade',
        audience: 'dealers',
        vehicleId: u.vehicle_id,
        caseId: null,
        sellerPartyId: TRUST_DRIVE_PARTY_ID,
        inventoryUnitId: u.id,
        reportId: report.id,
        cityId: u.city_id,
        hubId: u.hub_id,
        price: input.price_paise,
        highlights: [],
      }, meta);
    });
    return this.listings.adminView(id);
  }

  private async caseForRoute(trx: Trx, caseId: string, route: 'owner_listing' | 'trade_listing') {
    const c = await trx.selectFrom('acquisition.acquisition_cases').select(['id', 'status', 'vehicle_id', 'city_id', 'seller_party_id']).where('id', '=', caseId).forUpdate().executeTakeFirst();
    if (!c) throw Errors.notFound('Case');
    const decision = await trx.selectFrom('acquisition.route_decisions').select('route').where('case_id', '=', c.id).where('status', '=', 'active').executeTakeFirst();
    if (c.status !== 'route_active' || decision?.route !== route) {
      throw new AppError('INVALID_TRANSITION', 409, `Choose the ${route.replace('_', ' ')} route for this case first`);
    }
    const report = await this.latestReport(trx, c.vehicle_id, c.id);
    return { ...c, reportId: report.id };
  }

  private async latestReport(db: DbOrTrx, vehicleId: string, caseId: string | null) {
    let q = db.selectFrom('inspection.inspection_reports').select(['id', 'generated_at']).where('vehicle_id', '=', vehicleId).where('superseded_by', 'is', null);
    if (caseId) q = q.where('case_id', '=', caseId);
    const r = await q.orderBy('generated_at', 'desc').limit(1).executeTakeFirst();
    if (!r) throw new AppError('LISTING_NOT_ELIGIBLE', 409, 'The car has no approved inspection report');
    return r;
  }

  private async insertListing(
    trx: Trx,
    actor: Actor,
    l: {
      channel: 'owner' | 'trade';
      audience: 'public' | 'dealers';
      vehicleId: string;
      caseId: string | null;
      sellerPartyId: string;
      inventoryUnitId: string | null;
      reportId: string;
      cityId: string;
      hubId: string | null;
      price: number;
      highlights: string[];
    },
    meta: RequestMeta,
  ): Promise<string> {
    const v = await trx
      .selectFrom('vehicle.vehicles as v')
      .innerJoin('vehicle.cities as c', (j) => j.on('c.id', '=', l.cityId))
      .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
      .leftJoin('vehicle.models as md', 'md.id', 'v.model_id')
      .select(['v.mfg_year', 'mk.name as make', 'md.name as model', 'c.name as city'])
      .where('v.id', '=', l.vehicleId)
      .executeTakeFirstOrThrow();
    if (!v.make || !v.model || !v.mfg_year) throw new AppError('LISTING_NOT_ELIGIBLE', 409, 'Fill in make, model and year before listing');
    const id = randomUUID();
    const n = (await sql<{ n: string }>`select platform.next_number('LST') as n`.execute(trx)).rows[0]!.n;
    try {
      await trx
        .insertInto('listing.listings')
        .values({
          id,
          listing_number: n,
          vehicle_id: l.vehicleId,
          channel: l.channel,
          audience: l.audience,
          case_id: l.caseId,
          seller_party_id: l.sellerPartyId,
          inventory_unit_id: l.inventoryUnitId,
          inspection_report_id: l.reportId,
          city_id: l.cityId,
          hub_id: l.hubId,
          slug: listingSlug({ year: v.mfg_year, make: v.make, model: v.model, city: v.city }, id),
          title: `${v.mfg_year} ${v.make} ${v.model}`,
          highlights: l.highlights,
          created_by: actor.userId,
        })
        .execute();
    } catch (err) {
      if (isUniqueViolation(err, 'listings_live_vehicle_uq')) throw new AppError('LISTING_NOT_ELIGIBLE', 409, 'This car already has a live listing');
      throw err;
    }
    await trx.insertInto('listing.listing_prices').values({ listing_id: id, price_paise: l.price, set_by: actor.userId, reason: 'Initial price' }).execute();
    await this.transitions.recordInitial(trx, listingMachine.name, id, 'draft', actor.userId);
    await this.audit.record(trx, { actorUserId: actor.userId, action: `listing.created_${l.channel}`, entityType: 'listing', entityId: id, after: { case_id: l.caseId, inventory_unit_id: l.inventoryUnitId, price_paise: l.price }, meta });
    return id;
  }

  // ================================================================ seller: owner listing agreement
  private async sellerListing(actor: Actor, id: string) {
    const l = await this.db
      .selectFrom('listing.listings as l')
      .innerJoin('identity.parties as p', 'p.id', 'l.seller_party_id')
      .select(['l.id', 'l.listing_number', 'l.title', 'l.slug', 'l.status', 'l.expires_at', 'l.channel', 'p.user_id', currentPrice])
      .where('l.id', '=', id)
      .executeTakeFirst();
    if (!l || l.channel !== 'owner' || l.user_id !== actor.userId) throw Errors.notFound('Listing');
    return l;
  }

  async sellerListings(actor: Actor): Promise<SellerListingView[]> {
    const rows = await this.db
      .selectFrom('listing.listings as l')
      .innerJoin('identity.parties as p', 'p.id', 'l.seller_party_id')
      .select('l.id')
      .where('p.user_id', '=', actor.userId)
      .where('l.channel', '=', 'owner')
      .orderBy('l.created_at', 'desc')
      .limit(20)
      .execute();
    return Promise.all(rows.map((r) => this.sellerView(actor, r.id)));
  }

  async sellerView(actor: Actor, id: string): Promise<SellerListingView> {
    const l = await this.sellerListing(actor, id);
    const [agreement, rule, enquiries, drives] = await Promise.all([
      this.db.selectFrom('listing.listing_agreements').select(['accepted_at', 'terms_version']).where('listing_id', '=', id).executeTakeFirst(),
      this.activeRule(this.db, 'owner_listing', 'seller'),
      this.db.selectFrom('listing.enquiries').select(sql<number>`count(*)::int`.as('n')).where('listing_id', '=', id).executeTakeFirstOrThrow(),
      this.db.selectFrom('commerce.test_drives').select(sql<number>`count(*)::int`.as('n')).where('listing_id', '=', id).executeTakeFirstOrThrow(),
    ]);
    const price = Number(l.price);
    return {
      id: l.id,
      listing_number: l.listing_number,
      title: l.title,
      slug: l.slug,
      status: l.status,
      price_paise: price,
      expires_at: l.expires_at?.toISOString() ?? null,
      agreement: agreement ? { accepted_at: agreement.accepted_at.toISOString(), terms_version: agreement.terms_version } : null,
      terms: {
        version: MARKETPLACE_POLICY.ownerTermsVersion,
        fee_rule: `${(rule.rate_bps ?? 0) / 100}% of the sale price (min ${formatINR(rule.min_paise ?? 0)}, max ${formatINR(rule.max_paise ?? 0)}), payable when the car sells`,
        fee_estimate_paise: commissionFor(rule, price),
        listing_days: MARKETPLACE_POLICY.listingDays,
      },
      enquiries: Number(enquiries.n),
      test_drives: Number(drives.n),
    };
  }

  async requestAgreementCode(actor: Actor, id: string, meta: RequestMeta): Promise<OtpRequestResult> {
    const l = await this.sellerListing(actor, id);
    if (l.status !== 'draft') throw Errors.invalidTransition(l.status, 'agree');
    return this.otp.requestAction(actor.userId, `listing.agree:${id}`, meta);
  }

  /** The seller accepts the listing agreement (fee, duration, how buyers pay) with an OTP bound to this listing. */
  async acceptAgreement(actor: Actor, id: string, input: { challenge_id: string; code: string }, meta: RequestMeta): Promise<SellerListingView> {
    await this.sellerListing(actor, id);
    await this.otp.verifyAction(actor.userId, `listing.agree:${id}`, input.challenge_id, input.code);
    await this.db.transaction().execute(async (trx) => {
      const l = await trx.selectFrom('listing.listings as l').select(['l.status', currentPrice]).where('l.id', '=', id).forUpdate().executeTakeFirstOrThrow();
      if (l.status !== 'draft') throw Errors.invalidTransition(l.status, 'agree');
      const rule = await this.activeRule(trx, 'owner_listing', 'seller');
      try {
        await trx
          .insertInto('listing.listing_agreements')
          .values({
            listing_id: id,
            terms_version: MARKETPLACE_POLICY.ownerTermsVersion,
            fee_rule_id: rule.id,
            fee_snapshot: JSON.stringify({ ...rule, price_paise: Number(l.price), fee_estimate_paise: commissionFor(rule, Number(l.price)) }),
            accepted_by: actor.userId,
            challenge_id: input.challenge_id,
            ip: meta.ip,
            user_agent: meta.userAgent,
          })
          .execute();
      } catch (err) {
        if (!isUniqueViolation(err)) throw err; // already accepted
      }
      await this.tasks.create(trx, { type: 'owner_listing_publish', entityType: 'listing', entityId: id, title: 'Seller accepted the listing agreement: choose photos and publish', dueInMinutes: 24 * 60, priority: 2 });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'listing.agreement_accepted', entityType: 'listing', entityId: id, meta });
    });
    return this.sellerView(actor, id);
  }

  /**
   * The owner sold to a buyer met through Trust Drive. Ops record the buyer and the transfer evidence;
   * ownership moves, the seller's success fee is invoiced (Dr 1300 / Cr 4210), the case completes.
   */
  async recordOwnerSale(
    actor: Actor,
    id: string,
    input: { version: number; buyer_phone: string; buyer_name: string; sale_price_paise: number; transfer_media_id: string },
    meta: RequestMeta,
  ): Promise<ListingAdminView> {
    this.authz.require(actor, 'listing.manage');
    const phone = normalizeIndianMobile(input.buyer_phone);
    if (!phone) throw Errors.validation('Enter the buyer’s mobile number');
    await this.db.transaction().execute(async (trx) => {
      const l = await trx.selectFrom('listing.listings').select(['channel', 'status', 'vehicle_id', 'case_id', 'seller_party_id', 'listing_number']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!l || l.channel !== 'owner') throw Errors.notFound('Owner listing');
      const media = await trx.selectFrom('media.media_objects').select(['status', 'owner_context_type']).where('id', '=', input.transfer_media_id).executeTakeFirst();
      if (!media || media.status !== 'uploaded' || media.owner_context_type !== 'vehicle_document') throw Errors.validation('Upload the signed transfer form (Form 29/30) first');
      const now = new Date();
      await this.transitions.apply(trx, { machine: listingMachine, table: ['listing', 'listings'], id, event: 'sell_direct', actorUserId: actor.userId, expectedVersion: input.version, set: { ended_at: now, end_reason: 'sold by owner' } });
      const buyer = await this.personParty(trx, phone, input.buyer_name);
      if (buyer === l.seller_party_id) throw Errors.validation('The buyer cannot be the seller');
      const agreement = await trx.selectFrom('listing.listing_agreements').select(['fee_rule_id', 'fee_snapshot']).where('listing_id', '=', id).executeTakeFirstOrThrow();
      const rule = toRule(await trx.selectFrom('finance.commission_rules').selectAll().where('id', '=', agreement.fee_rule_id).executeTakeFirstOrThrow());
      const fee = commissionFor(rule, input.sale_price_paise);
      const sale = await trx
        .insertInto('listing.owner_sales')
        .values({ listing_id: id, buyer_party_id: buyer, sale_price_paise: input.sale_price_paise, success_fee_paise: fee, rule_snapshot: JSON.stringify(rule), transfer_media_id: input.transfer_media_id, recorded_by: actor.userId })
        .returning('id')
        .executeTakeFirstOrThrow();
      const entryId = await this.ledger.post(trx, {
        entryType: 'owner_success_fee',
        sourceType: 'owner_sale',
        sourceId: sale.id,
        idempotencyKey: `owner_sale.fee:${sale.id}`,
        description: `${l.listing_number}: seller success fee`,
        postedBy: actor.userId,
        lines: [
          { account: '1300', debit: fee, partyId: l.seller_party_id, vehicleId: l.vehicle_id },
          { account: '4210', credit: fee, partyId: l.seller_party_id, vehicleId: l.vehicle_id },
        ],
      });
      await trx
        .insertInto('finance.commission_postings')
        .values({ source_type: 'owner_sale', source_id: sale.id, rule_id: rule.id, base_paise: input.sale_price_paise, commission_paise: fee, payer_party_id: l.seller_party_id!, journal_entry_id: entryId })
        .execute();
      if (fee > 0)
        await this.invoices.issue(trx, { kind: 'seller_fee', partyId: l.seller_party_id!, sourceType: 'owner_sale', sourceId: sale.id, vehicleId: l.vehicle_id, description: `Success fee, owner listing ${l.listing_number}`, amountPaise: fee, journalEntryId: entryId });
      await this.vehicles.transferOwnership(trx, l.vehicle_id, l.seller_party_id!, buyer, 'owner_sale', sale.id, now);
      await this.listings.releaseChannelLock(trx, id);
      await this.completeCaseRoute(trx, l.case_id!, actor.userId, 'sold through owner listing');
      await this.cancelLiveTestDrives(trx, id);
      await this.outbox.add(trx, { aggregateType: 'listing', aggregateId: id, eventType: 'owner_sale.recorded', payload: { listing_id: id, sale_id: sale.id } });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'listing.owner_sale', entityType: 'listing', entityId: id, after: { sale_price_paise: input.sale_price_paise, success_fee_paise: fee }, meta });
    });
    return this.listings.adminView(id);
  }

  private async personParty(trx: Trx, phone: string, name: string): Promise<string> {
    const u = await trx
      .insertInto('identity.users')
      .values({ phone_e164: phone })
      .onConflict((oc) => oc.column('phone_e164').doUpdateSet({ phone_e164: phone }))
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx.insertInto('identity.parties').values({ type: 'person', user_id: u.id, display_name: name }).onConflict((oc) => oc.column('user_id').doNothing()).execute();
    const p = await trx.selectFrom('identity.parties').select('id').where('user_id', '=', u.id).executeTakeFirstOrThrow();
    return p.id;
  }

  private async completeCaseRoute(trx: Trx, caseId: string, actorUserId: string, reason: string) {
    const now = new Date();
    await trx.updateTable('acquisition.route_decisions').set({ status: 'succeeded', ended_at: now, ended_reason: reason }).where('case_id', '=', caseId).where('status', '=', 'active').execute();
    await this.transitions.apply(trx, {
      machine: acquisitionCaseMachine,
      table: ['acquisition', 'acquisition_cases'],
      id: caseId,
      event: 'route_succeeded',
      actorUserId,
      set: { updated_at: now, closed_at: now, closed_reason: reason },
    });
  }

  private async cancelLiveTestDrives(trx: Trx, listingId: string) {
    const live = await trx.selectFrom('commerce.test_drives').select('id').where('listing_id', '=', listingId).where('status', 'in', ['requested', 'confirmed']).execute();
    for (const t of live) {
      await trx.updateTable('commerce.test_drives').set({ status: 'cancelled', cancel_reason: 'Car sold', version: sql`version + 1` }).where('id', '=', t.id).execute();
    }
  }

  // ================================================================ dealers: trade catalogue & buy now
  private async dealerOrg(actor: Actor): Promise<string> {
    const m = await this.db.selectFrom('identity.organisation_members').select('organisation_id').where('user_id', '=', actor.userId).executeTakeFirst();
    if (!m || !this.authz.can(actor, 'trade.buy', { organisationId: m.organisation_id })) throw Errors.forbidden('Only active dealers can do this');
    return m.organisation_id;
  }

  /** Published trade listings in the dealer's cities, plus the ones this dealer bought. */
  async tradeCatalog(actor: Actor): Promise<TradeListingView[]> {
    const org = await this.dealerOrg(actor);
    const [f] = await dealerFacts(this.db, [org]);
    const rows = await this.db
      .selectFrom('listing.listings as l')
      .select('l.id')
      .where('l.channel', '=', 'trade')
      .where((eb) =>
        eb.or([
          eb.and([eb('l.status', '=', 'published'), eb('l.city_id', 'in', f!.facts.operatingCityIds.length ? f!.facts.operatingCityIds : ['00000000-0000-0000-0000-000000000000'])]),
          eb.exists(eb.selectFrom('listing.trade_purchases as t').select('t.id').whereRef('t.listing_id', '=', 'l.id').where('t.dealer_org_id', '=', org).where('t.status', '<>', 'cancelled')),
        ]),
      )
      .orderBy('l.published_at', 'desc')
      .limit(100)
      .execute();
    return Promise.all(rows.map((r) => this.tradeView(actor, r.id, org)));
  }

  async tradeView(actor: Actor, id: string, orgId?: string): Promise<TradeListingView> {
    const org = orgId ?? (await this.dealerOrg(actor));
    const l = await this.db
      .selectFrom('listing.listings as l')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'l.vehicle_id')
      .innerJoin('vehicle.cities as c', 'c.id', 'l.city_id')
      .innerJoin('inspection.inspection_reports as r', 'r.id', 'l.inspection_report_id')
      .leftJoin('vehicle.hubs as h', 'h.id', 'l.hub_id')
      .select([
        'l.id',
        'l.listing_number',
        'l.title',
        'l.status',
        'l.channel',
        'l.expires_at',
        'l.vehicle_id',
        'v.mfg_year',
        'v.fuel',
        'v.transmission',
        'c.name as city',
        'h.name as hub',
        'h.address as hub_address',
        'r.inspection_id',
        'r.overall_score',
        'r.public_payload',
        currentPrice,
      ])
      .where('l.id', '=', id)
      .executeTakeFirst();
    if (!l || l.channel !== 'trade') throw Errors.notFound('Listing');
    const mine = await this.db.selectFrom('listing.trade_purchases').select(['purchase_number', 'status']).where('listing_id', '=', id).where('dealer_org_id', '=', org).where('status', '<>', 'cancelled').executeTakeFirst();
    if (l.status !== 'published' && !mine) throw Errors.notFound('Listing'); // others never see who bought it
    const rule = await this.activeRule(this.db, 'trade_listing', 'buyer');
    const price = Number(l.price);
    const p = l.public_payload as { sections?: { code: string; label: string; score: number }[]; red_flags?: string[] };
    return {
      id: l.id,
      listing_number: l.listing_number,
      title: l.title,
      year: l.mfg_year,
      km: await this.vehicles.latestKm(this.db, l.vehicle_id),
      fuel: l.fuel,
      transmission: l.transmission,
      city: l.city,
      price_paise: price,
      buyer_premium_paise: commissionFor(rule, price),
      status: l.status as TradeListingView['status'],
      expires_at: l.expires_at?.toISOString() ?? null,
      photos: await this.privatePhotos(l.inspection_id),
      report: { overall_score: Number(l.overall_score), sections: p.sections ?? [], red_flags: p.red_flags ?? [] },
      purchase: mine ? { purchase_number: mine.purchase_number, status: mine.status, pickup: l.hub ? `${l.hub}${l.hub_address ? `, ${l.hub_address}` : ''}` : 'Seller location (our team will share details)' } : null,
    };
  }

  private async privatePhotos(inspectionId: string) {
    const rows = await this.db
      .selectFrom('inspection.inspection_media as im')
      .innerJoin('media.media_objects as m', 'm.id', 'im.media_id')
      .select(['im.media_id', 'm.bucket', 'm.object_key', 'm.mime', 'im.shot_code', 'im.item_code'])
      .where('im.inspection_id', '=', inspectionId)
      .where('m.status', 'in', ['uploaded', 'processed'])
      .where('m.mime', 'like', 'image/%')
      .orderBy('im.captured_at')
      .limit(30)
      .execute();
    const approved = await approvedMasks(this.db, rows.filter((r) => needsPlateMask(r.shot_code)).map((r) => r.media_id));
    const visible = rows.flatMap((r) => {
      const f = outsiderFile(r, r.shot_code, approved);
      return f ? [{ ...f, label: (r.shot_code ?? r.item_code ?? 'photo').replace(/_/g, ' ') }] : [];
    });
    return Promise.all(visible.map(async (r) => ({ url: await this.storage.presignDownload(r.bucket, r.object_key, 15 * 60), label: r.label })));
  }

  async requestBuyCode(actor: Actor, id: string, meta: RequestMeta): Promise<OtpRequestResult> {
    const org = await this.dealerOrg(actor);
    const v = await this.tradeView(actor, id, org);
    if (v.status !== 'published') throw new AppError('ALREADY_RESERVED', 409, 'This car has just been bought by another dealer');
    return this.otp.requestAction(actor.userId, `trade.buy:${id}`, meta);
  }

  /** First dealer to confirm with a valid code wins: the listing row is locked, a second buyer gets ALREADY_RESERVED. */
  async buy(actor: Actor, id: string, input: { challenge_id: string; code: string }, meta: RequestMeta): Promise<TradeListingView> {
    const org = await this.dealerOrg(actor);
    await this.otp.verifyAction(actor.userId, `trade.buy:${id}`, input.challenge_id, input.code);
    await this.db.transaction().execute(async (trx) => {
      const l = await this.listings.lockForCommerce(trx, id);
      if (l.channel !== 'trade') throw Errors.notFound('Listing');
      if (l.status !== 'published') throw new AppError('ALREADY_RESERVED', 409, 'This car has just been bought by another dealer');
      const city = await trx.selectFrom('listing.listings').select(['city_id', 'listing_number', 'expires_at']).where('id', '=', id).executeTakeFirstOrThrow();
      if (city.expires_at && city.expires_at.getTime() <= Date.now()) throw new AppError('LISTING_NOT_ELIGIBLE', 409, 'This listing has ended');
      const [f] = await dealerFacts(trx, [org]);
      const reasons = dealerIneligibility(f!.facts, city.city_id);
      if (reasons.length) throw new AppError('DEALER_NOT_ELIGIBLE', 403, reasons.join('; '));
      const rule = await this.activeRule(trx, 'trade_listing', 'buyer');
      const premium = commissionFor(rule, l.price_paise);
      await this.transitions.apply(trx, { machine: listingMachine, table: ['listing', 'listings'], id, event: 'reserve', actorUserId: actor.userId });
      if (l.inventory_unit_id) await this.transitions.apply(trx, { machine: inventoryUnitMachine, table: ['inventory', 'inventory_units'], id: l.inventory_unit_id, event: 'reserve', actorUserId: actor.userId });
      const n = (await sql<{ n: string }>`select platform.next_number('TRD') as n`.execute(trx)).rows[0]!.n;
      const tp = await trx
        .insertInto('listing.trade_purchases')
        .values({ purchase_number: n, listing_id: id, dealer_org_id: org, placed_by_user_id: actor.userId, price_paise: l.price_paise, buyer_premium_paise: premium, rule_snapshot: JSON.stringify(rule) })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.transitions.recordInitial(trx, tradePurchaseMachine.name, tp.id, 'committed', actor.userId);
      await this.tasks.create(trx, { type: 'trade_handover', entityType: 'listing', entityId: id, title: `${city.listing_number}: dealer bought (${n}), arrange payment and handover`, dueInMinutes: 48 * 60, priority: 1 });
      await this.outbox.add(trx, { aggregateType: 'listing', aggregateId: id, eventType: 'trade.purchased', payload: { listing_id: id, trade_purchase_id: tp.id, dealer_org_id: org } });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'trade.bought', entityType: 'listing', entityId: id, after: { price_paise: l.price_paise, buyer_premium_paise: premium, challenge_id: input.challenge_id }, meta });
    });
    return this.tradeView(actor, id, org);
  }

  private async lockPurchase(trx: Trx, purchaseId: string) {
    const tp = await trx.selectFrom('listing.trade_purchases').selectAll().where('id', '=', purchaseId).forUpdate().executeTakeFirst();
    if (!tp) throw Errors.notFound('Trade purchase');
    const l = await trx.selectFrom('listing.listings').select(['id', 'vehicle_id', 'case_id', 'inventory_unit_id', 'seller_party_id', 'listing_number']).where('id', '=', tp.listing_id).forUpdate().executeTakeFirstOrThrow();
    return { tp, l };
  }

  /** Handover done: ownership to the dealer, premium invoiced (Dr 1310 / Cr 4220); our stock also posts the sale. */
  async completeTrade(actor: Actor, purchaseId: string, input: { version: number; handover_km: number; payment_reference: string }, meta: RequestMeta): Promise<ListingAdminView> {
    this.authz.require(actor, 'listing.manage');
    const listingId = await this.db.transaction().execute(async (trx) => {
      const { tp, l } = await this.lockPurchase(trx, purchaseId);
      const now = new Date();
      await this.transitions.apply(trx, {
        machine: tradePurchaseMachine,
        table: ['listing', 'trade_purchases'],
        id: purchaseId,
        event: 'complete',
        actorUserId: actor.userId,
        expectedVersion: input.version,
        set: { completed_at: now, payment_reference: input.payment_reference },
      });
      await this.transitions.apply(trx, { machine: listingMachine, table: ['listing', 'listings'], id: l.id, event: 'sell', actorUserId: actor.userId, set: { ended_at: now, end_reason: 'sold to dealer' } });
      const dealerParty = await trx.selectFrom('identity.parties').select('id').where('organisation_id', '=', tp.dealer_org_id).executeTakeFirstOrThrow();
      const tag = { vehicleId: l.vehicle_id, partyId: dealerParty.id };
      const entryId = await this.ledger.post(trx, {
        entryType: 'trade_commission',
        sourceType: 'trade_purchase',
        sourceId: tp.id,
        idempotencyKey: `trade.commission:${tp.id}`,
        description: `${tp.purchase_number}: trade marketplace buyer's premium`,
        postedBy: actor.userId,
        lines: [
          { account: '1310', debit: Number(tp.buyer_premium_paise), ...tag },
          { account: '4220', credit: Number(tp.buyer_premium_paise), ...tag },
        ],
      });
      await trx
        .insertInto('finance.commission_postings')
        .values({ source_type: 'trade_purchase', source_id: tp.id, rule_id: (tp.rule_snapshot as { id: string }).id, base_paise: tp.price_paise, commission_paise: tp.buyer_premium_paise, payer_party_id: dealerParty.id, journal_entry_id: entryId })
        .execute();
      if (Number(tp.buyer_premium_paise) > 0)
        await this.invoices.issue(trx, { kind: 'dealer_fee', partyId: dealerParty.id, sourceType: 'trade_purchase', sourceId: tp.id, vehicleId: l.vehicle_id, description: `Buyer's premium, trade purchase ${tp.purchase_number}`, amountPaise: Number(tp.buyer_premium_paise), journalEntryId: entryId });
      if (l.inventory_unit_id) {
        // Our own stock: the dealer owes us the price; revenue and cost of sale are recognised at handover.
        const saleEntryId = await this.ledger.post(trx, {
          entryType: 'vehicle_sale',
          sourceType: 'trade_purchase',
          sourceId: tp.id,
          idempotencyKey: `trade.sale:${tp.id}`,
          description: `${tp.purchase_number}: stock sold on the trade marketplace`,
          postedBy: actor.userId,
          lines: [
            { account: '1310', debit: Number(tp.price_paise), ...tag, inventoryUnitId: l.inventory_unit_id },
            { account: '4100', credit: Number(tp.price_paise), ...tag, inventoryUnitId: l.inventory_unit_id },
          ],
        });
        await this.invoices.issue(trx, { kind: 'vehicle_sale', partyId: dealerParty.id, sourceType: 'trade_purchase', sourceId: tp.id, vehicleId: l.vehicle_id, description: `Vehicle sold on the trade marketplace, ${tp.purchase_number}`, amountPaise: Number(tp.price_paise), journalEntryId: saleEntryId });
        const cost = await trx
          .selectFrom('finance.journal_lines')
          .select(['account_code', sql<number>`sum(debit_paise - credit_paise)::bigint`.as('bal')])
          .where('vehicle_id', '=', l.vehicle_id)
          .where('account_code', 'in', ['1200', '1210'])
          .groupBy('account_code')
          .execute();
        const costLines = cost.filter((c) => Number(c.bal) > 0).map((c) => ({ account: c.account_code, credit: Number(c.bal), vehicleId: l.vehicle_id, inventoryUnitId: l.inventory_unit_id }));
        const total = costLines.reduce((s, c) => s + c.credit, 0);
        if (total > 0) {
          await this.ledger.post(trx, {
            entryType: 'cost_of_sale',
            sourceType: 'trade_purchase',
            sourceId: tp.id,
            idempotencyKey: `trade.cogs:${tp.id}`,
            description: `${tp.purchase_number}: cost of vehicle sold`,
            postedBy: actor.userId,
            lines: [{ account: '5100', debit: total, vehicleId: l.vehicle_id, inventoryUnitId: l.inventory_unit_id }, ...costLines],
          });
        }
        await this.transitions.apply(trx, { machine: inventoryUnitMachine, table: ['inventory', 'inventory_units'], id: l.inventory_unit_id, event: 'sell', actorUserId: actor.userId });
      } else {
        await this.completeCaseRoute(trx, l.case_id!, actor.userId, 'sold on the trade marketplace');
      }
      await this.vehicles.transferOwnership(trx, l.vehicle_id, l.seller_party_id ?? TRUST_DRIVE_PARTY_ID, dealerParty.id, 'trade_purchase', tp.id, now);
      await this.vehicles.recordOdometer(trx, l.vehicle_id, input.handover_km, 'document', tp.id);
      await this.listings.releaseChannelLock(trx, l.id);
      await this.tasks.closeOpen(trx, l.id, ['trade_handover'], actor.userId);
      await this.outbox.add(trx, { aggregateType: 'listing', aggregateId: l.id, eventType: 'trade.completed', payload: { trade_purchase_id: tp.id } });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'trade.completed', entityType: 'listing', entityId: l.id, after: input, meta });
      return l.id;
    });
    return this.listings.adminView(listingId);
  }

  /** Cancel a committed purchase: the car goes back on the marketplace; a dealer at fault pays the penalty and gets a strike. */
  async cancelTrade(actor: Actor, purchaseId: string, input: { version: number; reason: string; dealer_at_fault: boolean }, meta: RequestMeta): Promise<ListingAdminView> {
    this.authz.require(actor, 'listing.manage');
    const listingId = await this.db.transaction().execute(async (trx) => {
      const { tp, l } = await this.lockPurchase(trx, purchaseId);
      await this.transitions.apply(trx, {
        machine: tradePurchaseMachine,
        table: ['listing', 'trade_purchases'],
        id: purchaseId,
        event: 'cancel',
        actorUserId: actor.userId,
        expectedVersion: input.version,
        reason: input.reason,
        set: { cancel_reason: input.reason },
      });
      await this.transitions.apply(trx, { machine: listingMachine, table: ['listing', 'listings'], id: l.id, event: 'release', actorUserId: actor.userId });
      if (l.inventory_unit_id) await this.transitions.apply(trx, { machine: inventoryUnitMachine, table: ['inventory', 'inventory_units'], id: l.inventory_unit_id, event: 'release', actorUserId: actor.userId });
      if (input.dealer_at_fault) {
        const [f] = await dealerFacts(trx, [tp.dealer_org_id]);
        const penalty = Math.min((await policyFor(trx, l.vehicle_id)).auction.defaultPenaltyPaise, Math.max(0, f!.facts.depositHeldPaise));
        if (penalty > 0) {
          await this.ledger.post(trx, {
            entryType: 'dealer_default_penalty',
            sourceType: 'trade_purchase',
            sourceId: tp.id,
            idempotencyKey: `trade.default_penalty:${tp.id}`,
            description: `${tp.purchase_number}: dealer backed out (${input.reason})`,
            postedBy: actor.userId,
            lines: [
              { account: '2400', debit: penalty, partyId: f!.partyId, vehicleId: l.vehicle_id },
              { account: '4400', credit: penalty, partyId: f!.partyId, vehicleId: l.vehicle_id },
            ],
          });
        }
        const prof = await trx.updateTable('identity.dealer_profiles').set({ strikes: sql`strikes + 1` }).where('organisation_id', '=', tp.dealer_org_id).returning(['strikes', 'status']).executeTakeFirstOrThrow();
        if (prof.strikes >= AUCTION_POLICY.maxStrikes && prof.status === 'active') {
          await this.transitions.apply(trx, { machine: dealerMachine, table: ['identity', 'dealer_profiles'], id: tp.dealer_org_id, event: 'suspend', actorUserId: null, reason: `${prof.strikes} strikes`, set: { status_reason: `Suspended automatically after ${prof.strikes} strikes` } });
        }
      }
      await this.tasks.closeOpen(trx, l.id, ['trade_handover'], actor.userId);
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'trade.cancelled', entityType: 'listing', entityId: l.id, after: input, meta });
      return l.id;
    });
    return this.listings.adminView(listingId);
  }

  // ================================================================ vehicle history
  /** One timeline for a car across every route it took (the Phase 6 "no duplicate records" check). */
  async vehicleHistory(actor: Actor, vehicleId: string): Promise<VehicleHistoryView> {
    if (!this.authz.hasAnywhere(actor, 'vehicle.manage') && !this.authz.hasAnywhere(actor, 'acquisition.case.read')) throw Errors.forbidden();
    const v = await this.db
      .selectFrom('vehicle.vehicles as v')
      .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
      .leftJoin('vehicle.models as md', 'md.id', 'v.model_id')
      .select(['v.id', 'v.registration_normalized', 'v.mfg_year', 'mk.name as make', 'md.name as model'])
      .where('v.id', '=', vehicleId)
      .executeTakeFirst();
    if (!v) throw Errors.notFound('Vehicle');
    const e: VehicleHistoryEvent[] = [];
    const push = (at: Date | null, kind: VehicleHistoryEvent['kind'], title: string, detail: string | null = null, ref: string | null = null) => {
      if (at) e.push({ at: at.toISOString(), kind, title, detail, ref });
    };

    const [cases, reports, routes, auctions, results, listings, pos, sales, trades, ownerSales, owners, rtos] = await Promise.all([
      this.db.selectFrom('acquisition.acquisition_cases').select(['id', 'case_number', 'created_at', 'status', 'closed_at', 'closed_reason']).where('vehicle_id', '=', vehicleId).execute(),
      this.db
        .selectFrom('inspection.inspection_reports as r')
        .innerJoin('inspection.inspection_jobs as j', 'j.id', 'r.job_id')
        .select(['r.id', 'r.generated_at', 'r.overall_score', 'r.version', 'j.job_number', 'j.purpose'])
        .where('r.vehicle_id', '=', vehicleId)
        .execute(),
      this.db
        .selectFrom('acquisition.route_decisions as d')
        .innerJoin('acquisition.acquisition_cases as c', 'c.id', 'd.case_id')
        .select(['d.route', 'd.decided_at', 'd.status', 'd.ended_at', 'd.ended_reason', 'c.case_number'])
        .where('c.vehicle_id', '=', vehicleId)
        .execute(),
      this.db.selectFrom('auction.auctions').select(['id', 'auction_number', 'created_at', 'start_at', 'status', 'end_at']).where('vehicle_id', '=', vehicleId).execute(),
      this.db
        .selectFrom('auction.auction_results as r')
        .innerJoin('auction.auctions as a', 'a.id', 'r.auction_id')
        .innerJoin('identity.organisations as o', 'o.id', 'r.dealer_org_id')
        .select(['a.auction_number', 'r.seller_decided_at', 'r.amount_paise', 'r.status', 'r.completed_at', 'o.trade_name', 'o.legal_name'])
        .where('a.vehicle_id', '=', vehicleId)
        .execute(),
      this.db.selectFrom('listing.listings').select(['id', 'listing_number', 'channel', 'created_at', 'published_at', 'status', 'ended_at', 'end_reason']).where('vehicle_id', '=', vehicleId).execute(),
      this.db.selectFrom('acquisition.purchase_orders').select(['po_number', 'created_at', 'agreed_price_paise', 'status', 'completed_at']).where('vehicle_id', '=', vehicleId).execute(),
      this.db.selectFrom('commerce.sale_orders').select(['so_number', 'created_at', 'agreed_price_paise', 'status', 'delivered_at']).where('vehicle_id', '=', vehicleId).execute(),
      this.db
        .selectFrom('listing.trade_purchases as t')
        .innerJoin('listing.listings as l', 'l.id', 't.listing_id')
        .innerJoin('identity.organisations as o', 'o.id', 't.dealer_org_id')
        .select(['t.purchase_number', 't.created_at', 't.price_paise', 't.status', 't.completed_at', 'o.trade_name', 'o.legal_name'])
        .where('l.vehicle_id', '=', vehicleId)
        .execute(),
      this.db
        .selectFrom('listing.owner_sales as s')
        .innerJoin('listing.listings as l', 'l.id', 's.listing_id')
        .select(['l.listing_number', 's.created_at', 's.sale_price_paise'])
        .where('l.vehicle_id', '=', vehicleId)
        .execute(),
      this.db
        .selectFrom('vehicle.vehicle_ownerships as o')
        .innerJoin('identity.parties as p', 'p.id', 'o.owner_party_id')
        .leftJoin('identity.users as u', 'u.id', 'p.user_id')
        .leftJoin('identity.organisations as org', 'org.id', 'p.organisation_id')
        .select(['o.source', sql<Date | null>`lower(o.period)`.as('since'), sql<boolean>`upper_inf(o.period)`.as('current'), 'p.display_name', 'u.phone_e164', 'org.trade_name', 'org.legal_name'])
        .where('o.vehicle_id', '=', vehicleId)
        .execute(),
      this.db
        .selectFrom('vehicle.rto_transfers')
        .select(['id', 'transfer_number', 'created_at', 'submitted_at', 'approved_at', 'status', 'new_rc_number', 'rto_office', 'cancel_reason'])
        .where('vehicle_id', '=', vehicleId)
        .execute(),
    ]);
    for (const r of rtos) {
      push(r.submitted_at, 'ownership', `RTO transfer ${r.transfer_number} filed`, r.rto_office, r.id);
      push(r.approved_at, 'ownership', `New RC issued (${r.transfer_number})`, r.new_rc_number, r.id);
    }

    for (const c of cases) {
      push(c.created_at, 'case', `Seller lead ${c.case_number}`, null, c.id);
      push(c.closed_at, 'case', `${c.case_number} ${c.status.replace(/_/g, ' ')}`, c.closed_reason);
    }
    for (const r of reports) push(r.generated_at, 'inspection', `${r.purpose} inspection report v${r.version}`, `Score ${Number(r.overall_score).toFixed(1)} · ${r.job_number}`, r.id);
    for (const d of routes) {
      push(d.decided_at, 'route', `Route chosen: ${d.route.replace(/_/g, ' ')}`, d.case_number);
      if (d.ended_at) push(d.ended_at, 'route', `Route ${d.route.replace(/_/g, ' ')} ${d.status}`, d.ended_reason);
    }
    for (const a of auctions) {
      push(a.created_at, 'auction', `Dealer auction ${a.auction_number} created`, null, a.id);
      if (['no_sale', 'cancelled'].includes(a.status)) push(a.end_at, 'auction', `${a.auction_number} ended: ${a.status.replace('_', ' ')}`);
    }
    for (const r of results) {
      push(r.seller_decided_at, 'auction', `${r.auction_number} awarded to ${r.trade_name ?? r.legal_name}`, formatINR(Number(r.amount_paise)));
      push(r.completed_at, 'sale', `Sold at auction to ${r.trade_name ?? r.legal_name}`, formatINR(Number(r.amount_paise)));
    }
    for (const l of listings) {
      push(l.created_at, 'listing', `${l.channel} listing ${l.listing_number} created`, null, l.id);
      push(l.published_at, 'listing', `${l.listing_number} published`);
      if (l.ended_at) push(l.ended_at, 'listing', `${l.listing_number} ${l.status}`, l.end_reason);
    }
    for (const p of pos) {
      push(p.created_at, 'purchase', `Purchase order ${p.po_number}`, formatINR(Number(p.agreed_price_paise)));
      push(p.completed_at, 'purchase', `${p.po_number} completed: car in Trust Drive stock`);
    }
    for (const s of sales) {
      push(s.created_at, 'sale', `Sale order ${s.so_number}`, formatINR(Number(s.agreed_price_paise)));
      push(s.delivered_at, 'sale', `${s.so_number} delivered to the buyer`);
    }
    for (const t of trades) {
      push(t.created_at, 'sale', `${t.trade_name ?? t.legal_name} bought on the trade marketplace (${t.purchase_number})`, formatINR(Number(t.price_paise)));
      push(t.completed_at, 'sale', `${t.purchase_number} handed over to ${t.trade_name ?? t.legal_name}`);
    }
    for (const s of ownerSales) push(s.created_at, 'sale', `Owner sale recorded on ${s.listing_number}`, formatINR(Number(s.sale_price_paise)));
    let currentOwner: string | null = null;
    for (const o of owners) {
      const who = o.trade_name ?? o.legal_name ?? o.display_name ?? (o.phone_e164 ? maskPhone(o.phone_e164) : 'Owner');
      if (o.current) currentOwner = who;
      push(o.since ? new Date(o.since) : null, 'ownership', `Owner: ${who}`, o.source.replace(/_/g, ' '));
    }
    e.sort((a, b) => a.at.localeCompare(b.at));
    return {
      vehicle_id: v.id,
      registration: v.registration_normalized,
      title: [v.mfg_year, v.make, v.model].filter(Boolean).join(' ') || 'Car',
      current_owner: currentOwner,
      events: e,
    };
  }
}

/** Current price of `l` (latest row of the price history). */
const currentPrice = sql<number>`(select p.price_paise from listing.listing_prices p where p.listing_id = l.id order by p.effective_from desc, p.id desc limit 1)`.as('price');

