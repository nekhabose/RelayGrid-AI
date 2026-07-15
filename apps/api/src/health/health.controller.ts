import { Controller, Get } from '@nestjs/common';
import { Public } from '../common/public.decorator';

/** Liveness/readiness endpoints (spec §33.3, §35). Public (no auth). */
@Public()
@Controller('health')
export class HealthController {
  @Get()
  live(): { status: string } {
    return { status: 'ok' };
  }

  @Get('ready')
  ready(): { status: string; checks: Record<string, string> } {
    // Phase 0 default backends are in-process and always ready. When real
    // backends are wired, this aggregates provider/db/queue health.
    return { status: 'ready', checks: { repository: 'ok', events: 'ok', workflows: 'ok' } };
  }
}
