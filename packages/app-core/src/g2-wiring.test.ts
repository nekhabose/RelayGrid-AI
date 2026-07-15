import { describe, it, expect } from 'vitest';
import {
  FixedClock,
  LoggingAuditSink,
  SequentialIdGenerator,
  createLogger,
} from '@relaygrid/observability';
import { InMemoryEventBus, InMemoryIdempotencyStore } from '@relaygrid/events';
import { MockModelProvider, ModelGateway, PromptRegistry } from '@relaygrid/ai-gateway';
import type {
  ComplianceProvider,
  EmailProvider,
  ExternalLoad,
  InsuranceVerifier,
  LoadBoardProvider,
  MalwareScanner,
  ObjectStore,
  SmsProvider,
  TelematicsPosition,
  TelematicsProvider,
} from '@relaygrid/providers';
import { buildApplication, type BuildOptions } from './application';
import { GatewayVoiceResponder } from './ai-seams';
import { ctx, loadInput, carrierInput, availabilityInput, CLOCK_NOW } from './test-harness';

/**
 * G2 wiring proof: the real provider ports, injected at buildApplication, are
 * actually invoked by the services at their send/scan/verify/ingest seams — and a
 * feed verdict overrides a request-body claim. Fakes stand in for the vendors (the
 * adapters themselves are proven against real wire formats in the providers +
 * ai-gateway suites); here we prove the composition + service behaviour.
 */
function build(extra: Partial<BuildOptions>) {
  const logger = createLogger({ level: 'silent' });
  const bus = new InMemoryEventBus(logger);
  const app = buildApplication({
    logger,
    events: bus,
    audit: new LoggingAuditSink(logger),
    clock: new FixedClock(new Date(CLOCK_NOW)),
    ids: new SequentialIdGenerator('id'),
    idempotency: new InMemoryIdempotencyStore(),
    ...extra,
  });
  return { app, bus };
}

class CapturingSms implements SmsProvider {
  readonly name = 'fake-sms';
  sent: { to: string; body: string }[] = [];
  async health() {
    return { provider: this.name, healthy: true };
  }
  async send(input: { to: string; from: string; body: string; correlationId: string }) {
    this.sent.push({ to: input.to, body: input.body });
    return { messageId: `prov-${this.sent.length}` };
  }
}

describe('G2.3 messaging → real SMS provider', () => {
  it('delivers an approved message through the provider and records its id', async () => {
    const sms = new CapturingSms();
    const { app, bus } = build({ sms, messagingFrom: '+15550000000' });
    const c = ctx();
    const { decision } = await app.messagingService.send(c, {
      channel: 'sms',
      contactAddress: '+15551234567',
      body: 'Your load is booked. Reply STOP to opt out.',
      hasConsent: true,
      config: { mode: 'autonomous' },
    });
    expect(decision.action).toBe('send');
    expect(sms.sent).toEqual([{ to: '+15551234567', body: expect.stringContaining('booked') }]);
    const evt = bus.ofType('message.sent')[0]!;
    expect((evt.payload as { providerMessageId: string }).providerMessageId).toBe('prov-1');
  });

  it('does not call the provider when policy blocks the send', async () => {
    const sms = new CapturingSms();
    const { app } = build({ sms, messagingFrom: '+15550000000' });
    const c = ctx();
    await app.messagingService.send(c, {
      channel: 'sms',
      contactAddress: '+1',
      body: 'hi',
      hasConsent: false, // no consent → blocked
    });
    expect(sms.sent).toHaveLength(0);
  });
});

describe('G2.4 email → real email provider', () => {
  it('sends the approved draft through the provider', async () => {
    let sent: { to: string; subject: string } | null = null;
    const emailProvider: EmailProvider = {
      name: 'fake-email',
      async health() {
        return { provider: 'fake-email', healthy: true };
      },
      async send(input) {
        sent = { to: input.to, subject: input.subject };
        return { messageId: 'em-1' };
      },
    };
    const { app } = build({ emailProvider, emailFrom: 'ops@broker.com' });
    const c = ctx();
    const email = await app.emailService.ingest(c, {
      mailbox: 'ops@broker.com',
      from: 'dispatch@carrier.com',
      to: ['ops@broker.com'],
      subject: 'Load 42 status',
    });
    await app.emailService.classify(c, email.id, { classification: 'tracking_update', confidence: 0.95 });
    await app.emailService.process(c, email.id, { draftBody: 'Noted, thanks.', config: { mode: 'autonomous' } });
    expect(sent).toEqual({ to: 'dispatch@carrier.com', subject: 'Re: Load 42 status' });
  });
});

describe('G2.5 documents → real scanner + object store', () => {
  const store: ObjectStore = (() => {
    const objects = new Map<string, Buffer>();
    return {
      name: 'fake-store',
      async health() {
        return { provider: 'fake-store', healthy: true };
      },
      async put(input) {
        objects.set(input.key, input.body);
        return { uri: `s3://b/${input.key}` };
      },
      async signedGetUrl(key: string, ttl: number) {
        return `https://signed.example/${key}?ttl=${ttl}`;
      },
    };
  })();
  const scanner: MalwareScanner = {
    name: 'fake-scanner',
    async health() {
      return { provider: 'fake-scanner', healthy: true };
    },
    async scan(bytes) {
      return bytes.toString().includes('EICAR')
        ? { clean: false, signature: 'Eicar-Test' }
        : { clean: true, signature: null };
    },
  };

  it('quarantines an infected upload from the real scan verdict', async () => {
    const { app } = build({ objectStore: store, malwareScanner: scanner });
    const c = ctx();
    const result = await app.documentService.ingest(c, {
      type: 'rate_confirmation',
      channel: 'email_attachment',
      filename: 'rc.pdf',
      contentType: 'application/pdf',
      sizeBytes: 10,
      checksum: 'sum-bad',
      bytes: Buffer.from('X5O!EICAR-test'),
    });
    expect(result.status).toBe('quarantined');
  });

  it('stores clean bytes and returns a provider-signed URL', async () => {
    const { app } = build({ objectStore: store, malwareScanner: scanner });
    const c = ctx();
    const result = await app.documentService.ingest(c, {
      type: 'rate_confirmation',
      channel: 'email_attachment',
      filename: 'rc.pdf',
      contentType: 'application/pdf',
      sizeBytes: 12,
      checksum: 'sum-good',
      bytes: Buffer.from('clean bytes'),
    });
    expect(result.status).not.toBe('quarantined');
    const url = await app.documentService.signedUrl(c, result.documentId, 120);
    expect(url).toContain('https://signed.example/');
    expect(url).toContain('ttl=120');
  });
});

describe('G2.6 fraud → verification feeds override request claims', () => {
  it('a feed reporting inactive authority forces a block even if the request said active', async () => {
    const compliance: ComplianceProvider = {
      name: 'fake-fmcsa',
      async health() {
        return { provider: 'fake-fmcsa', healthy: true };
      },
      async lookupAuthority(mcNumber) {
        return { mcNumber, active: false, authorityType: 'common', outOfService: true };
      },
    };
    const insurance: InsuranceVerifier = {
      name: 'fake-ins',
      async health() {
        return { provider: 'fake-ins', healthy: true };
      },
      async verify(mcNumber) {
        return { mcNumber, active: true, cargoCoverageCents: 100000_00, liabilityCoverageCents: null, expiresOn: null };
      },
    };
    const { app } = build({ compliance, insurance });
    const c = ctx({ roles: ['operations_manager', 'compliance_analyst'] });
    const { assessment } = await app.fraudService.assess(c, {
      carrierId: 'carrier-x',
      mcNumber: 'MC-1',
      // Request BODY claims authority is active — the feed says otherwise.
      verification: {
        mcVerified: true,
        dotVerified: true,
        authorityActive: true,
        insuranceValid: true,
        safetyRating: 'satisfactory',
        contactVerified: true,
        addressVerified: true,
        emailDomainAgeDays: 900,
        phoneOwnershipVerified: true,
        bankChangeRequested: false,
        factoringVerified: true,
      },
    });
    // A failed critical authority check forces block (spec §23.1).
    expect(assessment.action).toBe('block');
  });
});

describe('G2.8 telematics → tracking records real positions', () => {
  it('poll records a location_update event per GPS fix', async () => {
    const positions: TelematicsPosition[] = [
      { shipmentRef: 'ext-1', lat: 41.8, lng: -87.6, speedMph: 55, recordedAt: '2026-07-14T10:00:00Z' },
    ];
    const telematics: TelematicsProvider = {
      name: 'fake-tel',
      async health() {
        return { provider: 'fake-tel', healthy: true };
      },
      async positions() {
        return positions;
      },
    };
    const { app } = build({ telematics });
    const c = ctx();
    const { shipmentId } = await app.trackingService.startShipment(c, {
      loadId: 'load-1',
      bookingId: 'book-1',
      carrierId: 'carrier-1',
    });
    const { recorded } = await app.trackingService.pollTelematics(c, shipmentId, 'ext-1');
    expect(recorded).toBe(1);
    const events = await app.trackingService.listEvents(c, shipmentId);
    const loc = events.find((e) => e.type === 'location_update');
    expect(loc?.source).toBe('telematics');
    expect(loc?.location).toEqual({ lat: 41.8, lng: -87.6 });
  });
});

describe('G2.8 load board → creates loads through the guarded service', () => {
  it('ingests external postings and creates loads (idempotent)', async () => {
    const external: ExternalLoad[] = [
      {
        externalId: 'EXT-9',
        reference: 'BOARD-9',
        equipment: 'dry_van',
        originCity: 'Chicago',
        originState: 'IL',
        destCity: 'Dallas',
        destState: 'TX',
        pickupWindow: '2026-07-15T08:00:00Z',
        deliveryWindow: '2026-07-17T08:00:00Z',
        weightLbs: 40000,
        offeredRateCents: 200000,
      },
    ];
    const loadBoard: LoadBoardProvider = {
      name: 'fake-board',
      async health() {
        return { provider: 'fake-board', healthy: true };
      },
      async fetchLoads() {
        return external;
      },
    };
    const { app } = build({ loadBoard });
    const c = ctx();
    expect(app.loadBoardService).toBeDefined();
    const first = await app.loadBoardService!.ingest(c, {});
    expect(first.created).toHaveLength(1);
    expect(first.created[0]!.replayed).toBe(false);
    const load = await app.loadService.get(c, first.created[0]!.loadId);
    expect(load?.reference).toBe('BOARD-9');
    // Re-ingest the same posting → idempotent, no duplicate load.
    const second = await app.loadBoardService!.ingest(c, {});
    expect(second.created[0]!.replayed).toBe(true);
  });
});

describe('G2.1 AI layer wired into matching + voice', () => {
  it('adds a model explanation to eligible matches (deterministic rank unchanged)', async () => {
    const registry = new PromptRegistry();
    registry.register({
      promptId: 'match.explain', version: 1, owner: 'm', purpose: 'x', model: 'mock',
      temperature: 0, toolSet: [], evaluationScore: 1, deployedAt: CLOCK_NOW, rollbackVersion: null,
    });
    const gateway = new ModelGateway({
      primary: new MockModelProvider({ 'match.explain': 'Preferred carrier, fresh truck on-lane.' }),
      registry,
    });
    const { app } = build({ ai: gateway });
    const c = ctx();
    const carrier = await app.carrierService.create(c, carrierInput());
    await app.availabilityService.post(c, availabilityInput(carrier.carrierId));
    const created = await app.loadService.create(c, loadInput());
    const results = await app.matchingService.generate(c, created.loadId);
    const eligible = results.find((r) => r.eligible);
    expect(eligible?.explanationInputs.explanation).toBe('Preferred carrier, fresh truck on-lane.');
  });

  it('GatewayVoiceResponder turns a transcript into a schema-validated quote', async () => {
    const registry = new PromptRegistry();
    registry.register({
      promptId: 'voice.call.extract', version: 1, owner: 'v', purpose: 'x', model: 'mock',
      temperature: 0, toolSet: [], evaluationScore: 1, deployedAt: CLOCK_NOW, rollbackVersion: null,
    });
    const scripted = JSON.stringify({
      outcome: 'counteroffer',
      rateCents: 205000,
      availableDate: null,
      equipmentConfirmed: true,
      confidence: 0.9,
      notes: '',
    });
    const gateway = new ModelGateway({
      primary: new MockModelProvider({ 'voice.call.extract': scripted }),
      registry,
    });
    const responder = new GatewayVoiceResponder(gateway, { transcript: () => 'Carrier: I can do $2050.' }, 'tenant-a');
    const quote = await responder.quote({ carrierId: 'c', availabilityId: 'a', loadId: 'l', brokerOfferCents: 200000, round: 0 });
    expect(quote).toBe(205000);
  });

  it('a non-quotable transcript yields null (no invented price)', async () => {
    const registry = new PromptRegistry();
    registry.register({
      promptId: 'voice.call.extract', version: 1, owner: 'v', purpose: 'x', model: 'mock',
      temperature: 0, toolSet: [], evaluationScore: 1, deployedAt: CLOCK_NOW, rollbackVersion: null,
    });
    const scripted = JSON.stringify({
      outcome: 'no_answer',
      rateCents: null,
      availableDate: null,
      equipmentConfirmed: null,
      confidence: 0.2,
      notes: '',
    });
    const gateway = new ModelGateway({
      primary: new MockModelProvider({ 'voice.call.extract': scripted }),
      registry,
    });
    const responder = new GatewayVoiceResponder(gateway, { transcript: () => 'no answer' }, 'tenant-a');
    const quote = await responder.quote({ carrierId: 'c', availabilityId: 'a', loadId: 'l', brokerOfferCents: 200000, round: 0 });
    expect(quote).toBeNull();
  });
});
