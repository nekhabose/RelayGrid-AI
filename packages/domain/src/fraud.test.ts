import { describe, it, expect } from 'vitest';
import { ConflictError } from '@relaygrid/contracts';
import {
  assessCarrierRisk,
  computeRiskScore,
  createFraudCase,
  decideFraudCase,
  verifyCarrier,
  type CarrierVerificationInput,
} from './fraud';

const CLEAN: CarrierVerificationInput = {
  mcVerified: true,
  dotVerified: true,
  authorityActive: true,
  insuranceValid: true,
  safetyRating: 'satisfactory',
  contactVerified: true,
  addressVerified: true,
  emailDomainAgeDays: 900,
  phoneOwnershipVerified: true,
  bankChangeRequested: false,
  factoringVerified: true,
};

describe('verifyCarrier (§23.1)', () => {
  it('passes a fully verified carrier and fails a critical gap', () => {
    expect(verifyCarrier(CLEAN).passed).toBe(true);
    const noInsurance = verifyCarrier({ ...CLEAN, insuranceValid: false });
    expect(noInsurance.passed).toBe(false);
    expect(noInsurance.failed).toContain('insurance');
  });

  it('flags a brand-new email domain but does not block on it', () => {
    const result = verifyCarrier({ ...CLEAN, emailDomainAgeDays: 3 });
    expect(result.failed).toContain('email_domain');
    expect(result.passed).toBe(true); // non-critical
  });
});

describe('assessCarrierRisk (§23.3/§23.4)', () => {
  it('scores a clean carrier low and recommends proceed', () => {
    const a = assessCarrierRisk({ verification: CLEAN });
    expect(a.band).toBe('low');
    expect(a.action).toBe('proceed');
    expect(a.score).toBeLessThan(0.3);
  });

  it('blocks when a critical verification check fails', () => {
    const a = assessCarrierRisk({ verification: { ...CLEAN, authorityActive: false } });
    expect(a.action).toBe('block');
    expect(a.reasons[0]).toContain('operating_authority');
  });

  it('escalates a high-risk signal stack (no critical failure) to a verify recommendation', () => {
    const a = assessCarrierRisk({
      verification: {
        ...CLEAN,
        bankChangeRequested: true,
        addressVerified: false,
        phoneOwnershipVerified: false,
        factoringVerified: false,
        emailDomainAgeDays: 3,
      },
      signals: {
        newOrChangedContact: true,
        newEmailDomain: true,
        bankAccountChange: true,
        multipleCarriersOneNumber: true,
        ipAnomaly: true,
        deviceAnomaly: true,
        locationMismatch: true,
        repeatedFailedVerification: 2,
        suspiciousLaneInterest: true,
        reBrokeringPattern: true,
        historicalClaims: 4,
      },
    });
    expect(a.band).toBe('high');
    // No CRITICAL check failed, so it routes to human verification rather than a hard block.
    expect(a.action).toBe('verify');
  });

  it('is monotonic — adding a signal never lowers the score', () => {
    const base = assessCarrierRisk({ verification: CLEAN });
    const worse = assessCarrierRisk({ verification: CLEAN, signals: { deviceAnomaly: true } });
    expect(worse.score).toBeGreaterThanOrEqual(base.score);
  });

  it('computeRiskScore stays within 0..1', () => {
    const a = assessCarrierRisk({
      verification: { ...CLEAN, mcVerified: false, dotVerified: false, insuranceValid: false },
      signals: { multipleCarriersOneNumber: true, historicalClaims: 9 },
    });
    expect(computeRiskScore(a.components)).toBeLessThanOrEqual(1);
    expect(computeRiskScore(a.components)).toBeGreaterThanOrEqual(0);
  });
});

describe('fraud case lifecycle (§23.5)', () => {
  const mk = () =>
    createFraudCase({
      id: 'fc-1',
      tenantId: 't1',
      carrierId: 'c1',
      loadId: 'l1',
      assessment: assessCarrierRisk({ verification: { ...CLEAN, insuranceValid: false } }),
      now: '2026-07-15T00:00:00.000Z',
    });

  it('captures the §23.5 case fields', () => {
    const c = mk();
    expect(c.status).toBe('open');
    expect(c.evidence.length).toBeGreaterThan(0);
    expect(c.recommendedAction).toBe('block');
    expect(c.riskSummary).toContain('block');
  });

  it('clears to a terminal disposition and rejects a double-decide', () => {
    const decided = decideFraudCase(mk(), {
      decision: 'clear',
      reviewedBy: 'analyst-1',
      notes: 'insurance re-verified',
      now: '2026-07-15T01:00:00.000Z',
    });
    expect(decided.status).toBe('cleared');
    expect(decided.finalDisposition).toBe('clear');
    expect(() =>
      decideFraudCase(decided, { decision: 'block', reviewedBy: 'a2', now: 'x' }),
    ).toThrow(ConflictError);
  });

  it('request_info keeps the case open for a follow-up decision', () => {
    const held = decideFraudCase(mk(), { decision: 'request_info', reviewedBy: 'a1', now: 'n' });
    expect(held.status).toBe('needs_info');
    const blocked = decideFraudCase(held, { decision: 'block', reviewedBy: 'a1', now: 'n2' });
    expect(blocked.status).toBe('blocked');
  });
});
