import { trace, SpanStatusCode, type Span } from '@opentelemetry/api';
import { currentTrace } from './context';
import { newSpanId, recordSpan, traceIdFromCorrelation, type SpanStatus } from './telemetry';

const tracer = trace.getTracer('relaygrid');

/**
 * Run `fn` inside an OpenTelemetry span (spec §35 traces). Two things happen:
 *
 *   1. The `@opentelemetry/api` span is started/ended as before, so if a full
 *      OTel SDK is ever registered it participates in that context; and
 *   2. a {@link SpanRecord} is emitted to RelayGrid's dependency-free OTLP export
 *      pipeline (Phase G4). Spans inherit the ambient correlation id / tenant id
 *      from {@link currentTrace}, so a trace groups every span in one request and
 *      carries the tenant for per-tenant dashboards.
 *
 * When no exporter is registered (`OTEL_EXPORTER_OTLP_ENDPOINT` unset) the record
 * is dropped, so this stays zero-cost and safe to call everywhere.
 */
export async function withSpan<T>(
  name: string,
  fn: (span: Span) => Promise<T>,
  attributes?: Record<string, string | number | boolean>,
): Promise<T> {
  const ambient = currentTrace();
  const startMs = Date.now();
  const startHr = process.hrtime.bigint();
  const spanId = newSpanId();

  return tracer.startActiveSpan(name, async (span) => {
    if (attributes) span.setAttributes(attributes);
    let status: SpanStatus = 'ok';
    let message: string | undefined;
    try {
      const result = await fn(span);
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (err) {
      status = 'error';
      message = err instanceof Error ? err.message : String(err);
      span.setStatus({ code: SpanStatusCode.ERROR, message });
      throw err;
    } finally {
      span.end();
      const durationNs = Number(process.hrtime.bigint() - startHr);
      const startNs = BigInt(startMs) * 1_000_000n;
      recordSpan({
        name,
        traceId: traceIdFromCorrelation(ambient?.correlationId),
        spanId,
        startTimeUnixNano: startNs.toString(),
        endTimeUnixNano: (startNs + BigInt(Math.max(0, Math.round(durationNs)))).toString(),
        status,
        message,
        attributes: {
          ...(attributes ?? {}),
          ...(ambient?.correlationId ? { 'correlation.id': ambient.correlationId } : {}),
          ...(ambient?.tenantId ? { 'tenant.id': ambient.tenantId } : {}),
        },
      });
    }
  });
}
