import { Controller, Get, Header } from '@nestjs/common';
import { metrics } from '@relaygrid/observability';
import { Public } from '../common/public.decorator';

/**
 * Prometheus scrape endpoint (Phase G4 — spec §35.2, §36). Public (scraped by the
 * monitoring system, not an end user) and returns the process-wide registry in
 * the standard text exposition format — RED signals plus business KPIs. Traces
 * and OTLP metric push are handled separately by the telemetry pipeline; this is
 * the pull surface.
 */
@Public()
@Controller('metrics')
export class MetricsController {
  @Get()
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  scrape(): string {
    return metrics.renderProminence();
  }
}
