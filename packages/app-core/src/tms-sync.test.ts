import { describe, it, expect } from 'vitest';
import type { RequestContext, Role } from '@relaygrid/contracts';
import type { TmsLoadPayload } from '@relaygrid/domain';
import { ctx, makeHarness } from './test-harness';
import type { Application } from './application';

const admin = (): RequestContext => ctx({ roles: ['administrator'] as Role[] });

function payload(overrides: Partial<TmsLoadPayload> = {}): TmsLoadPayload {
  return {
    externalId: 'TMS-1001',
    reference: 'REF-1001',
    equipment: 'V',
    commodity: 'canned goods',
    weightLbs: 42000,
    pickup: { city: 'Chicago', state: 'IL', lat: 41.85, lng: -87.65, windowStart: '2026-07-16T08:00:00.000Z', windowEnd: '2026-07-16T16:00:00.000Z' },
    delivery: { city: 'Dallas', state: 'TX', lat: 32.78, lng: -96.8, windowStart: '2026-07-18T08:00:00.000Z', windowEnd: '2026-07-18T16:00:00.000Z' },
    targetRateUsd: 1900,
    maxRateUsd: 2500,
    ...overrides,
  };
}

async function enabledTms(app: Application, c: RequestContext): Promise<string> {
  const i = await app.integrationService.register(c, {
    category: 'tms',
    provider: 'AcmeTMS',
    mappingConfig: { V: 'dry_van', R: 'reefer' },
  });
  await app.integrationService.setEnabled(c, i.id, true);
  return i.id;
}

async function driveTo(app: Application, c: RequestContext, loadId: string, states: readonly string[]): Promise<void> {
  for (const to of states) await app.loadService.transition(c, loadId, to as never);
}

describe('TmsSyncService (§25, §45.6)', () => {
  it('creates an internal load from a TMS payload with source=tms', async () => {
    const { app, bus } = makeHarness();
    const c = admin();
    const integrationId = await enabledTms(app, c);
    const res = await app.tmsSyncService.syncLoad(c, { integrationId, payload: payload(), deliveryId: 'wh-1' });
    expect(res.action).toBe('created');
    const load = await app.loadService.get(c, res.loadId);
    expect(load?.source).toBe('tms');
    expect(load?.equipment).toBe('dry_van');
    expect(bus.ofType('tms.load_synced')).toHaveLength(1);
  });

  it('is idempotent per webhook delivery id', async () => {
    const { app } = makeHarness();
    const c = admin();
    const integrationId = await enabledTms(app, c);
    const first = await app.tmsSyncService.syncLoad(c, { integrationId, payload: payload(), deliveryId: 'wh-1' });
    const replay = await app.tmsSyncService.syncLoad(c, { integrationId, payload: payload(), deliveryId: 'wh-1' });
    expect(replay.replayed).toBe(true);
    expect(replay.loadId).toBe(first.loadId);
  });

  it('reconciles drift into an uncommitted load (TMS is source of truth)', async () => {
    const { app, bus } = makeHarness();
    const c = admin();
    const integrationId = await enabledTms(app, c);
    const created = await app.tmsSyncService.syncLoad(c, { integrationId, payload: payload() });
    const res = await app.tmsSyncService.syncLoad(c, {
      integrationId,
      payload: payload({ weightLbs: 44000, targetRateUsd: 2000 }),
    });
    expect(res.action).toBe('updated');
    expect(res.driftFields).toEqual(expect.arrayContaining(['weightLbs', 'targetRate']));
    const load = await app.loadService.get(c, created.loadId);
    expect(load?.weightLbs).toBe(44000);
    expect(bus.ofType('tms.load_reconciled')).toHaveLength(1);
  });

  it('flags a conflict (raises a review) when a booked load diverges from TMS', async () => {
    const { app } = makeHarness();
    const c = admin();
    const integrationId = await enabledTms(app, c);
    const created = await app.tmsSyncService.syncLoad(c, { integrationId, payload: payload() });
    // Drive the mirrored load to a committed (reserved) state.
    await driveTo(app, c, created.loadId, ['validating', 'open', 'matching', 'sourcing', 'negotiating', 'reserved']);

    const res = await app.tmsSyncService.syncLoad(c, { integrationId, payload: payload({ maxRateUsd: 2600 }) });
    expect(res.action).toBe('flagged');
    const reviews = await app.reviewService.list(c, { status: 'pending' });
    expect(reviews.some((r) => r.triggers.includes('conflicting_records'))).toBe(true);
  });

  it('dead-letters a payload the connector cannot map', async () => {
    const { app } = makeHarness();
    const c = admin();
    const integrationId = await enabledTms(app, c);
    await expect(
      app.tmsSyncService.syncLoad(c, { integrationId, payload: payload({ externalId: '' }), deliveryId: 'bad-1' }),
    ).rejects.toThrow();
    const dlq = await app.integrationService.listDeadLetters(c);
    expect(dlq).toHaveLength(1);
  });
});
