import type { TenantOwned } from '@relaygrid/contracts';
import { ValidationError } from '@relaygrid/contracts';

/**
 * SMS / WhatsApp messaging platform (spec §17 / plan Phase 3 Epic 3.2). Two-way
 * carrier messaging across channels with the §17.3 compliance controls baked in:
 * consent tracking, opt-out keywords, and quiet hours are DETERMINISTIC gates
 * that block a send before it happens. Like the email agent, the messaging agent
 * never invents transactional facts (§26.7) — money-adjacent or low-confidence
 * content always routes to a human, and reply text is only ever a rendered
 * template or a human-approved draft. The live SMS/WhatsApp provider send is a
 * seam wired at the composition root (deferred, like telephony).
 */

export const MESSAGE_CHANNELS = ['sms', 'whatsapp', 'telegram', 'in_app'] as const;
export type MessageChannel = (typeof MESSAGE_CHANNELS)[number];

export function isMessageChannel(value: string): value is MessageChannel {
  return (MESSAGE_CHANNELS as readonly string[]).includes(value);
}

/** Delivery-receipt lifecycle (§17.2). */
export const DELIVERY_STATUSES = ['queued', 'sent', 'delivered', 'read', 'failed'] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const MESSAGE_STATUSES = [
  'received',
  'drafted',
  'awaiting_approval',
  'sent',
  'deferred',
  'blocked',
  'suppressed',
] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

export interface RichLink {
  kind: 'tracking' | 'rate_confirmation' | 'document_upload';
  url: string;
}

export interface Message extends TenantOwned {
  id: string;
  tenantId: string;
  threadId: string;
  channel: MessageChannel;
  direction: 'inbound' | 'outbound';
  /** The carrier-side address (phone/handle) — the consent + opt-out subject. */
  contactAddress: string;
  carrierId: string | null;
  loadId: string | null;
  body: string;
  richLinks: RichLink[];
  status: MessageStatus;
  deliveryStatus: DeliveryStatus | null;
  sentAt: string | null;
  receivedAt: string;
  version: number;
}

/** Stable thread id from channel + contact so a conversation stays continuous
 * across messages and can hand off between channels (§17.2). */
export function deriveMessageThreadId(channel: MessageChannel, contactAddress: string): string {
  return `msg:${channel}:${contactAddress.trim().toLowerCase()}`;
}

export interface NewInboundMessageInput {
  id: string;
  tenantId: string;
  channel: string;
  contactAddress: string;
  body: string;
  carrierId?: string | null;
  loadId?: string | null;
  now: string;
}

function validateChannelContact(channel: string, contactAddress: string): string[] {
  const issues: string[] = [];
  if (!isMessageChannel(channel)) issues.push(`unknown channel: ${channel}`);
  if (!contactAddress.trim()) issues.push('contactAddress is required');
  return issues;
}

export function createInboundMessage(input: NewInboundMessageInput): Message {
  const issues = validateChannelContact(input.channel, input.contactAddress);
  if (issues.length > 0) throw new ValidationError('Message failed validation', issues);
  const channel = input.channel as MessageChannel;
  return {
    id: input.id,
    tenantId: input.tenantId,
    threadId: deriveMessageThreadId(channel, input.contactAddress),
    channel,
    direction: 'inbound',
    contactAddress: input.contactAddress.trim(),
    carrierId: input.carrierId ?? null,
    loadId: input.loadId ?? null,
    body: input.body ?? '',
    richLinks: [],
    status: 'received',
    deliveryStatus: null,
    sentAt: null,
    receivedAt: input.now,
    version: 1,
  };
}

export interface NewOutboundMessageInput {
  id: string;
  tenantId: string;
  channel: string;
  contactAddress: string;
  body: string;
  richLinks?: RichLink[];
  carrierId?: string | null;
  loadId?: string | null;
  now: string;
}

/** A composed outbound message, initially `drafted` until a decision applies. */
export function createOutboundMessage(input: NewOutboundMessageInput): Message {
  const issues = validateChannelContact(input.channel, input.contactAddress);
  if (!input.body.trim()) issues.push('body is required');
  if (issues.length > 0) throw new ValidationError('Message failed validation', issues);
  const channel = input.channel as MessageChannel;
  return {
    id: input.id,
    tenantId: input.tenantId,
    threadId: deriveMessageThreadId(channel, input.contactAddress),
    channel,
    direction: 'outbound',
    contactAddress: input.contactAddress.trim(),
    carrierId: input.carrierId ?? null,
    loadId: input.loadId ?? null,
    body: input.body,
    richLinks: input.richLinks ?? [],
    status: 'drafted',
    deliveryStatus: null,
    sentAt: null,
    receivedAt: input.now,
    version: 1,
  };
}

/** Opt-out / opt-in keyword detection (§17.3). Case-insensitive, whole-word. */
const OPT_OUT_KEYWORDS = new Set(['stop', 'stopall', 'unsubscribe', 'cancel', 'end', 'quit']);
const OPT_IN_KEYWORDS = new Set(['start', 'yes', 'unstop']);

export function detectConsentKeyword(body: string): 'opt_out' | 'opt_in' | null {
  const first = body.trim().toLowerCase().split(/\s+/)[0] ?? '';
  if (OPT_OUT_KEYWORDS.has(first)) return 'opt_out';
  if (OPT_IN_KEYWORDS.has(first)) return 'opt_in';
  return null;
}

/**
 * Fold a thread's inbound messages (any order) into a consent state (§17.3):
 * the most recent opt-out/opt-in keyword wins. Deterministic — no model.
 */
export function computeThreadConsent(messages: Message[]): { optedOut: boolean } {
  const inbound = messages
    .filter((m) => m.direction === 'inbound')
    .slice()
    .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
  let optedOut = false;
  for (const m of inbound) {
    const kw = detectConsentKeyword(m.body);
    if (kw === 'opt_out') optedOut = true;
    else if (kw === 'opt_in') optedOut = false;
  }
  return { optedOut };
}

/** Content that carries money/authority weight — never auto-sent (§17 / §26.7). */
const MONEY_ADJACENT_HINTS = ['$', 'rate', 'pay', 'quote', 'offer', 'invoice', 'price', 'per mile'];

export function looksMoneyAdjacent(body: string): boolean {
  const lower = body.toLowerCase();
  return MONEY_ADJACENT_HINTS.some((h) => lower.includes(h));
}

export interface MessagingPolicyConfig {
  mode: 'draft_only' | 'human_approval' | 'autonomous';
  confidenceThreshold: number;
  /** Local hour [0,24) at which quiet hours begin (inclusive). */
  quietHoursStart: number;
  /** Local hour [0,24) at which quiet hours end (exclusive). */
  quietHoursEnd: number;
  /** Max autonomous sends per rolling window (§17.3 sending limits). */
  sendingLimitPerWindow: number;
}

export interface OutboundMessageContext {
  hasConsent: boolean;
  optedOut: boolean;
  /** Local hour-of-day [0,24) at send time, in the contact's timezone. */
  localHour: number;
  moneyAdjacent: boolean;
  confidence: number;
  sentInWindow: number;
}

export type MessageAction = 'send' | 'draft' | 'await_approval' | 'defer' | 'block' | 'suppress';

export interface MessageDecision {
  action: MessageAction;
  reason: string;
}

/** True iff `hour` falls in the (possibly midnight-wrapping) quiet window. */
export function withinQuietHours(hour: number, start: number, end: number): boolean {
  if (start === end) return false; // no quiet hours configured
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

/**
 * Decide whether an outbound message may be sent under the tenant's controls
 * (§17.3). Deterministic precedence: an opted-out or non-consenting contact is
 * blocked outright; draft-only mode drafts; quiet hours defer; low-confidence,
 * money-adjacent, or over-limit content routes to a human; otherwise the mode
 * governs. The provider only ever sends what this returns `send` for.
 */
export function decideOutboundMessage(
  config: MessagingPolicyConfig,
  ctx: OutboundMessageContext,
): MessageDecision {
  if (ctx.optedOut) return { action: 'block', reason: 'recipient has opted out' };
  if (!ctx.hasConsent) return { action: 'block', reason: 'no messaging consent on file' };
  if (config.mode === 'draft_only') return { action: 'draft', reason: 'tenant is in draft-only mode' };
  if (withinQuietHours(ctx.localHour, config.quietHoursStart, config.quietHoursEnd)) {
    return { action: 'defer', reason: 'within recipient quiet hours' };
  }
  if (ctx.confidence < config.confidenceThreshold) {
    return { action: 'await_approval', reason: 'confidence below threshold' };
  }
  if (ctx.moneyAdjacent) {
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

/** Render a message template, substituting `{{var}}` placeholders (§17.2). */
export function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? vars[key]! : `{{${key}}}`,
  );
}

/** Record the outcome of the send decision on an outbound message. Pure. */
export function applyMessageDecision(message: Message, decision: MessageDecision, now: string): Message {
  const statusByAction: Record<MessageAction, MessageStatus> = {
    send: 'sent',
    draft: 'drafted',
    await_approval: 'awaiting_approval',
    defer: 'deferred',
    block: 'blocked',
    suppress: 'suppressed',
  };
  return {
    ...message,
    status: statusByAction[decision.action],
    deliveryStatus: decision.action === 'send' ? 'queued' : message.deliveryStatus,
    sentAt: decision.action === 'send' ? now : message.sentAt,
    version: message.version + 1,
  };
}

/** Apply a provider delivery receipt to a sent message (§17.2). Pure. */
export function applyDeliveryReceipt(message: Message, status: DeliveryStatus): Message {
  return { ...message, deliveryStatus: status, version: message.version + 1 };
}
