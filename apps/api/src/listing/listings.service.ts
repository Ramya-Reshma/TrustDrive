import { Inject, Injectable } from '@nestjs/common';
import { PUBLIC_CARD_KEYS, PUBLIC_DETAIL_KEYS, type ListingAdminView, type ListingCard, type ListingDetail, type SearchConfigView, type listingSearchQuery } from '@trust-drive/contracts';
import { inventoryUnitMachine, listingMachine, needsPlateMask, listingSlug, MARKETPLACE_POLICY, searchFilterConfig } from '@trust-drive/domain';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { z } from 'zod';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, isUniqueViolation, type Db, type DbOrTrx, type Trx } from '../db/database';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { STORAGE, type Storage } from '../media/storage';
import { OpsTaskService } from '../ops/ops.module';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';
import { TransitionService } from '../platform/transition.service';
import { approvedMasks, outsiderFile } from '../plate-masking/approved';
import { assertNoIdentifiers, outsiderVisibleListingMedia, pickKeys, verifiedPublicReport } from './public-view';
import { RegistrationService } from '../vehicle/registration.service';
import { RtoTransfersService } from '../vehicle/rto.service';

/** Verified listings are approved, priced, unpublished and republished from the verified-listing review page only. */
const VERIFIED_ELSEWHERE = 'This is a TrustDrive verified listing. Manage it from Verified listings.';

/** Current price = the latest row of the append-only price history. */
export const currentPriceSql = sql<number>`(select p.price_paise from listing.listing_prices p where p.listing_id = l.id order by p.effective_from desc, p.id desc limit 1)`;

/**
 * Retail listings for Trust Drive-owned stock (docs/architecture/03-lifecycle-and-routing.md §8).
 * A listing is created from a stock unit that is ready and has a certification report made after
 * purchase. Publishing copies the chosen photos to the public bucket and takes the vehicle's
 * single sales-channel lock, so the same car can never be live in two places.
 */
@Injectable()
export class ListingsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE) private readonly storage: Storage,
    private readonly authz: AuthzService,
    private readonly transitions: TransitionService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly tasks: OpsTaskService,
    private readonly rto: RtoTransfersService,
    private readonly registration: RegistrationService,
  ) {}

  // ---------------------------------------------------------------- back office
  async create(actor: Actor, input: { inventory_unit_id: string; price_paise: number; highlights: string[] }, meta: RequestMeta): Promise<ListingAdminView> {
    this.authz.require(actor, 'listing.manage');
    const id = randomUUID();
    await this.db.transaction().execute(async (trx) => {
      const unit = await trx
        .selectFrom('inventory.inventory_units as u')
        .innerJoin('vehicle.hubs as h', 'h.id', 'u.hub_id')
        .innerJoin('vehicle.cities as c', 'c.id', 'h.city_id')
        .innerJoin('vehicle.vehicles as v', 'v.id', 'u.vehicle_id')
        .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
        .leftJoin('vehicle.models as md', 'md.id', 'v.model_id')
        .select(['u.id', 'u.status', 'u.vehicle_id', 'u.hub_id', 'u.acquired_at', 'h.city_id', 'c.name as city', 'v.mfg_year', 'mk.name as make', 'md.name as model'])
        .where('u.id', '=', input.inventory_unit_id)
        .forUpdate('u')
        .executeTakeFirst();
      if (!unit) throw Errors.notFound('Stock unit');
      if (unit.status !== 'ready') throw new AppError('LISTING_NOT_ELIGIBLE', 409, 'Only stock marked ready for sale can be listed');
      if (!unit.make || !unit.model || !unit.mfg_year) throw new AppError('LISTING_NOT_ELIGIBLE', 409, 'Fill in make, model and year before listing');
      const report = await this.certificationReport(trx, unit.id);
      if (!report) throw new AppError('LISTING_NOT_ELIGIBLE', 409, 'This car needs an approved certification inspection after purchase');
      if (!report.retail_eligible || report.red_flags.length) throw new AppError('LISTING_NOT_ELIGIBLE', 409, 'The certification report does not allow retail sale');

      const n = (await sql<{ n: string }>`select platform.next_number('LST') as n`.execute(trx)).rows[0]!.n;
      try {
        await trx
          .insertInto('listing.listings')
          .values({
            id,
            listing_number: n,
            vehicle_id: unit.vehicle_id,
            channel: 'retail',
            inventory_unit_id: unit.id,
            inspection_report_id: report.id,
            city_id: unit.city_id,
            hub_id: unit.hub_id,
            slug: listingSlug({ year: unit.mfg_year, make: unit.make, model: unit.model, city: unit.city }, id),
            title: `${unit.mfg_year} ${unit.make} ${unit.model}`,
            highlights: input.highlights,
            created_by: actor.userId,
          })
          .execute();
      } catch (err) {
        if (isUniqueViolation(err, 'listings_live_vehicle_uq')) throw new AppError('LISTING_NOT_ELIGIBLE', 409, 'This car already has a live listing');
        throw err;
      }
      await trx.insertInto('listing.listing_prices').values({ listing_id: id, price_paise: input.price_paise, set_by: actor.userId, reason: 'Initial price' }).execute();
      await this.transitions.recordInitial(trx, listingMachine.name, id, 'draft', actor.userId);
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'listing.created', entityType: 'listing', entityId: id, after: input, meta });
    });
    return this.adminView(id);
  }

  /** Latest approved report from a certification inspection of this stock unit. */
  private async certificationReport(db: DbOrTrx, unitId: string) {
    return db
      .selectFrom('inspection.inspection_reports as r')
      .innerJoin('inspection.inspection_jobs as j', 'j.id', 'r.job_id')
      .select(['r.id', 'r.inspection_id', 'r.retail_eligible', 'r.red_flags'])
      .where('j.inventory_unit_id', '=', unitId)
      .where('j.purpose', 'in', ['certification', 'reinspection'])
      .where('r.superseded_by', 'is', null)
      .orderBy('r.generated_at', 'desc')
      .limit(1)
      .executeTakeFirst();
  }

  async adminList(actor: Actor, status?: string): Promise<ListingAdminView[]> {
    this.authz.require(actor, 'listing.manage');
    let q = this.db.selectFrom('listing.listings').select('id');
    if (status) q = q.where('status', '=', status);
    const rows = await q.orderBy('created_at', 'desc').limit(100).execute();
    return Promise.all(rows.map((r) => this.adminView(r.id)));
  }

  async adminView(id: string): Promise<ListingAdminView> {
    const l = await this.db
      .selectFrom('listing.listings as l')
      .innerJoin('inspection.inspection_reports as r', 'r.id', 'l.inspection_report_id')
      .select([
        'l.id',
        'l.listing_number',
        'l.slug',
        'l.title',
        'l.status',
        'l.channel',
        'l.audience',
        'l.case_id',
        'l.expires_at',
        'l.vehicle_id',
        'l.inventory_unit_id',
        'l.published_at',
        'l.version',
        'l.inspection_report_id',
        'r.inspection_id',
        currentPriceSql.as('price'),
      ])
      .where('l.id', '=', id)
      .executeTakeFirst();
    if (!l) throw Errors.notFound('Listing');
    const [photos, candidates, agreement, trade, ownerSale] = await Promise.all([
      this.db.selectFrom('listing.listing_media').select(['source_media_id', 'public_key', 'label']).where('listing_id', '=', id).orderBy('position').execute(),
      this.candidatePhotos(this.db, l.inspection_id),
      this.db.selectFrom('listing.listing_agreements').select(['accepted_at', 'terms_version']).where('listing_id', '=', id).executeTakeFirst(),
      this.db
        .selectFrom('listing.trade_purchases as t')
        .innerJoin('identity.organisations as o', 'o.id', 't.dealer_org_id')
        .select(['t.id', 't.purchase_number', 'o.trade_name', 'o.legal_name', 't.price_paise', 't.buyer_premium_paise', 't.status', 't.created_at', 't.completed_at', 't.version'])
        .where('t.listing_id', '=', id)
        .orderBy('t.created_at', 'desc')
        .limit(1)
        .executeTakeFirst(),
      this.db
        .selectFrom('listing.owner_sales as s')
        .innerJoin('identity.parties as p', 'p.id', 's.buyer_party_id')
        .select(['p.display_name', 's.sale_price_paise', 's.success_fee_paise', 's.created_at'])
        .where('s.listing_id', '=', id)
        .executeTakeFirst(),
    ]);
    return {
      id: l.id,
      listing_number: l.listing_number,
      slug: l.slug,
      title: l.title,
      status: l.status,
      channel: l.channel,
      audience: l.audience,
      case_id: l.case_id,
      expires_at: l.expires_at?.toISOString() ?? null,
      agreement: agreement ? { accepted_at: agreement.accepted_at.toISOString(), terms_version: agreement.terms_version } : null,
      trade_purchase: trade
        ? {
            id: trade.id,
            purchase_number: trade.purchase_number,
            dealer: trade.trade_name ?? trade.legal_name,
            price_paise: Number(trade.price_paise),
            buyer_premium_paise: Number(trade.buyer_premium_paise),
            status: trade.status,
            created_at: trade.created_at.toISOString(),
            completed_at: trade.completed_at?.toISOString() ?? null,
            version: trade.version,
          }
        : null,
      owner_sale: ownerSale
        ? { buyer: ownerSale.display_name ?? 'Buyer', sale_price_paise: Number(ownerSale.sale_price_paise), success_fee_paise: Number(ownerSale.success_fee_paise), sold_at: ownerSale.created_at.toISOString() }
        : null,
      vehicle_id: l.vehicle_id,
      inventory_unit_id: l.inventory_unit_id,
      price_paise: Number(l.price),
      photos: photos.map((p) => ({ media_id: p.source_media_id, url: this.storage.publicUrl(p.public_key), label: p.label })),
      candidate_photos: candidates.map((c) => ({ media_id: c.media_id, label: c.label })),
      report_id: l.inspection_report_id,
      published_at: l.published_at?.toISOString() ?? null,
      version: l.version,
    };
  }

  /**
   * Inspection photos that may go public: uploaded, never documents/plates/keys. Front, rear and corner views only
   * with an approved masked copy, which is what gets published (`file_*`); `media_id` stays the original's id.
   */
  private async candidatePhotos(db: DbOrTrx, inspectionId: string) {
    const rows = await db
      .selectFrom('inspection.inspection_media as im')
      .innerJoin('media.media_objects as m', 'm.id', 'im.media_id')
      .select(['im.media_id', 'im.shot_code', 'im.item_code', 'm.object_key', 'm.mime', 'm.bucket'])
      .where('im.inspection_id', '=', inspectionId)
      .where('m.status', 'in', ['uploaded', 'processed'])
      .where('m.mime', 'like', 'image/%')
      .orderBy('im.captured_at')
      .execute();
    const approved = await approvedMasks(db, rows.filter((r) => needsPlateMask(r.shot_code)).map((r) => r.media_id));
    return rows.flatMap((r) => {
      const f = outsiderFile(r, r.shot_code, approved);
      return f ? [{ media_id: r.media_id, object_key: f.object_key, mime: f.mime, file_id: f.file_id, mask_id: f.mask_id, label: (r.shot_code ?? r.item_code ?? 'photo').replace(/_/g, ' ') }] : [];
    });
  }

  async publish(actor: Actor, id: string, input: { version: number; photo_media_ids: string[]; plates_checked: true }, meta: RequestMeta) {
    this.authz.require(actor, 'listing.manage');
    const l = await this.db
      .selectFrom('listing.listings as l')
      .innerJoin('inspection.inspection_reports as r', 'r.id', 'l.inspection_report_id')
      .select(['l.id', 'l.status', 'l.channel', 'l.vehicle_id', 'l.inventory_unit_id', 'r.inspection_id'])
      .where('l.id', '=', id)
      .executeTakeFirst();
    if (!l) throw Errors.notFound('Listing');
    if (l.channel === 'verified') throw new AppError('LISTING_NOT_ELIGIBLE', 409, VERIFIED_ELSEWHERE);
    if (l.status !== 'draft') throw Errors.invalidTransition(l.status, 'publish');
    if (l.channel === 'owner') {
      const agreed = await this.db.selectFrom('listing.listing_agreements').select('id').where('listing_id', '=', id).executeTakeFirst();
      if (!agreed) throw new AppError('LISTING_NOT_ELIGIBLE', 409, 'The seller has not accepted the listing agreement yet');
    }
    if (new Set(input.photo_media_ids).size !== input.photo_media_ids.length) throw Errors.validation('Each photo can be chosen once');
    const candidates = await this.candidatePhotos(this.db, l.inspection_id);
    const chosen = input.photo_media_ids.map((mid) => candidates.find((c) => c.media_id === mid));
    if (chosen.some((c) => !c)) throw Errors.validation('Choose photos from this car’s inspection (documents, plates and keys are never published; front, rear and corner views only once their masked copy is approved)');

    const rtoBlock = await this.rto.listingBlocker(this.db, l.vehicle_id);
    if (rtoBlock) throw new AppError('LISTING_BLOCKED_RTO', 409, rtoBlock);
    const regBlock = await this.registration.saleBlocker(this.db, l.vehicle_id);
    if (regBlock) throw new AppError('REGISTRATION_BLOCKED', 409, regBlock);

    // Copy to the public bucket first (idempotent). If the transaction below fails, the copies are unreferenced.
    // Plate-showing views publish their approved masked copy (file_id), never the original.
    const published: { listing_id: string; source_media_id: string; public_key: string; label: string; position: number; mask_id: string | null }[] = [];
    for (const [i, c] of chosen.entries()) {
      const ext = c!.mime === 'image/png' ? 'png' : c!.mime === 'image/webp' ? 'webp' : 'jpg';
      const key = `l/${id}/${c!.file_id}.${ext}`;
      await this.storage.copy({ bucket: 'private', key: c!.object_key }, { bucket: 'public', key });
      published.push({ listing_id: id, source_media_id: c!.media_id, public_key: key, label: c!.label, position: i, mask_id: c!.mask_id });
    }

    await this.db.transaction().execute(async (trx) => {
      const now = new Date();
      await this.transitions.apply(trx, {
        machine: listingMachine,
        table: ['listing', 'listings'],
        id,
        event: 'publish',
        actorUserId: actor.userId,
        expectedVersion: input.version,
        set: { published_at: now, plates_checked_by: actor.userId, expires_at: this.expiryFor(l.channel, now) },
      });
      try {
        await trx.insertInto('vehicle.vehicle_channel_locks').values({ vehicle_id: l.vehicle_id, holder_type: 'listing', holder_id: id }).execute();
      } catch (err) {
        if (isUniqueViolation(err, 'vehicle_channel_locks_active_uq')) throw new AppError('VEHICLE_CHANNEL_LOCKED', 409, 'This car is already live on another sales channel');
        throw err;
      }
      if (l.inventory_unit_id) {
        await this.transitions.apply(trx, { machine: inventoryUnitMachine, table: ['inventory', 'inventory_units'], id: l.inventory_unit_id, event: 'list', actorUserId: actor.userId });
      }
      await trx.deleteFrom('listing.listing_media').where('listing_id', '=', id).execute();
      await trx.insertInto('listing.listing_media').values(published).execute();
      await this.outbox.add(trx, { aggregateType: 'listing', aggregateId: id, eventType: 'listing.published', payload: { listing_id: id, vehicle_id: l.vehicle_id } });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'listing.published', entityType: 'listing', entityId: id, after: { photos: input.photo_media_ids.length, plates_checked: true }, meta });
    });
    return this.adminView(id);
  }

  async changePrice(actor: Actor, id: string, input: { version: number; price_paise: number; reason: string }, meta: RequestMeta) {
    this.authz.require(actor, 'listing.price.manage');
    await this.db.transaction().execute(async (trx) => {
      const l = await trx.selectFrom('listing.listings as l').select(['l.status', 'l.channel', 'l.version', currentPriceSql.as('price')]).where('l.id', '=', id).forUpdate().executeTakeFirst();
      if (!l) throw Errors.notFound('Listing');
      if (l.channel === 'verified') throw new AppError('INVALID_TRANSITION', 409, VERIFIED_ELSEWHERE);
      if (l.version !== input.version) throw Errors.versionConflict(l.version);
      if (!['draft', 'published'].includes(l.status)) throw new AppError('INVALID_TRANSITION', 409, `The price cannot change while the listing is ${l.status}`);
      if (Number(l.price) === input.price_paise) throw Errors.validation('That is already the price');
      await trx.insertInto('listing.listing_prices').values({ listing_id: id, price_paise: input.price_paise, set_by: actor.userId, reason: input.reason }).execute();
      await trx.updateTable('listing.listings').set({ version: sql`version + 1` }).where('id', '=', id).execute();
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'listing.price_changed', entityType: 'listing', entityId: id, before: { price_paise: Number(l.price) }, after: { price_paise: input.price_paise, reason: input.reason }, meta });
      await this.outbox.add(trx, { aggregateType: 'listing', aggregateId: id, eventType: 'listing.price_changed', payload: { listing_id: id, old_price_paise: Number(l.price), new_price_paise: input.price_paise } });
    });
    return this.adminView(id);
  }

  async withdraw(actor: Actor, id: string, input: { version: number; reason: string }, meta: RequestMeta) {
    this.authz.require(actor, 'listing.manage');
    await this.db.transaction().execute(async (trx) => {
      const before = await trx.selectFrom('listing.listings').select(['status', 'channel', 'inventory_unit_id']).where('id', '=', id).executeTakeFirst();
      if (!before) throw Errors.notFound('Listing');
      if (before.channel === 'verified') throw new AppError('INVALID_TRANSITION', 409, VERIFIED_ELSEWHERE);
      await this.transitions.apply(trx, {
        machine: listingMachine,
        table: ['listing', 'listings'],
        id,
        event: 'withdraw',
        actorUserId: actor.userId,
        expectedVersion: input.version,
        reason: input.reason,
        set: { ended_at: new Date(), end_reason: input.reason },
      });
      if (before.status === 'published') {
        await this.releaseChannelLock(trx, id);
        if (before.inventory_unit_id) {
          await this.transitions.apply(trx, { machine: inventoryUnitMachine, table: ['inventory', 'inventory_units'], id: before.inventory_unit_id, event: 'unlist', actorUserId: actor.userId });
        }
      }
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'listing.withdrawn', entityType: 'listing', entityId: id, after: { reason: input.reason }, meta });
    });
    return this.adminView(id);
  }

  /** Owner and trade listings run for a fixed period; retail stock listings stay up until sold or withdrawn. */
  expiryFor(channel: string, from: Date): Date | null {
    const days = channel === 'owner' ? MARKETPLACE_POLICY.listingDays : channel === 'trade' ? MARKETPLACE_POLICY.tradeListingDays : null;
    return days === null ? null : new Date(from.getTime() + days * 86_400_000);
  }

  /** Job: published owner/trade listings past their end date expire and free the car's sales channel. */
  async expireDue(): Promise<number> {
    const due = await this.db.selectFrom('listing.listings').select('id').where('status', '=', 'published').where('expires_at', '<=', sql<Date>`now()`).limit(200).execute();
    let n = 0;
    for (const d of due) {
      await this.db.transaction().execute(async (trx) => {
        const l = await trx.selectFrom('listing.listings').select(['status', 'inventory_unit_id']).where('id', '=', d.id).forUpdate().executeTakeFirstOrThrow();
        if (l.status !== 'published') return;
        await this.transitions.apply(trx, { machine: listingMachine, table: ['listing', 'listings'], id: d.id, event: 'expire', actorUserId: null, reason: 'Listing period ended' });
        await this.releaseChannelLock(trx, d.id);
        if (l.inventory_unit_id) await this.transitions.apply(trx, { machine: inventoryUnitMachine, table: ['inventory', 'inventory_units'], id: l.inventory_unit_id, event: 'unlist', actorUserId: null });
        await this.outbox.add(trx, { aggregateType: 'listing', aggregateId: d.id, eventType: 'listing.expired', payload: { listing_id: d.id } });
        n++;
      });
    }
    return n;
  }

  /** Puts an expired listing back up for another period, if its inspection report is still recent. */
  async renew(actor: Actor, id: string, version: number, meta: RequestMeta) {
    this.authz.require(actor, 'listing.manage');
    await this.db.transaction().execute(async (trx) => {
      const l = await trx
        .selectFrom('listing.listings as l')
        .innerJoin('inspection.inspection_reports as r', 'r.id', 'l.inspection_report_id')
        .select(['l.channel', 'l.vehicle_id', 'l.inventory_unit_id', 'r.generated_at', 'r.superseded_by'])
        .where('l.id', '=', id)
        .executeTakeFirst();
      if (!l) throw Errors.notFound('Listing');
      const ageDays = (Date.now() - l.generated_at.getTime()) / 86_400_000;
      if (l.superseded_by || ageDays > MARKETPLACE_POLICY.reportMaxAgeDays) {
        throw new AppError('LISTING_NOT_ELIGIBLE', 409, `The inspection report is older than ${MARKETPLACE_POLICY.reportMaxAgeDays} days; book a re-inspection first`);
      }
      const now = new Date();
      await this.transitions.apply(trx, { machine: listingMachine, table: ['listing', 'listings'], id, event: 'renew', actorUserId: actor.userId, expectedVersion: version, set: { expires_at: this.expiryFor(l.channel, now) } });
      try {
        await trx.insertInto('vehicle.vehicle_channel_locks').values({ vehicle_id: l.vehicle_id, holder_type: 'listing', holder_id: id }).execute();
      } catch (err) {
        if (isUniqueViolation(err, 'vehicle_channel_locks_active_uq')) throw new AppError('VEHICLE_CHANNEL_LOCKED', 409, 'This car is already live on another sales channel');
        throw err;
      }
      if (l.inventory_unit_id) await this.transitions.apply(trx, { machine: inventoryUnitMachine, table: ['inventory', 'inventory_units'], id: l.inventory_unit_id, event: 'list', actorUserId: actor.userId });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'listing.renewed', entityType: 'listing', entityId: id, meta });
    });
    return this.adminView(id);
  }

  async releaseChannelLock(trx: Trx, listingId: string) {
    await trx.updateTable('vehicle.vehicle_channel_locks').set({ released_at: new Date() }).where('holder_type', '=', 'listing').where('holder_id', '=', listingId).where('released_at', 'is', null).execute();
  }

  // ---------------------------------------------------------------- public catalogue
  private publicBase(db: DbOrTrx) {
    return db
      .selectFrom('listing.listings as l')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'l.vehicle_id')
      .innerJoin('vehicle.cities as c', 'c.id', 'l.city_id')
      .innerJoin('inspection.inspection_reports as r', 'r.id', 'l.inspection_report_id')
      .leftJoin('vehicle.hubs as h', 'h.id', 'l.hub_id')
      .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
      .select([
        'l.id',
        'l.slug',
        'l.title',
        'l.status',
        'l.channel',
        'l.highlights',
        'l.hub_id',
        'l.published_at',
        'l.inspection_report_id',
        'l.vehicle_id',
        'l.city_id',
        'mk.name as make',
        'v.mfg_year',
        'v.fuel',
        'v.transmission',
        'c.name as city',
        'h.name as hub',
        'r.overall_score',
        'r.public_payload',
        'r.version as report_version',
        'r.generated_at',
        currentPriceSql.as('price'),
        sql<number | null>`(select o.km from vehicle.vehicle_odometer_readings o where o.vehicle_id = l.vehicle_id order by o.recorded_at desc limit 1)`.as('km'),
        sql<string | null>`(select lm.public_key from listing.listing_media lm where lm.listing_id = l.id and ${outsiderVisibleListingMedia('lm')} order by lm.position limit 1)`.as('cover_key'),
      ])
      .where('l.status', 'in', ['published', 'reserved'])
      .where('l.audience', '=', 'public');
  }

  /** Public card: built from PUBLIC_CARD_KEYS only, whatever the query selected. */
  private toCard(r: Awaited<ReturnType<ReturnType<ListingsService['publicBase']>['executeTakeFirstOrThrow']>>): ListingCard {
    return pickKeys(this.cardFields(r), PUBLIC_CARD_KEYS) as ListingCard;
  }

  private cardFields(r: Awaited<ReturnType<ReturnType<ListingsService['publicBase']>['executeTakeFirstOrThrow']>>): ListingCard {
    return {
      id: r.id,
      slug: r.slug,
      title: r.title,
      price_paise: Number(r.price),
      year: r.mfg_year,
      km: r.km === null ? null : Number(r.km),
      fuel: r.fuel,
      transmission: r.transmission,
      city: r.city,
      hub: r.hub,
      score: Number(r.overall_score),
      status: r.status as 'published' | 'reserved',
      cover_url: r.cover_key ? this.storage.publicUrl(r.cover_key) : null,
      highlights: r.highlights,
      channel: r.channel === 'owner' ? 'owner' : r.channel === 'verified' ? 'verified' : 'retail',
    };
  }

  async search(q: z.infer<typeof listingSearchQuery>): Promise<{ data: ListingCard[]; total: number }> {
    let base = this.publicBase(this.db);
    if (q.city) base = base.where((eb) => eb.or([eb('c.slug', '=', q.city!.toLowerCase()), eb(sql`lower(c.name)`, '=', q.city!.toLowerCase())]));
    if (q.make) base = base.where(sql`lower(mk.name)`, '=', q.make.toLowerCase());
    if (q.fuel) base = base.where('v.fuel', '=', q.fuel);
    if (q.listed_by === 'trustdrive') base = base.where('l.channel', '=', 'verified');
    if (q.transmission) base = base.where('v.transmission', '=', q.transmission);
    if (q.price_min !== undefined) base = base.where(currentPriceSql, '>=', q.price_min);
    if (q.price_max !== undefined) base = base.where(currentPriceSql, '<=', q.price_max);
    if (q.year_min !== undefined) base = base.where('v.mfg_year', '>=', q.year_min);
    if (q.km_max !== undefined) base = base.where(sql`(select o.km from vehicle.vehicle_odometer_readings o where o.vehicle_id = l.vehicle_id order by o.recorded_at desc limit 1)`, '<=', q.km_max);
    const order = {
      newest: sql`l.published_at desc nulls last`,
      price_asc: sql`price asc`,
      price_desc: sql`price desc`,
      km_asc: sql`km asc nulls last`,
      year_desc: sql`v.mfg_year desc nulls last`,
    }[q.sort];
    const rows = await base.orderBy(order).orderBy('l.id').limit(q.limit).offset(q.offset).execute();
    const total = await this.db
      .selectFrom(base.as('s'))
      .select(sql<number>`count(*)::int`.as('n'))
      .executeTakeFirstOrThrow();
    const data = await this.guardCards(rows.map((r) => this.toCard(r)), 'search');
    return { data, total: Number(total.n) };
  }

  async detail(slug: string, actor: Actor | undefined): Promise<ListingDetail> {
    const r = await this.publicBase(this.db).where('l.slug', '=', slug).executeTakeFirst();
    if (!r) throw Errors.notFound('Car');
    const [photos, wish, extra] = await Promise.all([
      this.db.selectFrom('listing.listing_media as lm').select(['lm.public_key', 'lm.label']).where('lm.listing_id', '=', r.id).where(outsiderVisibleListingMedia('lm')).orderBy('lm.position').execute(),
      actor ? this.db.selectFrom('listing.wishlists').select('listing_id').where('user_id', '=', actor.userId).where('listing_id', '=', r.id).executeTakeFirst() : undefined,
      this.carExtras(r),
    ]);
    const p = r.public_payload as {
      sections: { code: string; label: string; score: number }[];
      red_flags: string[];
      registration_masked: string | null;
      damages: { panel: string; type: string; severity: number }[];
      tyres: { position: string; tread_mm: number }[];
    };
    const verified = r.channel === 'verified';
    const body = {
      ...this.cardFields(r),
      // Verified listings never reveal the registration, not even masked (ADR 0016).
      make: r.make,
      rto_code: verified ? null : (/^[A-Z]{2}\d{1,2}/.exec(p.registration_masked ?? '')?.[0] ?? null),
      ...extra,
      registration_masked: verified ? null : (p.registration_masked ?? null),
      photos: photos.map((ph) => ({ url: this.storage.publicUrl(ph.public_key), label: ph.label })),
      report: {
        version: r.report_version,
        overall_score: Number(r.overall_score),
        sections: p.sections ?? [],
        red_flags: p.red_flags ?? [],
        // The verified checklist rates tyres and body as items (see `verified`), so these stay empty for it.
        tyres: verified ? [] : (p.tyres ?? []),
        damages: verified ? [] : (p.damages ?? []),
        inspected_at: r.generated_at.toISOString(),
      },
      hub_id: r.hub_id,
      in_wishlist: !!wish,
      verified: verified ? await verifiedPublicReport(this.db, r.id, r.inspection_report_id) : null,
      report_pdf_url:
        verified && (await this.db.selectFrom('listing.listing_report_pdfs').select('id').where('listing_id', '=', r.id).limit(1).executeTakeFirst())
          ? `/v1/cars/${r.slug}/report.pdf`
          : null,
    };
    const out = pickKeys(body, PUBLIC_DETAIL_KEYS) as ListingDetail;
    if (verified) {
      const ids = await this.db.selectFrom('vehicle.vehicles as v').innerJoin('listing.listings as l', 'l.vehicle_id', 'v.id').select(['v.registration_normalized', 'v.td_number']).where('l.id', '=', r.id).executeTakeFirstOrThrow();
      assertNoIdentifiers(out, { registration: ids.registration_normalized, tdNumber: ids.td_number }, `car ${r.id}`);
    }
    return out;
  }

  /** Car page only: details, features, how many people saved it, and whether it has the lowest km of its kind in the city. */
  private async carExtras(r: { id: string; vehicle_id: string; city_id: string; fuel: string | null; km: number | null }): Promise<Pick<ListingDetail, 'details' | 'features' | 'wishlist_count' | 'lowest_km_among'>> {
    const [d, features, saved, peers] = await Promise.all([
      this.db
        .selectFrom('vehicle.vehicle_details')
        .selectAll()
        .select([sql<string | null>`to_char(registered_on, 'YYYY-MM')`.as('registered_month'), sql<string | null>`to_char(insurance_valid_to, 'YYYY-MM')`.as('insurance_valid_month')])
        .where('vehicle_id', '=', r.vehicle_id)
        .executeTakeFirst(),
      this.db.selectFrom('vehicle.vehicle_features').select(['category', 'name', 'is_top']).where('vehicle_id', '=', r.vehicle_id).orderBy('category').orderBy('position').orderBy('name').execute(),
      this.db.selectFrom('listing.wishlists').select(sql<number>`count(*)::int`.as('n')).where('listing_id', '=', r.id).executeTakeFirstOrThrow(),
      r.fuel && r.km !== null
        ? this.db
            .selectFrom(this.publicBase(this.db).where('l.city_id', '=', r.city_id).where('v.fuel', '=', r.fuel).as('s'))
            .select([sql<number>`count(*)::int`.as('n'), sql<number | null>`min(s.km)`.as('min_km')])
            .executeTakeFirstOrThrow()
        : undefined,
    ]);
    const num = (v: string | null) => (v === null ? null : Number(v));
    return {
      details: d
        ? {
            variant_name: d.variant_name,
            mfg_month: d.mfg_month,
            registered_month: d.registered_month,
            owner_number: d.owner_number,
            emission_norm: d.emission_norm,
            gearbox_type: d.gearbox_type,
            insurance_type: d.insurance_type,
            insurance_valid_month: d.insurance_valid_month,
            mileage_kmpl: num(d.mileage_kmpl),
            engine_cc: d.engine_cc,
            power_bhp: num(d.power_bhp),
            torque_nm: num(d.torque_nm),
            seats: d.seats,
            boot_litres: d.boot_litres,
            fuel_tank_litres: d.fuel_tank_litres,
          }
        : null,
      features,
      wishlist_count: Number(saved.n),
      lowest_km_among: peers && Number(peers.n) >= 2 && Number(peers.min_km) === Number(r.km) ? Number(peers.n) : null,
    };
  }

  /** Listing row for the commerce module (test drives, reservations). Locks it when given a transaction. */
  async lockForCommerce(trx: Trx, id: string) {
    const l = await trx
      .selectFrom('listing.listings as l')
      .select(['l.id', 'l.status', 'l.channel', 'l.audience', 'l.vehicle_id', 'l.inventory_unit_id', 'l.hub_id', 'l.title', 'l.slug', 'l.version'])
      .where('l.id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!l) throw Errors.notFound('Car');
    const price = await trx.selectFrom('listing.listing_prices').select(['id', 'price_paise']).where('listing_id', '=', id).orderBy('effective_from', 'desc').orderBy('id', 'desc').limit(1).executeTakeFirstOrThrow();
    return { ...l, price_id: price.id, price_paise: Number(price.price_paise) };
  }

  // ---------------------------------------------------------------- wishlist & enquiries
  /** Filters for the Buy page: the category's settings, and the makes that exist in the catalogue. */
  async searchConfig(category = 'passenger'): Promise<SearchConfigView> {
    const cfg = searchFilterConfig(category);
    const makes = await this.db.selectFrom('vehicle.makes').select('name').orderBy('name').execute();
    return { category: cfg.category, makes: makes.map((m) => m.name), fuels: cfg.fuels, transmissions: cfg.transmissions, budgets: cfg.budgets, sorts: cfg.sorts };
  }

  async wishlist(actor: Actor): Promise<ListingCard[]> {
    const rows = await this.publicBase(this.db)
      .innerJoin('listing.wishlists as w', 'w.listing_id', 'l.id')
      .where('w.user_id', '=', actor.userId)
      .orderBy('w.created_at', 'desc')
      .limit(100)
      .execute();
    return this.guardCards(rows.map((r) => this.toCard(r)), 'wishlist');
  }

  /** The identifier check for verified cards, in one query per page; a card that fails is left out (and logged). */
  private async guardCards(cards: ListingCard[], where: string): Promise<ListingCard[]> {
    const ids = cards.filter((c) => c.channel === 'verified').map((c) => c.id);
    if (!ids.length) return cards;
    const rows = await this.db
      .selectFrom('listing.listings as l')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'l.vehicle_id')
      .select(['l.id', 'v.registration_normalized', 'v.td_number'])
      .where('l.id', 'in', ids)
      .execute();
    const blocked = new Set<string>();
    for (const r of rows) {
      try {
        assertNoIdentifiers(cards.find((c) => c.id === r.id), { registration: r.registration_normalized, tdNumber: r.td_number }, `${where} ${r.id}`);
      } catch {
        blocked.add(r.id);
      }
    }
    return blocked.size ? cards.filter((c) => !blocked.has(c.id)) : cards;
  }

  async setWishlist(actor: Actor, listingId: string, on: boolean) {
    if (on) {
      const l = await this.db.selectFrom('listing.listings').select('id').where('id', '=', listingId).where('status', 'in', ['published', 'reserved']).where('audience', '=', 'public').executeTakeFirst();
      if (!l) throw Errors.notFound('Car');
      await this.db.insertInto('listing.wishlists').values({ user_id: actor.userId, listing_id: listingId }).onConflict((oc) => oc.doNothing()).execute();
    } else {
      await this.db.deleteFrom('listing.wishlists').where('user_id', '=', actor.userId).where('listing_id', '=', listingId).execute();
    }
    return { listing_id: listingId, in_wishlist: on };
  }

  async enquire(actor: Actor, listingId: string, message: string, meta: RequestMeta) {
    return this.db.transaction().execute(async (trx) => {
      const l = await trx.selectFrom('listing.listings').select(['id', 'title', 'listing_number']).where('id', '=', listingId).where('status', 'in', ['published', 'reserved']).where('audience', '=', 'public').executeTakeFirst();
      if (!l) throw Errors.notFound('Car');
      const recent = await trx
        .selectFrom('listing.enquiries')
        .select(sql<number>`count(*)::int`.as('n'))
        .where('user_id', '=', actor.userId)
        .where('created_at', '>', sql<Date>`now() - interval '1 hour'`)
        .executeTakeFirstOrThrow();
      if (Number(recent.n) >= 5) throw Errors.rateLimited(3600);
      const e = await trx.insertInto('listing.enquiries').values({ listing_id: listingId, user_id: actor.userId, message }).returning('id').executeTakeFirstOrThrow();
      await this.tasks.create(trx, { type: 'listing_enquiry', entityType: 'listing', entityId: listingId, title: `${l.listing_number}: customer question about ${l.title}`, dueInMinutes: 4 * 60, priority: 2 });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'listing.enquiry', entityType: 'listing', entityId: listingId, meta });
      return { id: e.id };
    });
  }
}
