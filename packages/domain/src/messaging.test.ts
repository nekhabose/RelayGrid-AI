import { describe, it, expect } from 'vitest';
import { ValidationError } from '@relaygrid/contracts';
import {
  applyDeliveryReceipt,
  applyMessageDecision,
  computeThreadConsent,
  createInboundMessage,
  createOutboundMessage,
  decideOutboundMessage,
  detectConsentKeyword,
  deriveMessageThreadId,
  looksMoneyAdjacent,
  renderTemplate,
  withinQuietHours,
  type MessagingPolicyConfig,
  type OutboundMessageContext,
} from './messaging';

const NOW = '2026-07-15T09:00:00.000Z';
let seq = 0;
const nextId = () => `msg-${(seq += 1)}`;

const config: MessagingPolicyConfig = {
  mode: 'autonomous',
  confidenceThreshold: 0.7,
  quietHoursStart: 21,
  quietHoursEnd: 8,
  sendingLimitPerWindow: 50,
};

function outboundCtx(overrides: Partial<OutboundMessageContext> = {}): OutboundMessageContext {
  return {
    hasConsent: true,
    optedOut: false,
    localHour: 12,
    moneyAdjacent: false,
    confidence: 0.9,
    sentInWindow: 0,
    ...overrides,
  };
}

describe('message creation (§17)', () => {
  it('threads inbound by channel + contact', () => {
    const m = createInboundMessage({
      id: nextId(),
      tenantId: 'tenant-a',
      channel: 'sms',
      contactAddress: '+1 312 555 0123',
      body: 'on my way',
      now: NOW,
    });
    expect(m.threadId).toBe(deriveMessageThreadId('sms', '+1 312 555 0123'));
    expect(m.direction).toBe('inbound');
    expect(m.status).toBe('received');
  });

  it('rejects an unknown channel and empty outbound body', () => {
    expect(() =>
      createInboundMessage({ id: nextId(), tenantId: 'tenant-a', channel: 'fax', contactAddress: 'x', body: 'hi', now: NOW }),
    ).toThrow(ValidationError);
    expect(() =>
      createOutboundMessage({ id: nextId(), tenantId: 'tenant-a', channel: 'sms', contactAddress: 'x', body: '  ', now: NOW }),
    ).toThrow(ValidationError);
  });
});

describe('consent & opt-out (§17.3)', () => {
  it('detects opt-out / opt-in keywords', () => {
    expect(detectConsentKeyword('STOP')).toBe('opt_out');
    expect(detectConsentKeyword('unsubscribe please')).toBe('opt_out');
    expect(detectConsentKeyword('START')).toBe('opt_in');
    expect(detectConsentKeyword('running late')).toBeNull();
  });

  it('folds a thread to its latest consent state', () => {
    const mk = (body: string, at: string) =>
      createInboundMessage({ id: nextId(), tenantId: 'tenant-a', channel: 'sms', contactAddress: 'c', body, now: at });
    const stopped = computeThreadConsent([mk('hi', '2026-07-15T08:00:00.000Z'), mk('STOP', '2026-07-15T09:00:00.000Z')]);
    expect(stopped.optedOut).toBe(true);
    const resumed = computeThreadConsent([
      mk('STOP', '2026-07-15T09:00:00.000Z'),
      mk('START', '2026-07-15T10:00:00.000Z'),
    ]);
    expect(resumed.optedOut).toBe(false);
  });
});

describe('withinQuietHours', () => {
  it('handles a midnight-wrapping window', () => {
    expect(withinQuietHours(23, 21, 8)).toBe(true);
    expect(withinQuietHours(2, 21, 8)).toBe(true);
    expect(withinQuietHours(12, 21, 8)).toBe(false);
  });
  it('treats start === end as no quiet hours', () => {
    expect(withinQuietHours(3, 0, 0)).toBe(false);
  });
});

describe('decideOutboundMessage (§17.3 / §26.7)', () => {
  it('blocks opted-out and non-consenting contacts', () => {
    expect(decideOutboundMessage(config, outboundCtx({ optedOut: true })).action).toBe('block');
    expect(decideOutboundMessage(config, outboundCtx({ hasConsent: false })).action).toBe('block');
  });

  it('defers within quiet hours', () => {
    expect(decideOutboundMessage(config, outboundCtx({ localHour: 23 })).action).toBe('defer');
  });

  it('routes money-adjacent and low-confidence content to a human', () => {
    expect(decideOutboundMessage(config, outboundCtx({ moneyAdjacent: true })).action).toBe('await_approval');
    expect(decideOutboundMessage(config, outboundCtx({ confidence: 0.2 })).action).toBe('await_approval');
  });

  it('holds over-limit sends and honors draft-only / human-approval modes', () => {
    expect(decideOutboundMessage(config, outboundCtx({ sentInWindow: 99 })).action).toBe('await_approval');
    expect(decideOutboundMessage({ ...config, mode: 'draft_only' }, outboundCtx()).action).toBe('draft');
    expect(decideOutboundMessage({ ...config, mode: 'human_approval' }, outboundCtx()).action).toBe('await_approval');
  });

  it('sends a safe autonomous message', () => {
    expect(decideOutboundMessage(config, outboundCtx()).action).toBe('send');
  });
});

describe('templates, decisions & receipts', () => {
  it('renders template variables and flags money-adjacent copy', () => {
    expect(renderTemplate('Load {{ref}} to {{dest}}', { ref: 'REF-1', dest: 'TX' })).toBe('Load REF-1 to TX');
    expect(looksMoneyAdjacent('We can pay $2000')).toBe(true);
    expect(looksMoneyAdjacent('eta 3pm')).toBe(false);
  });

  it('applies a send decision then a delivery receipt', () => {
    const draft = createOutboundMessage({
      id: nextId(),
      tenantId: 'tenant-a',
      channel: 'sms',
      contactAddress: 'c',
      body: 'ETA update',
      now: NOW,
    });
    const sent = applyMessageDecision(draft, { action: 'send', reason: 'ok' }, NOW);
    expect(sent.status).toBe('sent');
    expect(sent.deliveryStatus).toBe('queued');
    expect(sent.sentAt).toBe(NOW);
    const delivered = applyDeliveryReceipt(sent, 'delivered');
    expect(delivered.deliveryStatus).toBe('delivered');
    expect(delivered.version).toBe(3);
  });
});
