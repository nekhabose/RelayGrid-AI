import { NotFoundError, ValidationError, type MutableRepository, type RequestContext } from '@relaygrid/contracts';
import {
  AvailabilityCallExtractionSchema,
  attachProviderCall,
  createCarrierCall,
  reduceToCoverageSignal,
  recordCallOutcome,
  type AvailabilityCallExtraction,
  type Carrier,
  type CarrierCall,
  type CoverageSignal,
  type Load,
} from '@relaygrid/domain';
import type { TelephonyProvider } from '@relaygrid/providers';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';
import type { LoadContext } from './availability-call-dialogue';

/**
 * Use case 1 — the carrier availability call (spec §15, §27.3). This service owns
 * the two ends of the call that live inside the API: `initiate` places the
 * outbound call (via the telephony provider) and records an `initiated`
 * `CarrierCall`; `settle` takes the schema-validated extraction back from the
 * voice-service webhook, records the outcome, and derives the coverage signal.
 * `context` hands the voice-service the load facts it needs to ground the
 * conversation. The model never decides anything here — it only supplies the
 * validated extraction, which this service re-validates as untrusted input.
 */
export interface AvailabilityCallServiceDeps extends ServiceDeps {
  carrierCalls: MutableRepository<CarrierCall>;
  carriers: MutableRepository<Carrier>;
  loads: MutableRepository<Load>;
  /** Present only when Twilio is wired; absent → the call is recorded, not dialed. */
  telephony?: TelephonyProvider;
  /** The `From` number for outbound calls (Twilio). */
  messagingFrom?: string;
}

export interface InitiateCallInput {
  loadId: string;
  carrierId: string;
  availabilityId?: string | null;
  brokerName?: string;
}

export interface InitiateCallResult {
  callId: string;
  correlationId: string;
  status: CarrierCall['status'];
  dialed: boolean;
}

export interface CallContext {
  carrierCallId: string;
  tenantId: string;
  load: LoadContext;
}

export interface SettleCallResult {
  callId: string;
  outcome: AvailabilityCallExtraction['outcome'];
  signal: CoverageSignal;
}

/** Humanize an equipment code for speech, e.g. `dry_van` → `dry van`. */
function equipmentLabel(equipment: string): string {
  return equipment.replace(/_/g, ' ');
}

/** Resolve the best phone to dial: the dispatch contact, else the first with a number. */
function dispatchPhone(carrier: Carrier): string | null {
  const dispatch = carrier.contacts.find((c) => c.role === 'dispatch' && c.phone);
  return (dispatch ?? carrier.contacts.find((c) => c.phone))?.phone ?? null;
}

export class AvailabilityCallService {
  constructor(private readonly deps: AvailabilityCallServiceDeps) {}

  private buildLoadContext(load: Load, brokerName: string): LoadContext {
    return {
      brokerName,
      equipmentLabel: equipmentLabel(load.equipment),
      originCity: load.pickup.city,
      originState: load.pickup.state,
      destinationCity: load.delivery.city,
      destinationState: load.delivery.state,
      pickupWhen: `on ${load.pickup.windowStart.slice(0, 10)}`,
    };
  }

  async initiate(ctx: RequestContext, input: InitiateCallInput): Promise<InitiateCallResult> {
    return withSpan('AvailabilityCallService.initiate', async () => {
      authorize(ctx, 'voice:manage', ctx.tenantId);
      const load = await this.deps.loads.findById(ctx, input.loadId);
      if (!load) throw new NotFoundError(`load ${input.loadId} not found`);
      const carrier = await this.deps.carriers.findById(ctx, input.carrierId);
      if (!carrier) throw new NotFoundError(`carrier ${input.carrierId} not found`);

      const correlationId = this.deps.ids.uuid();
      let call = createCarrierCall({
        id: this.deps.ids.uuid(),
        tenantId: ctx.tenantId,
        loadId: load.id,
        carrierId: carrier.id,
        availabilityId: input.availabilityId ?? null,
        correlationId,
        startedAt: this.deps.clock.now().toISOString(),
      });
      await this.deps.carrierCalls.insert(ctx, call);

      // Place the outbound call when telephony is wired and a number is known.
      const phone = dispatchPhone(carrier);
      let dialed = false;
      if (this.deps.telephony && phone && this.deps.messagingFrom) {
        const handle = await this.deps.telephony.placeCall({
          to: phone,
          from: this.deps.messagingFrom,
          correlationId,
        });
        const updated = attachProviderCall(call, handle.callId);
        await this.deps.carrierCalls.update(ctx, updated, call.version);
        call = updated;
        dialed = true;
      }

      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'carrier_call.initiated',
          aggregateId: call.id,
          aggregateType: 'carrier_call',
          payload: { loadId: load.id, carrierId: carrier.id, correlationId, dialed },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'voice.availability_call.initiate',
        resourceType: 'carrier_call',
        resourceId: call.id,
        outcome: 'success',
        metadata: { correlationId, dialed },
      });

      return { callId: call.id, correlationId, status: call.status, dialed };
    });
  }

  /** The load facts the voice-service needs, resolved from the call's correlation id. */
  async context(ctx: RequestContext, correlationId: string, brokerName = 'RelayGrid'): Promise<CallContext> {
    authorize(ctx, 'voice:manage', ctx.tenantId);
    const call = await this.findByCorrelation(ctx, correlationId);
    const load = await this.deps.loads.findById(ctx, call.loadId);
    if (!load) throw new NotFoundError(`load ${call.loadId} not found`);
    return { carrierCallId: call.id, tenantId: ctx.tenantId, load: this.buildLoadContext(load, brokerName) };
  }

  async settle(
    ctx: RequestContext,
    input: { correlationId: string; extraction: unknown },
  ): Promise<SettleCallResult> {
    return withSpan('AvailabilityCallService.settle', async () => {
      authorize(ctx, 'voice:manage', ctx.tenantId);
      // The voice-service is untrusted input: re-validate the extraction here.
      const parsed = AvailabilityCallExtractionSchema.safeParse(input.extraction);
      if (!parsed.success) {
        throw new ValidationError('invalid call extraction', [parsed.error.message]);
      }
      const extraction = parsed.data;
      const call = await this.findByCorrelation(ctx, input.correlationId);
      const settled = recordCallOutcome(call, extraction, this.deps.clock.now().toISOString());
      await this.deps.carrierCalls.update(ctx, settled, call.version);

      const signal = reduceToCoverageSignal(extraction);
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'carrier_call.completed',
          aggregateId: call.id,
          aggregateType: 'carrier_call',
          payload: {
            loadId: call.loadId,
            carrierId: call.carrierId,
            outcome: extraction.outcome,
            viable: signal.viable,
            optedOut: signal.optedOut,
          },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'voice.availability_call.settle',
        resourceType: 'carrier_call',
        resourceId: call.id,
        outcome: 'success',
        metadata: { outcome: extraction.outcome, viable: signal.viable },
      });

      return { callId: call.id, outcome: extraction.outcome, signal };
    });
  }

  /** Every call placed for a load, newest first — the console's history view. */
  async history(ctx: RequestContext, loadId: string): Promise<CarrierCall[]> {
    authorize(ctx, 'voice:manage', ctx.tenantId);
    const all = await this.deps.carrierCalls.list(ctx);
    return all
      .filter((c) => c.loadId === loadId)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  private async findByCorrelation(ctx: RequestContext, correlationId: string): Promise<CarrierCall> {
    const all = await this.deps.carrierCalls.list(ctx);
    const call = all.find((c) => c.correlationId === correlationId);
    if (!call) throw new NotFoundError(`no carrier call for correlation ${correlationId}`);
    return call;
  }
}
