import { NotFoundError, type Repository, type RequestContext } from '@relaygrid/contracts';
import {
  canContact,
  detectEscalations,
  initialState,
  type BusinessHours,
  type CampaignState,
  type Load,
  type MatchResult,
  type NegotiationPolicy,
  type NegotiationState,
  type ReviewRequest,
} from '@relaygrid/domain';
import { DoubleBookingError, ReservationConflictError } from '@relaygrid/domain';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';
import type { LoadService } from './load-service';
import type { MatchingService } from './matching-service';
import type { NegotiationService } from './negotiation-service';
import type { BookingService } from './booking-service';

/**
 * A stand-in for the outbound voice agent (plan Epic 1.7): given the broker's
 * current offer, it returns the carrier's asking rate in cents, or null for
 * no-answer/decline. In production the voice-service supplies this via
 * schema-validated call extraction (§26.3); here it makes the cover-load
 * workflow deterministically testable without telephony.
 */
export interface CarrierResponder {
  quote(input: {
    carrierId: string;
    availabilityId: string;
    loadId: string;
    brokerOfferCents: number;
    round: number;
  }): number | null;
}

export interface CoverLoadOptions {
  responder: CarrierResponder;
  brokerName?: string;
  businessHours?: BusinessHours;
  maxCounters?: number;
  maxAutonomousIncrementCents?: number;
  humanApprovalThresholdCents?: number;
  freshnessMaxAgeMs?: number;
  waveSize?: number;
}

export interface CoverLoadResult {
  loadId: string;
  status: 'booked' | 'escalated' | 'no_coverage';
  bookingId: string | null;
  matchesConsidered: number;
  contacted: number;
  escalations: string[];
}

export interface CoverLoadDeps extends ServiceDeps {
  loadService: LoadService;
  matchingService: MatchingService;
  negotiationService: NegotiationService;
  bookingService: BookingService;
  reviews: Repository<ReviewRequest>;
}

const OPEN_24_7: BusinessHours = {
  timezoneOffsetMinutes: 0,
  startHour: 0,
  endHour: 24,
  days: [0, 1, 2, 3, 4, 5, 6],
};

/**
 * The cover-load workflow (spec §27.3 / plan Epic 1.11): validate load → generate
 * candidates → outreach (with §14.3 protections) → negotiate within policy →
 * reserve → book exactly one carrier → escalate exceptions to a human. This is
 * the orchestration a Temporal `coverLoadWorkflow` invokes via activities; it is
 * fully deterministic and testable in-process, satisfying the §43 MVP flow.
 */
export class CoverLoadOrchestrator {
  constructor(private readonly deps: CoverLoadDeps) {}

  async cover(
    ctx: RequestContext,
    loadId: string,
    options: CoverLoadOptions,
  ): Promise<CoverLoadResult> {
    return withSpan('CoverLoadOrchestrator.cover', async () => {
      authorize(ctx, 'loads:book', ctx.tenantId);
      const hours = options.businessHours ?? OPEN_24_7;
      const now = this.deps.clock.now();
      const escalations: string[] = [];

      let load = await this.deps.loadService.get(ctx, loadId);
      if (!load) throw new NotFoundError(`load ${loadId} not found`);

      // Drive the lifecycle to a matching-capable state.
      load = await this.advanceTo(ctx, load, 'matching');
      const matches = await this.deps.matchingService.generate(ctx, loadId, {
        freshnessMaxAgeMs: options.freshnessMaxAgeMs,
      });
      const eligible = matches.filter((m) => m.eligible);
      load = await this.advanceTo(ctx, load, 'sourcing');
      load = await this.advanceTo(ctx, load, 'negotiating');

      const campaign: CampaignState = {
        contacted: new Set(),
        negotiatingAvailabilities: new Set(),
        attempts: 0,
        loadBooked: false,
        loadCancelled: false,
        paused: false,
      };

      let contacted = 0;
      for (const match of eligible) {
        const contact = canContact(
          {
            carrierId: match.carrierId,
            availabilityId: match.availabilityId,
            blocked: false,
            optedOut: false,
          },
          campaign,
          hours,
          now,
        );
        if (!contact.allowed) continue;

        campaign.contacted.add(match.carrierId);
        campaign.negotiatingAvailabilities.add(match.availabilityId);
        campaign.attempts += 1;
        contacted += 1;

        const outcome = await this.negotiateAndBook(ctx, load, match, options, escalations);
        campaign.negotiatingAvailabilities.delete(match.availabilityId);
        if (outcome) {
          await audit(this.deps, ctx, {
            action: 'coverload.complete',
            resourceType: 'load',
            resourceId: loadId,
            outcome: 'success',
            metadata: { bookingId: outcome, contacted },
          });
          return {
            loadId,
            status: 'booked',
            bookingId: outcome,
            matchesConsidered: eligible.length,
            contacted,
            escalations,
          };
        }
      }

      const status = escalations.length > 0 ? 'escalated' : 'no_coverage';
      await audit(this.deps, ctx, {
        action: 'coverload.complete',
        resourceType: 'load',
        resourceId: loadId,
        outcome: escalations.length > 0 ? 'failure' : 'success',
        reason: status,
        metadata: { contacted, escalations },
      });
      return { loadId, status, bookingId: null, matchesConsidered: eligible.length, contacted, escalations };
    });
  }

  /**
   * Negotiate one candidate to acceptance and book it. Returns the bookingId on
   * success, or null if the candidate declined, escalated, or lost the truck to
   * a concurrent booking.
   */
  private async negotiateAndBook(
    ctx: RequestContext,
    load: Load,
    match: MatchResult,
    options: CoverLoadOptions,
    escalations: string[],
  ): Promise<string | null> {
    const policy: NegotiationPolicy = {
      openingOfferCents: match.recommendedOffer.cents,
      targetCents: load.targetRate.cents,
      maxApprovedCents: load.maxRate.cents,
      maxAutonomousIncrementCents:
        options.maxAutonomousIncrementCents ??
        Math.max(1, Math.round((load.maxRate.cents - load.targetRate.cents) / 3)),
      maxCounters: options.maxCounters ?? 3,
      humanApprovalThresholdCents: options.humanApprovalThresholdCents ?? load.maxRate.cents,
    };
    let state: NegotiationState = { ...initialState(policy), status: 'initial_offer_sent' };

    for (let round = 0; round <= policy.maxCounters + 1; round += 1) {
      const ask = options.responder.quote({
        carrierId: match.carrierId,
        availabilityId: match.availabilityId,
        loadId: load.id,
        brokerOfferCents: state.lastBrokerOfferCents,
        round,
      });
      if (ask === null) return null; // no answer / declined

      // Rate-authority escalation trigger (§24.1) mirrors the policy decision.
      const triggers = detectEscalations({ askCents: ask, maxApprovedCents: policy.maxApprovedCents });

      const { decision, state: nextState } = await this.deps.negotiationService.negotiate(ctx, {
        loadId: load.id,
        availabilityId: match.availabilityId,
        policy,
        state,
        carrierAskCents: ask,
        channel: 'voice',
      });
      state = nextState;

      if (decision.type === 'accept') {
        return this.tryBook(ctx, load, match, decision.rateCents, options);
      }
      if (decision.type === 'escalate') {
        await this.raiseReview(ctx, load, triggers.length ? triggers : ['rate_exceeds_authority'], {
          carrierId: match.carrierId,
          availabilityId: match.availabilityId,
          carrierAskCents: ask,
        });
        escalations.push(decision.reason);
        return null;
      }
      if (decision.type === 'reject') return null;
      // decision.type === 'counter' → loop with the new broker offer.
    }
    return null;
  }

  private async tryBook(
    ctx: RequestContext,
    load: Load,
    match: MatchResult,
    rateCents: number,
    options: CoverLoadOptions,
  ): Promise<string | null> {
    try {
      const result = await this.deps.bookingService.book(ctx, {
        loadId: load.id,
        availabilityId: match.availabilityId,
        carrierId: match.carrierId,
        carrierName: String(match.explanationInputs.carrierName ?? match.carrierId),
        carrierMc: '',
        brokerName: options.brokerName ?? 'RelayGrid Broker',
        agreedRateCents: rateCents,
        idempotencyKey: `cover-${load.id}-${match.availabilityId}`,
        freshnessMaxAgeMs: options.freshnessMaxAgeMs,
      });
      return result.bookingId;
    } catch (err) {
      // Lost the truck to a concurrent booking, or it went stale — move on.
      if (err instanceof DoubleBookingError || err instanceof ReservationConflictError) {
        return null;
      }
      throw err;
    }
  }

  private async raiseReview(
    ctx: RequestContext,
    load: Load,
    triggers: ReviewRequest['triggers'],
    context: Record<string, unknown>,
  ): Promise<void> {
    const review: ReviewRequest = {
      id: this.deps.ids.uuid(),
      tenantId: ctx.tenantId,
      kind: 'rate_approval',
      loadId: load.id,
      triggers,
      status: 'pending',
      requestedAt: this.deps.clock.now().toISOString(),
      decidedAt: null,
      decidedBy: null,
      context,
    };
    await this.deps.reviews.insert(ctx, review);
  }

  private async advanceTo(ctx: RequestContext, load: Load, to: Load['status']): Promise<Load> {
    if (load.status === to) return load;
    return this.deps.loadService.transition(ctx, load.id, to);
  }
}
