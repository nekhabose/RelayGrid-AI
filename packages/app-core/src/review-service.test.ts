import { describe, it, expect } from 'vitest';
import { ConflictError, ForbiddenError, NotFoundError } from '@relaygrid/contracts';
import type { CarrierResponder } from './cover-load-orchestrator';
import { availabilityInput, carrierInput, ctx, loadInput, makeHarness } from './test-harness';

async function raisePending(appReviewService: ReturnType<typeof makeHarness>['app']['reviewService'], c = ctx()) {
  return appReviewService.raise(c, {
    kind: 'rate_approval',
    loadId: 'load-1',
    triggers: ['rate_exceeds_authority'],
    context: { carrierAskCents: 300_000 },
  });
}

describe('ReviewService (spec §24.3 / plan Epic 1.9)', () => {
  it('raises a pending review, emits review.requested, and audits it', async () => {
    const { app, bus, audit } = makeHarness();
    const c = ctx();
    const review = await raisePending(app.reviewService, c);

    expect(review.status).toBe('pending');
    expect(bus.ofType('review.requested')).toHaveLength(1);
    expect(audit.all().some((a) => a.action === 'review.raise')).toBe(true);

    const queue = await app.reviewService.list(c, { status: 'pending' });
    expect(queue).toHaveLength(1);
    expect(queue[0]!.id).toBe(review.id);
  });

  it('approves with a rate, emits review.completed, and removes it from the pending queue', async () => {
    const { app, bus } = makeHarness();
    const c = ctx();
    const review = await raisePending(app.reviewService, c);

    const decided = await app.reviewService.decide(c, review.id, { approve: true, approvedRateCents: 280_000 });
    expect(decided.status).toBe('approved');
    expect(decided.approvedRateCents).toBe(280_000);
    expect(decided.decidedBy).toBe(c.userId);

    expect(bus.ofType('review.completed')).toHaveLength(1);
    expect(await app.reviewService.list(c, { status: 'pending' })).toHaveLength(0);
  });

  it('refuses to decide the same review twice (→ 409)', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const review = await raisePending(app.reviewService, c);
    await app.reviewService.decide(c, review.id, { approve: true, approvedRateCents: 280_000 });
    await expect(app.reviewService.decide(c, review.id, { approve: false })).rejects.toBeInstanceOf(
      ConflictError,
    );
  });

  it('404s an unknown review and forbids a role without reviews:decide', async () => {
    const { app } = makeHarness();
    const c = ctx();
    await expect(app.reviewService.decide(c, 'missing', { approve: true })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    const dispatcher = ctx({ roles: ['dispatcher'] });
    await expect(app.reviewService.list(dispatcher)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('isolates the queue per tenant', async () => {
    const { app } = makeHarness();
    const a = ctx({ tenantId: 'tenant-a' });
    const b = ctx({ tenantId: 'tenant-b' });
    await raisePending(app.reviewService, a);
    expect(await app.reviewService.list(b)).toHaveLength(0);
  });

  it('surfaces a review escalated by the cover-load flow, then lets an operator decide it', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const carrier = await app.carrierService.create(c, carrierInput());
    await app.availabilityService.post(c, availabilityInput(carrier.carrierId));
    const load = await app.loadService.create(c, loadInput({ reference: 'REF-ESC', idempotencyKey: 'esc-1' }));
    await app.loadService.transition(c, load.loadId, 'validating');
    await app.loadService.transition(c, load.loadId, 'open');

    // Ask of 3000.00 exceeds the 2400.00 authority → escalation.
    const overAuthority: CarrierResponder = { quote: () => 300_000 };
    const result = await app.coverLoad.cover(c, load.loadId, { responder: overAuthority });
    expect(result.status).toBe('escalated');

    const queue = await app.reviewService.list(c, { status: 'pending' });
    expect(queue).toHaveLength(1);
    expect(queue[0]!.loadId).toBe(load.loadId);

    const decided = await app.reviewService.decide(c, queue[0]!.id, { approve: false });
    expect(decided.status).toBe('rejected');
  });
});
