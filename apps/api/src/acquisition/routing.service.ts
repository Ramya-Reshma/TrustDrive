import { APP_CONFIG, type AppConfig } from '../config/env';
import { Inject, Injectable } from '@nestjs/common';
import type { RouteResultView, RoutingView, ValuationView } from '@trust-drive/contracts';
import {
  acquisitionCaseMachine,
  estimateRefurb,
  evaluateRoutes,
  maxPurchasePrice,
  purchaseOfferMachine,
  type Route,
  type RoutingRules,
} from '@trust-drive/domain';
import { sql } from 'kysely';
import { DB, type Db, type DbOrTrx, type Trx } from '../db/database';
import { AppError, Errors } from '../common/errors';
import type { RequestMeta } from '../common/request-context';
import type { Actor } from '../identity/actor';
import { AuthzService } from '../identity/authz.service';
import { AuditService } from '../platform/audit.service';
import { OutboxService } from '../platform/outbox.service';
import { TransitionService } from '../platform/transition.service';
import { VehicleService } from '../vehicle/vehicle.module';
import { eligibleDealers } from '../dealer/eligibility';

const MODEL_VERSION = 'v1-manual-retail'; // retail price entered by pricing staff (decision D7 open)

/**
 * Valuation → routing evaluation → admin route decision.
 * docs/architecture/03-lifecycle-and-routing.md §3.3–3.6.
 */
@Injectable()
export class RoutingService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly transitions: TransitionService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly vehicles: VehicleService,
    @Inject(APP_CONFIG) private readonly cfg: Pick<AppConfig, 'tradeMarketplace'>,
  ) {}

  async activeRules(db: DbOrTrx): Promise<{ id: string; version: number; rules: RoutingRules }> {
    const r = await db.selectFrom('acquisition.routing_rule_sets').select(['id', 'version', 'rules']).where('active', '=', true).executeTakeFirst();
    if (!r) throw new AppError('INTERNAL', 500, 'No active routing rule set');
    const rules = r.rules as RoutingRules;
    // Route 4 is switched off unless TRADE_MARKETPLACE_ENABLED=true: dealers buy only at auction (ADR 0017).
    if (!this.cfg.tradeMarketplace) {
      return { id: r.id, version: r.version, rules: { ...rules, trade_listing: { available: false, available_note: 'Dealers buy only at auction' } } };
    }
    return { id: r.id, version: r.version, rules };
  }

  /** Records a valuation and re-evaluates routes. Allowed once the case is evaluated (and again while undecided). */
  async createValuation(actor: Actor, caseId: string, input: { retail_estimate_paise: number; notes?: string }, meta: RequestMeta): Promise<RoutingView> {
    await this.db.transaction().execute(async (trx) => {
      const c = await this.lockCase(trx, actor, caseId, 'valuation.manage');
      if (c.status !== 'evaluated' && c.status !== 'awaiting_decision') throw Errors.invalidTransition(c.status, 'value');
      const report = await this.latestReport(trx, caseId);
      if (!report) throw Errors.validation('The case has no approved inspection report yet');
      const { id: ruleSetId, rules } = await this.activeRules(trx);
      const cfg = rules.valuation;
      const internal = report.internal_payload as {
        answers: { severity: string | null }[];
        damages: { severity: number }[];
        tyres: { position: string; treadMm: number }[];
      };
      const refurb = estimateRefurb(cfg, {
        answers: internal.answers ?? [],
        damages: internal.damages ?? [],
        tyres: (internal.tyres ?? []).map((t) => ({ position: t.position, tread_mm: t.treadMm })),
      });
      const maxPurchase = maxPurchasePrice(input.retail_estimate_paise, refurb.totalPaise, cfg.holding_cost_paise, cfg.target_margin_bps);

      const valuation = await trx
        .insertInto('acquisition.valuations')
        .values({
          case_id: caseId,
          vehicle_id: c.vehicle_id,
          inspection_report_id: report.id,
          model_version: MODEL_VERSION,
          source: 'manual',
          inputs: JSON.stringify({ report_version: report.version, overall_score: report.overall_score, refurb_lines: refurb.lines, rule_set_id: ruleSetId }),
          retail_estimate_paise: input.retail_estimate_paise,
          refurb_estimate_paise: refurb.totalPaise,
          holding_cost_paise: cfg.holding_cost_paise,
          target_margin_bps: cfg.target_margin_bps,
          max_purchase_paise: maxPurchase,
          notes: input.notes ?? null,
          created_by: actor.userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();

      const vehicle = await trx.selectFrom('vehicle.vehicles').select(['mfg_year']).where('id', '=', c.vehicle_id).executeTakeFirstOrThrow();
      const evaluation = evaluateRoutes(rules, {
        mfgYear: vehicle.mfg_year,
        currentYear: new Date().getFullYear(),
        km: await this.vehicles.latestKm(trx, c.vehicle_id),
        report: { overallScore: report.overall_score, retailEligible: report.retail_eligible, redFlags: report.red_flags },
        retailPaise: input.retail_estimate_paise,
        refurbPaise: refurb.totalPaise,
        holdingPaise: cfg.holding_cost_paise,
        maxPurchasePaise: maxPurchase,
        sellerExpectationPaise: c.expected_price_paise,
        activeDealers: (await eligibleDealers(trx, c.city_id)).length,
      });
      await trx
        .insertInto('acquisition.routing_evaluations')
        .values({ case_id: caseId, valuation_id: valuation.id, rule_set_id: ruleSetId, results: JSON.stringify(evaluation.results), recommended_route: evaluation.recommended })
        .execute();
      if (c.status === 'evaluated') {
        await this.transitions.apply(trx, {
          machine: acquisitionCaseMachine,
          table: ['acquisition', 'acquisition_cases'],
          id: caseId,
          event: 'routing_ready',
          actorUserId: actor.userId,
          set: { updated_at: new Date() },
        });
      }
      await this.audit.record(trx, {
        actorUserId: actor.userId,
        action: 'valuation.created',
        entityType: 'acquisition_case',
        entityId: caseId,
        after: { valuation_id: valuation.id, retail: input.retail_estimate_paise, refurb: refurb.totalPaise, max_purchase: maxPurchase, recommended: evaluation.recommended },
        meta,
      });
    });
    return this.view(actor, caseId);
  }

  /** Admin chooses a route. Ineligible routes need the override permission and a reason. */
  async decide(actor: Actor, caseId: string, input: { case_version: number; route: Route; reason?: string }, meta: RequestMeta): Promise<RoutingView> {
    await this.db.transaction().execute(async (trx) => {
      const c = await this.lockCase(trx, actor, caseId, 'acquisition.route.decide');
      if (c.version !== input.case_version) throw Errors.versionConflict(c.version);
      if (c.status !== 'awaiting_decision') throw Errors.invalidTransition(c.status, 'route_selected');
      const evaluation = await trx
        .selectFrom('acquisition.routing_evaluations')
        .selectAll()
        .where('case_id', '=', caseId)
        .orderBy('created_at', 'desc')
        .limit(1)
        .executeTakeFirst();
      if (!evaluation) throw Errors.validation('Value the car before choosing a route');
      const result = (evaluation.results as RouteResultView[]).find((r) => r.route === input.route);
      const { rules } = await this.activeRules(trx);
      const routeCfg = rules[input.route] as { available?: boolean } | undefined;
      if (input.route !== 'direct_purchase' && !routeCfg?.available) {
        throw new AppError('ROUTE_NOT_AVAILABLE', 422, `${input.route.replace(/_/g, ' ')} is not available yet`);
      }
      let overridden = false;
      if (!result?.eligible) {
        if (!this.authz.can(actor, 'acquisition.route.override', { cityId: c.city_id })) {
          throw new AppError('ROUTE_NOT_ELIGIBLE', 422, `Route not eligible: ${result?.failed.join('; ') ?? 'unknown'}`, { failed: result?.failed });
        }
        if (!input.reason || input.reason.trim().length < 10) throw Errors.validation('Overriding an ineligible route needs a reason (at least 10 characters)');
        overridden = true;
      }
      const decision = await trx
        .insertInto('acquisition.route_decisions')
        .values({ case_id: caseId, route: input.route, routing_evaluation_id: evaluation.id, overridden, reason: input.reason ?? null, decided_by: actor.userId })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.transitions.apply(trx, {
        machine: acquisitionCaseMachine,
        table: ['acquisition', 'acquisition_cases'],
        id: caseId,
        event: 'route_selected',
        actorUserId: actor.userId,
        reason: input.reason ?? null,
        metadata: { route: input.route, overridden },
        set: { route_attempts: sql`route_attempts + 1`, updated_at: new Date() },
      });
      await this.outbox.add(trx, { aggregateType: 'acquisition_case', aggregateId: caseId, eventType: 'case.routed', payload: { case_id: caseId, route: input.route, decision_id: decision.id } });
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'route.decided', entityType: 'acquisition_case', entityId: caseId, after: { route: input.route, overridden, reason: input.reason ?? null }, meta });
    });
    return this.view(actor, caseId);
  }

  /** Ends the active route (e.g. seller rejected every offer) and returns the case to awaiting_decision. */
  async withdraw(actor: Actor, caseId: string, reason: string, meta: RequestMeta): Promise<RoutingView> {
    await this.db.transaction().execute(async (trx) => {
      const c = await this.lockCase(trx, actor, caseId, 'acquisition.route.decide');
      await this.endActiveRoute(trx, actor.userId, caseId, c.status, 'withdrawn', reason);
      await this.audit.record(trx, { actorUserId: actor.userId, action: 'route.withdrawn', entityType: 'acquisition_case', entityId: caseId, after: { reason }, meta });
    });
    return this.view(actor, caseId);
  }

  /** Shared by withdraw and purchase-order cancellation. */
  async endActiveRoute(trx: Trx, actorUserId: string | null, caseId: string, caseStatus: string, status: 'withdrawn' | 'failed', reason: string) {
    const decision = await trx.selectFrom('acquisition.route_decisions').select('id').where('case_id', '=', caseId).where('status', '=', 'active').executeTakeFirst();
    if (!decision || caseStatus !== 'route_active') throw Errors.invalidTransition(caseStatus, 'route_ended');
    const po = await trx.selectFrom('acquisition.purchase_orders').select('status').where('case_id', '=', caseId).executeTakeFirst();
    if (po && po.status !== 'cancelled') throw new AppError('INVALID_TRANSITION', 409, 'Cancel the purchase order before ending this route');
    const auction = await trx.selectFrom('auction.auctions').select('auction_number').where('case_id', '=', caseId).where('status', 'not in', ['completed', 'no_sale', 'cancelled']).executeTakeFirst();
    if (auction) throw new AppError('INVALID_TRANSITION', 409, `Cancel auction ${auction.auction_number} before ending this route`);
    const listing = await trx.selectFrom('listing.listings').select('listing_number').where('case_id', '=', caseId).where('status', 'in', ['draft', 'published', 'reserved']).executeTakeFirst();
    if (listing) throw new AppError('INVALID_TRANSITION', 409, `Withdraw listing ${listing.listing_number} before ending this route`);
    const live = await trx.selectFrom('acquisition.purchase_offers').select('id').where('case_id', '=', caseId).where('status', 'in', ['draft', 'pending_approval', 'sent']).execute();
    for (const o of live) {
      await this.transitions.apply(trx, { machine: purchaseOfferMachine, table: ['acquisition', 'purchase_offers'], id: o.id, event: 'withdraw', actorUserId, reason });
    }
    await trx.updateTable('acquisition.route_decisions').set({ status, ended_reason: reason, ended_at: new Date() }).where('id', '=', decision.id).execute();
    await this.transitions.apply(trx, {
      machine: acquisitionCaseMachine,
      table: ['acquisition', 'acquisition_cases'],
      id: caseId,
      event: 'route_ended',
      actorUserId,
      reason,
      set: { updated_at: new Date() },
    });
  }

  async view(actor: Actor, caseId: string): Promise<RoutingView> {
    const c = await this.db.selectFrom('acquisition.acquisition_cases').select(['city_id', 'status', 'version']).where('id', '=', caseId).executeTakeFirst();
    if (!c || !this.authz.can(actor, 'acquisition.case.read', { cityId: c.city_id })) throw Errors.notFound('Case');
    const [valuation, evaluation, decision] = await Promise.all([
      this.db.selectFrom('acquisition.valuations').selectAll().where('case_id', '=', caseId).orderBy('created_at', 'desc').limit(1).executeTakeFirst(),
      this.db
        .selectFrom('acquisition.routing_evaluations as e')
        .innerJoin('acquisition.routing_rule_sets as r', 'r.id', 'e.rule_set_id')
        .select(['e.id', 'e.results', 'e.recommended_route', 'e.created_at', 'r.version'])
        .where('e.case_id', '=', caseId)
        .orderBy('e.created_at', 'desc')
        .limit(1)
        .executeTakeFirst(),
      this.db.selectFrom('acquisition.route_decisions').selectAll().where('case_id', '=', caseId).orderBy('decided_at', 'desc').limit(1).executeTakeFirst(),
    ]);
    return {
      case_status: c.status,
      case_version: c.version,
      valuation: valuation ? this.toValuation(valuation) : null,
      evaluation: evaluation
        ? { id: evaluation.id, rule_set_version: evaluation.version, results: evaluation.results as RouteResultView[], recommended: evaluation.recommended_route, created_at: evaluation.created_at.toISOString() }
        : null,
      decision: decision
        ? {
            id: decision.id,
            route: decision.route,
            status: decision.status,
            overridden: decision.overridden,
            reason: decision.reason,
            decided_by: decision.decided_by,
            decided_at: decision.decided_at.toISOString(),
            ended_reason: decision.ended_reason,
          }
        : null,
    };
  }

  // ------------------------------------------------------------------ helpers
  private toValuation(v: {
    id: string;
    model_version: string;
    retail_estimate_paise: number;
    refurb_estimate_paise: number;
    holding_cost_paise: number;
    target_margin_bps: number;
    max_purchase_paise: number;
    inputs: unknown;
    notes: string | null;
    created_by: string;
    created_at: Date;
  }): ValuationView {
    return {
      id: v.id,
      model_version: v.model_version,
      retail_estimate_paise: v.retail_estimate_paise,
      refurb_estimate_paise: v.refurb_estimate_paise,
      refurb_lines: ((v.inputs as { refurb_lines?: { reason: string; paise: number }[] })?.refurb_lines ?? []),
      holding_cost_paise: v.holding_cost_paise,
      target_margin_bps: v.target_margin_bps,
      max_purchase_paise: v.max_purchase_paise,
      notes: v.notes,
      created_by: v.created_by,
      created_at: v.created_at.toISOString(),
    };
  }

  async lockCase(trx: Trx, actor: Actor, caseId: string, permission: 'valuation.manage' | 'acquisition.route.decide' | 'acquisition.offer.manage' | 'acquisition.case.read') {
    const c = await trx.selectFrom('acquisition.acquisition_cases').selectAll().where('id', '=', caseId).forUpdate().executeTakeFirst();
    if (!c || !this.authz.can(actor, 'acquisition.case.read', { cityId: c.city_id })) throw Errors.notFound('Case');
    this.authz.require(actor, permission, { cityId: c.city_id });
    return c;
  }

  /** Current (non-superseded) inspection report for the case. Reports are a read model of the inspection module. */
  async latestReport(db: DbOrTrx, caseId: string) {
    return db
      .selectFrom('inspection.inspection_reports')
      .select(['id', 'version', 'overall_score', 'retail_eligible', 'red_flags', 'internal_payload'])
      .where('case_id', '=', caseId)
      .where('superseded_by', 'is', null)
      .orderBy('version', 'desc')
      .limit(1)
      .executeTakeFirst();
  }
}
