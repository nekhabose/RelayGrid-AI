import { describe, it, expect } from 'vitest';
import { ValidationError } from '@relaygrid/contracts';
import {
  applyEmailClassification,
  applyEmailDecision,
  createInboundEmail,
  decideEmailAction,
  deriveThreadId,
  normalizeSubject,
  type EmailAutomationConfig,
  type EmailDecisionContext,
} from './email';

const NOW = '2026-07-15T09:00:00.000Z';

function config(overrides: Partial<EmailAutomationConfig> = {}): EmailAutomationConfig {
  return {
    mode: 'autonomous',
    confidenceThreshold: 0.7,
    restrictedRecipientDomains: [],
    sendingLimitPerWindow: 50,
    ...overrides,
  };
}

function decisionCtx(overrides: Partial<EmailDecisionContext> = {}): EmailDecisionContext {
  return {
    classification: 'tracking_update',
    confidence: 0.9,
    recipientDomains: ['carrier.com'],
    sentInWindow: 0,
    ...overrides,
  };
}

describe('email threading (§16.2)', () => {
  it('normalizes reply/forward prefixes', () => {
    expect(normalizeSubject('Re: Fwd: Load 42')).toBe('Load 42');
    expect(normalizeSubject('RE: RE: quote')).toBe('quote');
  });

  it('threads replies to the same conversation', () => {
    const a = deriveThreadId('ops@broker.com', 'Load 42 available?');
    const b = deriveThreadId('ops@broker.com', 'Re: Load 42 available?');
    expect(a).toBe(b);
  });
});

describe('email ingestion & classification (§16.2/§16.3)', () => {
  it('creates an inbound email with a derived thread id', () => {
    const e = createInboundEmail({
      id: 'e1',
      tenantId: 't1',
      mailbox: 'ops@broker.com',
      from: 'dispatch@carrier.com',
      to: ['ops@broker.com'],
      subject: 'Re: Load 42',
      now: NOW,
    });
    expect(e.direction).toBe('inbound');
    expect(e.status).toBe('received');
    expect(e.threadId).toContain('load 42');
  });

  it('rejects an email with no sender or recipients', () => {
    expect(() =>
      createInboundEmail({ id: 'e', tenantId: 't', mailbox: 'm@b.com', from: '', to: [], subject: 's', now: NOW }),
    ).toThrow(ValidationError);
  });

  it('attaches a schema-validated classification', () => {
    const e = createInboundEmail({ id: 'e1', tenantId: 't1', mailbox: 'ops@b.com', from: 'c@c.com', to: ['ops@b.com'], subject: 'rate', now: NOW });
    const classified = applyEmailClassification(e, { classification: 'rate_offer', confidence: 0.88, extraction: { rateUsd: 2100 } }, NOW);
    expect(classified.classification).toBe('rate_offer');
    expect(classified.status).toBe('classified');
    expect(() => applyEmailClassification(e, { classification: 'spam', confidence: 2 }, NOW)).toThrow(ValidationError);
  });
});

describe('email automation controls (§16.4)', () => {
  it('suppresses spam outright', () => {
    expect(decideEmailAction(config(), decisionCtx({ classification: 'spam' })).action).toBe('suppress');
  });

  it('draft-only mode always drafts', () => {
    expect(decideEmailAction(config({ mode: 'draft_only' }), decisionCtx()).action).toBe('draft');
  });

  it('routes money-adjacent messages to human approval even in autonomous mode', () => {
    expect(decideEmailAction(config(), decisionCtx({ classification: 'rate_offer' })).action).toBe('await_approval');
    expect(decideEmailAction(config(), decisionCtx({ classification: 'invoice' })).action).toBe('await_approval');
  });

  it('routes low-confidence to human approval', () => {
    expect(decideEmailAction(config(), decisionCtx({ confidence: 0.5 })).action).toBe('await_approval');
  });

  it('routes restricted recipient domains to human approval', () => {
    const decision = decideEmailAction(config({ restrictedRecipientDomains: ['shipper.com'] }), decisionCtx({ recipientDomains: ['shipper.com'] }));
    expect(decision.action).toBe('await_approval');
  });

  it('throttles autonomous sends past the sending limit', () => {
    expect(decideEmailAction(config({ sendingLimitPerWindow: 5 }), decisionCtx({ sentInWindow: 5 })).action).toBe('await_approval');
  });

  it('autonomously sends a safe, confident, informational reply', () => {
    const decision = decideEmailAction(config(), decisionCtx({ classification: 'tracking_update' }));
    expect(decision.action).toBe('send');
  });

  it('applies the decision to the message, recording sent state', () => {
    const e = createInboundEmail({ id: 'e1', tenantId: 't1', mailbox: 'ops@b.com', from: 'c@c.com', to: ['c@c.com'], subject: 'status', now: NOW });
    const classified = applyEmailClassification(e, { classification: 'tracking_update', confidence: 0.9 }, NOW);
    const sent = applyEmailDecision(classified, { action: 'send', reason: 'ok' }, 'Your load is in transit.', NOW);
    expect(sent.status).toBe('sent');
    expect(sent.sentAt).toBe(NOW);
    expect(sent.draftBody).toContain('in transit');
  });
});
