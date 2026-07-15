import type { RequestContext } from '@relaygrid/contracts';
import {
  applyDecision,
  decideCounter,
  type NegotiationDecision,
  type NegotiationPolicy,
  type NegotiationState,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';

export type NegotiationServiceDeps = ServiceDeps;

export interface NegotiateInput {
  loadId: string;
  availabilityId: string;
  policy: NegotiationPolicy;
  state: NegotiationState;
  carrierAskCents: number;
  /** Optional LLM-proposed counter; policy validates/overrides it (§26.7). */
  modelProposalCents?: number;
  channel: 'voice' | 'email' | 'sms' | 'manual';
  conversationRef?: string;
}

export interface NegotiateResult {
  decision: NegotiationDecision;
  state: NegotiationState;
}

/**
 * Negotiation engine service (spec §18 / plan Epic 1.8). The decision is made by
 * the deterministic domain policy; this service records the full §18.5
 * negotiation audit (actor, offer, previous offer, policy, model recommendation,
 * outcome) and emits the corresponding offer event. LLM output is advisory only.
 */
export class NegotiationService {
  constructor(private readonly deps: NegotiationServiceDeps) {}

  async negotiate(ctx: RequestContext, input: NegotiateInput): Promise<NegotiateResult> {
    return withSpan('NegotiationService.negotiate', async () => {
      authorize(ctx, 'negotiation:manage', ctx.tenantId);
      const decision = decideCounter(
        input.policy,
        input.state,
        input.carrierAskCents,
        input.modelProposalCents,
      );
      const nextState = applyDecision(input.state, input.carrierAskCents, decision);

      const eventType =
        decision.type === 'accept' ? 'offer.accepted' : decision.type === 'counter' ? 'offer.countered' : 'offer.submitted';
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: eventType,
          aggregateId: input.availabilityId,
          aggregateType: 'negotiation',
          payload: {
            loadId: input.loadId,
            decision: decision.type,
            rateCents: 'rateCents' in decision ? decision.rateCents : null,
            carrierAskCents: input.carrierAskCents,
          },
        }),
      );

      // §18.5 negotiation audit — every field the spec enumerates.
      await audit(this.deps, ctx, {
        action: 'negotiation.decide',
        resourceType: 'negotiation',
        resourceId: input.availabilityId,
        outcome: 'success',
        metadata: {
          loadId: input.loadId,
          decision: decision.type,
          offerCents: 'rateCents' in decision ? decision.rateCents : null,
          previousOfferCents: input.state.lastBrokerOfferCents,
          carrierAskCents: input.carrierAskCents,
          policyMaxApprovedCents: input.policy.maxApprovedCents,
          modelRecommendationCents: input.modelProposalCents ?? null,
          channel: input.channel,
          conversationRef: input.conversationRef ?? null,
          reason: decision.reason,
        },
      });

      return { decision, state: nextState };
    });
  }
}
