import { describe, it, expect } from 'vitest';
import { ConflictError } from '@relaygrid/contracts';
import type { Application } from './application';
import { makeHarness, ctx, carrierInput, loadInput, availabilityInput } from './test-harness';
import type { RequestContext } from '@relaygrid/contracts';

const CLEAN_VERIFICATION = {
  mcVerified: true,
  dotVerified: true,
  authorityActive: true,
  insuranceValid: true,
  safetyRating: 'satisfactory' as const,
  contactVerified: true,
  addressVerified: true,
  emailDomainAgeDays: 900,
  phoneOwnershipVerified: true,
  bankChangeRequested: false,
  factoringVerified: true,
};

async function makeCarrier(app: Application, c: RequestContext, key = 'car-key'): Promise<string> {
  const { carrierId } = await app.carrierService.create(c, { ...carrierInput(), idempotencyKey: key });
  return carrierId;
}

async function makeNegotiatingLoad(app: Application, c: RequestContext, key = 'load-key'): Promise<string> {
  const { loadId } = await app.loadService.create(c, { ...loadInput(), idempotencyKey: key });
  for (const to of ['validating', 'open', 'matching', 'sourcing', 'negotiating'] as const) {
    await app.loadService.transition(c, loadId, to);
  }
  return loadId;
}

describe('FraudService (§23 / Phase 4)', () => {
  it('clears a clean carrier without opening a case', async () => {
    const { app, bus } = makeHarness();
    const c = ctx();
    const carrierId = await makeCarrier(app, c);
    const result = await app.fraudService.assess(c, { carrierId, verification: CLEAN_VERIFICATION });
    expect(result.assessment.action).toBe('proceed');
    expect(result.caseId).toBeUndefined();
    expect(bus.ofType('risk.assessed')).toHaveLength(1);
    expect(bus.ofType('fraud.case_opened')).toHaveLength(0);
  });

  it('opens a fraud case for a high-risk carrier and decides it under a lock', async () => {
    const { app, bus } = makeHarness();
    const c = ctx();
    // Deciding a case requires fraud:review — held by compliance analysts, not ops managers.
    const analyst = ctx({ roles: ['compliance_analyst'] });
    const carrierId = await makeCarrier(app, c);
    const result = await app.fraudService.assess(c, {
      carrierId,
      verification: { ...CLEAN_VERIFICATION, insuranceValid: false, bankChangeRequested: true },
      signals: { bankAccountChange: true, reBrokeringPattern: true, deviceAnomaly: true },
    });
    expect(result.caseId).toBeDefined();
    expect(bus.ofType('fraud.case_opened')).toHaveLength(1);

    const decided = await app.fraudService.decide(analyst, result.caseId!, {
      decision: 'block',
      notes: 'insurance lapsed + re-brokering',
    });
    expect(decided.status).toBe('blocked');
    expect(bus.ofType('fraud.case_decided')).toHaveLength(1);
    await expect(
      app.fraudService.decide(analyst, result.caseId!, { decision: 'clear' }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('gates case decisions behind fraud:review and isolates tenants', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const carrierId = await makeCarrier(app, c);
    const { caseId } = await app.fraudService.assess(c, {
      carrierId,
      verification: { ...CLEAN_VERIFICATION, authorityActive: false },
    });
    // A dispatcher can assess (carriers:read) but not decide (fraud:review).
    const dispatcher = ctx({ roles: ['dispatcher'] });
    await expect(app.fraudService.list(dispatcher)).rejects.toThrow();
    // Cross-tenant analyst cannot see the case.
    const otherTenant = ctx({ tenantId: 'tenant-b', roles: ['compliance_analyst'] });
    expect(await app.fraudService.get(otherTenant, caseId!)).toBeNull();
  });
});

describe('RelationshipService & lane intelligence (§3.2 / Phase 4)', () => {
  it('builds carrier memory autonomously from marketplace events', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const carrierId = await makeCarrier(app, c);
    const { availabilityId } = await app.availabilityService.post(c, availabilityInput(carrierId));
    const loadId = await makeNegotiatingLoad(app, c);

    await app.bookingService.book(c, {
      loadId,
      availabilityId,
      carrierId,
      carrierName: 'Acme',
      carrierMc: '123456',
      brokerName: 'RelayGrid',
      agreedRateCents: 200000,
      idempotencyKey: 'bk-1',
    });

    const rel = await app.relationshipService.getCarrier(c, carrierId);
    expect(rel?.loadsBooked).toBe(1);
    expect(rel?.repeat).toBe(false);

    const lane = await app.relationshipService.getLane(c, {
      originState: 'IL',
      destState: 'TX',
      equipment: 'dry_van',
    });
    expect(lane?.observations).toBe(1);
    expect(lane?.medianCents).toBe(200000);
  });
});

describe('MarketplaceService (§18/§36.2 / Phase 4)', () => {
  it('builds a shared match graph across open loads and available trucks', async () => {
    const { app, bus } = makeHarness();
    const c = ctx();
    const carrierId = await makeCarrier(app, c);
    await app.availabilityService.post(c, availabilityInput(carrierId));
    const { loadId } = await app.loadService.create(c, { ...loadInput(), idempotencyKey: 'l1' });
    await app.loadService.transition(c, loadId, 'validating');
    await app.loadService.transition(c, loadId, 'open');

    const graph = await app.marketplaceService.matchGraph(c);
    expect(graph.stats.loads).toBe(1);
    expect(graph.stats.trucks).toBe(1);
    expect(graph.stats.eligibleEdges).toBe(1);
    expect(graph.loadToTrucks[loadId]).toHaveLength(1);
    expect(bus.ofType('marketplace.graph_built')).toHaveLength(1);
  });

  it('recommends a rate from lane history clamped to authority', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const { loadId } = await app.loadService.create(c, { ...loadInput(), idempotencyKey: 'l2' });
    await app.loadService.transition(c, loadId, 'validating');
    await app.loadService.transition(c, loadId, 'open');

    // Seed lane history above target (target 180000, max 240000).
    for (const rate of [210000, 220000, 215000, 218000]) {
      await app.relationshipService.recordRate(c, {
        originState: 'IL',
        destState: 'TX',
        equipment: 'dry_van',
        rateCents: rate,
      });
    }
    const rec = await app.marketplaceService.recommendRateForLoad(c, loadId);
    expect(rec.basis).toBe('lane_history');
    expect(rec.recommendedCents).toBeGreaterThanOrEqual(180000);
    expect(rec.recommendedCents).toBeLessThanOrEqual(240000);
    expect(rec.laneObservations).toBe(4);
  });

  it('reads liquidity and gates autonomy when supply is tight', async () => {
    const { app } = makeHarness();
    const c = ctx();
    // Two open loads, no trucks → tight supply.
    for (const key of ['la', 'lb']) {
      const { loadId } = await app.loadService.create(c, { ...loadInput({ reference: `R-${key}` }), idempotencyKey: key });
      await app.loadService.transition(c, loadId, 'validating');
      await app.loadService.transition(c, loadId, 'open');
    }
    const liq = await app.marketplaceService.liquidity(c);
    expect(liq.band).toBe('tight');
    expect(liq.autoNegotiationAllowed).toBe(false);
  });
});

describe('RecoveryService — carrier falloff re-cover (§27.3 / Phase 4)', () => {
  it('marks falloff, restarts matching, and moves the load back to sourcing', async () => {
    const { app, bus } = makeHarness();
    const c = ctx();
    const carrierId = await makeCarrier(app, c);
    const { availabilityId } = await app.availabilityService.post(c, availabilityInput(carrierId));
    const loadId = await makeNegotiatingLoad(app, c);
    await app.bookingService.book(c, {
      loadId,
      availabilityId,
      carrierId,
      carrierName: 'Acme',
      carrierMc: '123456',
      brokerName: 'RelayGrid',
      agreedRateCents: 200000,
      idempotencyKey: 'bk-r',
    });

    const result = await app.recoveryService.recover(c, { loadId, availabilityId, carrierId, reason: 'driver_cancelled' });
    // The booked truck is released; with no other capacity the load escalates.
    expect(['rematching', 'escalated']).toContain(result.status);
    expect(bus.ofType('carrier.fell_off')).toHaveLength(1);
    expect(bus.ofType('recovery.started')).toHaveLength(1);
    const load = await app.loadService.get(c, loadId);
    expect(load?.status).toBe('sourcing');
  });

  it('rejects a falloff for a load that was never committed', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const { loadId } = await app.loadService.create(c, { ...loadInput(), idempotencyKey: 'lx' });
    await expect(app.recoveryService.recover(c, { loadId })).rejects.toThrow();
  });
});
