import {
  NotFoundError,
  type MutableRepository,
  type Repository,
  type RequestContext,
} from '@relaygrid/contracts';
import {
  applyTrackingEvent,
  createExceptionCase,
  createShipment,
  createTrackingEvent,
  detectTrackingExceptions,
  resolveExceptionCase,
  type ExceptionCase,
  type ExceptionCaseStatus,
  type ExceptionFinding,
  type Shipment,
  type ShipmentStatus,
  type TrackingEvent,
  type TrackingSignals,
  type TrackingSource,
  type TrackingEventType,
} from '@relaygrid/domain';
import type { GeoPoint } from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { CircuitBreaker, type TelematicsProvider } from '@relaygrid/providers';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';

export interface TrackingServiceDeps extends ServiceDeps {
  shipments: MutableRepository<Shipment>;
  trackingEvents: Repository<TrackingEvent>;
  exceptions: MutableRepository<ExceptionCase>;
  /** Real ELD/GPS position feed (Workstream G2.8). Absent ⇒ API-asserted only. */
  telematics?: TelematicsProvider;
}

export interface StartShipmentInput {
  loadId: string;
  bookingId: string;
  carrierId: string;
  eta?: string | null;
}

export interface RecordEventInput {
  shipmentId: string;
  type: TrackingEventType;
  source: TrackingSource;
  assertedStatus?: ShipmentStatus | null;
  location?: GeoPoint | null;
  locationName?: string | null;
  accuracyMeters?: number | null;
  actorType?: TrackingEvent['actorType'];
  evidence?: string | null;
  confidence?: number;
  notes?: string | null;
  eta?: string | null;
}

/**
 * Shipment tracking (spec §20 / plan Phase 2). Owns the shipment lifecycle from
 * booking to delivery. A shipment is created at booking (the §19.1 step-14
 * handoff), advanced only by validated tracking events through the domain state
 * machine, and continuously screened for exceptions (§20.4). A detected exception
 * opens a case, emits an alert, and kicks off the durable tracking-exception
 * workflow (§27.3). No status ever moves except through a legal transition.
 */
export class TrackingService {
  private readonly breaker = new CircuitBreaker();
  constructor(private readonly deps: TrackingServiceDeps) {}

  /**
   * Poll the telematics/ELD feed for a shipment's external ref and record each
   * returned GPS fix as a real `location_update` tracking event (Workstream G2.8),
   * replacing API-asserted positions. Circuit-broken; returns the number of
   * positions recorded. No-op when no telematics provider is wired.
   */
  async pollTelematics(
    ctx: RequestContext,
    shipmentId: string,
    trackingRef: string,
  ): Promise<{ recorded: number }> {
    return withSpan('TrackingService.pollTelematics', async () => {
      authorize(ctx, 'tracking:manage', ctx.tenantId);
      if (!this.deps.telematics) return { recorded: 0 };
      const shipment = await this.requireShipment(ctx, shipmentId);
      const positions = await this.breaker.execute(() =>
        (this.deps.telematics as TelematicsProvider).positions([trackingRef]),
      );
      let recorded = 0;
      for (const p of positions) {
        await this.recordEvent(ctx, {
          shipmentId: shipment.id,
          type: 'location_update',
          source: 'telematics',
          location: { lat: p.lat, lng: p.lng },
          actorType: 'system',
          notes: p.speedMph != null ? `telematics fix @ ${p.speedMph} mph` : 'telematics fix',
        });
        recorded += 1;
      }
      return { recorded };
    });
  }

  /** Start tracking a booked shipment. Idempotent per booking (§19.1 step 14). */
  async startShipment(ctx: RequestContext, input: StartShipmentInput): Promise<{ shipmentId: string; replayed: boolean }> {
    return withSpan('TrackingService.startShipment', async () => {
      authorize(ctx, 'tracking:manage', ctx.tenantId);
      const { value, replayed } = await this.deps.idempotency.remember(
        ctx.tenantId,
        `shipment-${input.bookingId}`,
        async () => {
          const shipment = createShipment({
            id: this.deps.ids.uuid(),
            tenantId: ctx.tenantId,
            loadId: input.loadId,
            bookingId: input.bookingId,
            carrierId: input.carrierId,
            eta: input.eta,
            now: this.deps.clock.now().toISOString(),
          });
          await this.deps.shipments.insert(ctx, shipment);
          await this.deps.events.publish(
            buildEnvelope(this.deps.ids, this.deps.clock, {
              ctx,
              type: 'shipment.created',
              aggregateId: shipment.id,
              aggregateType: 'shipment',
              payload: { loadId: input.loadId, bookingId: input.bookingId, carrierId: input.carrierId },
            }),
          );
          await audit(this.deps, ctx, {
            action: 'shipment.start',
            resourceType: 'shipment',
            resourceId: shipment.id,
            outcome: 'success',
            metadata: { loadId: input.loadId, bookingId: input.bookingId },
          });
          return { shipmentId: shipment.id };
        },
      );
      return { ...value, replayed };
    });
  }

  /**
   * Record a tracking event and apply it to the shipment (§20.3). Location events
   * refresh position; status events advance the lifecycle through a legal
   * transition (an illegal move throws InvalidTransitionError). The event is
   * persisted as immutable evidence and the shipment updated under an optimistic
   * version check.
   */
  async recordEvent(ctx: RequestContext, input: RecordEventInput): Promise<Shipment> {
    return withSpan('TrackingService.recordEvent', async () => {
      authorize(ctx, 'tracking:manage', ctx.tenantId);
      const shipment = await this.requireShipment(ctx, input.shipmentId);
      const nowIso = this.deps.clock.now().toISOString();

      const event = createTrackingEvent({
        id: this.deps.ids.uuid(),
        tenantId: ctx.tenantId,
        shipmentId: shipment.id,
        type: input.type,
        assertedStatus: input.assertedStatus ?? null,
        occurredAt: nowIso,
        source: input.source,
        location: input.location ?? null,
        locationName: input.locationName ?? null,
        accuracyMeters: input.accuracyMeters ?? null,
        actorType: input.actorType ?? (ctx.actorType === 'user' ? 'user' : ctx.actorType),
        actorId: ctx.userId,
        evidence: input.evidence ?? null,
        confidence: input.confidence,
        notes: input.notes ?? null,
      });

      // Throws InvalidTransitionError on an illegal status move — deterministic.
      const next = applyTrackingEvent(shipment, event, nowIso);
      if (input.eta !== undefined) next.eta = input.eta;
      const saved = await this.deps.shipments.update(ctx, next, shipment.version);
      await this.deps.trackingEvents.insert(ctx, event);

      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'shipment.tracked',
          aggregateId: shipment.id,
          aggregateType: 'shipment',
          payload: { eventType: event.type, source: event.source, status: saved.status },
        }),
      );
      if (saved.status !== shipment.status) {
        await this.deps.events.publish(
          buildEnvelope(this.deps.ids, this.deps.clock, {
            ctx,
            type: 'shipment.status_changed',
            aggregateId: shipment.id,
            aggregateType: 'shipment',
            payload: { from: shipment.status, to: saved.status },
          }),
        );
      }
      await audit(this.deps, ctx, {
        action: 'shipment.track',
        resourceType: 'shipment',
        resourceId: shipment.id,
        outcome: 'success',
        metadata: { eventType: event.type, source: event.source, from: shipment.status, to: saved.status },
      });
      return saved;
    });
  }

  /**
   * Screen a shipment for exceptions from measurable signals (§20.4). Each finding
   * opens a case (§20.5), emits an alert, and starts the durable
   * tracking-exception workflow. Returns the findings so a caller/dashboard can
   * react immediately.
   */
  async checkExceptions(
    ctx: RequestContext,
    shipmentId: string,
    signals: Omit<TrackingSignals, 'nowMs'> & { nowMs?: number },
  ): Promise<{ findings: ExceptionFinding[]; caseIds: string[] }> {
    return withSpan('TrackingService.checkExceptions', async () => {
      authorize(ctx, 'tracking:manage', ctx.tenantId);
      const shipment = await this.requireShipment(ctx, shipmentId);
      const findings = detectTrackingExceptions({
        ...signals,
        nowMs: signals.nowMs ?? this.deps.clock.now().getTime(),
      });
      const caseIds: string[] = [];
      for (const finding of findings) {
        const exceptionCase = createExceptionCase({
          id: this.deps.ids.uuid(),
          tenantId: ctx.tenantId,
          shipmentId: shipment.id,
          loadId: shipment.loadId,
          finding,
          now: this.deps.clock.now().toISOString(),
        });
        await this.deps.exceptions.insert(ctx, exceptionCase);
        caseIds.push(exceptionCase.id);
        await this.deps.events.publish(
          buildEnvelope(this.deps.ids, this.deps.clock, {
            ctx,
            type: 'shipment.exception_detected',
            aggregateId: shipment.id,
            aggregateType: 'shipment',
            payload: { caseId: exceptionCase.id, type: finding.type, severity: finding.severity },
          }),
        );
        await this.deps.workflows.start(
          'trackingExceptionWorkflow',
          { shipmentId: shipment.id, caseId: exceptionCase.id, type: finding.type },
          { workflowId: `tracking-exc-${exceptionCase.id}`, tenantId: ctx.tenantId, correlationId: ctx.correlationId },
        );
        await audit(this.deps, ctx, {
          action: 'shipment.exception',
          resourceType: 'shipment',
          resourceId: shipment.id,
          outcome: 'failure',
          reason: finding.type,
          metadata: { caseId: exceptionCase.id, severity: finding.severity },
        });
      }
      return { findings, caseIds };
    });
  }

  /** Acknowledge / resolve / escalate an exception case (§20.5). */
  async resolveException(
    ctx: RequestContext,
    caseId: string,
    input: { status: Extract<ExceptionCaseStatus, 'acknowledged' | 'resolved' | 'escalated'>; resolution?: string },
  ): Promise<ExceptionCase> {
    authorize(ctx, 'tracking:manage', ctx.tenantId);
    const current = await this.deps.exceptions.findById(ctx, caseId);
    if (!current) throw new NotFoundError(`exception case ${caseId} not found`);
    // resolveExceptionCase throws ConflictError (→409) on a re-decide.
    const decided = resolveExceptionCase(current, {
      status: input.status,
      by: ctx.userId,
      now: this.deps.clock.now().toISOString(),
      resolution: input.resolution,
    });
    await this.deps.exceptions.update(ctx, decided, current.version);
    await this.deps.events.publish(
      buildEnvelope(this.deps.ids, this.deps.clock, {
        ctx,
        type: 'shipment.exception_resolved',
        aggregateId: decided.shipmentId,
        aggregateType: 'shipment',
        payload: { caseId: decided.id, status: decided.status },
      }),
    );
    await audit(this.deps, ctx, {
      action: 'shipment.exception_resolve',
      resourceType: 'shipment',
      resourceId: decided.shipmentId,
      outcome: 'success',
      metadata: { caseId: decided.id, status: decided.status },
    });
    return decided;
  }

  async getShipment(ctx: RequestContext, id: string): Promise<Shipment | null> {
    authorize(ctx, 'tracking:read', ctx.tenantId);
    return this.deps.shipments.findById(ctx, id);
  }

  async listShipments(ctx: RequestContext): Promise<Shipment[]> {
    authorize(ctx, 'tracking:read', ctx.tenantId);
    return this.deps.shipments.list(ctx);
  }

  async shipmentForLoad(ctx: RequestContext, loadId: string): Promise<Shipment | null> {
    authorize(ctx, 'tracking:read', ctx.tenantId);
    return (await this.deps.shipments.list(ctx)).find((s) => s.loadId === loadId) ?? null;
  }

  /** The tracking timeline for a shipment, oldest-first (spec §41 shipment timeline). */
  async listEvents(ctx: RequestContext, shipmentId: string): Promise<TrackingEvent[]> {
    authorize(ctx, 'tracking:read', ctx.tenantId);
    return (await this.deps.trackingEvents.list(ctx))
      .filter((e) => e.shipmentId === shipmentId)
      .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  }

  async listExceptions(ctx: RequestContext, filter: { status?: ExceptionCaseStatus } = {}): Promise<ExceptionCase[]> {
    authorize(ctx, 'tracking:read', ctx.tenantId);
    const all = await this.deps.exceptions.list(ctx);
    const rows = filter.status ? all.filter((c) => c.status === filter.status) : all;
    return rows.sort((a, b) => a.detectedAt.localeCompare(b.detectedAt));
  }

  private async requireShipment(ctx: RequestContext, id: string): Promise<Shipment> {
    const s = await this.deps.shipments.findById(ctx, id);
    if (!s) throw new NotFoundError(`shipment ${id} not found`);
    return s;
  }
}
