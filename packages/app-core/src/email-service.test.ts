import { describe, it, expect } from 'vitest';
import { ValidationError } from '@relaygrid/contracts';
import { ctx, makeHarness } from './test-harness';

function inbound(overrides: Record<string, unknown> = {}) {
  return {
    mailbox: 'ops@broker.com',
    from: 'dispatch@carrier.com',
    to: ['ops@broker.com'],
    subject: 'Re: Load 42 status',
    bodyPreview: 'Truck is rolling, ETA tomorrow 9am.',
    ...overrides,
  };
}

describe('EmailService (§16)', () => {
  it('ingests and threads an inbound email', async () => {
    const { app, bus } = makeHarness();
    const c = ctx();
    const email = await app.emailService.ingest(c, inbound());
    expect(email.direction).toBe('inbound');
    expect(email.status).toBe('received');
    expect(bus.ofType('email.received')).toHaveLength(1);
    const thread = await app.emailService.listByThread(c, email.threadId);
    expect(thread).toHaveLength(1);
  });

  it('autonomously sends a safe, confident tracking reply', async () => {
    const { app, bus } = makeHarness();
    const c = ctx();
    const email = await app.emailService.ingest(c, inbound());
    await app.emailService.classify(c, email.id, { classification: 'tracking_update', confidence: 0.92 });
    const { decision } = await app.emailService.process(c, email.id, {
      draftBody: 'Thanks for the update — noted your ETA.',
      config: { mode: 'autonomous' },
    });
    expect(decision.action).toBe('send');
    expect(bus.ofType('email.sent')).toHaveLength(1);
  });

  it('routes a money-adjacent rate offer to human approval even in autonomous mode (§26.7)', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const email = await app.emailService.ingest(c, inbound({ subject: 'Rate for Load 42' }));
    await app.emailService.classify(c, email.id, { classification: 'rate_offer', confidence: 0.9, extraction: { rateUsd: 2100 } });
    const { email: processed, decision } = await app.emailService.process(c, email.id, {
      draftBody: 'We can do $2000.',
      config: { mode: 'autonomous' },
    });
    expect(decision.action).toBe('await_approval');
    expect(processed.status).toBe('awaiting_approval');

    // Operator approves → the draft is sent.
    const sent = await app.emailService.approve(c, email.id, true);
    expect(sent.status).toBe('sent');
    const queue = await app.emailService.listAwaitingApproval(c);
    expect(queue).toHaveLength(0);
  });

  it('suppresses spam and refuses to process an unclassified email', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const spam = await app.emailService.ingest(c, inbound({ from: 'promo@spam.co' }));
    await app.emailService.classify(c, spam.id, { classification: 'spam', confidence: 0.99 });
    const { decision } = await app.emailService.process(c, spam.id, { draftBody: '' });
    expect(decision.action).toBe('suppress');

    const unclassified = await app.emailService.ingest(c, inbound());
    await expect(app.emailService.process(c, unclassified.id, { draftBody: 'x' })).rejects.toBeInstanceOf(ValidationError);
  });
});
