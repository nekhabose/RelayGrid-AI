import { describe, it, expect } from 'vitest';
import { usd } from '@relaygrid/domain';
import { ForbiddenError, ValidationError } from '@relaygrid/contracts';
import type { BrokerConfigInput } from './broker-config-service';
import { ctx, makeHarness } from './test-harness';

function configInput(overrides: Partial<BrokerConfigInput> = {}): BrokerConfigInput {
  return {
    legalName: 'RelayGrid Brokerage',
    maxRate: usd(2500),
    approvalThreshold: usd(2200),
    maxAutonomousNegotiation: usd(300),
    minMarginCents: 15_000,
    preferredCarrierIds: ['carrier-1'],
    ...overrides,
  };
}

describe('BrokerConfigService (spec §9 / plan Epic 1.1)', () => {
  it('creates the tenant singleton, then reads it back', async () => {
    const { app, bus, audit } = makeHarness();
    const c = ctx();

    const created = await app.brokerConfigService.upsert(c, configInput());
    expect(created.tenantId).toBe('tenant-a');
    expect(created.id).toBe('tenant-a'); // singleton: row id === tenantId
    expect(created.version).toBe(1);

    const read = await app.brokerConfigService.get(c);
    expect(read?.legalName).toBe('RelayGrid Brokerage');

    const events = bus.ofType('broker_config.updated');
    expect(events).toHaveLength(1);
    expect(audit.all().some((a) => a.action === 'broker_config.create')).toBe(true);
  });

  it('replaces the config and bumps the version', async () => {
    const { app } = makeHarness();
    const c = ctx();
    await app.brokerConfigService.upsert(c, configInput());
    const updated = await app.brokerConfigService.upsert(c, configInput({ legalName: 'Renamed LLC' }));
    expect(updated.version).toBe(2);
    expect(updated.legalName).toBe('Renamed LLC');
  });

  it('rejects an approval threshold above the max rate (→ 400)', async () => {
    const { app } = makeHarness();
    const c = ctx();
    await expect(
      app.brokerConfigService.upsert(c, configInput({ approvalThreshold: usd(9999) })),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('requires broker_config:manage', async () => {
    const { app } = makeHarness();
    const dispatcher = ctx({ roles: ['dispatcher'] });
    await expect(app.brokerConfigService.upsert(dispatcher, configInput())).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it('isolates config per tenant', async () => {
    const { app } = makeHarness();
    const a = ctx({ tenantId: 'tenant-a' });
    const b = ctx({ tenantId: 'tenant-b' });
    await app.brokerConfigService.upsert(a, configInput({ legalName: 'A Brokerage' }));
    expect(await app.brokerConfigService.get(b)).toBeNull();
  });
});
