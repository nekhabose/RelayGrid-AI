import { createHash, randomBytes } from 'node:crypto';
import { metrics as defaultMetrics, type MetricsRegistry } from './metrics';

/**
 * Dependency-free OpenTelemetry export (Phase G4 — spec §35 traces). The gap
 * audit found spans were created via `@opentelemetry/api` and then discarded
 * because no SDK/exporter was registered. Rather than pull the full OTel Node SDK
 * dependency tree into the build, RelayGrid speaks the OTLP/HTTP **JSON** protocol
 * directly — exactly the discipline used elsewhere (SigV4, the clamd wire
 * protocol, JWT verification). A finished span is buffered and periodically
 * POSTed as `{resourceSpans:[…]}` to `${endpoint}/v1/traces`; metrics are pushed
 * as `{resourceMetrics:[…]}` to `${endpoint}/v1/metrics`. This is provable
 * against a local fake collector (`node:http`) with zero vendor dependencies.
 *
 * When no endpoint is configured the pipeline is a no-op, so `withSpan` stays
 * safe to call everywhere and the default build/tests are unchanged.
 */

export type SpanStatus = 'ok' | 'error';

export interface SpanRecord {
  name: string;
  traceId: string; // 32 hex chars
  spanId: string; // 16 hex chars
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  status: SpanStatus;
  message?: string;
  attributes: Record<string, string | number | boolean>;
}

/** Derive a stable 16-byte (32 hex) trace id from a correlation id so every span
 *  emitted inside one request/agent-run groups under a single trace. */
export function traceIdFromCorrelation(correlationId?: string): string {
  if (!correlationId) return randomBytes(16).toString('hex');
  return createHash('sha256').update(correlationId).digest('hex').slice(0, 32);
}

export function newSpanId(): string {
  return randomBytes(8).toString('hex');
}

function attributesToOtlp(attributes: Record<string, string | number | boolean>): Record<string, unknown>[] {
  return Object.entries(attributes).map(([key, value]) => {
    if (typeof value === 'number') {
      return Number.isInteger(value)
        ? { key, value: { intValue: String(value) } }
        : { key, value: { doubleValue: value } };
    }
    if (typeof value === 'boolean') return { key, value: { boolValue: value } };
    return { key, value: { stringValue: value } };
  });
}

export interface TelemetryOptions {
  endpoint: string;
  serviceName: string;
  flushIntervalMs?: number;
  maxBatch?: number;
  fetchImpl?: typeof fetch;
  metrics?: MetricsRegistry;
  onError?: (err: unknown) => void;
}

export interface TelemetryHandle {
  /** Flush all buffered spans + push a metrics snapshot immediately. */
  flush(): Promise<void>;
  /** Stop the flush timer and drain once. */
  shutdown(): Promise<void>;
  /** Number of spans still buffered (test/introspection). */
  buffered(): number;
}

/**
 * Buffer for finished spans. `withSpan` records into the ambient pipeline (set by
 * {@link registerTelemetry}); when nothing is registered the record is dropped,
 * so instrumentation has no cost in dev/CI.
 */
class TelemetryPipeline {
  private buffer: SpanRecord[] = [];
  private options?: TelemetryOptions;
  private timer?: ReturnType<typeof setInterval>;

  configure(options: TelemetryOptions): TelemetryHandle {
    this.options = options;
    const interval = options.flushIntervalMs ?? 5000;
    this.timer = setInterval(() => {
      void this.flush();
    }, interval);
    // Do not keep the event loop alive solely for telemetry.
    this.timer.unref?.();
    return {
      flush: () => this.flush(),
      shutdown: async () => {
        if (this.timer) clearInterval(this.timer);
        this.timer = undefined;
        await this.flush();
        this.options = undefined;
      },
      buffered: () => this.buffer.length,
    };
  }

  record(span: SpanRecord): void {
    if (!this.options) return;
    this.buffer.push(span);
    const max = this.options.maxBatch ?? 512;
    if (this.buffer.length >= max) void this.flush();
  }

  async flush(): Promise<void> {
    const options = this.options;
    if (!options) return;
    const doFetch = options.fetchImpl ?? fetch;

    if (this.buffer.length > 0) {
      const batch = this.buffer;
      this.buffer = [];
      const payload = {
        resourceSpans: [
          {
            resource: { attributes: attributesToOtlp({ 'service.name': options.serviceName }) },
            scopeSpans: [
              {
                scope: { name: 'relaygrid' },
                spans: batch.map((s) => ({
                  traceId: s.traceId,
                  spanId: s.spanId,
                  name: s.name,
                  kind: 1, // SPAN_KIND_INTERNAL
                  startTimeUnixNano: s.startTimeUnixNano,
                  endTimeUnixNano: s.endTimeUnixNano,
                  attributes: attributesToOtlp(s.attributes),
                  status: { code: s.status === 'error' ? 2 : 1, message: s.message ?? '' },
                })),
              },
            ],
          },
        ],
      };
      try {
        await doFetch(`${options.endpoint.replace(/\/$/, '')}/v1/traces`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
      } catch (err) {
        options.onError?.(err);
      }
    }

    // Push a metrics snapshot alongside traces.
    const registry = options.metrics ?? defaultMetrics;
    try {
      await doFetch(`${options.endpoint.replace(/\/$/, '')}/v1/metrics`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(registry.toOtlp(options.serviceName, Date.now())),
      });
    } catch (err) {
      options.onError?.(err);
    }
  }
}

const pipeline = new TelemetryPipeline();

/** Record a finished span into the ambient pipeline (called by `withSpan`). */
export function recordSpan(span: SpanRecord): void {
  pipeline.record(span);
}

/**
 * Register the OTLP export pipeline. Call once at process start, gated on
 * `OTEL_EXPORTER_OTLP_ENDPOINT`. Returns a handle whose `shutdown()` should run on
 * SIGTERM so the last batch is drained.
 */
export function registerTelemetry(options: TelemetryOptions): TelemetryHandle {
  return pipeline.configure(options);
}
