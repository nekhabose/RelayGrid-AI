import { createHmac, timingSafeEqual } from 'node:crypto';
import type { TenantOwned } from '@relaygrid/contracts';
import { ValidationError } from '@relaygrid/contracts';

/**
 * Integration platform (spec §25 / plan Phase 2). Every external system — TMS,
 * load boards, telematics, e-sign — is reached through a connector with a uniform
 * contract: credentialed, tenant-enabled, health-tracked, retryable, replayable,
 * and with every call written to the integration event log (§25.4). This is the
 * framework the first (TMS) connector plugs into; adding a connector is data, not
 * new plumbing.
 */

/** Integration categories (spec §25.1). */
export const INTEGRATION_CATEGORIES = [
  'tms',
  'load_board',
  'telematics',
  'eld',
  'compliance_data',
  'email',
  'telephony',
  'messaging',
  'mapping',
  'market_rate',
  'esign',
  'storage',
  'analytics',
] as const;

export type IntegrationCategory = (typeof INTEGRATION_CATEGORIES)[number];

export const INTEGRATION_STATUSES = ['registered', 'enabled', 'disabled'] as const;
export type IntegrationStatus = (typeof INTEGRATION_STATUSES)[number];

export const INTEGRATION_HEALTH = ['unknown', 'healthy', 'degraded', 'down'] as const;
export type IntegrationHealth = (typeof INTEGRATION_HEALTH)[number];

/**
 * A tenant's connector to one external provider. Versioned for optimistic locking
 * so enable/disable/health updates are concurrency-safe.
 */
export interface Integration extends TenantOwned {
  id: string;
  tenantId: string;
  category: IntegrationCategory;
  provider: string;
  status: IntegrationStatus;
  /** Opaque reference into the secrets manager — never the secret itself (§32). */
  credentialsRef: string | null;
  /** Webhook HMAC secret reference (verification happens in the domain). */
  webhookSecretRef: string | null;
  /** Field-mapping configuration (§25.2) applied when normalizing payloads. */
  mappingConfig: Record<string, string>;
  health: IntegrationHealth;
  lastCallAt: string | null;
  lastErrorCategory: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface NewIntegrationInput {
  id: string;
  tenantId: string;
  category: string;
  provider: string;
  credentialsRef?: string | null;
  webhookSecretRef?: string | null;
  mappingConfig?: Record<string, string>;
  now: string;
}

export function isIntegrationCategory(value: string): value is IntegrationCategory {
  return (INTEGRATION_CATEGORIES as readonly string[]).includes(value);
}

export function createIntegration(input: NewIntegrationInput): Integration {
  const issues: string[] = [];
  if (!isIntegrationCategory(input.category)) issues.push(`unknown category: ${input.category}`);
  if (!input.provider.trim()) issues.push('provider is required');
  if (issues.length > 0) throw new ValidationError('Integration failed validation', issues);
  return {
    id: input.id,
    tenantId: input.tenantId,
    category: input.category as IntegrationCategory,
    provider: input.provider.trim(),
    status: 'registered',
    credentialsRef: input.credentialsRef ?? null,
    webhookSecretRef: input.webhookSecretRef ?? null,
    mappingConfig: input.mappingConfig ?? {},
    health: 'unknown',
    lastCallAt: null,
    lastErrorCategory: null,
    createdAt: input.now,
    updatedAt: input.now,
    version: 1,
  };
}

export function setIntegrationEnabled(i: Integration, enabled: boolean, now: string): Integration {
  return {
    ...i,
    status: enabled ? 'enabled' : 'disabled',
    updatedAt: now,
    version: i.version + 1,
  };
}

// --- Integration event log (spec §25.4) ---

export const INTEGRATION_CALL_STATUSES = ['success', 'failure', 'retrying', 'dead_lettered'] as const;
export type IntegrationCallStatus = (typeof INTEGRATION_CALL_STATUSES)[number];

/** Broad, deterministic error categories used for retry policy and dashboards. */
export const ERROR_CATEGORIES = [
  'none',
  'auth',
  'rate_limit',
  'timeout',
  'network',
  'validation',
  'server',
  'unknown',
] as const;

export type ErrorCategory = (typeof ERROR_CATEGORIES)[number];

/**
 * One row of the integration event log (§25.4). Append-only and tenant-scoped;
 * request/response metadata is REDACTED (no secrets, no PII bodies) — only the
 * shape needed to debug and replay. This is the audit surface for every external
 * interaction.
 */
export interface IntegrationCall extends TenantOwned {
  id: string;
  tenantId: string;
  integrationId: string;
  provider: string;
  operation: string;
  requestId: string;
  correlationId: string;
  occurredAt: string;
  status: IntegrationCallStatus;
  retryCount: number;
  errorCategory: ErrorCategory;
  requestMeta: Record<string, unknown>;
  responseMeta: Record<string, unknown>;
}

/** Whether a failed call should be retried given its error category (§25.2). */
export function isRetryable(category: ErrorCategory): boolean {
  return category === 'rate_limit' || category === 'timeout' || category === 'network' || category === 'server';
}

// --- Webhook verification (spec §25.3) ---

export type WebhookVerification =
  | { ok: true }
  | { ok: false; reason: string; category: 'signature' | 'timestamp' | 'replay' };

export interface WebhookVerificationInput {
  secret: string;
  /** Received signature, hex, optionally prefixed `sha256=`. */
  signature: string;
  /** Timestamp the sender signed, epoch milliseconds. */
  timestampMs: number;
  rawBody: string;
  nowMs: number;
  /** Max clock skew tolerated before the request is considered a replay risk. */
  toleranceMs?: number;
  /** Unique delivery id; `seen` returns true if it was already processed. */
  deliveryId: string;
  seen: (deliveryId: string) => boolean;
}

/** Compute the canonical HMAC-SHA256 signature over `${timestampMs}.${rawBody}`. */
export function computeWebhookSignature(secret: string, timestampMs: number, rawBody: string): string {
  return createHmac('sha256', secret).update(`${timestampMs}.${rawBody}`).digest('hex');
}

/**
 * Verify an inbound webhook (§25.3): signature (timing-safe HMAC), timestamp
 * window (replay protection), and delivery-id de-duplication. Schema validation
 * is layered by the caller (Zod) after this passes. Deterministic and pure aside
 * from the injected `seen` predicate.
 */
export function verifyWebhook(input: WebhookVerificationInput): WebhookVerification {
  const tolerance = input.toleranceMs ?? 5 * 60 * 1000;
  if (Math.abs(input.nowMs - input.timestampMs) > tolerance) {
    return { ok: false, reason: 'timestamp outside tolerance', category: 'timestamp' };
  }
  const expected = computeWebhookSignature(input.secret, input.timestampMs, input.rawBody);
  const received = input.signature.replace(/^sha256=/, '');
  const expectedBuf = Buffer.from(expected, 'hex');
  const receivedBuf = Buffer.from(received, 'hex');
  if (expectedBuf.length !== receivedBuf.length || !timingSafeEqual(expectedBuf, receivedBuf)) {
    return { ok: false, reason: 'signature mismatch', category: 'signature' };
  }
  if (input.seen(input.deliveryId)) {
    return { ok: false, reason: 'duplicate delivery id', category: 'replay' };
  }
  return { ok: true };
}
