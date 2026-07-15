import { describe, it, expect, beforeEach } from 'vitest';
import { ForbiddenError, TenantIsolationError, type RequestContext } from '@relaygrid/contracts';
import type { Ping } from '@relaygrid/domain';
import { InMemoryEventBus, InMemoryIdempotencyStore } from '@relaygrid/events';
import {
  LoggingAuditSink,
  SequentialIdGenerator,
  FixedClock,
  createLogger,
} from '@relaygrid/observability';
import { InMemoryRepository } from './in-memory-repository';
import { InMemoryWorkflowClient } from './in-memory-workflow-client';
import { PingService } from './ping-service';

function ctx(overrides: Partial<RequestContext> = {}): RequestContext {
  return {
    tenantId: 'tenant-a',
    userId: 'user-1',
    roles: ['dispatcher'],
    correlationId: 'corr-1',
    actorType: 'user',
    ...overrides,
  };
}

describe('ping reference flow (Phase 0 exit criteria)', () => {
  let repo: InMemoryRepository<Ping>;
  let bus: InMemoryEventBus;
  let workflows: InMemoryWorkflowClient;
  let audit: LoggingAuditSink;
  let service: PingService;

  beforeEach(() => {
    const logger = createLogger({ level: 'silent' });
    repo = new InMemoryRepository<Ping>();
    bus = new InMemoryEventBus(logger);
    workflows = new InMemoryWorkflowClient(logger);
    audit = new LoggingAuditSink(logger);
    service = new PingService({
      repository: repo,
      events: bus,
      workflows,
      audit,
      idempotency: new InMemoryIdempotencyStore(),
      ids: new SequentialIdGenerator('ping'),
      clock: new FixedClock(new Date('2026-01-01T00:00:00.000Z')),
      logger,
    });
  });

  it('runs auth → policy → domain → repo → event → workflow → audit', async () => {
    const result = await service.create(ctx(), { message: 'hello', idempotencyKey: 'k1' });

    // Persisted, and readable back within the tenant.
    const stored = await service.get(ctx(), result.pingId);
    expect(stored?.message).toBe('hello');

    // Exactly one event, one workflow, one success audit record.
    expect(bus.ofType('ping.created')).toHaveLength(1);
    expect(bus.ofType('ping.created')[0]?.correlationId).toBe('corr-1');
    expect(workflows.count()).toBe(1);
    expect(workflows.all()[0]?.options.workflowId).toBe(`ping-${result.pingId}`);
    const audits = audit.all().filter((a) => a.action === 'ping.create');
    expect(audits).toHaveLength(1);
    expect(audits[0]?.outcome).toBe('success');
  });

  it('is idempotent: a replayed key does not duplicate side effects', async () => {
    const first = await service.create(ctx(), { message: 'hello', idempotencyKey: 'dupe' });
    const second = await service.create(ctx(), { message: 'hello', idempotencyKey: 'dupe' });

    expect(second.replayed).toBe(true);
    expect(second.pingId).toBe(first.pingId);
    // Side effects happened exactly once despite two calls.
    expect(bus.ofType('ping.created')).toHaveLength(1);
    expect(workflows.count()).toBe(1);
    expect(repo.sizeAllTenants()).toBe(1);
  });

  it('enforces tenant isolation: tenant B cannot read tenant A data', async () => {
    const created = await service.create(ctx({ tenantId: 'tenant-a' }), {
      message: 'secret-a',
      idempotencyKey: 'a1',
    });

    const asTenantB = ctx({ tenantId: 'tenant-b' });
    const leaked = await service.get(asTenantB, created.pingId);
    expect(leaked).toBeNull();

    // And a direct cross-tenant write is refused outright.
    await expect(
      repo.insert(asTenantB, {
        id: 'x',
        tenantId: 'tenant-a',
        message: 'm',
        createdBy: 'u',
        createdAt: '2026-01-01T00:00:00.000Z',
      }),
    ).rejects.toBeInstanceOf(TenantIsolationError);
  });

  it('denies actors lacking the permission and audits the denial', async () => {
    await expect(
      service.create(ctx({ roles: ['driver'] }), { message: 'no', idempotencyKey: 'k2' }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    // No side effects, one denied audit record.
    expect(bus.ofType('ping.created')).toHaveLength(0);
    expect(workflows.count()).toBe(0);
    expect(audit.all().some((a) => a.outcome === 'denied')).toBe(true);
  });
});
