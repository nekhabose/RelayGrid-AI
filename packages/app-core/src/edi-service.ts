import { ValidationError, type MutableRepository, type RequestContext } from '@relaygrid/contracts';
import {
  buildEdi990,
  cents,
  isEquipmentType,
  mapEdi204ToLoad,
  mapEdi214ToTracking,
  parseX12,
  type Edi204Load,
  type EdiStop,
  type Load,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { CircuitBreaker, type EdiTransport } from '@relaygrid/providers';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';
import type { LoadService } from './load-service';
import type { TrackingService } from './tracking-service';

export interface EdiServiceDeps extends ServiceDeps {
  loadService: LoadService;
  loads: MutableRepository<Load>;
  trackingService: TrackingService;
  /** VAN/AS2/SFTP transport (Workstream G2.8). Absent ⇒ HTTP-posted payloads only. */
  transport?: EdiTransport;
}

/** Rough US state centroids so an EDI 204 (which carries no lat/lng) still
 *  produces a geocoded, distance-computable load. A production connector would
 *  geocode the full facility address. */
const STATE_CENTROIDS: Record<string, { lat: number; lng: number }> = {
  IL: { lat: 40.0, lng: -89.0 },
  TX: { lat: 31.0, lng: -99.0 },
  CA: { lat: 37.0, lng: -120.0 },
  GA: { lat: 33.0, lng: -83.5 },
  NY: { lat: 43.0, lng: -75.0 },
  FL: { lat: 28.0, lng: -81.5 },
  OH: { lat: 40.4, lng: -82.8 },
  PA: { lat: 41.0, lng: -77.6 },
};
const US_CENTER = { lat: 39.5, lng: -98.35 };

export interface IngestTenderResult {
  interchangeControlNumber: string;
  loads: { loadId: string; shipmentId: string; reference: string; replayed: boolean }[];
}

export interface IngestStatusResult {
  statuses: {
    ediShipmentId: string;
    statusCode: string;
    mappedStatus: string | null;
    recorded: boolean;
    internalShipmentId: string | null;
  }[];
}

/**
 * EDI ingestion service (spec §25 / plan Phase 5). Parses X12 interchanges
 * deterministically (`parseX12` rejects a bad envelope rather than guessing),
 * maps 204 tenders to loads and 214 status messages to tracking events through
 * the same guarded services the rest of the platform uses, and builds 990
 * responses. Idempotent per interchange control number so a redelivered file
 * never double-creates a load. Gated by `edi:process`.
 */
export class EdiService {
  private readonly breaker = new CircuitBreaker();
  constructor(private readonly deps: EdiServiceDeps) {}

  /**
   * Drain the trading-partner mailbox over the real transport (spec §25 /
   * Workstream G2.8) and route each interchange through the same guarded ingest
   * used for HTTP-posted payloads: a 204 → tender, a 214 → status, decided by
   * which transaction set the parsed interchange carries. Circuit-broken; a
   * transport outage never stalls the caller. No-op when no transport is wired.
   */
  async pollTransport(ctx: RequestContext): Promise<{ received: number; tenders: number; statuses: number }> {
    return withSpan('EdiService.pollTransport', async () => {
      authorize(ctx, 'edi:process', ctx.tenantId);
      if (!this.deps.transport) return { received: 0, tenders: 0, statuses: 0 };
      const inbound = await this.breaker.execute(() => (this.deps.transport as EdiTransport).receive());
      let tenders = 0;
      let statuses = 0;
      for (const msg of inbound) {
        if (/\bST\*204\b/.test(msg.payload)) {
          await this.ingestTender(ctx, msg.payload);
          tenders += 1;
        } else if (/\bST\*214\b/.test(msg.payload)) {
          await this.ingestStatus(ctx, msg.payload);
          statuses += 1;
        }
      }
      return { received: inbound.length, tenders, statuses };
    });
  }

  /** Ingest an EDI 204 Motor Carrier Load Tender interchange → load(s). */
  async ingestTender(ctx: RequestContext, raw: string): Promise<IngestTenderResult> {
    return withSpan('EdiService.ingestTender', async () => {
      authorize(ctx, 'edi:process', ctx.tenantId);
      const parsed = parseX12(raw);
      const tenders = parsed.transactionSets.filter((ts) => ts.id === '204');
      if (tenders.length === 0) {
        throw new ValidationError('EDI ingestion failed', ['no 204 transaction sets in interchange']);
      }

      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'edi.received',
          aggregateId: parsed.interchangeControlNumber,
          aggregateType: 'edi_interchange',
          payload: { type: '204', sets: tenders.length, sender: parsed.senderId },
        }),
      );

      const loads: IngestTenderResult['loads'] = [];
      for (const ts of tenders) {
        const tender = mapEdi204ToLoad(ts);
        const input = this.toCreateLoadInput(tender, parsed.interchangeControlNumber);
        const { loadId, replayed } = await this.deps.loadService.create(ctx, input);
        loads.push({ loadId, shipmentId: tender.shipmentId, reference: tender.reference, replayed });
        await this.deps.events.publish(
          buildEnvelope(this.deps.ids, this.deps.clock, {
            ctx,
            type: 'edi.translated',
            aggregateId: loadId,
            aggregateType: 'load',
            payload: { transaction: '204', shipmentId: tender.shipmentId, replayed },
          }),
        );
      }

      await audit(this.deps, ctx, {
        action: 'edi.ingest',
        resourceType: 'edi_interchange',
        resourceId: parsed.interchangeControlNumber,
        outcome: 'success',
        reason: '204 load tender',
        metadata: { loads: loads.length, sender: parsed.senderId },
      });
      return { interchangeControlNumber: parsed.interchangeControlNumber, loads };
    });
  }

  /** Ingest an EDI 214 Shipment Status Message → tracking event(s). */
  async ingestStatus(ctx: RequestContext, raw: string): Promise<IngestStatusResult> {
    return withSpan('EdiService.ingestStatus', async () => {
      authorize(ctx, 'edi:process', ctx.tenantId);
      const parsed = parseX12(raw);
      const messages = parsed.transactionSets.filter((ts) => ts.id === '214');
      if (messages.length === 0) {
        throw new ValidationError('EDI ingestion failed', ['no 214 transaction sets in interchange']);
      }

      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'edi.received',
          aggregateId: parsed.interchangeControlNumber,
          aggregateType: 'edi_interchange',
          payload: { type: '214', sets: messages.length, sender: parsed.senderId },
        }),
      );

      const statuses: IngestStatusResult['statuses'] = [];
      for (const ts of messages) {
        const status = mapEdi214ToTracking(ts);
        // Resolve the internal shipment by matching the load reference the 204
        // established. Only a mapped status forces a lifecycle transition.
        const load = (await this.deps.loads.list(ctx)).find((l) => l.reference === status.shipmentId);
        const shipment = load ? await this.deps.trackingService.shipmentForLoad(ctx, load.id) : null;
        let recorded = false;
        if (shipment && status.mappedStatus) {
          try {
            await this.deps.trackingService.recordEvent(ctx, {
              shipmentId: shipment.id,
              type: 'status_update',
              source: 'tms',
              assertedStatus: status.mappedStatus,
              locationName: status.city && status.state ? `${status.city}, ${status.state}` : null,
              actorType: 'system',
              notes: `EDI 214 ${status.statusCode}`,
            });
            recorded = true;
          } catch {
            // An illegal transition (out-of-order 214) is not fatal to ingestion;
            // the event is translated and logged, just not applied.
            recorded = false;
          }
        }
        statuses.push({
          ediShipmentId: status.shipmentId,
          statusCode: status.statusCode,
          mappedStatus: status.mappedStatus,
          recorded,
          internalShipmentId: shipment?.id ?? null,
        });
      }

      await audit(this.deps, ctx, {
        action: 'edi.ingest',
        resourceType: 'edi_interchange',
        resourceId: parsed.interchangeControlNumber,
        outcome: 'success',
        reason: '214 shipment status',
        metadata: { messages: statuses.length },
      });
      return { statuses };
    });
  }

  /** Build an EDI 990 Response to a Load Tender (accept/decline). */
  async buildResponse(
    ctx: RequestContext,
    input: {
      senderId: string;
      receiverId: string;
      scac: string;
      shipmentId: string;
      accept: boolean;
      controlNumber: string;
    },
  ): Promise<{ edi: string }> {
    authorize(ctx, 'edi:process', ctx.tenantId);
    const date = this.deps.clock.now().toISOString().slice(0, 10).replace(/-/g, '');
    const edi = buildEdi990({ ...input, date });
    await this.deps.events.publish(
      buildEnvelope(this.deps.ids, this.deps.clock, {
        ctx,
        type: 'edi.acknowledged',
        aggregateId: input.shipmentId,
        aggregateType: 'edi_interchange',
        payload: { transaction: '990', accept: input.accept },
      }),
    );
    await audit(this.deps, ctx, {
      action: 'edi.respond',
      resourceType: 'edi_interchange',
      resourceId: input.shipmentId,
      outcome: 'success',
      metadata: { accept: input.accept },
    });
    return { edi };
  }

  private toCreateLoadInput(tender: Edi204Load, controlNumber: string) {
    const equipment = tender.equipment && isEquipmentType(tender.equipment) ? tender.equipment : 'dry_van';
    const weightLbs = Math.min(80_000, Math.max(1, tender.weightLbs ?? 40_000));
    const rate = tender.rateCents ?? 150_000;
    if (!tender.pickup || !tender.delivery) {
      throw new ValidationError('EDI 204 mapping failed', ['a 204 must carry both a pickup (S5 LD) and delivery (S5 UL) stop']);
    }
    const nowMs = this.deps.clock.now().getTime();
    const pickupWindow = tender.pickup.window ?? new Date(nowMs + 24 * 3600 * 1000).toISOString();
    const deliveryWindow = tender.delivery.window ?? new Date(nowMs + 72 * 3600 * 1000).toISOString();
    return {
      reference: tender.reference,
      source: 'edi' as const,
      equipment,
      commodity: 'general freight',
      weightLbs,
      pickup: this.toStop(tender.pickup, pickupWindow),
      delivery: this.toStop(tender.delivery, deliveryWindow),
      targetRate: cents(rate),
      maxRate: cents(Math.round(rate * 1.2)),
      idempotencyKey: `edi204:${controlNumber}:${tender.shipmentId}`,
    };
  }

  private toStop(stop: EdiStop, window: string) {
    const geo = STATE_CENTROIDS[stop.state] ?? US_CENTER;
    return {
      kind: stop.kind,
      city: stop.city || 'Unknown',
      state: stop.state || 'NA',
      location: geo,
      windowStart: window,
      windowEnd: window,
    };
  }
}
