import type { TenantOwned } from '@relaygrid/contracts';
import { ConflictError, ValidationError } from '@relaygrid/contracts';
import { StateMachine } from './state-machine';

/**
 * Fraud & compliance (spec §23 / plan Phase 4). Carrier verification (§23.1),
 * risk signals (§23.3), the risk score (§23.4), and the fraud review case
 * (§23.5). Every calculation here is DETERMINISTIC: identity, authority, and
 * transaction risk are computed from explicit signals and verification results,
 * never inferred by a model (§26.7). A high-risk assessment opens a review case
 * for a human (§24) rather than the agent blocking or clearing a carrier on its
 * own. `high_fraud_risk` is already an escalation trigger (§24.1, escalation.ts).
 */

// --- §23.1 Carrier verification -------------------------------------------

export const SAFETY_RATINGS = ['satisfactory', 'conditional', 'unsatisfactory', 'unrated'] as const;
export type SafetyRating = (typeof SAFETY_RATINGS)[number];

/** Inputs to the §23.1 verification checks. Each field is an external fact. */
export interface CarrierVerificationInput {
  mcVerified: boolean;
  dotVerified: boolean;
  authorityActive: boolean;
  insuranceValid: boolean;
  safetyRating: SafetyRating;
  contactVerified: boolean;
  addressVerified: boolean;
  /** Age of the carrier's email domain in days (a brand-new domain is a §23.3 signal). */
  emailDomainAgeDays: number | null;
  phoneOwnershipVerified: boolean;
  /** A pending bank-account change must be human-verified before any payment (§23.1). */
  bankChangeRequested: boolean;
  factoringVerified: boolean;
}

export interface VerificationCheck {
  name: string;
  passed: boolean;
  /** True when a failure is definitively disqualifying rather than merely a risk signal. */
  critical: boolean;
}

export interface VerificationResult {
  checks: VerificationCheck[];
  failed: string[];
  /** True when no CRITICAL check failed — the carrier may transact pending risk review. */
  passed: boolean;
}

/** Run the §23.1 verification checks deterministically. */
export function verifyCarrier(input: CarrierVerificationInput): VerificationResult {
  const checks: VerificationCheck[] = [
    { name: 'mc_number', passed: input.mcVerified, critical: true },
    { name: 'usdot_number', passed: input.dotVerified, critical: true },
    { name: 'operating_authority', passed: input.authorityActive, critical: true },
    { name: 'insurance', passed: input.insuranceValid, critical: true },
    { name: 'safety_status', passed: input.safetyRating !== 'unsatisfactory', critical: true },
    { name: 'contact_information', passed: input.contactVerified, critical: false },
    { name: 'address', passed: input.addressVerified, critical: false },
    {
      name: 'email_domain',
      passed: input.emailDomainAgeDays === null || input.emailDomainAgeDays >= 30,
      critical: false,
    },
    { name: 'phone_ownership', passed: input.phoneOwnershipVerified, critical: false },
    { name: 'bank_change', passed: !input.bankChangeRequested, critical: false },
    { name: 'factoring', passed: input.factoringVerified, critical: false },
  ];
  const failed = checks.filter((c) => !c.passed).map((c) => c.name);
  const passed = checks.every((c) => c.passed || !c.critical);
  return { checks, failed, passed };
}

// --- §23.3 Risk signals ----------------------------------------------------

/** Observable risk signals (spec §23.3). Booleans are present/absent; counts scale. */
export interface RiskSignals {
  newOrChangedContact?: boolean;
  newEmailDomain?: boolean;
  bankAccountChange?: boolean;
  multipleCarriersOneNumber?: boolean;
  ipAnomaly?: boolean;
  deviceAnomaly?: boolean;
  locationMismatch?: boolean;
  repeatedFailedVerification?: number;
  suspiciousLaneInterest?: boolean;
  reBrokeringPattern?: boolean;
  historicalClaims?: number;
  unusualDocumentMetadata?: boolean;
}

// --- §23.4 Risk score ------------------------------------------------------

/** The nine risk components the score must include (spec §23.4). Each 0..1. */
export interface RiskComponents {
  identity: number;
  authority: number;
  insurance: number;
  contactChange: number;
  device: number;
  location: number;
  behavioral: number;
  historical: number;
  transaction: number;
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

/** Relative weight of each component in the aggregate risk score. */
export const RISK_WEIGHTS: RiskComponents = {
  identity: 0.16,
  authority: 0.16,
  insurance: 0.14,
  contactChange: 0.1,
  device: 0.08,
  location: 0.1,
  behavioral: 0.1,
  historical: 0.06,
  transaction: 0.1,
};

/**
 * Derive the nine §23.4 risk components from verification + signals.
 * Deterministic and monotonic: adding a risk signal never lowers a component.
 */
export function computeRiskComponents(
  verification: VerificationResult,
  signals: RiskSignals,
): RiskComponents {
  const has = (name: string) => verification.failed.includes(name);
  const failedVerifications = signals.repeatedFailedVerification ?? 0;
  const claims = signals.historicalClaims ?? 0;

  const identity = clamp01(
    (has('mc_number') ? 0.5 : 0) +
      (has('usdot_number') ? 0.3 : 0) +
      (signals.newEmailDomain || has('email_domain') ? 0.2 : 0) +
      (signals.multipleCarriersOneNumber ? 0.3 : 0),
  );
  const authority = clamp01(
    (has('operating_authority') ? 0.6 : 0) + (has('safety_status') ? 0.4 : 0),
  );
  const insurance = clamp01(has('insurance') ? 0.9 : 0);
  const contactChange = clamp01(
    (signals.newOrChangedContact ? 0.4 : 0) +
      (signals.bankAccountChange || has('bank_change') ? 0.5 : 0) +
      (has('phone_ownership') ? 0.2 : 0),
  );
  const device = clamp01((signals.deviceAnomaly ? 0.6 : 0) + (signals.ipAnomaly ? 0.4 : 0));
  const location = clamp01((signals.locationMismatch ? 0.7 : 0) + (has('address') ? 0.3 : 0));
  const behavioral = clamp01(
    (signals.suspiciousLaneInterest ? 0.4 : 0) +
      (signals.reBrokeringPattern ? 0.6 : 0) +
      Math.min(0.6, failedVerifications * 0.3),
  );
  const historical = clamp01(Math.min(1, claims * 0.25));
  const transaction = clamp01(
    (signals.bankAccountChange || has('bank_change') ? 0.5 : 0) +
      (has('factoring') ? 0.3 : 0) +
      (signals.reBrokeringPattern ? 0.2 : 0),
  );

  return { identity, authority, insurance, contactChange, device, location, behavioral, historical, transaction };
}

/** Weighted aggregate risk score in 0..1 (spec §23.4). */
export function computeRiskScore(components: RiskComponents): number {
  const keys = Object.keys(RISK_WEIGHTS) as (keyof RiskComponents)[];
  const wsum = keys.reduce((s, k) => s + RISK_WEIGHTS[k], 0);
  const total = keys.reduce((s, k) => s + RISK_WEIGHTS[k] * components[k], 0) / (wsum || 1);
  return Number(clamp01(total).toFixed(4));
}

export type RiskBand = 'low' | 'medium' | 'high';

export function riskBand(score: number): RiskBand {
  if (score >= 0.6) return 'high';
  if (score >= 0.3) return 'medium';
  return 'low';
}

export type RecommendedAction = 'proceed' | 'verify' | 'block';

export interface RiskAssessment {
  score: number;
  band: RiskBand;
  components: RiskComponents;
  action: RecommendedAction;
  /** Human-readable drivers of the score, highest components first. */
  reasons: string[];
  verification: VerificationResult;
}

export interface AssessCarrierInput {
  verification: CarrierVerificationInput;
  signals?: RiskSignals;
  /** Above this score a case is opened for human review (default 0.6). */
  reviewThreshold?: number;
}

/**
 * Assess a carrier's fraud risk (spec §23). A failed CRITICAL verification check
 * forces `block`; otherwise the band drives the action (high → verify via a human
 * case, medium → verify, low → proceed). The agent never clears a high-risk
 * carrier autonomously — the service opens a §23.5 case.
 */
export function assessCarrierRisk(input: AssessCarrierInput): RiskAssessment {
  const verification = verifyCarrier(input.verification);
  const signals = input.signals ?? {};
  const components = computeRiskComponents(verification, signals);
  const score = computeRiskScore(components);
  const band = riskBand(score);
  const threshold = input.reviewThreshold ?? 0.6;

  let action: RecommendedAction;
  if (!verification.passed) action = 'block';
  else if (band === 'high' || score >= threshold) action = 'verify';
  else if (band === 'medium') action = 'verify';
  else action = 'proceed';

  const reasons = (Object.keys(components) as (keyof RiskComponents)[])
    .filter((k) => components[k] > 0)
    .sort((a, b) => components[b] - components[a])
    .map((k) => `${k} risk ${components[k].toFixed(2)}`);
  if (!verification.passed) {
    reasons.unshift(`failed critical checks: ${verification.failed.join(', ')}`);
  }

  return { score, band, components, action, reasons, verification };
}

// --- §23.5 Fraud review case ----------------------------------------------

export const FRAUD_CASE_STATUSES = ['open', 'needs_info', 'cleared', 'blocked'] as const;
export type FraudCaseStatus = (typeof FRAUD_CASE_STATUSES)[number];

export const fraudCaseStateMachine = new StateMachine<FraudCaseStatus>({
  open: ['needs_info', 'cleared', 'blocked'],
  needs_info: ['cleared', 'blocked'],
  cleared: [],
  blocked: [],
});

/** A fraud review case (spec §23.5) — everything a human needs to decide. */
export interface FraudCase extends TenantOwned {
  id: string;
  tenantId: string;
  carrierId: string;
  loadId: string | null;
  riskScore: number;
  band: RiskBand;
  riskSummary: string;
  /** Supporting evidence (failed checks + risk reasons). */
  evidence: string[];
  relatedCommunications: string[];
  recommendedAction: RecommendedAction;
  status: FraudCaseStatus;
  reviewerDecision: string | null;
  reviewerNotes: string | null;
  finalDisposition: string | null;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  version: number;
}

export interface NewFraudCaseInput {
  id: string;
  tenantId: string;
  carrierId: string;
  loadId?: string | null;
  assessment: RiskAssessment;
  relatedCommunications?: string[];
  now: string;
}

export function createFraudCase(input: NewFraudCaseInput): FraudCase {
  if (!input.carrierId.trim()) {
    throw new ValidationError('Fraud case failed validation', ['carrierId is required']);
  }
  const a = input.assessment;
  return {
    id: input.id,
    tenantId: input.tenantId,
    carrierId: input.carrierId,
    loadId: input.loadId ?? null,
    riskScore: a.score,
    band: a.band,
    riskSummary: `Risk ${a.band} (${a.score.toFixed(2)}); recommended: ${a.action}`,
    evidence: a.reasons,
    relatedCommunications: input.relatedCommunications ?? [],
    recommendedAction: a.action,
    status: 'open',
    reviewerDecision: null,
    reviewerNotes: null,
    finalDisposition: null,
    createdAt: input.now,
    decidedAt: null,
    decidedBy: null,
    version: 1,
  };
}

export interface FraudCaseDecisionInput {
  /** `clear` lets the carrier transact; `block` bans it; `request_info` holds it. */
  decision: 'clear' | 'block' | 'request_info';
  reviewedBy: string;
  notes?: string;
  disposition?: string;
  now: string;
}

/**
 * Apply a human decision to a fraud case, bumping the version. Deciding a case
 * that is already terminal (cleared/blocked) is a conflict — the guard behind
 * the service's optimistic-lock update, so two analysts can never double-decide.
 */
export function decideFraudCase(fraudCase: FraudCase, decision: FraudCaseDecisionInput): FraudCase {
  const to: FraudCaseStatus =
    decision.decision === 'clear' ? 'cleared' : decision.decision === 'block' ? 'blocked' : 'needs_info';
  if (!fraudCaseStateMachine.canTransition(fraudCase.status, to)) {
    throw new ConflictError(`fraud case ${fraudCase.id} is already ${fraudCase.status}`);
  }
  const terminal = to === 'cleared' || to === 'blocked';
  return {
    ...fraudCase,
    status: to,
    reviewerDecision: decision.decision,
    reviewerNotes: decision.notes ?? fraudCase.reviewerNotes,
    finalDisposition: terminal ? (decision.disposition ?? decision.decision) : fraudCase.finalDisposition,
    decidedAt: terminal ? decision.now : fraudCase.decidedAt,
    decidedBy: terminal ? decision.reviewedBy : fraudCase.decidedBy,
    version: fraudCase.version + 1,
  };
}
