import { describe, it, expect } from 'vitest';
import { ConflictError } from '@relaygrid/contracts';
import type { Application } from './application';
import { makeHarness, ctx, carrierInput, loadInput, availabilityInput } from './test-harness';
import type { RequestContext } from '@relaygrid/contracts';

/** Create a carrier and return its id. */
async function makeCarrier(app: Application, c: RequestContext, key = 'car-key'): Promise<string> {
  const { carrierId } = await app.carrierService.create(c, { ...carrierInput(), idempotencyKey: key });
  return carrierId;
}

/** Create a load and push it to `open` so it is coverable/recommendable. */
async function makeOpenLoad(app: Application, c: RequestContext, key = 'load-key'): Promise<string> {
  const { loadId } = await app.loadService.create(c, { ...loadInput(), idempotencyKey: key });
  await app.loadService.transition(c, loadId, 'validating');
  await app.loadService.transition(c, loadId, 'open');
  return loadId;
}

describe('DriverService (§10.4 / Epic 3.1 & 3.4)', () => {
  it('creates a driver idempotently', async () => {
    const { app, bus } = makeHarness();
    const c = ctx();
    const carrierId = await makeCarrier(app, c);
    const first = await app.driverService.create(c, { carrierId, name: 'Jordan', phone: '+13125550123', licenseState: 'IL', idempotencyKey: 'd1' });
    const replay = await app.driverService.create(c, { carrierId, name: 'Jordan', phone: '+13125550123', licenseState: 'IL', idempotencyKey: 'd1' });
    expect(first.replayed).toBe(false);
    expect(replay.replayed).toBe(true);
    expect(replay.driverId).toBe(first.driverId);
    expect(bus.ofType('driver.created')).toHaveLength(1);
  });

  it('assigns an eligible driver and blocks an ineligible one via review', async () => {
    const { app, bus } = makeHarness();
    const c = ctx();
    const carrierId = await makeCarrier(app, c);
    const loadId = await makeOpenLoad(app, c);

    // Ineligible: unverified license, no consent → routed to a review.
    const raw = await app.driverService.create(c, { carrierId, name: 'A', phone: '+1', licenseState: 'IL', idempotencyKey: 'draw' });
    const blocked = await app.driverService.assign(c, { driverId: raw.driverId, carrierId, loadId });
    expect(blocked.assigned).toBe(false);
    expect(blocked.reviewId).toBeDefined();
    expect(blocked.issues.length).toBeGreaterThan(0);

    // Eligible: verified + consent.
    const ok = await app.driverService.create(c, {
      carrierId,
      name: 'B',
      phone: '+2',
      licenseState: 'IL',
      licenseVerificationStatus: 'verified',
      trackingConsent: true,
      idempotencyKey: 'dok',
    });
    const assigned = await app.driverService.assign(c, { driverId: ok.driverId, carrierId, loadId, truckId: 'truck-1' });
    expect(assigned.assigned).toBe(true);
    expect(assigned.driver.assignedTruckId).toBe('truck-1');
    expect(bus.ofType('driver.assigned')).toHaveLength(1);
  });
});

describe('CarrierPreferenceService (§10.5 / Epic 3.1)', () => {
  it('records explicit preferences and confirms proposed ones', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const carrierId = await makeCarrier(app, c);

    const explicit = await app.carrierPreferenceService.recordExplicit(c, {
      carrierId,
      kind: 'preferred_destination',
      value: 'TX',
      idempotencyKey: 'pe1',
    });
    expect(explicit.preferenceId).toBeDefined();

    // Low-confidence inferred → require_confirmation, persisted as proposed.
    const proposed = await app.carrierPreferenceService.propose(c, {
      carrierId,
      kind: 'preferred_lane',
      value: 'IL->TX',
      acceptedCount: 1,
      rejectedCount: 1,
    });
    expect(proposed.decision).toBe('require_confirmation');
    const confirmed = await app.carrierPreferenceService.confirm(c, proposed.preference!.id, true);
    expect(confirmed.status).toBe('confirmed');
    await expect(app.carrierPreferenceService.confirm(c, proposed.preference!.id, true)).rejects.toBeInstanceOf(
      ConflictError,
    );
  });

  it('auto-applies high-confidence and discards when learning is disabled', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const carrierId = await makeCarrier(app, c);
    const auto = await app.carrierPreferenceService.propose(c, {
      carrierId,
      kind: 'equipment',
      value: 'reefer',
      acceptedCount: 9,
      rejectedCount: 0,
    });
    expect(auto.decision).toBe('auto_apply');
    expect(auto.preference!.status).toBe('confirmed');

    const discarded = await app.carrierPreferenceService.propose(c, {
      carrierId,
      kind: 'avoid_state',
      value: 'CA',
      acceptedCount: 1,
      rejectedCount: 3,
      config: { inferredLearningEnabled: false },
    });
    expect(discarded.decision).toBe('discard');
    expect(discarded.preference).toBeNull();
  });
});

describe('MessagingService (§17 / Epic 3.2)', () => {
  it('blocks a send after an opt-out and holds money-adjacent content', async () => {
    const { app, bus } = makeHarness();
    const c = ctx();
    const contact = '+13125550123';

    await app.messagingService.ingest(c, { channel: 'sms', contactAddress: contact, body: 'STOP' });
    expect(bus.ofType('message.opted_out')).toHaveLength(1);

    const blocked = await app.messagingService.send(c, {
      channel: 'sms',
      contactAddress: contact,
      body: 'Load available',
      config: { mode: 'autonomous' },
    });
    expect(blocked.decision.action).toBe('block');

    // A fresh contact, money-adjacent content, autonomous mode → held for a human.
    const held = await app.messagingService.send(c, {
      channel: 'sms',
      contactAddress: '+13125559999',
      body: 'We can pay $2000 for this load',
      config: { mode: 'autonomous' },
    });
    expect(held.decision.action).toBe('await_approval');
    const sent = await app.messagingService.approve(c, held.message.id, true);
    expect(sent.status).toBe('sent');
    expect(bus.ofType('message.sent')).toHaveLength(1);
  });

  it('sends a safe autonomous message', async () => {
    const { app, bus } = makeHarness();
    const c = ctx();
    const result = await app.messagingService.send(c, {
      channel: 'sms',
      contactAddress: '+13125551111',
      body: 'Your appointment is confirmed',
      localHour: 12,
      config: { mode: 'autonomous' },
    });
    expect(result.decision.action).toBe('send');
    expect(bus.ofType('message.sent')).toHaveLength(1);
  });
});

describe('CarrierRecommendationService (§13/§18 / Epic 3.3)', () => {
  it('recommends open loads and negotiates a carrier counter within authority', async () => {
    const { app, bus } = makeHarness();
    const c = ctx();
    const carrierId = await makeCarrier(app, c);
    const { availabilityId } = await app.availabilityService.post(c, availabilityInput(carrierId));
    const loadId = await makeOpenLoad(app, c);

    const recs = await app.carrierRecommendationService.recommend(c, { carrierId, availabilityId });
    expect(recs.find((r) => r.loadId === loadId)?.eligible).toBe(true);
    expect(bus.ofType('recommendation.generated')).toHaveLength(1);

    const offer = await app.carrierRecommendationService.makeOffer(c, {
      carrierId,
      loadId,
      availabilityId,
      channel: 'sms',
      offeredRateCents: 190000,
    });
    // Carrier asks 200000; target 180000, max 240000 → within authority → accept.
    const counter = await app.carrierRecommendationService.carrierCounter(c, offer.id, 200000);
    expect(counter.decision.type).toBe('accept');
    expect(counter.offer.status).toBe('accepted');
  });

  it('escalates a carrier ask beyond authority to a human review', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const carrierId = await makeCarrier(app, c);
    const { availabilityId } = await app.availabilityService.post(c, availabilityInput(carrierId));
    const loadId = await makeOpenLoad(app, c);
    const offer = await app.carrierRecommendationService.makeOffer(c, {
      carrierId,
      loadId,
      availabilityId,
      channel: 'sms',
      offeredRateCents: 190000,
    });
    const counter = await app.carrierRecommendationService.carrierCounter(c, offer.id, 300000);
    expect(counter.decision.type).toBe('escalate');
    expect(counter.reviewId).toBeDefined();
  });
});

describe('AppointmentService (§21 / Epic 3.5)', () => {
  it('confirms a facility appointment and routes an uncertain portal to review', async () => {
    const { app, bus } = makeHarness();
    const c = ctx();
    const loadId = await makeOpenLoad(app, c);

    const req = await app.appointmentService.request(c, {
      loadId,
      stop: 'pickup',
      facilityName: 'Chicago DC',
      schedulingChannel: 'facility_api',
      requestedStart: '2026-07-16T08:00:00.000Z',
      requestedEnd: '2026-07-16T12:00:00.000Z',
      idempotencyKey: 'appt-1',
    });
    const confirmed = await app.appointmentService.submitAttempt(c, req.appointmentId, {
      attempt: { schedulingChannel: 'facility_api', facilityConfirmed: true, confirmationNumber: 'CONF-1' },
      details: { confirmationNumber: 'CONF-1', dock: '3' },
    });
    expect(confirmed.decision.outcome).toBe('confirmed');
    expect(bus.ofType('appointment.confirmed')).toHaveLength(1);

    const portalReq = await app.appointmentService.request(c, {
      loadId,
      stop: 'delivery',
      facilityName: 'Dallas DC',
      schedulingChannel: 'web_portal',
      requestedStart: '2026-07-18T08:00:00.000Z',
      requestedEnd: '2026-07-18T12:00:00.000Z',
      idempotencyKey: 'appt-2',
    });
    const uncertain = await app.appointmentService.submitAttempt(c, portalReq.appointmentId, {
      attempt: { schedulingChannel: 'web_portal', automationConfidence: 0.4 },
    });
    expect(uncertain.decision.outcome).toBe('requires_human_review');
    expect(uncertain.reviewId).toBeDefined();
    expect(bus.ofType('appointment.review_requested')).toHaveLength(1);
  });
});
