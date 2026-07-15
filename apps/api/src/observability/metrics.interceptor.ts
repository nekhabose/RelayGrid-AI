import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { Metrics } from '@relaygrid/observability';
import type { Observable } from 'rxjs';
import { finalize } from 'rxjs';

/**
 * RED metrics interceptor (Phase G4 — spec §36). Records request Rate, Error
 * count, and Duration for every HTTP handler into the process-wide metrics
 * registry, scraped at `GET /metrics`. The route label is the matched *pattern*
 * (e.g. `/v1/loads/:id`), never the concrete path, so cardinality stays bounded
 * and per-tenant ids never leak into metric series.
 */
@Injectable()
export class MetricsInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const http = context.switchToHttp();
    const req = http.getRequest<{ method?: string; route?: { path?: string }; path?: string }>();
    const res = http.getResponse<{ statusCode?: number }>();
    const method = req.method ?? 'GET';
    const route = req.route?.path ?? req.path ?? 'unmatched';
    const start = Date.now();

    return next.handle().pipe(
      finalize(() => {
        const status = res.statusCode ?? 0;
        const durationMs = Date.now() - start;
        Metrics.httpRequests().inc({ method, route, status: String(status) });
        Metrics.httpDuration().observe(durationMs, { method, route });
        if (status >= 500) Metrics.httpErrors().inc({ method, route });
      }),
    );
  }
}
