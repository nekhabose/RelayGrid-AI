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
import type { EmailProvider, SmsProvider, TelephonyProvider } from '@relaygrid/providers';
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
  /** The `From` number for outbound calls + SMS follow-ups (Twilio). */
  messagingFrom?: string;
  /** Sends the load-detail follow-up when the carrier asks for it by SMS. */
  sms?: SmsProvider;
  /** Sends the load-detail follow-up when the carrier asks for it by email. */
  emailProvider?: EmailProvider;
  /** The `From` address for email follow-ups. */
  emailFrom?: string;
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
  /** True when a load-detail follow-up was dispatched (SMS/email). */
  followUpSent: boolean;
}

/** Humanize an equipment code for speech, e.g. `dry_van` → `dry van`. */
function equipmentLabel(equipment: string): string {
  return equipment.replace(/_/g, ' ');
}

/** Resolve the best phone to dial: the dispatch contact, else the first with a number. */
function dispatchPhone(carrier: Carrier | undefined): string | null {
  if (!carrier) return null;
  const dispatch = carrier.contacts.find((c) => c.role === 'dispatch' && c.phone);
  return (dispatch ?? carrier.contacts.find((c) => c.phone))?.phone ?? null;
}

/** Resolve the best email for a follow-up: the dispatch contact, else the first with one. */
function dispatchEmail(carrier: Carrier | undefined): string | null {
  if (!carrier) return null;
  const dispatch = carrier.contacts.find((c) => c.role === 'dispatch' && c.email);
  return (dispatch ?? carrier.contacts.find((c) => c.email))?.email ?? null;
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

      const carrier = await this.deps.carriers.findById(ctx, call.carrierId);

      // Honor an opt-out (§17): emit the canonical consent signal so downstream
      // messaging suppresses this contact. Terminal — never follow up.
      if (signal.optedOut) {
        await this.recordOptOut(ctx, call, carrier, extraction.followUpContact);
      }

      // Deliver the load details on the channel the carrier asked for.
      let followUpSent = false;
      if (!signal.optedOut) {
        followUpSent = await this.sendFollowUp(ctx, call, carrier, extraction);
      }

      await audit(this.deps, ctx, {
        action: 'voice.availability_call.settle',
        resourceType: 'carrier_call',
        resourceId: call.id,
        outcome: 'success',
        metadata: { outcome: extraction.outcome, viable: signal.viable, followUpSent },
      });

      return { callId: call.id, outcome: extraction.outcome, signal, followUpSent };
    });
  }

  /**
   * Send the load-detail follow-up on the channel the carrier requested (§17).
   * Only fires for a carrier who is still engaged (interested / callback) and
   * gave, or has on file, a usable address. Best-effort: a provider failure is
   * logged and never fails the webhook settle.
   */
  private async sendFollowUp(
    ctx: RequestContext,
    call: CarrierCall,
    carrier: Carrier | null,
    extraction: AvailabilityCallExtraction,
  ): Promise<boolean> {
    const channel = extraction.followUpChannel;
    const engaged = extraction.outcome === 'interested' || extraction.outcome === 'callback_requested';
    if (!engaged || (channel !== 'sms' && channel !== 'email')) return false;

    const load = await this.deps.loads.findById(ctx, call.loadId);
    if (!load) return false;

    try {
      if (channel === 'sms' && this.deps.sms && this.deps.messagingFrom) {
        const to = extraction.followUpContact ?? dispatchPhone(carrier ?? undefined);
        if (!to) return false;
        await this.deps.sms.send({
          to,
          from: this.deps.messagingFrom,
          body: this.smsBody(load),
          correlationId: call.correlationId,
        });
        await this.publishFollowUp(ctx, call, 'sms');
        return true;
      }
      if (channel === 'email' && this.deps.emailProvider && this.deps.emailFrom) {
        const to = extraction.followUpContact ?? dispatchEmail(carrier ?? undefined);
        if (!to) return false;
        await this.deps.emailProvider.send({
          to,
          from: this.deps.emailFrom,
          subject: `RelayGrid load ${load.reference} — ${load.pickup.city} to ${load.delivery.city}`,
          body: this.emailBody(load),
          correlationId: call.correlationId,
        });
        await this.publishFollowUp(ctx, call, 'email');
        return true;
      }
    } catch (err) {
      this.deps.logger.warn('availability-call follow-up failed', {
        callId: call.id,
        channel,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return false;
  }

  private async publishFollowUp(ctx: RequestContext, call: CarrierCall, channel: 'sms' | 'email'): Promise<void> {
    await this.deps.events.publish(
      buildEnvelope(this.deps.ids, this.deps.clock, {
        ctx,
        type: channel === 'sms' ? 'message.sent' : 'email.sent',
        aggregateId: call.id,
        aggregateType: 'carrier_call',
        payload: { loadId: call.loadId, carrierId: call.carrierId, channel, kind: 'availability_followup' },
      }),
    );
  }

  private async recordOptOut(
    ctx: RequestContext,
    call: CarrierCall,
    carrier: Carrier | null,
    statedContact: string | null,
  ): Promise<void> {
    const contact = statedContact ?? dispatchPhone(carrier ?? undefined) ?? call.carrierId;
    await this.deps.events.publish(
      buildEnvelope(this.deps.ids, this.deps.clock, {
        ctx,
        type: 'message.opted_out',
        aggregateId: call.id,
        aggregateType: 'carrier_call',
        payload: { carrierId: call.carrierId, contact, source: 'voice' },
      }),
    );
    await audit(this.deps, ctx, {
      action: 'voice.availability_call.opt_out',
      resourceType: 'carrier_call',
      resourceId: call.id,
      outcome: 'success',
      metadata: { carrierId: call.carrierId },
    });
  }

  private smsBody(load: Load): string {
    return (
      `RelayGrid load ${load.reference}: ${equipmentLabel(load.equipment)} ` +
      `${load.pickup.city}, ${load.pickup.state} → ${load.delivery.city}, ${load.delivery.state}, ` +
      `pickup ${load.pickup.windowStart.slice(0, 10)}. Reply YES to confirm or STOP to opt out.`
    );
  }

  private emailBody(load: Load): string {
    return [
      `Thanks for taking our call. Here are the details for load ${load.reference}:`,
      '',
      `Equipment: ${equipmentLabel(load.equipment)}`,
      `Lane: ${load.pickup.city}, ${load.pickup.state} → ${load.delivery.city}, ${load.delivery.state}`,
      `Pickup window: ${load.pickup.windowStart} — ${load.pickup.windowEnd}`,
      `Delivery window: ${load.delivery.windowStart} — ${load.delivery.windowEnd}`,
      `Commodity: ${load.commodity} (${load.weightLbs.toLocaleString()} lbs)`,
      '',
      'Reply to this email to confirm and we will send a rate confirmation.',
    ].join('\n');
  }

  /**
   * Production step-0 screen for `CoverLoadOrchestrator.availabilityScreen`: the
   * coverage signal from this carrier's most recent completed availability call
   * for the load, or null if none exists yet. Lets cover-load skip carriers who
   * already declined without any synchronous telephony.
   */
  async screenFor(
    ctx: RequestContext,
    input: { carrierId: string; loadId: string },
  ): Promise<CoverageSignal | null> {
    authorize(ctx, 'voice:manage', ctx.tenantId);
    const all = await this.deps.carrierCalls.list(ctx);
    const latest = all
      .filter((c) => c.loadId === input.loadId && c.carrierId === input.carrierId && c.extraction)
      .sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? ''))[0];
    return latest?.extraction ? reduceToCoverageSignal(latest.extraction) : null;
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
