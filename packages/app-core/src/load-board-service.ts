import type { RequestContext } from '@relaygrid/contracts';
import { cents, isEquipmentType } from '@relaygrid/domain';
import { withSpan } from '@relaygrid/observability';
import { CircuitBreaker, type ExternalLoad, type LoadBoardProvider } from '@relaygrid/providers';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';
import type { LoadService } from './load-service';

export interface LoadBoardServiceDeps extends ServiceDeps {
  loadService: LoadService;
  loadBoard: LoadBoardProvider;
}

/** US state centroids so a board load (city/state only) is still geocoded. */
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

export interface IngestBoardResult {
  fetched: number;
  created: { loadId: string; externalId: string; replayed: boolean }[];
}

/**
 * Load-board ingest (spec §11 / Workstream G2.8). Pulls postings from DAT/Truckstock
 * via the `LoadBoardProvider` seam and creates each through the guarded
 * `LoadService` — validation, tenant isolation, and idempotency are never bypassed
 * (a redelivered posting keyed by `loadboard:<externalId>` never double-creates).
 * The board is circuit-broken so an ingest outage can't stall the caller.
 */
export class LoadBoardService {
  private readonly breaker = new CircuitBreaker();
  constructor(private readonly deps: LoadBoardServiceDeps) {}

  async ingest(
    ctx: RequestContext,
    filter: { equipment?: string; since?: string } = {},
  ): Promise<IngestBoardResult> {
    return withSpan('LoadBoardService.ingest', async () => {
      authorize(ctx, 'loads:create', ctx.tenantId);
      const external = await this.breaker.execute(() => this.deps.loadBoard.fetchLoads(filter));
      const created: IngestBoardResult['created'] = [];
      for (const load of external) {
        const { loadId, replayed } = await this.deps.loadService.create(ctx, this.toCreateInput(load));
        created.push({ loadId, externalId: load.externalId, replayed });
      }
      await audit(this.deps, ctx, {
        action: 'loadboard.ingest',
        resourceType: 'load_board',
        resourceId: null,
        outcome: 'success',
        metadata: { fetched: external.length, created: created.length, provider: this.deps.loadBoard.name },
      });
      return { fetched: external.length, created };
    });
  }

  private toCreateInput(l: ExternalLoad) {
    const equipment = isEquipmentType(l.equipment) ? l.equipment : 'dry_van';
    const weightLbs = Math.min(80_000, Math.max(1, l.weightLbs));
    const rate = l.offeredRateCents ?? 150_000;
    return {
      reference: l.reference,
      source: 'load_board' as const,
      equipment,
      commodity: 'general freight',
      weightLbs,
      pickup: {
        kind: 'pickup' as const,
        city: l.originCity || 'Unknown',
        state: l.originState || 'NA',
        location: STATE_CENTROIDS[l.originState] ?? US_CENTER,
        windowStart: l.pickupWindow,
        windowEnd: l.pickupWindow,
      },
      delivery: {
        kind: 'delivery' as const,
        city: l.destCity || 'Unknown',
        state: l.destState || 'NA',
        location: STATE_CENTROIDS[l.destState] ?? US_CENTER,
        windowStart: l.deliveryWindow,
        windowEnd: l.deliveryWindow,
      },
      targetRate: cents(rate),
      maxRate: cents(Math.round(rate * 1.2)),
      idempotencyKey: `loadboard:${l.externalId}`,
    };
  }
}
