import { describe, it, expect } from 'vitest';
import { InMemoryIdempotencyStore } from './idempotency';

describe('idempotency store', () => {
  it('runs the function once per (tenant, key) and replays afterwards', async () => {
    const store = new InMemoryIdempotencyStore();
    let calls = 0;
    const run = () =>
      store.remember('tenant-a', 'key-1', async () => {
        calls += 1;
        return { value: calls };
      });

    const first = await run();
    const second = await run();

    expect(calls).toBe(1);
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.value).toEqual(first.value);
  });

  it('isolates identical keys across tenants', async () => {
    const store = new InMemoryIdempotencyStore();
    let calls = 0;
    const make = (tenant: string) =>
      store.remember(tenant, 'same-key', async () => {
        calls += 1;
        return tenant;
      });

    const a = await make('tenant-a');
    const b = await make('tenant-b');

    expect(calls).toBe(2);
    expect(a.value).toBe('tenant-a');
    expect(b.value).toBe('tenant-b');
  });

  it('does not cache failures — a later retry re-runs', async () => {
    const store = new InMemoryIdempotencyStore();
    let attempts = 0;
    const run = () =>
      store.remember('tenant-a', 'k', async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('transient');
        return 'ok';
      });

    await expect(run()).rejects.toThrow('transient');
    const retry = await run();
    expect(retry.value).toBe('ok');
    expect(attempts).toBe(2);
  });

  it('coalesces concurrent calls onto one execution', async () => {
    const store = new InMemoryIdempotencyStore();
    let calls = 0;
    const fn = () =>
      store.remember('tenant-a', 'concurrent', async () => {
        calls += 1;
        await new Promise((r) => setTimeout(r, 10));
        return calls;
      });

    const [a, b] = await Promise.all([fn(), fn()]);
    expect(calls).toBe(1);
    expect(a.value).toBe(b.value);
  });
});
