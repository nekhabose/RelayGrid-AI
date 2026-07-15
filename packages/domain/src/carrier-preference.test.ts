import { describe, it, expect } from 'vitest';
import { ConflictError, ValidationError } from '@relaygrid/contracts';
import {
  applyPreferenceConfirmation,
  createExplicitPreference,
  decidePreferenceConfirmation,
  inferConfidence,
  inferPreference,
  isEffectivePreference,
  type PreferenceLearningConfig,
} from './carrier-preference';

const NOW = '2026-07-15T09:00:00.000Z';
let seq = 0;
const nextId = () => `pref-${(seq += 1)}`;

const config: PreferenceLearningConfig = { inferredLearningEnabled: true, confidenceThreshold: 0.7 };

describe('explicit preferences (§10.5)', () => {
  it('creates an active, full-confidence preference', () => {
    const pref = createExplicitPreference({
      id: nextId(),
      tenantId: 'tenant-a',
      carrierId: 'carrier-1',
      kind: 'preferred_destination',
      value: 'TX',
      createdBy: 'user-1',
      now: NOW,
    });
    expect(pref.status).toBe('active');
    expect(pref.confidence).toBe(1);
    expect(isEffectivePreference(pref)).toBe(true);
  });

  it('rejects an unknown kind', () => {
    expect(() =>
      createExplicitPreference({
        id: nextId(),
        tenantId: 'tenant-a',
        carrierId: 'carrier-1',
        kind: 'favorite_color',
        value: 'blue',
        createdBy: 'user-1',
        now: NOW,
      }),
    ).toThrow(ValidationError);
  });
});

describe('inferred preferences (§10.5)', () => {
  it('damps confidence by sample size', () => {
    expect(inferConfidence(1, 0)).toBeCloseTo(0.5, 3); // 1.0 ratio × 0.5 weight
    expect(inferConfidence(9, 1)).toBeGreaterThan(inferConfidence(1, 0));
    expect(inferConfidence(0, 0)).toBe(0);
  });

  it('creates a proposed preference needing confirmation', () => {
    const pref = inferPreference({
      id: nextId(),
      tenantId: 'tenant-a',
      carrierId: 'carrier-1',
      kind: 'preferred_lane',
      value: 'IL->TX',
      acceptedCount: 2,
      rejectedCount: 1,
      createdBy: 'agent',
      now: NOW,
    });
    expect(pref.status).toBe('proposed');
    expect(pref.source).toBe('inferred');
    expect(isEffectivePreference(pref)).toBe(false);
  });
});

describe('decidePreferenceConfirmation (§10.5)', () => {
  const base = inferPreference({
    id: 'p',
    tenantId: 'tenant-a',
    carrierId: 'carrier-1',
    kind: 'preferred_lane',
    value: 'IL->TX',
    acceptedCount: 1,
    rejectedCount: 0,
    createdBy: 'agent',
    now: NOW,
  });

  it('auto-applies explicit preferences', () => {
    const explicit = createExplicitPreference({
      id: 'e',
      tenantId: 'tenant-a',
      carrierId: 'carrier-1',
      kind: 'equipment',
      value: 'reefer',
      createdBy: 'user-1',
      now: NOW,
    });
    expect(decidePreferenceConfirmation(config, explicit).decision).toBe('auto_apply');
  });

  it('discards inferred proposals when learning is disabled', () => {
    const off: PreferenceLearningConfig = { inferredLearningEnabled: false, confidenceThreshold: 0.7 };
    expect(decidePreferenceConfirmation(off, base).decision).toBe('discard');
  });

  it('requires confirmation below the threshold and auto-applies at/above it', () => {
    expect(decidePreferenceConfirmation(config, { ...base, confidence: 0.5 }).decision).toBe(
      'require_confirmation',
    );
    expect(decidePreferenceConfirmation(config, { ...base, confidence: 0.8 }).decision).toBe(
      'auto_apply',
    );
  });
});

describe('applyPreferenceConfirmation (§10.5)', () => {
  const proposed = inferPreference({
    id: 'p',
    tenantId: 'tenant-a',
    carrierId: 'carrier-1',
    kind: 'preferred_lane',
    value: 'IL->TX',
    acceptedCount: 2,
    rejectedCount: 1,
    createdBy: 'agent',
    now: NOW,
  });

  it('confirms a proposed preference and bumps the version', () => {
    const confirmed = applyPreferenceConfirmation(proposed, {
      approve: true,
      decidedBy: 'user-1',
      now: NOW,
    });
    expect(confirmed.status).toBe('confirmed');
    expect(confirmed.version).toBe(2);
    expect(isEffectivePreference(confirmed)).toBe(true);
  });

  it('conflicts on a re-decide', () => {
    const confirmed = applyPreferenceConfirmation(proposed, {
      approve: true,
      decidedBy: 'user-1',
      now: NOW,
    });
    expect(() =>
      applyPreferenceConfirmation(confirmed, { approve: false, decidedBy: 'user-2', now: NOW }),
    ).toThrow(ConflictError);
  });
});
