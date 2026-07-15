import { describe, it, expect } from 'vitest';
import { ConflictError } from '@relaygrid/contracts';
import { createReview, decideReview, detectEscalations } from './escalation';

describe('escalation triggers (§24.1)', () => {
  it('returns no triggers when everything is nominal', () => {
    expect(
      detectEscalations({ confidence: 0.9, confidenceThreshold: 0.6, askCents: 100, maxApprovedCents: 200, verificationPassed: true }),
    ).toEqual([]);
  });

  it('fires rate_exceeds_authority when the ask is over the max approved rate', () => {
    expect(detectEscalations({ askCents: 250, maxApprovedCents: 200 })).toContain('rate_exceeds_authority');
  });

  it('fires low_confidence below the threshold', () => {
    expect(detectEscalations({ confidence: 0.4, confidenceThreshold: 0.6 })).toContain('low_confidence');
  });

  it('fires verification and fraud triggers', () => {
    expect(detectEscalations({ verificationPassed: false })).toContain('verification_failed');
    expect(detectEscalations({ fraudScore: 0.9, fraudThreshold: 0.7 })).toContain('high_fraud_risk');
  });

  it('prioritizes a human request first and can return multiple triggers', () => {
    const triggers = detectEscalations({ humanRequested: true, toolFailed: true, ambiguous: true });
    expect(triggers[0]).toBe('human_requested');
    expect(triggers).toEqual(expect.arrayContaining(['tool_failure', 'ambiguous_instructions']));
  });
});

describe('review lifecycle (§24.3 approval queue)', () => {
  const now = '2026-07-14T09:00:00.000Z';
  const later = '2026-07-14T09:05:00.000Z';

  function pending() {
    return createReview({
      id: 'rev-1',
      tenantId: 'tenant-a',
      kind: 'rate_approval',
      loadId: 'load-1',
      triggers: ['rate_exceeds_authority'],
      now,
      context: { carrierAskCents: 300_000 },
    });
  }

  it('creates a pending, version-1 review', () => {
    const review = pending();
    expect(review.status).toBe('pending');
    expect(review.version).toBe(1);
    expect(review.decidedAt).toBeNull();
    expect(review.approvedRateCents).toBeNull();
  });

  it('approves with a rate and bumps the version', () => {
    const decided = decideReview(pending(), { approve: true, decidedBy: 'op-1', now: later, approvedRateCents: 280_000 });
    expect(decided.status).toBe('approved');
    expect(decided.approvedRateCents).toBe(280_000);
    expect(decided.decidedBy).toBe('op-1');
    expect(decided.decidedAt).toBe(later);
    expect(decided.version).toBe(2);
  });

  it('rejecting clears any approved rate', () => {
    const decided = decideReview(pending(), { approve: false, decidedBy: 'op-1', now: later, approvedRateCents: 280_000 });
    expect(decided.status).toBe('rejected');
    expect(decided.approvedRateCents).toBeNull();
  });

  it('refuses to decide a review twice (conflict)', () => {
    const approved = decideReview(pending(), { approve: true, decidedBy: 'op-1', now: later });
    expect(() => decideReview(approved, { approve: false, decidedBy: 'op-2', now: later })).toThrow(ConflictError);
  });
});
