import { createServer, type Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { registerTelemetry, traceIdFromCorrelation, type TelemetryHandle } from './telemetry';
import { runWithTrace } from './context';
import { withSpan } from './tracing';
import { metrics } from './metrics';

interface Captured {
  traces: unknown[];
  metrics: unknown[];
}

/** A local fake OTLP/HTTP collector — the exact "prove against a local fake
 *  vendor" pattern used across G2. */
async function fakeCollector(captured: Captured): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const parsed = body ? JSON.parse(body) : {};
      if (req.url?.endsWith('/v1/traces')) captured.traces.push(parsed);
      if (req.url?.endsWith('/v1/metrics')) captured.metrics.push(parsed);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return { server, url: `http://127.0.0.1:${port}` };
}

let handle: TelemetryHandle | undefined;
let server: Server | undefined;

afterEach(async () => {
  await handle?.shutdown();
  handle = undefined;
  server?.close();
  server = undefined;
  metrics.reset();
});

describe('OTLP telemetry export (Phase G4)', () => {
  it('derives a stable trace id from the correlation id', () => {
    const a = traceIdFromCorrelation('corr-123');
    const b = traceIdFromCorrelation('corr-123');
    expect(a).toBe(b);
    expect(a).toHaveLength(32);
    expect(traceIdFromCorrelation('corr-999')).not.toBe(a);
  });

  it('exports finished spans as OTLP/JSON to a real collector, carrying tenant + correlation', async () => {
    const captured: Captured = { traces: [], metrics: [] };
    const fc = await fakeCollector(captured);
    server = fc.server;
    handle = registerTelemetry({ endpoint: fc.url, serviceName: 'relaygrid-test', flushIntervalMs: 60_000 });

    await runWithTrace({ correlationId: 'corr-abc', tenantId: 'tenant-1' }, async () => {
      await withSpan('TestService.doThing', async () => 'ok', { 'load.id': 'L-1' });
    });

    await handle.flush();

    expect(captured.traces).toHaveLength(1);
    const payload = captured.traces[0] as {
      resourceSpans: Array<{
        scopeSpans: Array<{ spans: Array<{ name: string; traceId: string; attributes: Array<{ key: string }> }> }>;
      }>;
    };
    const span = payload.resourceSpans[0].scopeSpans[0].spans[0];
    expect(span.name).toBe('TestService.doThing');
    expect(span.traceId).toBe(traceIdFromCorrelation('corr-abc'));
    const keys = span.attributes.map((a) => a.key);
    expect(keys).toContain('correlation.id');
    expect(keys).toContain('tenant.id');
    expect(keys).toContain('load.id');
  });

  it('marks a span that throws with error status and still exports it', async () => {
    const captured: Captured = { traces: [], metrics: [] };
    const fc = await fakeCollector(captured);
    server = fc.server;
    handle = registerTelemetry({ endpoint: fc.url, serviceName: 'relaygrid-test', flushIntervalMs: 60_000 });

    await expect(
      withSpan('TestService.boom', async () => {
        throw new Error('kaboom');
      }),
    ).rejects.toThrow('kaboom');
    await handle.flush();

    const payload = captured.traces[0] as {
      resourceSpans: Array<{ scopeSpans: Array<{ spans: Array<{ status: { code: number } }> }> }>;
    };
    expect(payload.resourceSpans[0].scopeSpans[0].spans[0].status.code).toBe(2);
  });

  it('pushes a metrics snapshot alongside traces', async () => {
    const captured: Captured = { traces: [], metrics: [] };
    const fc = await fakeCollector(captured);
    server = fc.server;
    handle = registerTelemetry({ endpoint: fc.url, serviceName: 'relaygrid-test', flushIntervalMs: 60_000 });
    metrics.counter('relaygrid_test_total').inc({}, 3);

    await handle.flush();
    expect(captured.metrics.length).toBeGreaterThanOrEqual(1);
  });

  it('is a no-op when no exporter is registered (safe default)', async () => {
    // No registerTelemetry — withSpan must not throw and must not buffer.
    await expect(withSpan('unregistered', async () => 42)).resolves.toBe(42);
  });
});
