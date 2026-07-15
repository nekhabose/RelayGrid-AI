import { describe, it, expect } from 'vitest';
import { detectEscalations } from './escalation';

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
