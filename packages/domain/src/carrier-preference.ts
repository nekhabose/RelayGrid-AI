import type { TenantOwned } from '@relaygrid/contracts';
import { ConflictError, ValidationError } from '@relaygrid/contracts';

/**
 * Carrier preference learning (spec §10.5 / plan Phase 3 Epic 3.1). Preferences
 * come from three sources — entered explicitly, extracted from a conversation,
 * or inferred from accepted/rejected loads — each with a confidence level.
 * Inferred/extracted preferences below a tenant confidence threshold require
 * HUMAN CONFIRMATION before they take effect, and a tenant may disable inferred
 * learning entirely. Every change is versioned so the preference history is
 * auditable. Inference is deterministic; a model never silently rewrites a
 * carrier's standing preferences (§26.7).
 */

export const PREFERENCE_SOURCES = ['explicit', 'extracted', 'inferred'] as const;
export type PreferenceSource = (typeof PREFERENCE_SOURCES)[number];

export const PREFERENCE_KINDS = [
  'preferred_destination',
  'preferred_lane',
  'equipment',
  'min_rate',
  'avoid_state',
  'communication_language',
] as const;
export type PreferenceKind = (typeof PREFERENCE_KINDS)[number];

export function isPreferenceKind(value: string): value is PreferenceKind {
  return (PREFERENCE_KINDS as readonly string[]).includes(value);
}

export const PREFERENCE_STATUSES = ['active', 'proposed', 'confirmed', 'rejected'] as const;
export type PreferenceStatus = (typeof PREFERENCE_STATUSES)[number];

export interface CarrierPreference extends TenantOwned {
  id: string;
  tenantId: string;
  carrierId: string;
  kind: PreferenceKind;
  value: string;
  source: PreferenceSource;
  /** 0..1 confidence; 1.0 for explicit, computed for inferred. */
  confidence: number;
  status: PreferenceStatus;
  createdBy: string;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  version: number;
}

export interface NewExplicitPreferenceInput {
  id: string;
  tenantId: string;
  carrierId: string;
  kind: string;
  value: string;
  createdBy: string;
  now: string;
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

function validateBase(carrierId: string, kind: string, value: string): string[] {
  const issues: string[] = [];
  if (!carrierId.trim()) issues.push('carrierId is required');
  if (!isPreferenceKind(kind)) issues.push(`unknown preference kind: ${kind}`);
  if (!value.trim()) issues.push('value is required');
  return issues;
}

/** A preference the user typed directly — active immediately, full confidence. */
export function createExplicitPreference(input: NewExplicitPreferenceInput): CarrierPreference {
  const issues = validateBase(input.carrierId, input.kind, input.value);
  if (issues.length > 0) throw new ValidationError('Preference failed validation', issues);
  return {
    id: input.id,
    tenantId: input.tenantId,
    carrierId: input.carrierId,
    kind: input.kind as PreferenceKind,
    value: input.value.trim(),
    source: 'explicit',
    confidence: 1,
    status: 'active',
    createdBy: input.createdBy,
    createdAt: input.now,
    decidedAt: input.now,
    decidedBy: input.createdBy,
    version: 1,
  };
}

export interface InferPreferenceInput {
  id: string;
  tenantId: string;
  carrierId: string;
  kind: string;
  value: string;
  source?: Extract<PreferenceSource, 'inferred' | 'extracted'>;
  acceptedCount: number;
  rejectedCount: number;
  createdBy: string;
  now: string;
}

/**
 * Confidence from accepted/rejected history: the acceptance ratio damped by
 * sample size, so a 1-of-1 signal is weaker than a 9-of-10 one. Deterministic.
 */
export function inferConfidence(acceptedCount: number, rejectedCount: number): number {
  const total = acceptedCount + rejectedCount;
  if (total <= 0) return 0;
  const ratio = acceptedCount / total;
  // Sample-size damping approaches 1 as total grows (5 observations ≈ 0.83).
  const sampleWeight = total / (total + 1);
  return clamp01(Number((ratio * sampleWeight).toFixed(4)));
}

/**
 * Build an inferred/extracted preference in the `proposed` state — it does not
 * take effect until `decidePreferenceConfirmation` clears it (auto or human).
 */
export function inferPreference(input: InferPreferenceInput): CarrierPreference {
  const issues = validateBase(input.carrierId, input.kind, input.value);
  if (input.acceptedCount < 0 || input.rejectedCount < 0) {
    issues.push('accepted/rejected counts must be non-negative');
  }
  if (issues.length > 0) throw new ValidationError('Preference failed validation', issues);
  return {
    id: input.id,
    tenantId: input.tenantId,
    carrierId: input.carrierId,
    kind: input.kind as PreferenceKind,
    value: input.value.trim(),
    source: input.source ?? 'inferred',
    confidence: inferConfidence(input.acceptedCount, input.rejectedCount),
    status: 'proposed',
    createdBy: input.createdBy,
    createdAt: input.now,
    decidedAt: null,
    decidedBy: null,
    version: 1,
  };
}

export interface PreferenceLearningConfig {
  /** A tenant may switch off inferred learning entirely (§10.5). */
  inferredLearningEnabled: boolean;
  /** Below this confidence an inferred preference needs human confirmation. */
  confidenceThreshold: number;
}

export type PreferenceConfirmationDecision = 'auto_apply' | 'require_confirmation' | 'discard';

export interface PreferenceConfirmationResult {
  decision: PreferenceConfirmationDecision;
  reason: string;
}

/**
 * Decide how a proposed preference is handled (§10.5). Explicit preferences are
 * always applied; when inferred learning is disabled an inferred proposal is
 * discarded; high-confidence proposals auto-apply; everything else routes to a
 * human for confirmation. Deterministic precedence — the model never decides.
 */
export function decidePreferenceConfirmation(
  config: PreferenceLearningConfig,
  pref: CarrierPreference,
): PreferenceConfirmationResult {
  if (pref.source === 'explicit') {
    return { decision: 'auto_apply', reason: 'explicit user preference' };
  }
  if (pref.source === 'inferred' && !config.inferredLearningEnabled) {
    return { decision: 'discard', reason: 'inferred learning is disabled for this tenant' };
  }
  if (pref.confidence >= config.confidenceThreshold) {
    return { decision: 'auto_apply', reason: 'confidence at or above threshold' };
  }
  return { decision: 'require_confirmation', reason: 'confidence below threshold' };
}

export interface PreferenceConfirmationInput {
  approve: boolean;
  decidedBy: string;
  now: string;
}

/**
 * Apply a human (or auto) confirmation to a proposed preference, bumping the
 * version. Confirming anything but a `proposed` preference is a conflict — the
 * guard behind the service's optimistic-lock update.
 */
export function applyPreferenceConfirmation(
  pref: CarrierPreference,
  decision: PreferenceConfirmationInput,
): CarrierPreference {
  if (pref.status !== 'proposed') {
    throw new ConflictError(`preference ${pref.id} is already ${pref.status}`);
  }
  return {
    ...pref,
    status: decision.approve ? 'confirmed' : 'rejected',
    decidedAt: decision.now,
    decidedBy: decision.decidedBy,
    version: pref.version + 1,
  };
}

/** A confirmed/active preference is the only kind matching may act on (§13.3). */
export function isEffectivePreference(pref: CarrierPreference): boolean {
  return pref.status === 'active' || pref.status === 'confirmed';
}
