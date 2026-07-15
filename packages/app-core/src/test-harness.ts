import type { RequestContext, Role } from '@relaygrid/contracts';
import { usd, type NewAvailabilityInput, type NewCarrierInput, type NewLoadInput } from '@relaygrid/domain';
import {
  FixedClock,
  LoggingAuditSink,
  SequentialIdGenerator,
  createLogger,
} from '@relaygrid/observability';
import { InMemoryEventBus, InMemoryIdempotencyStore } from '@relaygrid/events';
import { buildApplication, type Application } from './application';

/**
 * Deterministic in-memory application for Phase 1 tests: fixed clock, sequential
 * ids, silent logger, and introspectable event/audit sinks — the same fixtures
 * the Phase 0 ping-flow test used, extended to the freight services.
 */
export const CLOCK_NOW = '2026-07-14T09:00:00.000Z';

export interface Harness {
  app: Application;
  bus: InMemoryEventBus;
  audit: LoggingAuditSink;
  clock: FixedClock;
}

export function makeHarness(): Harness {
  const logger = createLogger({ level: 'silent' });
  const bus = new InMemoryEventBus(logger);
  const audit = new LoggingAuditSink(logger);
  const clock = new FixedClock(new Date(CLOCK_NOW));
  const app = buildApplication({
    logger,
    events: bus,
    audit,
    clock,
    ids: new SequentialIdGenerator('id'),
    idempotency: new InMemoryIdempotencyStore(),
  });
  return { app, bus, audit, clock };
}

export function ctx(overrides: Partial<RequestContext> = {}): RequestContext {
  return {
    tenantId: 'tenant-a',
    userId: 'user-1',
    roles: ['operations_manager'] as Role[],
    correlationId: 'corr-1',
    actorType: 'user',
    ...overrides,
  };
}

export function loadInput(overrides: Partial<NewLoadInput> = {}) {
  return {
    reference: 'REF-1',
    source: 'manual' as const,
    equipment: 'dry_van',
    commodity: 'palletized freight',
    weightLbs: 40_000,
    pickup: {
      kind: 'pickup' as const,
      city: 'Chicago',
      state: 'IL',
      location: { lat: 41.85, lng: -87.65 },
      windowStart: '2026-07-15T08:00:00.000Z',
      windowEnd: '2026-07-15T20:00:00.000Z',
    },
    delivery: {
      kind: 'delivery' as const,
      city: 'Dallas',
      state: 'TX',
      location: { lat: 32.78, lng: -96.8 },
      windowStart: '2026-07-17T08:00:00.000Z',
      windowEnd: '2026-07-17T16:00:00.000Z',
    },
    targetRate: usd(1800),
    maxRate: usd(2400),
    idempotencyKey: 'load-key-1',
    ...overrides,
  };
}

export function carrierInput(overrides: Partial<NewCarrierInput> = {}) {
  return {
    legalName: 'Acme Trucking',
    mcNumber: '123456',
    dotNumber: '7777',
    equipmentTypes: ['dry_van'],
    operatingStates: ['IL', 'TX'],
    preferred: true,
    idempotencyKey: 'carrier-key-1',
    ...overrides,
  };
}

export function availabilityInput(carrierId: string, overrides: Partial<NewAvailabilityInput> = {}) {
  return {
    carrierId,
    equipment: 'dry_van',
    originCity: 'Chicago',
    originState: 'IL',
    origin: { lat: 41.9, lng: -87.7 },
    availableFrom: '2026-07-14T00:00:00.000Z',
    availableUntil: '2026-07-16T00:00:00.000Z',
    postedAt: '2026-07-14T08:30:00.000Z', // 30 min before CLOCK_NOW → fresh
    expiresAt: '2026-07-14T14:00:00.000Z',
    idempotencyKey: 'av-key-1',
    ...overrides,
  };
}
