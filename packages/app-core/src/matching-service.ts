import { NotFoundError, type MutableRepository, type RequestContext } from '@relaygrid/contracts';
import {
  dedupeNewestWins,
  rankMatches,
  type Carrier,
  type Load,
  type MatchCandidate,
  type MatchContext,
  type MatchResult,
  type ScoringWeights,
  type TruckAvailability,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import type { ModelGateway } from '@relaygrid/ai-gateway';
import { authorize } from './authorize';
import { buildMatchExplainer } from './ai-seams';
import { audit, type ServiceDeps } from './service-context';

export interface MatchingServiceDeps extends ServiceDeps {
  loads: MutableRepository<Load>;
  carriers: MutableRepository<Carrier>;
  availability: MutableRepository<TruckAvailability>;
  /**
   * Optional model gateway (Workstream G2.1). When wired, eligible matches get a
   * one-sentence natural-language explanation (spec §4.7). Matching itself stays
   * fully deterministic — the model never affects eligibility or rank, and a
   * model outage is swallowed (explanations are advisory).
   */
  ai?: ModelGateway;
}

export interface MatchingOptions {
  freshnessMaxAgeMs?: number;
  maxRiskScore?: number;
  weights?: ScoringWeights;
  /**
   * Optional natural-language explainer (spec §4.7). Wired to the ai-gateway's
   * structured output at the composition root; matching itself stays fully
   * deterministic (the LLM never affects eligibility or rank — plan Epic 1.5).
   */
  explain?: (inputs: Record<string, unknown>) => Promise<string>;
}

/**
 * Matching engine service (spec §13 / plan Epic 1.5). Retrieves candidates,
 * runs the deterministic ten-stage pipeline in the domain, and emits a
 * `match.generated` event. Explanations are the only place a model is consulted.
 */
export class MatchingService {
  constructor(private readonly deps: MatchingServiceDeps) {}

  async generate(
    ctx: RequestContext,
    loadId: string,
    options: MatchingOptions = {},
  ): Promise<MatchResult[]> {
    return withSpan('MatchingService.generate', async () => {
      authorize(ctx, 'matching:run', ctx.tenantId);
      const load = await this.deps.loads.findById(ctx, loadId);
      if (!load) throw new NotFoundError(`load ${loadId} not found`);

      const carriers = await this.deps.carriers.list(ctx);
      const carriersById = new Map(carriers.map((c) => [c.id, c]));
      const availabilities = dedupeNewestWins(await this.deps.availability.list(ctx));

      const candidates: MatchCandidate[] = [];
      for (const availability of availabilities) {
        const carrier = carriersById.get(availability.carrierId);
        if (carrier) candidates.push({ carrier, availability });
      }

      const matchCtx: MatchContext = {
        nowMs: this.deps.clock.now().getTime(),
        freshnessMaxAgeMs: options.freshnessMaxAgeMs ?? 4 * 60 * 60 * 1000,
        maxRiskScore: options.maxRiskScore ?? 0.6,
        weights: options.weights,
      };
      const results = rankMatches(load, candidates, matchCtx);

      // Wire the AI explainer (§4.7): an explicit per-call explainer wins; else
      // the composition-root gateway, if present. Deterministic ranking is done.
      const explain =
        options.explain ?? (this.deps.ai ? buildMatchExplainer(this.deps.ai, ctx.tenantId) : undefined);
      if (explain) {
        for (const result of results.filter((r) => r.eligible)) {
          try {
            result.explanationInputs.explanation = await explain(result.explanationInputs);
          } catch {
            // Explanation is advisory; never block matching on the model.
          }
        }
      }

      const eligible = results.filter((r) => r.eligible).length;
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'match.generated',
          aggregateId: loadId,
          aggregateType: 'load',
          payload: { candidates: results.length, eligible },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'match.generate',
        resourceType: 'load',
        resourceId: loadId,
        outcome: 'success',
        metadata: { candidates: results.length, eligible },
      });
      return results;
    });
  }
}
