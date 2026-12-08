import { Inject, Injectable } from '@nestjs/common';
import type {
  ListingResubmissionBody,
  ListingSubmissionBody,
  ListingSubmissionResult,
  SellerSubmissionSummary,
  SellerSubmissionView,
  SubmissionStatusEntry,
} from '@trust-drive/contracts';
import {
  LISTING_SUBMISSION_LABEL,
  listingSubmissionMachine,
  normalizeIndianMobile,
  photoSetProblems,
  SELLER_PHOTO_SLOT_CODES,
  sellerPhotoLabel,
  type ListingSubmissionStatus,
} from '@trust-drive/domain';
import { sql } from 'kysely';
import { CasesService } from '../acquisition/cases.service';
import { CatalogService } from '../catalog/catalog.module';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import { DB, isUniqueViolation, type Db, type DbOrTrx, type Trx } from '../db/database';
import type { Actor } from '../identity/actor';
import { MediaService } from '../media/media.service';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';
import { TransitionService } from '../platform/transition.service';

const ACTIVE_SUBMISSION_INDEX = 'listing_submissions_active_vehicle_uq';
const OPEN_CASE_INDEX = 'acquisition_cases_open_vehicle_uq';
/** Status-history events whose reason is written for the seller to read. */
const SELLER_NOTE_EVENTS = new Set(['request_correction', 'reject']);

type Photo = { slot: string; media_id: string };

/**
 * Seller side of TrustDrive verified listings (ADR 0016): submit a car with its 20 original photos, follow it,
 * and fix what the admin asks for. Back-office review, pricing and approval live in their own services.
 */
@Injectable()
export class SubmissionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly cases: CasesService,
    private readonly catalog: CatalogService,
    private readonly media: MediaService,
    private readonly transitions: TransitionService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
  ) {}

  async submit(actor: Actor, body: ListingSubmissionBody, meta: RequestMeta): Promise<ListingSubmissionResult> {
    if (!actor.partyId) throw Errors.forbidden('Account setup incomplete');
    const phone = this.phone(body.contact_phone);
    await this.checkPhotos(this.db, actor, body.photos, null);

    // Two submissions for the same car can race to open its case; the loser retries and is then refused cleanly.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.db.transaction().execute(async (trx) => {
          await this.checkMakeModel(trx, body.make_id, body.model_id);
          const intake = await this.cases.intake(
            trx,
            actor,
            { registration: body.registration, km_driven: body.km_driven, city_slug: body.city_slug, expected_price_paise: body.expected_price_paise, media_ids: [] },
            meta,
          );
          const kase = await trx
            .selectFrom('acquisition.acquisition_cases as c')
            .innerJoin('vehicle.vehicles as v', 'v.id', 'c.vehicle_id')
            .select(['c.id', 'c.seller_party_id', 'c.city_id', 'v.id as vehicle_id', 'v.td_number'])
            .where('c.id', '=', intake.result.case_id)
            .executeTakeFirstOrThrow();
          if (kase.seller_party_id !== actor.partyId) {
            throw new AppError('SUBMISSION_EXISTS', 409, 'This car is already with TrustDrive for someone else. If it is yours, contact us.');
          }
          const existing = await trx
            .selectFrom('acquisition.listing_submissions')
            .select(['id', 'seller_user_id'])
            .where('vehicle_id', '=', kase.vehicle_id)
            .where('status', 'not in', ['rejected', 'sold'])
            .executeTakeFirst();
          if (existing) {
            throw new AppError(
              'SUBMISSION_EXISTS',
              409,
              existing.seller_user_id === actor.userId ? `You have already submitted this car (${kase.td_number}).` : 'This car is already being listed with TrustDrive.',
              existing.seller_user_id === actor.userId ? { submission_id: existing.id } : undefined,
            );
          }

          // The seller's details fill gaps in the vehicle record; they never overwrite the RTO record or earlier data.
          await trx
            .updateTable('vehicle.vehicles')
            .set({
              make_id: sql`coalesce(make_id, ${body.make_id}::uuid)`,
              model_id: sql`coalesce(model_id, ${body.model_id}::uuid)`,
              mfg_year: sql`coalesce(mfg_year, ${body.mfg_year}::int)`,
              fuel: sql`coalesce(fuel, ${body.fuel})`,
              updated_at: sql`now()`,
            })
            .where('id', '=', kase.vehicle_id)
            .execute();
          await trx.updateTable('identity.users').set({ name: body.seller_name }).where('id', '=', actor.userId).where('name', 'is', null).execute();

          const created = await trx
            .insertInto('acquisition.listing_submissions')
            .values({
              vehicle_id: kase.vehicle_id,
              case_id: kase.id,
              seller_user_id: actor.userId,
              seller_party_id: actor.partyId!,
              seller_name: body.seller_name,
              seller_phone_e164: phone,
              make_id: body.make_id,
              model_id: body.model_id,
              mfg_year: body.mfg_year,
              km_driven: body.km_driven,
              owner_number: body.owner_number,
              fuel: body.fuel,
              city_id: kase.city_id,
              expected_price_paise: body.expected_price_paise,
            })
            .returning(['id', 'status'])
            .executeTakeFirstOrThrow();
          await this.insertPhotos(trx, created.id, body.photos, actor.userId);
          await trx
            .insertInto('acquisition.submission_price_history')
            .values({ submission_id: created.id, field: 'expected', previous_paise: null, new_paise: body.expected_price_paise, changed_by: actor.userId, remark: 'Seller’s expected price' })
            .execute();
          await this.transitions.recordInitial(trx, listingSubmissionMachine.name, created.id, 'pending_admin_review', actor.userId);
          await this.outbox.add(trx, {
            aggregateType: 'listing_submission',
            aggregateId: created.id,
            eventType: 'listing_submission.submitted',
            payload: { submission_id: created.id, td_number: kase.td_number, case_id: kase.id },
          });
          await this.audit.record(trx, {
            actorUserId: actor.userId,
            action: 'listing_submission.submitted',
            entityType: 'listing_submission',
            entityId: created.id,
            after: { td_number: kase.td_number, case_id: kase.id, photos: body.photos.length },
            meta,
          });
          return { id: created.id, td_number: kase.td_number, status: created.status };
        });
      } catch (err) {
        if (isUniqueViolation(err, OPEN_CASE_INDEX) && attempt < 2) continue;
        if (isUniqueViolation(err, ACTIVE_SUBMISSION_INDEX)) throw new AppError('SUBMISSION_EXISTS', 409, 'This car is already being listed with TrustDrive.');
        throw err;
      }
    }
    throw new AppError('INTERNAL', 500, 'Could not record the submission, please retry');
  }

  /** The seller sends the submission back after the admin asked for corrections. */
  async resubmit(actor: Actor, id: string, body: ListingResubmissionBody, meta: RequestMeta): Promise<SellerSubmissionView> {
    const phone = this.phone(body.contact_phone);
    const own = await this.db.selectFrom('acquisition.listing_submissions').select(['id']).where('id', '=', id).where('seller_user_id', '=', actor.userId).executeTakeFirst();
    if (!own) throw Errors.notFound('Submission');
    await this.checkPhotos(this.db, actor, body.photos, id);

    await this.db.transaction().execute(async (trx) => {
      await this.checkMakeModel(trx, body.make_id, body.model_id);
      const city = await this.catalog.cityBySlug(trx, body.city_slug);
      // Locks the row, checks the version and that a correction was asked for, and records the status change.
      const before = await trx.selectFrom('acquisition.listing_submissions').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
      await this.transitions.apply(trx, {
        machine: listingSubmissionMachine,
        table: ['acquisition', 'listing_submissions'],
        id,
        event: 'resubmit',
        actorUserId: actor.userId,
        expectedVersion: body.version,
        set: { correction_note: null, updated_at: new Date() },
      });
      await trx
        .updateTable('acquisition.listing_submissions')
        .set({
          seller_name: body.seller_name,
          seller_phone_e164: phone,
          make_id: body.make_id,
          model_id: body.model_id,
          mfg_year: body.mfg_year,
          km_driven: body.km_driven,
          owner_number: body.owner_number,
          fuel: body.fuel,
          city_id: city.id,
          expected_price_paise: body.expected_price_paise,
        })
        .where('id', '=', id)
        .execute();
      if (before.expected_price_paise !== body.expected_price_paise) {
        await trx
          .insertInto('acquisition.submission_price_history')
          .values({ submission_id: id, field: 'expected', previous_paise: before.expected_price_paise, new_paise: body.expected_price_paise, changed_by: actor.userId, remark: 'Changed by the seller while correcting' })
          .execute();
      }
      // A photo that changed is replaced, never overwritten: the original stays on record.
      const current = await trx.selectFrom('acquisition.submission_photos').select(['id', 'slot', 'media_id']).where('submission_id', '=', id).where('replaced_at', 'is', null).execute();
      const bySlot = new Map(current.map((p) => [p.slot, p]));
      const changed = body.photos.filter((p) => bySlot.get(p.slot)?.media_id !== p.media_id);
      if (changed.length) {
        await trx
          .updateTable('acquisition.submission_photos')
          .set({ replaced_at: new Date() })
          .where('id', 'in', changed.map((p) => bySlot.get(p.slot)?.id).filter((x): x is string => !!x))
          .execute();
        await this.insertPhotos(trx, id, changed, actor.userId);
      }
      await this.outbox.add(trx, {
        aggregateType: 'listing_submission',
        aggregateId: id,
        eventType: 'listing_submission.resubmitted',
        payload: { submission_id: id, photos_replaced: changed.length },
      });
      await this.audit.record(trx, {
        actorUserId: actor.userId,
        action: 'listing_submission.resubmitted',
        entityType: 'listing_submission',
        entityId: id,
        after: { photos_replaced: changed.map((p) => p.slot), expected_price_paise: body.expected_price_paise },
        meta,
      });
    });
    return this.viewForSeller(actor, id);
  }

  async mine(actor: Actor): Promise<SellerSubmissionSummary[]> {
    const rows = await this.db
      .selectFrom('acquisition.listing_submissions as s')
      .innerJoin('vehicle.vehicles as v', 'v.id', 's.vehicle_id')
      .innerJoin('vehicle.makes as mk', 'mk.id', 's.make_id')
      .innerJoin('vehicle.models as md', 'md.id', 's.model_id')
      .select(['s.id', 'v.td_number', 'v.registration_normalized', 'mk.name as make', 'md.name as model', 's.mfg_year', 's.status', 's.expected_price_paise', 's.final_price_paise', 's.submitted_at'])
      .select((eb) =>
        eb
          .selectFrom('acquisition.submission_photos as p')
          .select('p.media_id')
          .whereRef('p.submission_id', '=', 's.id')
          .where('p.slot', '=', 'front')
          .where('p.replaced_at', 'is', null)
          .limit(1)
          .as('cover_media_id'),
      )
      .where('s.seller_user_id', '=', actor.userId)
      .orderBy('s.submitted_at', 'desc')
      .limit(50)
      .execute();
    return rows.map((r) => ({
      id: r.id,
      td_number: r.td_number,
      registration: r.registration_normalized ?? '',
      title: `${r.mfg_year} ${r.make} ${r.model}`,
      status: r.status,
      status_label: LISTING_SUBMISSION_LABEL[r.status as ListingSubmissionStatus],
      expected_price_paise: Number(r.expected_price_paise),
      final_price_paise: r.final_price_paise === null ? null : Number(r.final_price_paise),
      submitted_at: r.submitted_at.toISOString(),
      cover_media_id: r.cover_media_id ?? null,
    }));
  }

  async viewForSeller(actor: Actor, id: string): Promise<SellerSubmissionView> {
    const r = await this.db
      .selectFrom('acquisition.listing_submissions as s')
      .innerJoin('vehicle.vehicles as v', 'v.id', 's.vehicle_id')
      .innerJoin('vehicle.makes as mk', 'mk.id', 's.make_id')
      .innerJoin('vehicle.models as md', 'md.id', 's.model_id')
      .innerJoin('vehicle.cities as ct', 'ct.id', 's.city_id')
      .selectAll('s')
      .select(['v.td_number', 'v.registration_normalized', 'mk.name as make', 'md.name as model', 'ct.name as city', 'ct.slug as city_slug'])
      .where('s.id', '=', id)
      .where('s.seller_user_id', '=', actor.userId)
      .executeTakeFirst();
    if (!r) throw Errors.notFound('Submission');
    const [photos, history, listing] = await Promise.all([
      this.currentPhotos(this.db, id),
      this.history(id),
      r.status === 'published' && r.listing_id
        ? this.db
            .selectFrom('listing.listings as l')
            .select(['l.slug'])
            .select((eb) => eb.exists(eb.selectFrom('listing.listing_report_pdfs as p').select('p.id').whereRef('p.listing_id', '=', 'l.id')).as('has_pdf'))
            .where('l.id', '=', r.listing_id)
            .executeTakeFirst()
        : Promise.resolve(undefined),
    ]);
    return {
      live: listing ? { car_url: `/cars/${listing.slug}`, report_pdf_url: listing.has_pdf ? `/v1/cars/${listing.slug}/report.pdf` : null } : null,
      id: r.id,
      td_number: r.td_number,
      registration: r.registration_normalized ?? '',
      seller_name: r.seller_name,
      contact_phone: r.seller_phone_e164,
      make_id: r.make_id,
      make: r.make,
      model_id: r.model_id,
      model: r.model,
      mfg_year: r.mfg_year,
      km_driven: r.km_driven,
      owner_number: r.owner_number,
      fuel: r.fuel,
      city_slug: r.city_slug,
      city: r.city,
      expected_price_paise: Number(r.expected_price_paise),
      final_price_paise: r.final_price_paise === null ? null : Number(r.final_price_paise),
      status: r.status,
      status_label: LISTING_SUBMISSION_LABEL[r.status as ListingSubmissionStatus],
      correction_note: r.correction_note,
      rejection_reason: r.rejection_reason,
      can_edit: r.status === 'correction_required',
      photos,
      history,
      submitted_at: r.submitted_at.toISOString(),
      version: r.version,
    };
  }

  // ---------------------------------------------------------------- shared helpers (also used by the back office)
  async currentPhotos(db: DbOrTrx, submissionId: string) {
    const rows = await db
      .selectFrom('acquisition.submission_photos')
      .select(['slot', 'media_id', 'created_at'])
      .where('submission_id', '=', submissionId)
      .where('replaced_at', 'is', null)
      .execute();
    const order = new Map(SELLER_PHOTO_SLOT_CODES.map((c, i) => [c as string, i]));
    return rows
      .sort((a, b) => (order.get(a.slot) ?? 99) - (order.get(b.slot) ?? 99))
      .map((p) => ({ slot: p.slot, label: sellerPhotoLabel(p.slot), media_id: p.media_id, uploaded_at: p.created_at.toISOString() }));
  }

  /** Status history as the seller may read it: every change, with notes only where they are meant for the seller. */
  private async history(id: string): Promise<SubmissionStatusEntry[]> {
    const rows = await this.db
      .selectFrom('platform.status_transitions')
      .select(['from_status', 'to_status', 'event', 'reason', 'occurred_at'])
      .where('entity_type', '=', listingSubmissionMachine.name)
      .where('entity_id', '=', id)
      .orderBy('occurred_at')
      .execute();
    return rows.map((t) => ({
      from_status: t.from_status,
      to_status: t.to_status,
      to_label: LISTING_SUBMISSION_LABEL[t.to_status as ListingSubmissionStatus] ?? t.to_status,
      at: t.occurred_at.toISOString(),
      note: SELLER_NOTE_EVENTS.has(t.event) ? t.reason : null,
    }));
  }

  private phone(raw: string): string {
    const p = normalizeIndianMobile(raw);
    if (!p) throw Errors.validation('Enter a valid Indian mobile number');
    return p;
  }

  private async checkMakeModel(db: DbOrTrx, makeId: string, modelId: string) {
    const model = await db.selectFrom('vehicle.models').select(['make_id']).where('id', '=', modelId).executeTakeFirst();
    if (!model || model.make_id !== makeId) throw Errors.validation('Choose a model of the selected make');
  }

  /**
   * All 20 slots, each once, each a JPEG/PNG/WebP up to 10 MB that this seller uploaded as a seller photo and that
   * isn't already part of another submission. `submissionId` lets a resubmission keep its own current photos.
   */
  private async checkPhotos(db: DbOrTrx, actor: Actor, photos: Photo[], submissionId: string | null) {
    const problems: string[] = [];
    const known = new Set<string>(SELLER_PHOTO_SLOT_CODES);
    const unknown = photos.filter((p) => !known.has(p.slot));
    if (unknown.length) problems.push(`Unknown photo slot: ${unknown.map((p) => p.slot).join(', ')}`);
    const ids = [...new Set(photos.map((p) => p.media_id))];
    const rows = ids.length
      ? await db.selectFrom('media.media_objects').select(['id', 'uploaded_by', 'status', 'owner_context_type', 'mime', 'bytes']).where('id', 'in', ids).execute()
      : [];
    const usable = new Map<string, { mime: string; bytes: number }>();
    for (const id of ids) {
      const m = rows.find((x) => x.id === id);
      if (!m || m.uploaded_by !== actor.userId || m.owner_context_type !== 'seller_photo') problems.push('A photo was not found. Upload it again.');
      else if (m.status !== 'uploaded' && m.status !== 'processed') problems.push('A photo has not finished uploading.');
      else usable.set(id, { mime: m.mime, bytes: Number(m.bytes) });
    }
    problems.push(...photoSetProblems(photos.map((p) => ({ slot: p.slot, mediaId: p.media_id })), usable));
    if (ids.length) {
      let used = db.selectFrom('acquisition.submission_photos').select(['media_id', 'submission_id']).where('media_id', 'in', ids);
      if (submissionId) used = used.where('submission_id', '<>', submissionId);
      if ((await used.execute()).length) problems.push('A photo is already part of another submission. Take or choose a different photo.');
    }
    const unique = [...new Set(problems)];
    if (unique.length) throw new AppError('PHOTOS_INCOMPLETE', 422, unique[0]!, { problems: unique });
  }

  private async insertPhotos(trx: Trx, submissionId: string, photos: Photo[], userId: string) {
    if (!photos.length) return;
    await trx
      .insertInto('acquisition.submission_photos')
      .values(photos.map((p) => ({ submission_id: submissionId, slot: p.slot, media_id: p.media_id, uploaded_by: userId })))
      .execute();
    await this.media.attach(trx, photos.map((p) => p.media_id), submissionId);
  }
}
