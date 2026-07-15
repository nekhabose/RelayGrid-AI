import {
  NotFoundError,
  type MutableRepository,
  type RequestContext,
} from '@relaygrid/contracts';
import {
  assessCarrierRisk,
  createFraudCase,
  decideFraudCase,
  type AssessCarrierInput,
  type FraudCase,
  type FraudCaseStatus,
  type RiskAssessment,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import {
  CircuitBreaker,
  type ComplianceProvider,
  type InsuranceVerifier,
} from '@relaygrid/providers';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';

export interface FraudServiceDeps extends ServiceDeps {
  cases: MutableRepository<FraudCase>;
  /** FMCSA/authority feed (Workstream G2.6). Absent ⇒ trust the request booleans. */
  compliance?: ComplianceProvider;
  /** Insurance verification feed (Workstream G2.6). */
  insurance?: InsuranceVerifier;
}

export interface AssessInput extends AssessCarrierInput {
  carrierId: string;
  loadId?: string | null;
  relatedCommunications?: string[];
  /** When present with a wired compliance/insurance feed, the authority and
   *  insurance verification facts come from the feed, not the request body. */
  mcNumber?: string;
  /** Minimum cargo coverage to consider insurance valid (cents). */
  minCargoCoverageCents?: number;
}

export interface AssessResult {
  assessment: RiskAssessment;
  /** A case id when the risk was high enough to require human review (§23.5). */
  caseId?: string;
}

export interface DecideFraudInput {
  decision: 'clear' | 'block' | 'request_info';
  notes?: string;
  disposition?: string;
}

/**
 * Fraud & compliance service (spec §23 / plan Phase 4). Assessment is
 * deterministic (`assessCarrierRisk`); the service's only judgment call is
 * whether to OPEN a review case, which it does whenever the recommended action is
 * anything but `proceed` (§23.5). The agent never clears or blocks a carrier on
 * its own — a human decides the case (§24). Assessing is available to any role
 * that can read carriers; deciding a case requires `fraud:review`.
 */
export class FraudService {
  private readonly breaker = new CircuitBreaker();
  constructor(private readonly deps: FraudServiceDeps) {}

  /**
   * Replace the request-body authority/insurance booleans with real feed verdicts
   * when an MC number and a wired feed are both present (Workstream G2.6). A feed
   * outage is fail-safe: it keeps the (conservative) request value and logs, so a
   * verification-feed hiccup never silently clears a carrier.
   */
  private async verifyWithFeeds(input: AssessInput): Promise<AssessCarrierInput> {
    if (!input.mcNumber || (!this.deps.compliance && !this.deps.insurance)) return input;
    const verification = { ...input.verification };

    if (this.deps.compliance) {
      try {
        const authority = await this.breaker.execute(() =>
          (this.deps.compliance as ComplianceProvider).lookupAuthority(input.mcNumber as string),
        );
        verification.authorityActive = authority.active && !authority.outOfService;
      } catch (err) {
        this.deps.logger.error('authority feed lookup failed; keeping request value', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (this.deps.insurance) {
      try {
        const ins = await this.breaker.execute(() =>
          (this.deps.insurance as InsuranceVerifier).verify(input.mcNumber as string),
        );
        const min = input.minCargoCoverageCents ?? 0;
        verification.insuranceValid = ins.active && (ins.cargoCoverageCents ?? 0) >= min;
      } catch (err) {
        this.deps.logger.error('insurance feed lookup failed; keeping request value', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return { ...input, verification };
  }

  /** Assess a carrier's fraud risk and open a case when review is warranted. */
  async assess(ctx: RequestContext, input: AssessInput): Promise<AssessResult> {
    return withSpan('FraudService.assess', async () => {
      authorize(ctx, 'carriers:read', ctx.tenantId);
      const assessed = await this.verifyWithFeeds(input);
      const assessment = assessCarrierRisk(assessed);

      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'risk.assessed',
          aggregateId: input.carrierId,
          aggregateType: 'carrier',
          payload: { score: assessment.score, band: assessment.band, action: assessment.action },
        }),
      );

      let caseId: string | undefined;
      if (assessment.action !== 'proceed') {
        const fraudCase = createFraudCase({
          id: this.deps.ids.uuid(),
          tenantId: ctx.tenantId,
          carrierId: input.carrierId,
          loadId: input.loadId ?? null,
          assessment,
          relatedCommunications: input.relatedCommunications,
          now: this.deps.clock.now().toISOString(),
        });
        await this.deps.cases.insert(ctx, fraudCase);
        caseId = fraudCase.id;
        await this.deps.events.publish(
          buildEnvelope(this.deps.ids, this.deps.clock, {
            ctx,
            type: 'fraud.case_opened',
            aggregateId: fraudCase.id,
            aggregateType: 'fraud_case',
            payload: { carrierId: input.carrierId, band: assessment.band, action: assessment.action },
          }),
        );
        // A high-risk assessment is a §24.1 escalation trigger, surfaced on the
        // audit trail as an autonomous agent action.
        await audit(this.deps, ctx, {
          action: 'fraud.assess',
          resourceType: 'carrier',
          resourceId: input.carrierId,
          outcome: 'success',
          reason: `risk ${assessment.band} → ${assessment.action}`,
          metadata: { caseId, score: assessment.score, failedChecks: assessment.verification.failed },
        });
      } else {
        await audit(this.deps, ctx, {
          action: 'fraud.assess',
          resourceType: 'carrier',
          resourceId: input.carrierId,
          outcome: 'success',
          reason: 'risk low → proceed',
          metadata: { score: assessment.score },
        });
      }

      return { assessment, caseId };
    });
  }

  async list(ctx: RequestContext, filter: { status?: FraudCaseStatus } = {}): Promise<FraudCase[]> {
    authorize(ctx, 'fraud:review', ctx.tenantId);
    const all = await this.deps.cases.list(ctx);
    const rows = filter.status ? all.filter((c) => c.status === filter.status) : all;
    return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async get(ctx: RequestContext, id: string): Promise<FraudCase | null> {
    authorize(ctx, 'fraud:review', ctx.tenantId);
    return this.deps.cases.findById(ctx, id);
  }

  /** A human analyst decides a fraud case (spec §23.5, §24). */
  async decide(ctx: RequestContext, id: string, input: DecideFraudInput): Promise<FraudCase> {
    return withSpan('FraudService.decide', async () => {
      authorize(ctx, 'fraud:review', ctx.tenantId);
      const current = await this.deps.cases.findById(ctx, id);
      if (!current) throw new NotFoundError(`fraud case ${id} not found`);

      // decideFraudCase throws ConflictError (→409) on an already-terminal case.
      const decided = decideFraudCase(current, {
        decision: input.decision,
        reviewedBy: ctx.userId,
        notes: input.notes,
        disposition: input.disposition,
        now: this.deps.clock.now().toISOString(),
      });
      await this.deps.cases.update(ctx, decided, current.version);

      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'fraud.case_decided',
          aggregateId: decided.id,
          aggregateType: 'fraud_case',
          payload: { carrierId: decided.carrierId, status: decided.status, disposition: decided.finalDisposition },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'fraud.decide',
        resourceType: 'fraud_case',
        resourceId: decided.id,
        outcome: 'success',
        metadata: { status: decided.status, decision: input.decision },
      });
      return decided;
    });
  }
}
