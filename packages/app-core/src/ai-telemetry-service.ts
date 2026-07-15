import type { RequestContext } from '@relaygrid/contracts';
import type { ModelGateway, ModelUsageBreakdown, OnlineSignals, UsageTotals } from '@relaygrid/ai-gateway';
import { withSpan } from '@relaygrid/observability';
import { authorize } from './authorize';
import type { ServiceDeps } from './service-context';

export interface AiTelemetrySnapshot {
  wired: boolean;
  usage: UsageTotals;
  breakdown: ModelUsageBreakdown[];
  online: OnlineSignals;
  onlineRates: {
    correctionRate: number;
    transferRate: number;
    hallucinationRate: number;
    policyViolationRate: number;
    abandonmentRate: number;
  };
}

const EMPTY_USAGE: UsageTotals = { calls: 0, inputTokens: 0, outputTokens: 0, totalLatencyMs: 0, costUsd: 0 };
const EMPTY_ONLINE: OnlineSignals = {
  interactions: 0,
  humanCorrections: 0,
  bookingSuccesses: 0,
  transfers: 0,
  policyViolations: 0,
  hallucinations: 0,
  toolFailures: 0,
  abandonments: 0,
  carrierSatisfaction: 0,
  escalationOutcomes: 0,
};

/**
 * AI production-telemetry surface (Phase G4 — spec §35.2, §37.2). Exposes the
 * gateway's live usage totals, per-model cost/latency breakdown, and the §37.2
 * online-evaluation signals so operators can see model spend and quality on real
 * traffic. Read-only and `sla:read`-gated (the enterprise ops read surface). When
 * no gateway is wired it reports zeros rather than failing.
 */
export class AiTelemetryService {
  constructor(
    private readonly deps: ServiceDeps,
    private readonly ai?: ModelGateway,
  ) {}

  async snapshot(ctx: RequestContext): Promise<AiTelemetrySnapshot> {
    return withSpan('AiTelemetryService.snapshot', async () => {
      authorize(ctx, 'sla:read', ctx.tenantId);
      if (!this.ai) {
        return {
          wired: false,
          usage: EMPTY_USAGE,
          breakdown: [],
          online: EMPTY_ONLINE,
          onlineRates: {
            correctionRate: 0,
            transferRate: 0,
            hallucinationRate: 0,
            policyViolationRate: 0,
            abandonmentRate: 0,
          },
        };
      }
      const online = this.ai.online();
      return {
        wired: true,
        usage: this.ai.usageTotals(),
        breakdown: this.ai.usageBreakdown(),
        online: online.signals,
        onlineRates: online.rates,
      };
    });
  }
}
