import type { TenantOwned } from '@relaygrid/contracts';
import { ValidationError } from '@relaygrid/contracts';

/**
 * Email agent (spec §16 / plan Phase 2). Inbound mail is ingested, threaded,
 * classified (§16.3), and structured facts extracted; a reply is then produced
 * under deterministic automation controls (§16.4). Like the voice agent, the
 * email agent NEVER invents transactional facts (§26.7) — a reply is composed
 * only from a schema-validated classification/extraction, and money-adjacent or
 * low-confidence messages route to a human before they can be sent.
 */

/** Email classifications (spec §16.3). */
export const EMAIL_CLASSIFICATIONS = [
  'load_inquiry',
  'rate_offer',
  'counteroffer',
  'tracking_update',
  'appointment_request',
  'appointment_confirmation',
  'rate_confirmation',
  'proof_of_delivery',
  'invoice',
  'detention',
  'layover',
  'claim',
  'payment_question',
  'compliance_request',
  'spam',
] as const;

export type EmailClassification = (typeof EMAIL_CLASSIFICATIONS)[number];

/** Email automation modes (spec §16.4). */
export const EMAIL_AUTOMATION_MODES = ['draft_only', 'human_approval', 'autonomous'] as const;
export type EmailAutomationMode = (typeof EMAIL_AUTOMATION_MODES)[number];

export const EMAIL_STATUSES = [
  'received',
  'classified',
  'drafted',
  'awaiting_approval',
  'sent',
  'suppressed',
] as const;

export type EmailStatus = (typeof EMAIL_STATUSES)[number];

export interface EmailMessage extends TenantOwned {
  id: string;
  tenantId: string;
  threadId: string;
  direction: 'inbound' | 'outbound';
  mailbox: string;
  from: string;
  to: string[];
  subject: string;
  bodyPreview: string;
  loadId: string | null;
  carrierId: string | null;
  classification: EmailClassification | null;
  classificationConfidence: number | null;
  extraction: Record<string, unknown>;
  status: EmailStatus;
  draftBody: string | null;
  sentAt: string | null;
  receivedAt: string;
  version: number;
}

export interface NewEmailInput {
  id: string;
  tenantId: string;
  mailbox: string;
  from: string;
  to: string[];
  subject: string;
  bodyPreview?: string;
  loadId?: string | null;
  carrierId?: string | null;
  now: string;
  /** Optional explicit thread id (e.g. from In-Reply-To); derived otherwise. */
  threadId?: string;
}

/** Strip reply/forward prefixes so a subject threads with its conversation (§16.2). */
export function normalizeSubject(subject: string): string {
  return subject
    .replace(/^\s*(re|fwd|fw)\s*:\s*/gi, '')
    .replace(/^\s*(re|fwd|fw)\s*:\s*/gi, '')
    .trim();
}

/** Derive a stable thread id from mailbox + normalized subject when none is given. */
export function deriveThreadId(mailbox: string, subject: string): string {
  return `thread:${mailbox.toLowerCase()}:${normalizeSubject(subject).toLowerCase()}`;
}

export function createInboundEmail(input: NewEmailInput): EmailMessage {
  const issues: string[] = [];
  if (!input.from.trim()) issues.push('from is required');
  if (input.to.length === 0) issues.push('at least one recipient is required');
  if (!input.mailbox.trim()) issues.push('mailbox is required');
  if (issues.length > 0) throw new ValidationError('Email failed validation', issues);
  return {
    id: input.id,
    tenantId: input.tenantId,
    threadId: input.threadId ?? deriveThreadId(input.mailbox, input.subject),
    direction: 'inbound',
    mailbox: input.mailbox.trim(),
    from: input.from.trim(),
    to: input.to,
    subject: input.subject,
    bodyPreview: input.bodyPreview ?? '',
    loadId: input.loadId ?? null,
    carrierId: input.carrierId ?? null,
    classification: null,
    classificationConfidence: null,
    extraction: {},
    status: 'received',
    draftBody: null,
    sentAt: null,
    receivedAt: input.now,
    version: 1,
  };
}

/** Classifications that carry money/authority weight — never auto-sent (§16.4). */
const MONEY_ADJACENT = new Set<EmailClassification>([
  'rate_offer',
  'counteroffer',
  'rate_confirmation',
  'invoice',
  'payment_question',
  'claim',
]);

export type EmailAction = 'draft' | 'await_approval' | 'send' | 'suppress';

export interface EmailAutomationConfig {
  mode: EmailAutomationMode;
  confidenceThreshold: number;
  /** Recipient domains that always require human approval before sending. */
  restrictedRecipientDomains: string[];
  /** Max autonomous sends per rolling window (§16.4 sending limits). */
  sendingLimitPerWindow: number;
}

export interface EmailDecisionContext {
  classification: EmailClassification;
  confidence: number;
  recipientDomains: string[];
  sentInWindow: number;
}

export interface EmailDecision {
  action: EmailAction;
  reason: string;
}

function domainOf(address: string): string {
  const at = address.lastIndexOf('@');
  return at >= 0 ? address.slice(at + 1).toLowerCase() : address.toLowerCase();
}

/**
 * Decide what to do with a classified email under the tenant's automation controls
 * (§16.4). Deterministic precedence: spam is suppressed; low-confidence,
 * money-adjacent, restricted-domain, and over-limit cases always route to a human;
 * otherwise the tenant's mode governs (draft-only / approval / autonomous). The
 * LLM proposes the reply text; this policy alone decides whether it may be sent.
 */
export function decideEmailAction(config: EmailAutomationConfig, ctx: EmailDecisionContext): EmailDecision {
  if (ctx.classification === 'spam') {
    return { action: 'suppress', reason: 'classified as spam' };
  }
  if (config.mode === 'draft_only') {
    return { action: 'draft', reason: 'tenant is in draft-only mode' };
  }
  if (ctx.confidence < config.confidenceThreshold) {
    return { action: 'await_approval', reason: 'classification confidence below threshold' };
  }
  const restricted = new Set(config.restrictedRecipientDomains.map((d) => d.toLowerCase()));
  if (ctx.recipientDomains.some((d) => restricted.has(domainOf(`x@${d}`)) || restricted.has(d.toLowerCase()))) {
    return { action: 'await_approval', reason: 'recipient domain is restricted' };
  }
  if (MONEY_ADJACENT.has(ctx.classification)) {
    return { action: 'await_approval', reason: 'money-adjacent message requires human approval' };
  }
  if (ctx.sentInWindow >= config.sendingLimitPerWindow) {
    return { action: 'await_approval', reason: 'autonomous sending limit reached' };
  }
  if (config.mode === 'human_approval') {
    return { action: 'await_approval', reason: 'tenant requires human approval' };
  }
  return { action: 'send', reason: 'autonomous send permitted by policy' };
}

export interface ClassifyEmailResult {
  classification: EmailClassification;
  confidence: number;
  extraction?: Record<string, unknown>;
}

/** Attach a (schema-validated) classification to an inbound email (§16.2). */
export function applyEmailClassification(
  email: EmailMessage,
  result: ClassifyEmailResult,
  _now: string,
): EmailMessage {
  if (result.confidence < 0 || result.confidence > 1) {
    throw new ValidationError('email classification confidence must be within [0, 1]');
  }
  return {
    ...email,
    classification: result.classification,
    classificationConfidence: result.confidence,
    extraction: result.extraction ?? {},
    status: 'classified',
    version: email.version + 1,
  };
}

/**
 * Record the outcome of the automation decision on the message. `draft`/`await`
 * store the proposed reply for a human; `send` marks it sent; `suppress` drops it.
 */
export function applyEmailDecision(
  email: EmailMessage,
  decision: EmailDecision,
  draftBody: string,
  now: string,
): EmailMessage {
  const statusByAction: Record<EmailAction, EmailStatus> = {
    draft: 'drafted',
    await_approval: 'awaiting_approval',
    send: 'sent',
    suppress: 'suppressed',
  };
  return {
    ...email,
    draftBody: decision.action === 'suppress' ? null : draftBody,
    status: statusByAction[decision.action],
    sentAt: decision.action === 'send' ? now : email.sentAt,
    version: email.version + 1,
  };
}
