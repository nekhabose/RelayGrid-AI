import { describe, it, expect } from 'vitest';
import {
  applyDecision,
  decideCounter,
  initialState,
  negotiationStateMachine,
  type NegotiationPolicy,
} from './negotiation';

const policy: NegotiationPolicy = {
  openingOfferCents: 180_000,
  targetCents: 180_000,
  maxApprovedCents: 220_000,
  maxAutonomousIncrementCents: 10_000,
  maxCounters: 3,
  humanApprovalThresholdCents: 210_000,
};

describe('negotiation policy — deterministic decisions (§18.3)', () => {
  it('accepts a carrier ask at or below the current offer', () => {
    const d = decideCounter(policy, initialState(policy), 175_000);
    expect(d.type).toBe('accept');
    if (d.type === 'accept') expect(d.rateCents).toBe(175_000);
  });

  it('counters upward by at most the autonomous increment', () => {
    const d = decideCounter(policy, initialState(policy), 205_000);
    expect(d.type).toBe('counter');
    if (d.type === 'counter') expect(d.rateCents).toBe(190_000); // 180k + 10k increment
  });

  it('escalates when the ask exceeds authority (never auto-agrees over max)', () => {
    const d = decideCounter(policy, initialState(policy), 230_000);
    expect(d.type).toBe('escalate');
    if (d.type === 'escalate') expect(d.reason).toMatch(/maximum approved/);
  });

  it('escalates when the ask is within authority but over the approval threshold', () => {
    const d = decideCounter(policy, initialState(policy), 215_000);
    expect(d.type).toBe('escalate');
    if (d.type === 'escalate') expect(d.reason).toMatch(/approval threshold/);
  });

  it('escalates once the maximum autonomous counters are exhausted', () => {
    const state = { ...initialState(policy), round: 3, lastBrokerOfferCents: 200_000 };
    const d = decideCounter(policy, state, 208_000);
    expect(d.type).toBe('escalate');
    if (d.type === 'escalate') expect(d.reason).toMatch(/maximum autonomous counters/);
  });

  it('honors a valid model proposal but never above authority', () => {
    const within = decideCounter(policy, initialState(policy), 208_000, 185_000);
    expect(within.type).toBe('counter');
    if (within.type === 'counter') expect(within.rateCents).toBe(185_000);
    // A model proposal above the increment ceiling is ignored in favor of policy.
    const clamped = decideCounter(policy, initialState(policy), 208_000, 250_000);
    expect(clamped.type).toBe('counter');
    if (clamped.type === 'counter') expect(clamped.rateCents).toBe(190_000);
  });

  it('accepts when the best autonomous counter meets the ask', () => {
    const state = { ...initialState(policy), lastBrokerOfferCents: 200_000 };
    const d = decideCounter(policy, state, 205_000); // 200k + 10k = 210k >= 205k
    expect(d.type).toBe('accept');
    if (d.type === 'accept') expect(d.rateCents).toBe(205_000);
  });
});

describe('negotiation state transitions', () => {
  it('advances round and status on a counter', () => {
    const s0 = { ...initialState(policy), status: 'initial_offer_sent' as const };
    const d = decideCounter(policy, s0, 205_000);
    const s1 = applyDecision(s0, 205_000, d);
    expect(s1.status).toBe('broker_countered');
    expect(s1.round).toBe(1);
    expect(s1.lastCarrierAskCents).toBe(205_000);
  });

  it('routes an escalation to awaiting_broker_approval', () => {
    const s0 = { ...initialState(policy), status: 'initial_offer_sent' as const };
    const s1 = applyDecision(s0, 230_000, decideCounter(policy, s0, 230_000));
    expect(s1.status).toBe('awaiting_broker_approval');
    expect(negotiationStateMachine.canTransition('awaiting_broker_approval', 'verbal_acceptance')).toBe(true);
  });

  it('models the full §18.1 state machine to agreed', () => {
    expect(negotiationStateMachine.canTransition('verbal_acceptance', 'agreed')).toBe(true);
    expect(negotiationStateMachine.nextStates('agreed')).toHaveLength(0);
  });
});
