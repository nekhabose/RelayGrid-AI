import { describe, it, expect } from 'vitest';
import { ForbiddenError, type Role } from '@relaygrid/contracts';
import {
  FixedClock,
  LoggingAuditSink,
  SequentialIdGenerator,
  createLogger,
} from '@relaygrid/observability';
import { InMemoryEventBus, InMemoryIdempotencyStore } from '@relaygrid/events';
import { buildApplication, type BuildOptions, type LaunchPosture } from './application';
import { ctx, carrierInput, loadInput, CLOCK_NOW } from './test-harness';

/**
 * G5 wiring proof: progressive delivery, pilot backfill, and the launch-readiness
 * go/no-go are wired at `buildApplication` and behave end-to-end — the tested
 * rollback path is exercised, the backfill is idempotent, and the go/no-go reflects
 * live posture.
 */
const PROD_POSTURE: LaunchPosture = {
  environment: 'production',
  authMode: 'jwt',
  repositoryBackend: 'postgres',
  eventBackend: 'sqs',
  workflowBackend: 'temporal',
  observabilityConfigured: true,
  drTarget: { rpoMinutes: 5, rtoMinutes: 30, minHealthyRegions: 2 },
};

function build(extra: Partial<BuildOptions> = {}) {
  const logger = createLogger({ level: 'silent' });
  const app = buildApplication({
    logger,
    events: new InMemoryEventBus(logger),
    audit: new LoggingAuditSink(logger),
    clock: new FixedClock(new Date(CLOCK_NOW)),
    ids: new SequentialIdGenerator('id'),
    idempotency: new InMemoryIdempotencyStore(),
    ...extra,
  });
  return app;
}

const admin = ctx({ roles: ['org_owner'] as Role[] });

describe('ReleaseService — progressive delivery', () => {
  it('promotes a healthy canary through every stage', async () => {
    const app = build();
    const r = await app.releaseService.start(admin, { strategy: 'canary', fromVersion: 'v1', toVersion: 'v2' });
    let s = await app.releaseService.recordStep(admin, r.id, { requestCount: 100, errorRate: 0.001, p95LatencyMs: 120 });
    expect(s.status).toBe('in_progress');
    s = await app.releaseService.recordStep(admin, r.id, { requestCount: 100, errorRate: 0.001, p95LatencyMs: 120 });
    s = await app.releaseService.recordStep(admin, r.id, { requestCount: 100, errorRate: 0.001, p95LatencyMs: 120 });
    expect(s.status).toBe('promoted');
  });

  it('rolls back a bad canary (the tested rollback path) and persists it', async () => {
    const app = build();
    const r = await app.releaseService.start(admin, { strategy: 'canary', fromVersion: 'v1', toVersion: 'v2' });
    const s = await app.releaseService.recordStep(admin, r.id, { requestCount: 100, errorRate: 0.4, p95LatencyMs: 120 });
    expect(s.status).toBe('rolled_back');
    const persisted = await app.releaseService.get(admin, r.id);
    expect(persisted?.status).toBe('rolled_back');
    expect(persisted?.steps[0]?.decision).toBe('rollback');
  });

  it('denies rollout control to a role without deploy:manage', async () => {
    const app = build();
    const opsCtx = ctx({ roles: ['operations_manager'] as Role[] });
    await expect(app.releaseService.start(opsCtx, { strategy: 'canary', fromVersion: 'v1', toVersion: 'v2' })).rejects.toThrow(
      ForbiddenError,
    );
  });
});

describe('TenantProvisioningService — pilot backfill', () => {
  const dataset = {
    label: 'pilot-acme',
    carriers: [carrierInput({ idempotencyKey: 'bf-carrier-1' })],
    loads: [loadInput({ idempotencyKey: 'bf-load-1' })],
  };

  it('imports historical carriers/loads through the guarded services and records the run', async () => {
    const app = build();
    const run = await app.provisioningService.backfill(admin, dataset);
    expect(run.carriersCreated).toBe(1);
    expect(run.loadsCreated).toBe(1);
    expect(await app.ports.carriers.list(admin)).toHaveLength(1);
    expect(await app.ports.loads.list(admin)).toHaveLength(1);
    expect((await app.provisioningService.latest(admin))?.label).toBe('pilot-acme');
  });

  it('is idempotent — re-running the same dataset replays instead of double-creating', async () => {
    const app = build();
    await app.provisioningService.backfill(admin, dataset);
    const again = await app.provisioningService.backfill(admin, dataset);
    expect(again.carriersReplayed).toBe(1);
    expect(again.loadsReplayed).toBe(1);
    expect(again.carriersCreated).toBe(0);
    expect(await app.ports.carriers.list(admin)).toHaveLength(1); // not doubled
  });
});

describe('LaunchReadinessService — go/no-go', () => {
  it('is no_go on the dev posture with no DR drill (DR fails)', async () => {
    const app = build(); // default (dev) posture
    const r = await app.launchReadinessService.assess(admin);
    expect(r.decision).toBe('no_go');
    expect(r.blockers).toContain('dr-readiness');
  });

  it('is go once every criterion passes on a production posture', async () => {
    const app = build({ launchPosture: PROD_POSTURE });
    // DR: a healthy, fresh drill flips readiness to ready.
    await app.drService.recordDrill(admin, {
      replicationLagMinutes: 2,
      measuredRtoMinutes: 12,
      healthyRegions: ['us-east-1', 'us-west-2'],
    });
    // Product: a contracted SLA target.
    await app.slaService.defineTarget(admin, { tier: 'enterprise', uptimeObjective: 0.999, latencyP95Ms: 500, supportResponseMins: 30 });
    // Data: a pilot backfill run.
    await app.provisioningService.backfill(admin, { label: 'pilot', carriers: [carrierInput({ idempotencyKey: 'k' })] });
    // Delivery: a rollout that exercised the rollback path.
    const roll = await app.releaseService.start(admin, { strategy: 'canary', fromVersion: 'v1', toVersion: 'v2' });
    await app.releaseService.recordStep(admin, roll.id, { requestCount: 100, errorRate: 0.5, p95LatencyMs: 100 });

    const r = await app.launchReadinessService.assess(admin);
    expect(r.blockers).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.decision).toBe('go');
  });

  it('denies the go/no-go to a role without launch:read', async () => {
    const app = build({ launchPosture: PROD_POSTURE });
    const drv = ctx({ roles: ['driver'] as Role[] });
    await expect(app.launchReadinessService.assess(drv)).rejects.toThrow(ForbiddenError);
  });
});
