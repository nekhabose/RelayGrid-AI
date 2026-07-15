import { describe, expect, it } from 'vitest';
import { MetricsRegistry } from './metrics';

describe('MetricsRegistry (Phase G4)', () => {
  it('accumulates counters per label set and renders Prometheus text', () => {
    const reg = new MetricsRegistry();
    const c = reg.counter('relaygrid_http_requests_total', 'requests');
    c.inc({ method: 'GET', status: '200' });
    c.inc({ method: 'GET', status: '200' });
    c.inc({ method: 'POST', status: '201' });

    const text = reg.renderProminence();
    expect(text).toContain('# TYPE relaygrid_http_requests_total counter');
    expect(text).toContain('relaygrid_http_requests_total{method="GET",status="200"} 2');
    expect(text).toContain('relaygrid_http_requests_total{method="POST",status="201"} 1');
    expect(c.total()).toBe(3);
  });

  it('is idempotent: counter(name) returns the same series across calls', () => {
    const reg = new MetricsRegistry();
    reg.counter('x').inc({}, 5);
    reg.counter('x').inc({}, 5);
    expect(reg.counter('x').total()).toBe(10);
  });

  it('records histogram buckets, sum and count', () => {
    const reg = new MetricsRegistry();
    const h = reg.histogram('relaygrid_http_request_duration_ms', 'dur', [100, 500]);
    h.observe(50, { route: '/v1/loads' });
    h.observe(300, { route: '/v1/loads' });
    h.observe(900, { route: '/v1/loads' });

    const text = reg.renderProminence();
    // 1 obs <= 100, 2 obs <= 500, 3 total.
    expect(text).toContain('relaygrid_http_request_duration_ms_bucket{le="100",route="/v1/loads"} 1');
    expect(text).toContain('relaygrid_http_request_duration_ms_bucket{le="500",route="/v1/loads"} 2');
    expect(text).toContain('relaygrid_http_request_duration_ms_bucket{le="+Inf",route="/v1/loads"} 3');
    expect(text).toContain('relaygrid_http_request_duration_ms_sum{route="/v1/loads"} 1250');
    expect(text).toContain('relaygrid_http_request_duration_ms_count{route="/v1/loads"} 3');
  });

  it('emits an OTLP metrics payload with sum + histogram data points', () => {
    const reg = new MetricsRegistry();
    reg.counter('c').inc({ k: 'v' }, 2);
    reg.histogram('h', 'h', [10]).observe(5, { k: 'v' });

    const otlp = reg.toOtlp('relaygrid-api', 1_700_000_000_000) as {
      resourceMetrics: Array<{ scopeMetrics: Array<{ metrics: Array<Record<string, unknown>> }> }>;
    };
    const emitted = otlp.resourceMetrics[0].scopeMetrics[0].metrics;
    const counter = emitted.find((m) => m.name === 'c') as { sum: { dataPoints: unknown[] } };
    const hist = emitted.find((m) => m.name === 'h') as { histogram: { dataPoints: unknown[] } };
    expect(counter.sum.dataPoints).toHaveLength(1);
    expect(hist.histogram.dataPoints).toHaveLength(1);
  });
});
