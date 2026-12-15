import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { AgreementMethod, DealerAgreementView, DealerOnboardingView, DealerSignupBody, EsignStartResult, OnboardingStep } from '@trust-drive/contracts';
import { DEALER_TRIAL_POLICY, dealerIneligibility, dealerMachine, dealerTrialActive } from '@trust-drive/domain';
import { sql } from 'kysely';
import { APP_CONFIG, type AppConfig } from '../../config/env';
import { AppError, Errors } from '../../common/errors';
import type { RequestMeta } from '../../common/request-context';
import { DB, isUniqueViolation, type Db, type DbOrTrx, type Trx } from '../../db/database';
import type { Actor } from '../../identity/actor';
import { OtpService } from '../../identity/otp.service';
import { STORAGE, type Storage } from '../../media/storage';
import { OpsTaskService } from '../../ops/ops.module';
import { AuditService } from '../../platform/audit.service';
import { OutboxService } from '../../platform/outbox.service';
import { TransitionService } from '../../platform/transition.service';
import { dealerFacts } from '../eligibility';
import { agreementVersion, agreementView, renderAgreementPdf } from './agreement';
import { ESIGN_PROVIDER, type EsignProvider } from './esign';

/** KYC files from the app steps that ops must verify before activating an app-onboarded dealer. */
export const ONBOARDING_KYC_DOCS = ['owner_selfie', 'shop_photo', 'aadhaar_front', 'aadhaar_back'] as const;
const MAX_ESIGN_ATTEMPTS = 5;

type DocType = 'owner_selfie' | 'shop_photo' | 'aadhaar_front' | 'aadhaar_back' | 'pan_card' | 'gstin_certificate' | 'cancelled_cheque' | 'trade_licence' | 'signed_agreement';

/**
 * Dealer onboarding (docs/dealer-onboarding/README.md). Web sign-up creates the organisation in
 * status 'onboarding' and grants the dealer role (so the free trial can bid within its limit); the
 * dealer completes five steps and signs the agreement (a code to their number, or Aadhaar eSign), which submits the dealer for ops review ('applied').
 * Logs carry ids only: never Aadhaar, PAN or phone numbers.
 */
@Injectable()
export class DealerOnboardingService {
  private readonly log = new Logger(DealerOnboardingService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(APP_CONFIG) private readonly cfg: Pick<AppConfig, 'DEALER_DEPOSIT_PAISE' | 'DEALER_APP_URL' | 'ESIGN_PROVIDER' | 'isProduction'>,
    @Inject(STORAGE) private readonly storage: Storage,
    @Inject(ESIGN_PROVIDER) private readonly esign: EsignProvider,
    private readonly transitions: TransitionService,
    private readonly audit: AuditService,
    private readonly tasks: OpsTaskService,
    private readonly outbox: OutboxService,
    private readonly otp: OtpService,
  ) {}

  private get method(): AgreementMethod {
    return this.cfg.ESIGN_PROVIDER === 'phone_otp' ? 'phone_otp' : 'aadhaar';
  }

  appUrl() {
    return this.cfg.DEALER_APP_URL;
  }

  // ---------------------------------------------------------------- web sign-up
  async signup(actor: Actor, input: DealerSignupBody, meta: RequestMeta): Promise<DealerOnboardingView> {
    if (actor.isStaff) throw Errors.forbidden('Staff accounts cannot join as dealers');
    const orgId = await this.db.transaction().execute(async (trx) => {
      const existing = await trx.selectFrom('identity.organisation_members').select('organisation_id').where('user_id', '=', actor.userId).executeTakeFirst();
      if (existing) return existing.organisation_id; // signing up twice just reopens the same onboarding
      const city = await trx.selectFrom('vehicle.cities').select(['id', 'name']).where('slug', '=', input.city_slug).where('active', '=', true).executeTakeFirst();
      if (!city) throw Errors.validation('Choose your city');
      const fullName = `${input.first_name} ${input.last_name}`;
      const org = await trx.insertInto('identity.organisations').values({ legal_name: fullName, trade_name: null, gstin: null, pan_last4: null, city_id: city.id, address: '' }).returning('id').executeTakeFirstOrThrow();
      await trx.insertInto('identity.parties').values({ type: 'organisation', organisation_id: org.id, display_name: fullName }).execute();
      await trx.insertInto('identity.organisation_members').values({ organisation_id: org.id, user_id: actor.userId, member_role: 'owner' }).execute();
      await trx
        .insertInto('identity.dealer_profiles')
        .values({ organisation_id: org.id, status: 'onboarding', deposit_required_paise: this.cfg.DEALER_DEPOSIT_PAISE, operating_city_ids: [city.id], applied_by: actor.userId })
        .execute();
      await trx.insertInto('identity.dealer_onboarding').values({ organisation_id: org.id, first_name: input.first_name, last_name: input.last_name }).execute();
      await trx.updateTable('identity.users').set({ name: fullName }).where('id', '=', actor.userId).where('name', 'is', null).execute();
      await trx.updateTable('identity.parties').set({ display_name: fullName }).where('user_id', '=', actor.userId).where('display_name', 'is', null).execute();
      await this.transitions.recordInitial(trx, dealerMachine.name, org.id, 'onboarding', actor.userId);
      // The dealer role is scoped to the organisation; eligibility (status, trial, deposit) still decides each bid.
      await grantDealerRole(trx, actor.userId, org.id, actor.userId);
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'dealer.signed_up', entityType: 'dealer', entityId: org.id, after: { city_id: city.id }, meta });
      return org.id;
    });
    return this.viewOf(orgId);
  }

  // ---------------------------------------------------------------- view
  async view(actor: Actor): Promise<DealerOnboardingView | null> {
    const orgId = await this.orgIdOf(actor);
    return orgId ? this.viewOf(orgId) : null;
  }

  async viewOf(orgId: string): Promise<DealerOnboardingView> {
    const o = await this.db
      .selectFrom('identity.dealer_onboarding as ob')
      .innerJoin('identity.organisations as o', 'o.id', 'ob.organisation_id')
      .innerJoin('identity.dealer_profiles as d', 'd.organisation_id', 'o.id')
      .innerJoin('vehicle.cities as c', 'c.id', 'o.city_id')
      .selectAll('ob')
      .select(['o.legal_name', 'o.trade_name', 'o.gstin', 'o.address', 'c.name as city', 'd.status', 'd.trial_ends_at', 'd.operating_city_ids'])
      .where('ob.organisation_id', '=', orgId)
      .executeTakeFirst();
    if (!o) throw Errors.notFound('Dealer onboarding');
    const [[f], agreementDoc, opCities] = await Promise.all([
      dealerFacts(this.db, [orgId]),
      this.db.selectFrom('identity.dealer_documents').select('media_id').where('organisation_id', '=', orgId).where('doc_type', '=', 'signed_agreement').executeTakeFirst(),
      this.db.selectFrom('vehicle.cities').select('slug').where('id', 'in', o.operating_city_ids).execute(),
    ]);
    const paid = f!.facts.depositHeldPaise >= f!.facts.depositRequiredPaise;
    const steps: { step: OnboardingStep; done: boolean; deferred?: boolean }[] = [
      { step: 'business', done: !!o.business_done_at },
      { step: 'photos', done: !!o.photos_done_at },
      { step: 'kyc', done: !!o.kyc_done_at },
      { step: 'deposit', done: paid || !!o.deposit_deferred_at, deferred: !paid && !!o.deposit_deferred_at },
      { step: 'documents', done: !!o.documents_done_at },
    ];
    const trialActive = dealerTrialActive(f!.facts);
    return {
      organisation_id: orgId,
      status: o.status,
      first_name: o.first_name,
      last_name: o.last_name,
      city: o.city,
      steps,
      business: o.business_done_at ? { business_name: o.trade_name ?? o.legal_name, gstin: o.gstin, address: o.address, operating_city_slugs: opCities.map((c) => c.slug) } : null,
      deposit: { required_paise: f!.facts.depositRequiredPaise, held_paise: f!.facts.depositHeldPaise, paid },
      agreement: {
        version: o.agreement_version ?? agreementVersion(this.method),
        method: this.method,
        signed: !!o.agreement_signed_at,
        signed_at: o.agreement_signed_at?.toISOString() ?? null,
        aadhaar_last4: o.esign_aadhaar_last4,
        document_media_id: agreementDoc?.media_id ?? null,
      },
      can_submit: o.status === 'onboarding' && steps.every((s) => s.done) && !!o.agreement_signed_at,
      submitted_at: o.submitted_at?.toISOString() ?? null,
      trial: {
        available: (o.status === 'onboarding' || o.status === 'applied') && !o.trial_ends_at,
        started: !!o.trial_ends_at,
        ends_at: o.trial_ends_at?.toISOString() ?? null,
        active: trialActive,
        hours: DEALER_TRIAL_POLICY.hours,
        buying_limit_paise: DEALER_TRIAL_POLICY.buyingLimitPaise,
      },
      bidding_blocked_reasons: dealerIneligibility(f!.facts, null),
    };
  }

  // ---------------------------------------------------------------- free trial
  async startTrial(actor: Actor, meta: RequestMeta) {
    const orgId = await this.requireOnboarding(actor, { allowSubmitted: true });
    await this.db.transaction().execute(async (trx) => {
      const d = await trx.selectFrom('identity.dealer_profiles').select(['status', 'trial_ends_at']).where('organisation_id', '=', orgId).forUpdate().executeTakeFirstOrThrow();
      if (d.trial_ends_at) return; // once per dealer
      if (d.status !== 'onboarding' && d.status !== 'applied') throw new AppError('INVALID_TRANSITION', 409, 'The free trial is for new dealers');
      const endsAt = new Date(Date.now() + DEALER_TRIAL_POLICY.hours * 3_600_000);
      await trx.updateTable('identity.dealer_profiles').set({ trial_ends_at: endsAt }).where('organisation_id', '=', orgId).execute();
      await this.outbox.add(trx, { aggregateType: 'dealer', aggregateId: orgId, eventType: 'dealer.trial_started', payload: { organisation_id: orgId } });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'dealer.trial_started', entityType: 'dealer', entityId: orgId, after: { ends_at: endsAt.toISOString() }, meta });
    });
    return this.viewOf(orgId);
  }

  // ---------------------------------------------------------------- steps
  async business(actor: Actor, input: { business_name: string; gstin: string; address: string; pincode: string; operating_city_slugs: string[] }, meta: RequestMeta) {
    const orgId = await this.requireOnboarding(actor);
    await this.db.transaction().execute(async (trx) => {
      const cities = await trx.selectFrom('vehicle.cities').select(['id', 'slug']).where('slug', 'in', input.operating_city_slugs).where('active', '=', true).execute();
      if (cities.length !== new Set(input.operating_city_slugs).size) throw Errors.validation('Unknown city');
      try {
        await trx
          .updateTable('identity.organisations')
          .set({ legal_name: input.business_name, trade_name: input.business_name, gstin: input.gstin, address: `${input.address}, PIN ${input.pincode}` })
          .where('id', '=', orgId)
          .execute();
      } catch (err) {
        if (isUniqueViolation(err)) throw Errors.validation('A dealer with this GSTIN is already registered');
        throw err;
      }
      await trx.updateTable('identity.parties').set({ display_name: input.business_name }).where('organisation_id', '=', orgId).execute();
      await trx.updateTable('identity.dealer_profiles').set({ operating_city_ids: cities.map((c) => c.id) }).where('organisation_id', '=', orgId).execute();
      await this.touch(trx, orgId, { business_done_at: new Date() });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'dealer.onboarding_business', entityType: 'dealer', entityId: orgId, after: { gstin: input.gstin }, meta });
    });
    return this.viewOf(orgId);
  }

  async photos(actor: Actor, input: { owner_selfie_media_id: string; shop_photo_media_id: string; lat?: number; lng?: number; accuracy_m?: number }, meta: RequestMeta) {
    const orgId = await this.requireOnboarding(actor);
    await this.db.transaction().execute(async (trx) => {
      await this.putDocs(trx, actor, orgId, { owner_selfie: input.owner_selfie_media_id, shop_photo: input.shop_photo_media_id }, ['image/']);
      await this.touch(trx, orgId, { shop_lat: input.lat ?? null, shop_lng: input.lng ?? null, shop_accuracy_m: input.lat != null ? (input.accuracy_m ?? null) : null, photos_done_at: new Date() });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'dealer.onboarding_photos', entityType: 'dealer', entityId: orgId, meta });
    });
    return this.viewOf(orgId);
  }

  async kyc(actor: Actor, input: { aadhaar_front_media_id: string; aadhaar_back_media_id: string; pan_media_id: string; pan: string }, meta: RequestMeta) {
    const orgId = await this.requireOnboarding(actor);
    await this.db.transaction().execute(async (trx) => {
      await this.putDocs(trx, actor, orgId, { aadhaar_front: input.aadhaar_front_media_id, aadhaar_back: input.aadhaar_back_media_id, pan_card: input.pan_media_id }, ['image/', 'application/pdf']);
      await trx.updateTable('identity.organisations').set({ pan_last4: input.pan.slice(-4) }).where('id', '=', orgId).execute();
      await this.touch(trx, orgId, { kyc_done_at: new Date() });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'dealer.onboarding_kyc', entityType: 'dealer', entityId: orgId, meta });
    });
    return this.viewOf(orgId);
  }

  async deferDeposit(actor: Actor, meta: RequestMeta) {
    const orgId = await this.requireOnboarding(actor);
    await this.db.transaction().execute(async (trx) => {
      await this.touch(trx, orgId, { deposit_deferred_at: new Date() });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'dealer.onboarding_deposit_deferred', entityType: 'dealer', entityId: orgId, meta });
    });
    return this.viewOf(orgId);
  }

  async documents(actor: Actor, input: { gstin_certificate_media_id: string; cancelled_cheque_media_id: string; trade_licence_media_id?: string }, meta: RequestMeta) {
    const orgId = await this.requireOnboarding(actor);
    await this.db.transaction().execute(async (trx) => {
      await this.putDocs(
        trx,
        actor,
        orgId,
        { gstin_certificate: input.gstin_certificate_media_id, cancelled_cheque: input.cancelled_cheque_media_id, ...(input.trade_licence_media_id ? { trade_licence: input.trade_licence_media_id } : {}) },
        ['image/', 'application/pdf'],
      );
      await this.touch(trx, orgId, { documents_done_at: new Date() });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'dealer.onboarding_documents', entityType: 'dealer', entityId: orgId, meta });
    });
    return this.viewOf(orgId);
  }

  // ---------------------------------------------------------------- agreement + eSign
  async agreement(actor: Actor): Promise<DealerAgreementView> {
    const orgId = await this.requireOnboarding(actor, { allowSubmitted: true });
    return this.agreementFor(this.db, orgId);
  }

  private async agreementFor(db: DbOrTrx, orgId: string, date = new Date()): Promise<DealerAgreementView> {
    const o = await db
      .selectFrom('identity.dealer_onboarding as ob')
      .innerJoin('identity.organisations as o', 'o.id', 'ob.organisation_id')
      .select(['ob.first_name', 'ob.last_name', 'ob.agreement_signed_at', 'o.trade_name', 'o.legal_name', 'o.address'])
      .where('ob.organisation_id', '=', orgId)
      .executeTakeFirstOrThrow();
    return agreementView({ dealerName: `${o.first_name} ${o.last_name}`, businessName: o.trade_name ?? o.legal_name, address: o.address || '(address to be completed)', date: o.agreement_signed_at ?? date, method: this.method });
  }

  async esignStart(actor: Actor, input: { aadhaar_or_vid?: string }, meta: RequestMeta): Promise<EsignStartResult> {
    const orgId = await this.requireOnboarding(actor);
    const v = await this.viewOf(orgId);
    const missing = v.steps.filter((s) => !s.done && s.step !== 'deposit').map((s) => s.step);
    if (missing.length) throw Errors.validation(`Finish these steps first: ${missing.join(', ')}`);
    if (v.agreement.signed) throw new AppError('INVALID_TRANSITION', 409, 'The agreement is already signed');
    const agreement = await this.agreementFor(this.db, orgId);
    if (this.method === 'phone_otp') return this.startPhoneSigning(actor, orgId, agreement.version, meta);
    if (!input.aadhaar_or_vid) throw Errors.validation('Enter your 12-digit Aadhaar or 16-digit Virtual ID');
    const sha = createHash('sha256').update(JSON.stringify(agreement)).digest('hex');
    const started = await this.esign.start({ aadhaarOrVid: input.aadhaar_or_vid, signerName: agreement.party.dealer_name, documentSha256: sha });
    const last4 = input.aadhaar_or_vid.slice(-4);
    const row = await this.db
      .insertInto('identity.dealer_esign_requests')
      .values({ organisation_id: orgId, provider: this.esign.name, provider_txn_id: started.txnId, agreement_version: agreement.version, aadhaar_last4: last4, expires_at: started.expiresAt, created_by: actor.userId })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.audit.record(this.db, { actorUserId: actor.userId, action: 'dealer.esign_started', entityType: 'dealer', entityId: orgId, after: { request_id: row.id, provider: this.esign.name }, meta });
    return { request_id: row.id, sent_to_last4: last4, aadhaar_last4: last4, expires_at: started.expiresAt.toISOString(), ...(this.cfg.isProduction || !started.devOtp ? {} : { dev_otp: started.devOtp }) };
  }

  /** A one-time code to the owner's registered number, bound to this dealer and this version of the agreement. */
  private async startPhoneSigning(actor: Actor, orgId: string, version: string, meta: RequestMeta): Promise<EsignStartResult> {
    const user = await this.db.selectFrom('identity.users').select('phone_e164').where('id', '=', actor.userId).executeTakeFirstOrThrow();
    const last4 = user.phone_e164.slice(-4);
    const sent = await this.otp.requestAction(actor.userId, signAction(orgId, version), meta);
    const row = await this.db
      .insertInto('identity.dealer_esign_requests')
      .values({ organisation_id: orgId, provider: 'phone_otp', provider_txn_id: sent.challenge_id, agreement_version: version, aadhaar_last4: null, phone_last4: last4, expires_at: new Date(sent.expires_at), created_by: actor.userId })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.audit.record(this.db, { actorUserId: actor.userId, action: 'dealer.esign_started', entityType: 'dealer', entityId: orgId, after: { request_id: row.id, provider: 'phone_otp' }, meta });
    return { request_id: row.id, sent_to_last4: last4, aadhaar_last4: null, expires_at: sent.expires_at, ...(sent.dev_code ? { dev_otp: sent.dev_code } : {}) };
  }

  /** Checks the OTP; on success stores the signed PDF and submits the dealer for review. */
  async esignVerify(actor: Actor, input: { request_id: string; otp: string }, meta: RequestMeta): Promise<DealerOnboardingView> {
    const orgId = await this.requireOnboarding(actor);
    const req = await this.db.selectFrom('identity.dealer_esign_requests').selectAll().where('id', '=', input.request_id).where('organisation_id', '=', orgId).executeTakeFirst();
    if (!req) throw Errors.notFound('eSign request');
    if (req.status !== 'otp_sent') throw new AppError('INVALID_TRANSITION', 409, 'This eSign request is closed. Start again.');
    if (req.expires_at.getTime() <= Date.now()) {
      await this.db.updateTable('identity.dealer_esign_requests').set({ status: 'expired', completed_at: new Date() }).where('id', '=', req.id).execute();
      throw new AppError('OTP_EXPIRED', 422, 'The eSign OTP has expired. Start again.');
    }
    // A phone code checks its own attempts and expiry, and throws. It works once, for this person and this agreement only.
    if (req.provider === 'phone_otp') await this.otp.verifyAction(actor.userId, signAction(orgId, req.agreement_version), req.provider_txn_id, input.otp);
    const ok = req.provider === 'phone_otp' || (await this.esign.verify({ txnId: req.provider_txn_id, otp: input.otp })).ok;
    if (!ok) {
      const attempts = req.attempts + 1;
      const failed = attempts >= MAX_ESIGN_ATTEMPTS;
      await this.db.updateTable('identity.dealer_esign_requests').set({ attempts, ...(failed ? { status: 'failed' as const, completed_at: new Date() } : {}) }).where('id', '=', req.id).execute();
      if (failed) throw new AppError('OTP_TOO_MANY_ATTEMPTS', 429, 'Too many wrong OTPs. Start the eSign again.');
      throw new AppError('OTP_INVALID', 422, 'Incorrect OTP', { attempts_left: MAX_ESIGN_ATTEMPTS - attempts });
    }
    const signedAt = new Date();
    const agreement = await this.agreementFor(this.db, orgId, signedAt);
    const pdf = await renderAgreementPdf(agreement, { signerName: agreement.party.dealer_name, aadhaarLast4: req.aadhaar_last4, phoneLast4: req.phone_last4, signedAt, provider: req.provider, txnId: req.provider_txn_id });
    const sha = createHash('sha256').update(pdf).digest('hex');
    const key = `dealer_document/agreements/${orgId}/${req.agreement_version}-${sha.slice(0, 12)}.pdf`;
    await this.storage.put('private', key, pdf, 'application/pdf');
    await this.db.transaction().execute(async (trx) => {
      const locked = await trx.selectFrom('identity.dealer_esign_requests').select('status').where('id', '=', req.id).forUpdate().executeTakeFirstOrThrow();
      if (locked.status !== 'otp_sent') throw new AppError('INVALID_TRANSITION', 409, 'This eSign request is closed. Start again.');
      const media = await trx
        .insertInto('media.media_objects')
        .values({
          id: randomUUID(),
          bucket: 'private',
          object_key: key,
          mime: 'application/pdf',
          bytes: pdf.length,
          sha256: sha,
          sensitivity: 'restricted',
          owner_context_type: 'dealer_document',
          owner_context_id: orgId,
          uploaded_by: actor.userId,
          status: 'uploaded',
          uploaded_at: signedAt,
          phash: null,
          phash_status: null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await upsertDoc(trx, orgId, 'signed_agreement', media.id, actor.userId);
      await trx.updateTable('identity.dealer_esign_requests').set({ status: 'signed', completed_at: signedAt }).where('id', '=', req.id).execute();
      await this.touch(trx, orgId, {
        agreement_version: req.agreement_version,
        esign_provider: req.provider,
        esign_txn_id: req.provider_txn_id,
        esign_aadhaar_last4: req.aadhaar_last4,
        agreement_signed_at: signedAt,
      });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'dealer.agreement_signed', entityType: 'dealer', entityId: orgId, after: { version: req.agreement_version, provider: req.provider, request_id: req.id }, meta });
      await this.submitIfReady(trx, actor, orgId, meta);
    });
    this.log.log(`dealer ${orgId} signed agreement ${req.agreement_version}`);
    return this.viewOf(orgId);
  }

  /** Submits for ops review once every step is done (deposit may be "pay later") and the agreement is signed. */
  async submit(actor: Actor, meta: RequestMeta) {
    const orgId = await this.requireOnboarding(actor);
    await this.db.transaction().execute(async (trx) => {
      if (!(await this.submitIfReady(trx, actor, orgId, meta))) throw Errors.validation('Finish every step and sign the agreement first');
    });
    return this.viewOf(orgId);
  }

  private async submitIfReady(trx: Trx, actor: Actor, orgId: string, meta: RequestMeta): Promise<boolean> {
    const ob = await trx.selectFrom('identity.dealer_onboarding').selectAll().where('organisation_id', '=', orgId).forUpdate().executeTakeFirstOrThrow();
    const d = await trx.selectFrom('identity.dealer_profiles').select(['status', 'version']).where('organisation_id', '=', orgId).executeTakeFirstOrThrow();
    const ready = !!(ob.business_done_at && ob.photos_done_at && ob.kyc_done_at && ob.documents_done_at && ob.agreement_signed_at);
    if (!ready || d.status !== 'onboarding') return false;
    await this.transitions.apply(trx, { machine: dealerMachine, table: ['identity', 'dealer_profiles'], id: orgId, event: 'submit', actorUserId: actor.userId, expectedVersion: d.version, reason: null });
    await this.touch(trx, orgId, { submitted_at: new Date() });
    const org = await trx.selectFrom('identity.organisations').select(['legal_name', 'trade_name', 'city_id']).where('id', '=', orgId).executeTakeFirstOrThrow();
    await this.tasks.create(trx, { type: 'dealer_application', entityType: 'dealer', entityId: orgId, title: `Dealer application (app): ${org.trade_name ?? org.legal_name}`, cityId: org.city_id, dueInMinutes: 24 * 60, priority: 2 });
    await this.audit.record(trx, { actorUserId: actor.userId, action: 'dealer.applied', entityType: 'dealer', entityId: orgId, after: { via: 'app' }, meta });
    return true;
  }

  // ---------------------------------------------------------------- helpers
  private async orgIdOf(actor: Actor): Promise<string | null> {
    const r = await this.db
      .selectFrom('identity.organisation_members as m')
      .innerJoin('identity.dealer_onboarding as ob', 'ob.organisation_id', 'm.organisation_id')
      .select('m.organisation_id')
      .where('m.user_id', '=', actor.userId)
      .executeTakeFirst();
    return r?.organisation_id ?? null;
  }

  /** The actor's onboarding organisation (owner only), still in status 'onboarding' unless allowSubmitted. */
  private async requireOnboarding(actor: Actor, opts: { allowSubmitted?: boolean } = {}): Promise<string> {
    const r = await this.db
      .selectFrom('identity.organisation_members as m')
      .innerJoin('identity.dealer_onboarding as ob', 'ob.organisation_id', 'm.organisation_id')
      .innerJoin('identity.dealer_profiles as d', 'd.organisation_id', 'm.organisation_id')
      .select(['m.organisation_id', 'm.member_role', 'd.status'])
      .where('m.user_id', '=', actor.userId)
      .executeTakeFirst();
    if (!r) throw Errors.notFound('Dealer onboarding: sign up on the website first');
    if (r.member_role !== 'owner') throw Errors.forbidden('Only the owner can complete onboarding');
    if (r.status !== 'onboarding' && !opts.allowSubmitted) throw new AppError('INVALID_TRANSITION', 409, 'Onboarding is already submitted');
    return r.organisation_id;
  }

  private async touch(trx: Trx, orgId: string, set: Record<string, unknown>) {
    await trx
      .updateTable('identity.dealer_onboarding')
      .set({ ...set, updated_at: new Date() })
      .where('organisation_id', '=', orgId)
      .execute();
  }

  /** Each file must be the actor's own finished upload for a dealer document, of an allowed type. */
  private async putDocs(trx: Trx, actor: Actor, orgId: string, docs: Partial<Record<DocType, string>>, mimePrefixes: string[]) {
    const entries = Object.entries(docs) as [DocType, string][];
    if (new Set(entries.map(([, id]) => id)).size !== entries.length) throw Errors.validation('Use a different file for each document');
    const media = await trx.selectFrom('media.media_objects').select(['id', 'uploaded_by', 'status', 'owner_context_type', 'mime']).where('id', 'in', entries.map(([, id]) => id)).execute();
    for (const [type, id] of entries) {
      const m = media.find((x) => x.id === id);
      const label = type.replace(/_/g, ' ');
      if (!m || m.uploaded_by !== actor.userId || m.status !== 'uploaded' || m.owner_context_type !== 'dealer_document') throw Errors.validation(`Upload the ${label} first`);
      if (!mimePrefixes.some((p) => m.mime.startsWith(p))) throw Errors.validation(`The ${label} must be a photo${mimePrefixes.includes('application/pdf') ? ' or PDF' : ''}`);
      const used = await trx.selectFrom('identity.dealer_documents').select('doc_type').where('media_id', '=', id).where((w) => w.or([w('organisation_id', '!=', orgId), w('doc_type', '!=', type)])).executeTakeFirst();
      if (used) throw Errors.validation(`The ${label} file is already used for another document`);
      await upsertDoc(trx, orgId, type, id, actor.userId);
    }
  }
}

/** What the signing code is for. A new version of the agreement needs a new code. */
const signAction = (orgId: string, version: string) => `dealer.agreement:${orgId}:${version}`;

async function upsertDoc(trx: Trx, orgId: string, docType: DocType, mediaId: string, userId: string) {
  await trx
    .insertInto('identity.dealer_documents')
    .values({ organisation_id: orgId, doc_type: docType, media_id: mediaId, uploaded_by: userId })
    .onConflict((oc) => oc.columns(['organisation_id', 'doc_type']).doUpdateSet({ media_id: mediaId, uploaded_by: userId, status: 'uploaded', verified_by: null, verified_at: null, note: null }))
    .execute();
}

export async function grantDealerRole(db: DbOrTrx, userId: string, orgId: string, grantedBy: string) {
  await sql`
    insert into identity.role_assignments (user_id, role_id, scope_type, scope_id, granted_by)
    select ${userId}, r.id, 'organisation', ${orgId}, ${grantedBy} from identity.roles r
    where r.code = 'dealer_member'
      and not exists (select 1 from identity.role_assignments ra
                      where ra.user_id = ${userId} and ra.role_id = r.id and ra.scope_id = ${orgId} and ra.revoked_at is null)`.execute(db);
}
