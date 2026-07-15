/**
 * Dependency-free metrics registry (Phase G4 — spec §35.2, §36). RelayGrid keeps
 * to the same discipline as every other integration in the platform: rather than
 * pull in a heavyweight client library, it speaks the wire format directly. This
 * registry exposes counters and histograms in two exposition formats —
 * Prometheus text (scraped at `GET /metrics`) and OTLP/JSON metrics (pushed to a
 * collector) — with zero third-party dependencies, so it is provable against a
 * local fake scraper/collector and adds nothing to the supply chain.
 *
 * The default registry (exported as {@link metrics}) carries the platform's RED
 * signals (request rate / errors / duration) and business KPIs (loads, bookings,
 * fraud blocks, model calls + cost). A Nest interceptor feeds RED; services and
 * the AI gateway feed the KPIs.
 */

export type Labels = Record<string, string>;

/** Stable key for a label set so series accumulate deterministically. */
function labelKey(labels: Labels): string {
  const keys = Object.keys(labels).sort();
  return keys.map((k) => `${k}=${labels[k]}`).join(',');
}

function renderLabels(labels: Labels, extra?: Labels): string {
  const merged = { ...labels, ...(extra ?? {}) };
  const keys = Object.keys(merged).sort();
  if (keys.length === 0) return '';
  const inner = keys
    .map((k) => `${k}="${String(merged[k]).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`)
    .join(',');
  return `{${inner}}`;
}

interface CounterSeries {
  labels: Labels;
  value: number;
}

export class Counter {
  private readonly series = new Map<string, CounterSeries>();
  constructor(
    readonly name: string,
    readonly help: string,
  ) {}

  inc(labels: Labels = {}, amount = 1): void {
    const key = labelKey(labels);
    const existing = this.series.get(key);
    if (existing) existing.value += amount;
    else this.series.set(key, { labels, value: amount });
  }

  /** Sum across every label set (test/introspection helper). */
  total(): number {
    let sum = 0;
    for (const s of this.series.values()) sum += s.value;
    return sum;
  }

  snapshot(): CounterSeries[] {
    return [...this.series.values()];
  }
}

interface HistogramSeries {
  labels: Labels;
  bucketHits: number[];
  sum: number;
  count: number;
}

/** Default latency buckets in milliseconds (spec §34.2 response targets). */
export const DEFAULT_LATENCY_BUCKETS = [5, 10, 25, 50, 100, 250, 300, 500, 1000, 2500, 5000];

export class Histogram {
  private readonly series = new Map<string, HistogramSeries>();
  constructor(
    readonly name: string,
    readonly help: string,
    readonly buckets: number[] = DEFAULT_LATENCY_BUCKETS,
  ) {}

  observe(value: number, labels: Labels = {}): void {
    const key = labelKey(labels);
    let s = this.series.get(key);
    if (!s) {
      s = { labels, bucketHits: this.buckets.map(() => 0), sum: 0, count: 0 };
      this.series.set(key, s);
    }
    s.sum += value;
    s.count += 1;
    this.buckets.forEach((bound, i) => {
      if (value <= bound) s!.bucketHits[i] = (s!.bucketHits[i] ?? 0) + 1;
    });
  }

  snapshot(): HistogramSeries[] {
    return [...this.series.values()];
  }
}

/**
 * A registry of named counters and histograms. `get*` is idempotent: calling it
 * again with the same name returns the existing metric, so instrumentation can be
 * declared at the call site without a central registration step.
 */
export class MetricsRegistry {
  private readonly counters = new Map<string, Counter>();
  private readonly histograms = new Map<string, Histogram>();

  counter(name: string, help = name): Counter {
    let c = this.counters.get(name);
    if (!c) {
      c = new Counter(name, help);
      this.counters.set(name, c);
    }
    return c;
  }

  histogram(name: string, help = name, buckets?: number[]): Histogram {
    let h = this.histograms.get(name);
    if (!h) {
      h = new Histogram(name, help, buckets);
      this.histograms.set(name, h);
    }
    return h;
  }

  /** Prometheus text exposition (content-type text/plain; version=0.0.4). */
  renderProminence(): string {
    const lines: string[] = [];
    for (const c of this.counters.values()) {
      lines.push(`# HELP ${c.name} ${c.help}`);
      lines.push(`# TYPE ${c.name} counter`);
      const series = c.snapshot();
      if (series.length === 0) lines.push(`${c.name} 0`);
      for (const s of series) lines.push(`${c.name}${renderLabels(s.labels)} ${s.value}`);
    }
    for (const h of this.histograms.values()) {
      lines.push(`# HELP ${h.name} ${h.help}`);
      lines.push(`# TYPE ${h.name} histogram`);
      for (const s of h.snapshot()) {
        h.buckets.forEach((bound, i) => {
          lines.push(`${h.name}_bucket${renderLabels(s.labels, { le: String(bound) })} ${s.bucketHits[i] ?? 0}`);
        });
        lines.push(`${h.name}_bucket${renderLabels(s.labels, { le: '+Inf' })} ${s.count}`);
        lines.push(`${h.name}_sum${renderLabels(s.labels)} ${s.sum}`);
        lines.push(`${h.name}_count${renderLabels(s.labels)} ${s.count}`);
      }
    }
    return lines.join('\n') + '\n';
  }

  /** OTLP/JSON metrics payload for a push exporter (spec §35). */
  toOtlp(serviceName: string, nowMs: number): Record<string, unknown> {
    const timeUnixNano = String(Math.trunc(nowMs) * 1_000_000);
    const metricsJson: Record<string, unknown>[] = [];
    for (const c of this.counters.values()) {
      metricsJson.push({
        name: c.name,
        description: c.help,
        sum: {
          aggregationTemporality: 2, // CUMULATIVE
          isMonotonic: true,
          dataPoints: c.snapshot().map((s) => ({
            asDouble: s.value,
            timeUnixNano,
            attributes: attributesToOtlp(s.labels),
          })),
        },
      });
    }
    for (const h of this.histograms.values()) {
      metricsJson.push({
        name: h.name,
        description: h.help,
        histogram: {
          aggregationTemporality: 2,
          dataPoints: h.snapshot().map((s) => ({
            count: String(s.count),
            sum: s.sum,
            bucketCounts: [...s.bucketHits.map((n) => String(n)), String(s.count)].map(String),
            explicitBounds: h.buckets,
            timeUnixNano,
            attributes: attributesToOtlp(s.labels),
          })),
        },
      });
    }
    return {
      resourceMetrics: [
        {
          resource: { attributes: attributesToOtlp({ 'service.name': serviceName }) },
          scopeMetrics: [{ scope: { name: 'relaygrid' }, metrics: metricsJson }],
        },
      ],
    };
  }

  /** Reset every series (test isolation). */
  reset(): void {
    this.counters.clear();
    this.histograms.clear();
  }
}

export function attributesToOtlp(labels: Labels): Record<string, unknown>[] {
  return Object.entries(labels).map(([key, value]) => ({ key, value: { stringValue: String(value) } }));
}

/** The process-wide default registry. */
export const metrics = new MetricsRegistry();

/**
 * Named metric accessors for the platform's standing signals so call sites share
 * one spelling. RED (request/error/duration) is fed by the API interceptor;
 * business KPIs by the services and the AI gateway.
 */
export const Metrics = {
  httpRequests: () => metrics.counter('relaygrid_http_requests_total', 'HTTP requests handled'),
  httpErrors: () => metrics.counter('relaygrid_http_request_errors_total', 'HTTP requests that returned >=500'),
  httpDuration: () =>
    metrics.histogram('relaygrid_http_request_duration_ms', 'HTTP request duration in ms', DEFAULT_LATENCY_BUCKETS),
  loadsCreated: () => metrics.counter('relaygrid_loads_created_total', 'Loads created'),
  bookingsCreated: () => metrics.counter('relaygrid_bookings_created_total', 'Bookings created'),
  fraudBlocks: () => metrics.counter('relaygrid_fraud_blocks_total', 'Carriers blocked by fraud review'),
  modelCalls: () => metrics.counter('relaygrid_model_calls_total', 'Model inferences via the AI gateway'),
  modelTokens: () => metrics.counter('relaygrid_model_tokens_total', 'Model tokens consumed'),
  modelCostMicros: () =>
    metrics.counter('relaygrid_model_cost_micros_total', 'Model cost in millionths of a USD'),
} as const;
