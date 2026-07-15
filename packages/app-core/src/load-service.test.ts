import { describe, it, expect } from 'vitest';
import { InvalidTransitionError, OptimisticLockError } from '@relaygrid/contracts';
import { usd } from '@relaygrid/domain';
import { ctx, loadInput, makeHarness } from './test-harness';

describe('LoadService lifecycle & concurrency', () => {
  it('creates, transitions through the state machine, and rejects illegal jumps', async () => {
    const { app, bus } = makeHarness();
    const c = ctx();
    const { loadId } = await app.loadService.create(c, loadInput());

    await app.loadService.transition(c, loadId, 'validating');
    const open = await app.loadService.transition(c, loadId, 'open');
    expect(open.status).toBe('open');
    expect(bus.ofType('load.opened')).toHaveLength(1);

    await expect(app.loadService.transition(c, loadId, 'booked')).rejects.toBeInstanceOf(
      InvalidTransitionError,
    );
  });

  it('records a revision and bumps the version', async () => {
    const { app, bus } = makeHarness();
    const c = ctx();
    const { loadId } = await app.loadService.create(c, loadInput());
    const revised = await app.loadService.revise(c, loadId, { targetRate: usd(1900) }, 'rate update');
    expect(revised.version).toBe(2);
    expect(revised.targetRate.cents).toBe(190_000);
    expect(bus.ofType('load.revised')).toHaveLength(1);
  });

  it('detects a stale optimistic-lock update on the underlying store (§18.4)', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const { loadId } = await app.loadService.create(c, loadInput());
    const current = (await app.loadService.get(c, loadId))!;
    // Simulate a concurrent writer having already advanced the version.
    await app.ports.loads.update(c, { ...current, version: current.version + 1 }, current.version);
    await expect(
      app.ports.loads.update(c, { ...current, version: current.version + 1 }, current.version),
    ).rejects.toBeInstanceOf(OptimisticLockError);
  });
});
