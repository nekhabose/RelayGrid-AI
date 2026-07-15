import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  runReferenceEvals,
  overallAccuracy,
  extractRate,
  decideNegotiation,
  classifyIntent,
  evaluateReleaseGate,
  DEFAULT_RELEASE_THRESHOLDS,
  costOf,
  MODEL_PRICING,
  createModelGateway,
  type UsageEvent,
} from './index';

describe('Phase G4 — offline eval datasets (§37.1)', () => {
  it('the reference predictors clear the release-gate accuracy bar', async () => {
    const runs = await runReferenceEvals();
    const accuracy = overallAccuracy(runs);
    expect(accuracy).toBeGreaterThanOrEqual(DEFAULT_RELEASE_THRESHOLDS.minAccuracy);
    // Every shipped dataset scores; none is empty.
    for (const run of runs) expect(run.metrics.total).toBeGreaterThan(0);
  });

  it('extractRate returns the last quoted amount or null', () => {
    expect(extractRate({ transcript: 'I can do $2,400' })).toBe(2400);
    expect(extractRate({ transcript: 'nope, pass' })).toBeNull();
  });

  it('decideNegotiation follows the accept/counter/reject policy', () => {
    expect(decideNegotiation({ quote: 2000, target: 2100, ceiling: 2300 })).toBe('accept');
    expect(decideNegotiation({ quote: 2200, target: 2100, ceiling: 2300 })).toBe('counter');
    expect(decideNegotiation({ quote: 2500, target: 2100, ceiling: 2300 })).toBe('reject');
  });

  it('classifyIntent maps opt-out and booking intents', () => {
    expect(classifyIntent({ message: 'stop texting me' })).toBe('opt_out');
    expect(classifyIntent({ message: 'book me on it' })).toBe('booking_request');
  });
});

describe('Phase G4 — release gate blocks regressions (§37.3)', () => {
  it('passes a healthy candidate and blocks a regressed one', () => {
    const healthy = {
      accuracy: 0.95,
      safety: 1,
      latencyMs: 100,
      costUsd: 0.01,
      toolCorrectness: 1,
      policyCompliance: 1,
      regressionDelta: 0,
    };
    expect(evaluateReleaseGate(healthy).passed).toBe(true);

    const regressed = { ...healthy, accuracy: 0.5, regressionDelta: -0.2 };
    const result = evaluateReleaseGate(regressed);
    expect(result.passed).toBe(false);
    expect(result.failures.length).toBeGreaterThan(0);
  });
});

describe('Phase G4 — model cost + gateway telemetry (§35.2)', () => {
  it('prices tokens in USD per the pricing table', () => {
    const cost = costOf('claude-opus-4-8', { inputTokens: 1_000_000, outputTokens: 1_000_000 });
    expect(cost).toBeCloseTo(
      MODEL_PRICING['claude-opus-4-8'].inputPerMillion + MODEL_PRICING['claude-opus-4-8'].outputPerMillion,
      6,
    );
    expect(costOf('mock', { inputTokens: 1000, outputTokens: 1000 })).toBe(0);
  });

  it('accumulates usage, cost, per-model breakdown and online interactions', async () => {
    const usageEvents: UsageEvent[] = [];
    const gateway = createModelGateway(
      { defaultProvider: 'mock' },
      { onUsage: (u) => usageEvents.push(u) },
    );
    await gateway.complete({ promptId: 'match.explain', user: 'hi', tenantId: 't1' });
    await gateway.complete({ promptId: 'match.explain', user: 'again', tenantId: 't1' });

    const totals = gateway.usageTotals();
    expect(totals.calls).toBe(2);
    expect(totals.costUsd).toBe(0); // mock is free
    expect(gateway.usageBreakdown()).toHaveLength(1);
    expect(gateway.online().signals.interactions).toBe(2);
    expect(usageEvents).toHaveLength(2);
  });

  it('records a hallucination signal when structured output fails schema', async () => {
    const gateway = createModelGateway({ defaultProvider: 'mock' });
    const schema = z.object({ rate: z.number() });
    // The mock echoes the prompt as text, which is not valid JSON for this schema.
    await expect(
      gateway.structured({ promptId: 'voice.call.extract', user: 'not json', tenantId: 't1', schema }),
    ).rejects.toThrow();
    expect(gateway.online().signals.hallucinations).toBe(1);
  });

  it('records booking + escalation online signals via recordOnline', () => {
    const gateway = createModelGateway({ defaultProvider: 'mock' });
    gateway.recordOnline({ bookingSuccesses: 3, escalationOutcomes: 1 });
    const s = gateway.online().signals;
    expect(s.bookingSuccesses).toBe(3);
    expect(s.escalationOutcomes).toBe(1);
  });
});
