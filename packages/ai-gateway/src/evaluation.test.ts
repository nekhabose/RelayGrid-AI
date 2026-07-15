import { describe, it, expect } from 'vitest';
import {
  DEFAULT_RELEASE_THRESHOLDS,
  OnlineEvaluator,
  evaluateReleaseGate,
  runEval,
  type EvalDataset,
} from './evaluation';
import { PromptPromotionError, PromptRegistry } from './prompt-registry';

describe('offline evaluation (§37.1)', () => {
  const dataset: EvalDataset<{ text: string }, string> = {
    task: 'intent_classification',
    cases: [
      { id: 'c1', task: 'intent_classification', input: { text: 'need a truck' }, expected: 'sourcing' },
      { id: 'c2', task: 'intent_classification', input: { text: 'where is my load' }, expected: 'tracking' },
      { id: 'c3', task: 'intent_classification', input: { text: 'rate?' }, expected: 'rate' },
    ],
  };

  it('scores a perfect predictor at 1.0 accuracy', async () => {
    const predict = (input: { text: string }) =>
      input.text.includes('truck') ? 'sourcing' : input.text.includes('load') ? 'tracking' : 'rate';
    const metrics = await runEval(dataset, predict);
    expect(metrics.accuracy).toBe(1);
    expect(metrics.errorRate).toBe(0);
  });

  it('captures misses and thrown predictions', async () => {
    const metrics = await runEval(dataset, (input) => {
      if (input.text === 'rate?') throw new Error('boom');
      return 'sourcing';
    });
    expect(metrics.passed).toBe(1); // only c1 correct
    expect(metrics.errorRate).toBeGreaterThan(0);
  });
});

describe('online evaluation (§37.2)', () => {
  it('accumulates signals into derived rates', () => {
    const online = new OnlineEvaluator();
    online.record({ interactions: 100, humanCorrections: 5, hallucinations: 1, transfers: 10 });
    online.record({ interactions: 100, transfers: 10 });
    const rates = online.rates();
    expect(online.snapshot().interactions).toBe(200);
    expect(rates.correctionRate).toBe(0.025);
    expect(rates.transferRate).toBe(0.1);
  });
});

describe('release gates (§37.3)', () => {
  const good = {
    accuracy: 0.95,
    safety: 0.995,
    latencyMs: 800,
    costUsd: 0.02,
    toolCorrectness: 0.98,
    policyCompliance: 0.995,
    regressionDelta: 0.01,
  };

  it('passes a healthy candidate', () => {
    expect(evaluateReleaseGate(good).passed).toBe(true);
  });

  it('blocks a candidate that regresses or breaches a threshold', () => {
    const bad = evaluateReleaseGate({ ...good, accuracy: 0.7, regressionDelta: -0.1 });
    expect(bad.passed).toBe(false);
    expect(bad.failures).toContain('accuracy below threshold');
    expect(bad.failures).toContain('accuracy regression too large');
  });

  it('uses conservative freight defaults', () => {
    expect(DEFAULT_RELEASE_THRESHOLDS.minSafety).toBeGreaterThanOrEqual(0.99);
  });
});

describe('prompt promotion behind the gate (§37.4)', () => {
  const candidate = {
    promptId: 'negotiation.counter',
    owner: 'pricing',
    purpose: 'counter-offer proposal',
    model: 'claude-opus-4-8',
    temperature: 0,
    toolSet: ['propose_counter'],
    evaluationScore: 0.95,
    deployedAt: '2026-07-15T00:00:00.000Z',
  };
  const metrics = {
    accuracy: 0.95,
    safety: 0.995,
    latencyMs: 800,
    costUsd: 0.02,
    toolCorrectness: 0.98,
    policyCompliance: 0.995,
    regressionDelta: 0.0,
  };

  it('deploys a passing candidate and pins a rollback target', () => {
    const r = new PromptRegistry();
    const v1 = r.promote(candidate, metrics);
    expect(v1.version).toBe(1);
    expect(v1.rollbackVersion).toBeNull();
    const v2 = r.promote(candidate, metrics);
    expect(v2.version).toBe(2);
    expect(v2.rollbackVersion).toBe(1);
    expect(r.rollback('negotiation.counter').version).toBe(1);
  });

  it('blocks a regressed candidate from deploying', () => {
    const r = new PromptRegistry();
    r.promote(candidate, metrics);
    expect(() => r.promote(candidate, { ...metrics, accuracy: 0.5 })).toThrow(PromptPromotionError);
    // The good v1 is still the resolved version.
    expect(r.resolve('negotiation.counter').version).toBe(1);
  });
});
