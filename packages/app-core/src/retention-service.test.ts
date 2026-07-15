import { describe, expect, it } from 'vitest';
import type { AuditRecord, RequestContext } from '@relaygrid/contracts';
import type { Driver } from '@relaygrid/domain';
import { FixedClock, LoggingAuditSink, SequentialIdGenerator, createLogger } from '@relaygrid/observability';
import { InMemoryEventBus, InMemoryIdempotencyStore } from '@relaygrid/events';
import { ForbiddenError } from '@relaygrid/contracts';
import { InMemoryStore } from './in-memory-store';
import { InMemoryWorkflowClient } from './in-memory-workflow-client';
import { RetentionService } from './retention-service';
import type { ServiceDeps } from './service-context';

const TENANT = '22222222-2222-2222-2222-222222222222';
const ctx = (roles: string[]): RequestContext => ({
  tenantId: TENANT,
  userId: 'analyst-1',
  roles: roles as RequestContext['roles'],
  correlationId: 'corr-erase',
  actorType: 'user',
});

function driver(): Driver {
  return {
    id: 'driver-1',
    tenantId: TENANT,
    carrierId: 'carrier-1',
    name: 'Jane Trucker',
    phone: '+15551234567',
    email: 'jane@example.com',
    licenseState: 'TX',
    licenseVerificationStatus: 'verified',
    assignedTruckId: null,
    assignedTrailerId: null,
    currentLocation: { lat: 32.7, lng: -96.8 },
    availableFrom: null,
    hoursOfServiceRemaining: 10,
    homeTimeDeadline: null,
    preferredDestinationState: null,
    communicationLanguage: 'en',
    trackingConsent: true,
    status: 'available',
    createdBy: 'ops',
    createdAt: '2026-01-01T00:00:00.000Z',
    version: 1,
  };
}

function build() {
  const logger = createLogger({ level: 'silent' });
  const audit = new LoggingAuditSink(logger);
  const base: ServiceDeps = {
    events: new InMemoryEventBus(logger),
    workflows: new InMemoryWorkflowClient(logger),
    audit,
    idempotency: new InMemoryIdempotencyStore(),
    ids: new SequentialIdGenerator('r'),
    clock: new FixedClock(new Date('2026-07-15T00:00:00.000Z')),
    logger,
  };
  const drivers = new InMemoryStore<Driver>();
  const service = new RetentionService({ ...base, drivers, dataRetentionDays: 365 });
  return { service, drivers, audit };
}

describe('RetentionService (Phase G4 — data retention / erasure)', () => {
  it('irreversibly redacts PII and preserves operational fields', async () => {
    const { service, drivers } = build();
    await drivers.insert(ctx(['compliance_analyst']), driver());

    const result = await service.eraseSubject(ctx(['compliance_analyst']), {
      subjectType: 'driver',
      subjectId: 'driver-1',
      reason: 'GDPR Art.17 request',
    });
    expect(result.erasedFields).toContain('name');

    const after = await drivers.findById(ctx(['compliance_analyst']), 'driver-1');
    expect(after?.name).toBe('[erased]');
    expect(after?.phone).toBe('[erased]');
    expect(after?.email).toBeNull();
    expect(after?.currentLocation).toBeNull();
    expect(after?.trackingConsent).toBe(false);
    // Non-PII operational fields survive so references stay valid.
    expect(after?.carrierId).toBe('carrier-1');
    expect(after?.hoursOfServiceRemaining).toBe(10);
  });

  it('writes an immutable audit record of the erasure (outlives the PII)', async () => {
    const { service, drivers, audit } = build();
    await drivers.insert(ctx(['compliance_analyst']), driver());
    await service.eraseSubject(ctx(['compliance_analyst']), { subjectType: 'driver', subjectId: 'driver-1' });

    const records = (audit.all() as AuditRecord[]).filter((r) => r.action === 'data.erasure');
    expect(records).toHaveLength(1);
    expect(records[0]!.resourceId).toBe('driver-1');
    expect(records[0]!.outcome).toBe('success');
  });

  it('rejects erasure without the compliance:erase permission', async () => {
    const { service, drivers } = build();
    await drivers.insert(ctx(['compliance_analyst']), driver());
    await expect(
      service.eraseSubject(ctx(['dispatcher']), { subjectType: 'driver', subjectId: 'driver-1' }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('reports the retention policy window', () => {
    const { service } = build();
    expect(service.policy(ctx(['compliance_analyst'])).dataRetentionDays).toBe(365);
  });
});
