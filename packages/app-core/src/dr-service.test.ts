import { describe, expect, it } from 'vitest';
import type { RequestContext } from '@relaygrid/contracts';
import type { DrTarget } from '@relaygrid/domain';
import { FixedClock, SequentialIdGenerator, LoggingAuditSink, createLogger } from '@relaygrid/observability';
import { InMemoryEventBus, InMemoryIdempotencyStore } from '@relaygrid/events';
import { InMemoryStore } from './in-memory-store';
import { InMemoryWorkflowClient } from './in-memory-workflow-client';
import { DrService, type DrDrill } from './dr-service';
import type { ServiceDeps } from './service-context';

const ctx: RequestContext = {
  tenantId: '11111111-1111-1111-1111-111111111111',
  userId: 'ops-1',
  roles: ['operations_manager'],
  correlationId: 'corr-dr',
  actorType: 'user',
};

const TARGET: DrTarget = { rpoMinutes: 5, rtoMinutes: 30, minHealthyRegions: 2 };

function build(clock = new FixedClock(new Date('2026-07-15T00:00:00.000Z'))) {
  const logger = createLogger({ level: 'silent' });
  const base: ServiceDeps = {
    events: new InMemoryEventBus(logger),
    workflows: new InMemoryWorkflowClient(logger),
    audit: new LoggingAuditSink(logger),
    idempotency: new InMemoryIdempotencyStore(),
    ids: new SequentialIdGenerator('drill'),
    clock,
    logger,
  };
  const drDrills = new InMemoryStore<DrDrill>();
  return { clock, service: new DrService({ ...base, drDrills, region: 'us-east-1' }) };
}

describe('DrService (Phase G4 — DR made real)', () => {
  it('reports not_ready with an explicit reason when no drill has ever run', async () => {
    const { service } = build();
    const { readiness, latestDrill } = await service.posture(ctx, TARGET);
    expect(latestDrill).toBeNull();
    expect(readiness.level).toBe('not_ready');
    expect(readiness.reasons.join(' ')).toMatch(/RPO|RTO|region/);
  });

  it('records a healthy measured drill and then reports ready', async () => {
    const { service } = build();
    const drill = await service.recordDrill(ctx, {
      replicationLagMinutes: 2,
      measuredRtoMinutes: 12,
      healthyRegions: ['us-east-1', 'us-west-2'],
    });
    expect(drill.outcome).toBe('passed');

    const { readiness, latestDrill, observation } = await service.posture(ctx, TARGET);
    expect(latestDrill?.id).toBe(drill.id);
    expect(observation.lastDrillAgeDays).toBe(0);
    expect(readiness.level).toBe('ready');
    expect(readiness.rpoMet && readiness.rtoMet && readiness.regionsMet).toBe(true);
  });

  it('reports not_ready when the measured drill blows the RPO', async () => {
    const { service } = build();
    await service.recordDrill(ctx, {
      replicationLagMinutes: 45, // > 5m RPO
      measuredRtoMinutes: 12,
      healthyRegions: ['us-east-1', 'us-west-2'],
    });
    const { readiness } = await service.posture(ctx, TARGET);
    expect(readiness.level).toBe('not_ready');
    expect(readiness.rpoMet).toBe(false);
  });

  it('degrades to `degraded` when the last drill is stale (>90d)', async () => {
    const clock = new FixedClock(new Date('2026-01-01T00:00:00.000Z'));
    const { service } = build(clock);
    await service.recordDrill(ctx, {
      replicationLagMinutes: 2,
      measuredRtoMinutes: 12,
      healthyRegions: ['us-east-1', 'us-west-2'],
    });
    clock.advance(120 * 24 * 60 * 60 * 1000); // 120 days later
    const { readiness } = await service.posture(ctx, TARGET);
    expect(readiness.level).toBe('degraded');
    expect(readiness.drillStale).toBe(true);
  });

  it('lists drills newest-first', async () => {
    const clock = new FixedClock(new Date('2026-07-15T00:00:00.000Z'));
    const { service } = build(clock);
    await service.recordDrill(ctx, { replicationLagMinutes: 1, measuredRtoMinutes: 5 });
    clock.advance(60_000);
    await service.recordDrill(ctx, { replicationLagMinutes: 2, measuredRtoMinutes: 6 });
    const drills = await service.listDrills(ctx);
    expect(drills).toHaveLength(2);
    expect(drills[0]!.executedAt >= drills[1]!.executedAt).toBe(true);
  });
});
