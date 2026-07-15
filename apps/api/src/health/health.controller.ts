import { Controller, Get, Inject } from '@nestjs/common';
import { Public } from '../common/public.decorator';
import { HEALTH_AGGREGATOR } from '../app.tokens';
import type { HealthAggregator } from './health-aggregator';

/** Liveness/readiness endpoints (spec §33.3, §35). Public (no auth). */
@Public()
@Controller('health')
export class HealthController {
  constructor(@Inject(HEALTH_AGGREGATOR) private readonly health: HealthAggregator) {}

  @Get()
  live(): { status: string } {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready(): Promise<{ status: string; checks: Record<string, string> }> {
    // Phase G4: aggregates the real backend probes registered at the composition
    // root (e.g. a `SELECT 1` against Postgres). With no external backend wired,
    // the aggregator has no probes and reports `ready`.
    return this.health.ready();
  }
}
