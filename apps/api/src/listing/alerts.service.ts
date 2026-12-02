import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import type { SavedSearchView } from '@trust-drive/contracts';
import { ALERT_POLICY, describeSearch, formatINR, matchesSearch, priceDrop, type CarFacts, type SearchFilters } from '@trust-drive/domain';
import { sql } from 'kysely';
import { AppError, Errors } from '../common/errors';
import { DB, type Db } from '../db/database';
import type { Actor } from '../identity/actor';
import { NotificationCenter } from '../notify/center.module';
import { OutboxService } from '../platform/outbox.service';
import { ListingsService } from './listings.service';

interface PublicCar extends CarFacts {
  id: string;
  slug: string;
  title: string;
  sellerUserId: string | null;
}

/**
 * Saved searches and price alerts (ADR 0015). A newly published public car is matched against everyone's
 * saved searches; a price drop tells the people who wishlisted the car and the searches it now fits. All
 * alerts go through the notification centre (in-app, WhatsApp/SMS by preference), at most a few a day each.
 */
@Injectable()
export class AlertsService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly outbox: OutboxService,
    private readonly center: NotificationCenter,
    private readonly listings: ListingsService,
  ) {}

  onModuleInit(): void {
    this.outbox.on('listing.published', async (e) => {
      const p = e.payload as { listing_id: string };
      await this.onPublished(p.listing_id);
    });
    this.outbox.on('listing.price_changed', async (e) => {
      const p = e.payload as { listing_id: string; old_price_paise: number; new_price_paise: number };
      await this.onPriceChanged(p.listing_id, Number(p.old_price_paise), Number(p.new_price_paise), e.id);
    });
  }

  // ---------------------------------------------------------------- matching
  private async car(listingId: string): Promise<PublicCar | null> {
    const r = await this.db
      .selectFrom('listing.listings as l')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'l.vehicle_id')
      .innerJoin('vehicle.cities as c', 'c.id', 'l.city_id')
      .leftJoin('vehicle.makes as mk', 'mk.id', 'v.make_id')
      .leftJoin('identity.parties as sp', 'sp.id', 'l.seller_party_id')
      .select([
        'l.id',
        'l.slug',
        'l.title',
        'l.status',
        'l.audience',
        'c.slug as city_slug',
        'c.name as city_name',
        'mk.name as make',
        'v.fuel',
        'v.transmission',
        'v.mfg_year',
        'sp.user_id as seller_user_id',
        sql<number>`(select p.price_paise from listing.listing_prices p where p.listing_id = l.id order by p.effective_from desc, p.id desc limit 1)`.as('price'),
        sql<number | null>`(select o.km from vehicle.vehicle_odometer_readings o where o.vehicle_id = l.vehicle_id order by o.recorded_at desc limit 1)`.as('km'),
      ])
      .where('l.id', '=', listingId)
      .executeTakeFirst();
    if (!r || r.status !== 'published' || r.audience !== 'public') return null;
    return {
      id: r.id,
      slug: r.slug,
      title: r.title,
      sellerUserId: r.seller_user_id,
      citySlug: r.city_slug,
      cityName: r.city_name,
      make: r.make,
      fuel: r.fuel,
      transmission: r.transmission,
      pricePaise: Number(r.price),
      year: r.mfg_year,
      km: r.km === null ? null : Number(r.km),
    };
  }

  private async activeSearches() {
    return this.db.selectFrom('listing.saved_searches').select(['id', 'user_id', 'name', 'filters']).where('deleted_at', 'is', null).where('alert', '=', true).execute();
  }

  /** How many alerts this person already had today (India day). */
  private async sentToday(userId: string): Promise<number> {
    const r = await this.db
      .selectFrom('notify.notifications')
      .select(sql<number>`count(*)::int`.as('n'))
      .where('recipient_user_id', '=', userId)
      .where('channel', '=', 'in_app')
      .where('template_code', 'in', ['saved_search.match', 'price_drop'])
      .where('created_at', '>=', sql<Date>`date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata'`)
      .executeTakeFirstOrThrow();
    return Number(r.n);
  }

  async onPublished(listingId: string): Promise<number> {
    const car = await this.car(listingId);
    if (!car) return 0;
    let sent = 0;
    const told = new Set<string>();
    for (const s of await this.activeSearches()) {
      if (s.user_id === car.sellerUserId || told.has(s.user_id)) continue;
      if (!matchesSearch(s.filters as SearchFilters, car)) continue;
      if ((await this.sentToday(s.user_id)) >= ALERT_POLICY.maxAlertsPerDay) continue;
      told.add(s.user_id);
      await this.center.send(this.db, `saved_search.match:${s.id}:${car.id}`, [
        { userId: s.user_id, category: 'buying', title: `New: ${car.title}, ${formatINR(car.pricePaise)}`, body: `Matches your saved search “${s.name}”.`, link: `/cars/${car.slug}` },
      ]);
      sent++;
    }
    return sent;
  }

  async onPriceChanged(listingId: string, oldPaise: number, newPaise: number, eventId: string): Promise<number> {
    const drop = priceDrop(oldPaise, newPaise);
    if (!drop) return 0;
    const car = await this.car(listingId);
    if (!car) return 0;
    let sent = 0;
    const told = new Set<string>();
    const watchers = await this.db.selectFrom('listing.wishlists').select('user_id').where('listing_id', '=', listingId).where('price_alert', '=', true).execute();
    for (const w of watchers) {
      if (w.user_id === car.sellerUserId || (await this.sentToday(w.user_id)) >= ALERT_POLICY.maxAlertsPerDay) continue;
      told.add(w.user_id);
      await this.center.send(this.db, `price_drop:${eventId}`, [
        { userId: w.user_id, category: 'buying', title: `Price drop: ${car.title}`, body: `Now ${formatINR(newPaise)}, was ${formatINR(oldPaise)} (${drop.share}% less).`, link: `/cars/${car.slug}` },
      ]);
      sent++;
    }
    // Searches the car did not fit before but fits now (it came into their budget).
    for (const s of await this.activeSearches()) {
      if (s.user_id === car.sellerUserId || told.has(s.user_id)) continue;
      const f = s.filters as SearchFilters;
      if (!matchesSearch(f, car) || matchesSearch(f, { ...car, pricePaise: oldPaise })) continue;
      if ((await this.sentToday(s.user_id)) >= ALERT_POLICY.maxAlertsPerDay) continue;
      told.add(s.user_id);
      await this.center.send(this.db, `saved_search.match:${s.id}:${car.id}`, [
        { userId: s.user_id, category: 'buying', title: `Now in your budget: ${car.title}`, body: `${formatINR(newPaise)} (was ${formatINR(oldPaise)}). Matches “${s.name}”.`, link: `/cars/${car.slug}` },
      ]);
      sent++;
    }
    return sent;
  }

  // ---------------------------------------------------------------- the buyer's saved searches
  private async view(r: { id: string; name: string; filters: unknown; alert: boolean; created_at: Date }): Promise<SavedSearchView> {
    const f = r.filters as SearchFilters;
    const { total } = await this.listings.search({ ...f, sort: 'newest', limit: 1, offset: 0 } as never);
    return { id: r.id, name: r.name, filters: f, alert: r.alert, matching_now: total, created_at: r.created_at.toISOString() };
  }

  async mine(actor: Actor): Promise<SavedSearchView[]> {
    const rows = await this.db.selectFrom('listing.saved_searches').select(['id', 'name', 'filters', 'alert', 'created_at']).where('user_id', '=', actor.userId).where('deleted_at', 'is', null).orderBy('created_at', 'desc').execute();
    return Promise.all(rows.map((r) => this.view(r)));
  }

  async save(actor: Actor, input: { name?: string; filters: SearchFilters }): Promise<SavedSearchView> {
    const f = Object.fromEntries(Object.entries(input.filters).filter(([, v]) => v !== undefined && v !== '')) as SearchFilters;
    if (f.price_min !== undefined && f.price_max !== undefined && f.price_min > f.price_max) throw Errors.validation('The minimum price is above the maximum');
    const [count] = await Promise.all([
      this.db.selectFrom('listing.saved_searches').select(sql<number>`count(*)::int`.as('n')).where('user_id', '=', actor.userId).where('deleted_at', 'is', null).executeTakeFirstOrThrow(),
    ]);
    if (Number(count.n) >= ALERT_POLICY.maxSavedSearches) throw new AppError('INVALID_TRANSITION', 409, `You can keep ${ALERT_POLICY.maxSavedSearches} saved searches; delete one first`);
    const same = await this.db
      .selectFrom('listing.saved_searches')
      .select('id')
      .where('user_id', '=', actor.userId)
      .where('deleted_at', 'is', null)
      .where(sql<boolean>`filters = ${JSON.stringify(f)}::jsonb`)
      .executeTakeFirst();
    if (same) throw Errors.validation('You already saved this search');
    const row = await this.db
      .insertInto('listing.saved_searches')
      .values({ user_id: actor.userId, name: input.name?.trim() || describeSearch(f), filters: JSON.stringify(f) })
      .returning(['id', 'name', 'filters', 'alert', 'created_at'])
      .executeTakeFirstOrThrow();
    return this.view(row);
  }

  async update(actor: Actor, id: string, input: { alert?: boolean; name?: string }): Promise<SavedSearchView> {
    const row = await this.db
      .updateTable('listing.saved_searches')
      .set({ ...(input.alert !== undefined ? { alert: input.alert } : {}), ...(input.name ? { name: input.name.trim() } : {}) })
      .where('id', '=', id)
      .where('user_id', '=', actor.userId)
      .where('deleted_at', 'is', null)
      .returning(['id', 'name', 'filters', 'alert', 'created_at'])
      .executeTakeFirst();
    if (!row) throw Errors.notFound('Saved search');
    return this.view(row);
  }

  async remove(actor: Actor, id: string): Promise<void> {
    const r = await this.db.updateTable('listing.saved_searches').set({ deleted_at: sql`now()` }).where('id', '=', id).where('user_id', '=', actor.userId).where('deleted_at', 'is', null).executeTakeFirst();
    if (!Number(r.numUpdatedRows)) throw Errors.notFound('Saved search');
  }

  async setWishlistAlert(actor: Actor, listingId: string, on: boolean): Promise<void> {
    const r = await this.db.updateTable('listing.wishlists').set({ price_alert: on }).where('user_id', '=', actor.userId).where('listing_id', '=', listingId).executeTakeFirst();
    if (!Number(r.numUpdatedRows)) throw Errors.notFound('Wishlisted car');
  }
}
