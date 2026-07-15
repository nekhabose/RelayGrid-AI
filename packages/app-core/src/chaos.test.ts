import { describe, expect, it, vi } from 'vitest';
import { CircuitBreaker } from '@relaygrid/providers';
import { InMemoryOutbox, buildEnvelope } from '@relaygrid/events';
import type { EventBus, EventEnvelope, RequestContext } from '@relaygrid/contracts';
import {
  ModelGateway,
  PromptRegistry,
  MockModelProvider,
  type ModelProvider,
} from '@relaygrid/ai-gateway';
import { FixedClock, SequentialIdGenerator } from '@relaygrid/observability';

/**
 * Chaos / fault-injection tests (Phase G4 — spec §33.2/§33.3, §38.5). These
 * exercise the platform's resilience patterns under injected failure: a provider
 * outage must fast-fail (not exhaust the caller), a partial model outage must
 * fall back, and a broker outage must NOT lose a staged event. They are the
 * headless form of the §38.5 chaos scenarios.
 */

class AlwaysFailProvider implements ModelProvider {
  readonly name = 'flaky';
  readonly model = 'flaky-1';
  async complete(): Promise<never> {
    throw new Error('provider outage (injected)');
  }
}

const ctx: RequestContext = {
  tenantId: 't1',
  userId: 'u1',
  roles: [],
  correlationId: 'chaos',
  actorType: 'system',
};

describe('Chaos — provider outage fast-fails (circuit breaker, §33.3)', () => {
  it('opens after the failure threshold and then fast-fails without calling the provider', async () => {
    const provider = vi.fn(async () => {
      throw new Error('vendor down');
    });
    const breaker = new CircuitBreaker({ failureThreshold: 3, resetMs: 10_000, now: () => 1000 });

    for (let i = 0; i < 3; i += 1) {
      await expect(breaker.execute(provider)).rejects.toThrow('vendor down');
    }
    expect(breaker.currentState()).toBe('open');

    // Circuit is open: the next call fast-fails WITHOUT invoking the provider.
    await expect(breaker.execute(provider)).rejects.toThrow('Circuit is open');
    expect(provider).toHaveBeenCalledTimes(3);
  });
});

describe('Chaos — model outage falls back (§26.2/§33.3)', () => {
  it('serves from the fallback when the primary provider is down', async () => {
    const gateway = new ModelGateway({
      primary: new AlwaysFailProvider(),
      fallbacks: [new MockModelProvider({ 'match.explain': 'ranked #1 on lane fit' })],
      registry: registryWith('match.explain'),
    });
    const result = await gateway.complete({ promptId: 'match.explain', user: 'why?', tenantId: 't1' });
    expect(result.provider).toBe('mock');
    expect(result.text).toContain('ranked #1');
    // The primary failure is recorded as a tool failure signal.
    expect(gateway.online().signals.toolFailures).toBe(1);
  });

  it('throws only when EVERY provider is down, so the caller can degrade gracefully', async () => {
    const gateway = new ModelGateway({
      primary: new AlwaysFailProvider(),
      fallbacks: [new AlwaysFailProvider()],
      registry: registryWith('match.explain'),
    });
    // A caller (e.g. MatchingService's advisory explanation) swallows this and
    // proceeds with the deterministic result — modelled here.
    let explanation: string | null = 'unset';
    try {
      const r = await gateway.complete({ promptId: 'match.explain', user: 'why?', tenantId: 't1' });
      explanation = r.text;
    } catch {
      explanation = null; // graceful degradation: no explanation, ranking unaffected
    }
    expect(explanation).toBeNull();
  });
});

describe('Chaos — broker outage loses no event (§28.4/§30)', () => {
  it('a staged event stays pending through a broker outage and is delivered on recovery', async () => {
    const ids = new SequentialIdGenerator('e');
    const clock = new FixedClock(new Date('2026-07-15T00:00:00.000Z'));
    const delivered: EventEnvelope[] = [];
    let failNext = true;
    const bus: EventBus = {
      async publish(event) {
        if (failNext) {
          failNext = false;
          throw new Error('broker unavailable (injected)');
        }
        delivered.push(event);
      },
      subscribe() {
        /* no-op for this test */
      },
    };

    const outbox = new InMemoryOutbox(bus);
    const event = buildEnvelope(ids, clock, {
      ctx,
      type: 'booking.confirmed',
      aggregateId: 'b1',
      aggregateType: 'booking',
      payload: { loadId: 'L1' },
    });
    outbox.stage(event);

    // First relay hits the broker outage and throws — the event is NOT lost.
    await expect(outbox.relay()).rejects.toThrow('broker unavailable');
    expect(outbox.pending()).toHaveLength(1);
    expect(delivered).toHaveLength(0);

    // Broker recovers: the next relay delivers the still-pending event exactly once.
    const sent = await outbox.relay();
    expect(sent).toBe(1);
    expect(delivered).toHaveLength(1);
    expect(outbox.pending()).toHaveLength(0);
  });
});

function registryWith(promptId: string): PromptRegistry {
  const registry = new PromptRegistry();
  registry.register({
    promptId,
    version: 1,
    owner: 'chaos',
    purpose: 'test',
    model: 'default',
    temperature: 0,
    toolSet: [],
    evaluationScore: 1,
    deployedAt: '2026-07-15T00:00:00.000Z',
    rollbackVersion: null,
  });
  return registry;
}
