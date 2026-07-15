import { describe, it, expect } from 'vitest';
import type { RequestContext, Role } from '@relaygrid/contracts';
import { ForbiddenError } from '@relaygrid/contracts';
import { computeWebhookSignature } from '@relaygrid/domain';
import { ctx, makeHarness } from './test-harness';

const admin = (): RequestContext => ctx({ roles: ['administrator'] as Role[] });

describe('IntegrationService (§25)', () => {
  it('registers a connector, gated by integrations:manage', async () => {
    const { app } = makeHarness();
    const i = await app.integrationService.register(admin(), { category: 'tms', provider: 'AcmeTMS' });
    expect(i.status).toBe('registered');
    // A dispatcher lacks integrations:manage.
    await expect(
      app.integrationService.register(ctx({ roles: ['dispatcher'] as Role[] }), { category: 'tms', provider: 'X' }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('enables a connector and updates health from logged calls', async () => {
    const { app } = makeHarness();
    const c = admin();
    const i = await app.integrationService.register(c, { category: 'tms', provider: 'AcmeTMS' });
    const enabled = await app.integrationService.setEnabled(c, i.id, true);
    expect(enabled.status).toBe('enabled');

    await app.integrationService.recordCall(c, {
      integrationId: i.id,
      operation: 'tms.poll',
      requestId: 'r1',
      status: 'success',
    });
    const healthy = await app.integrationService.get(c, i.id);
    expect(healthy?.health).toBe('healthy');
    expect(healthy?.lastCallAt).not.toBeNull();
  });

  it('records dead-lettered calls and lists them for replay (§25.2)', async () => {
    const { app, bus } = makeHarness();
    const c = admin();
    const i = await app.integrationService.register(c, { category: 'tms', provider: 'AcmeTMS' });
    await app.integrationService.recordCall(c, {
      integrationId: i.id,
      operation: 'tms.sync',
      requestId: 'r-dead',
      status: 'dead_lettered',
      errorCategory: 'validation',
    });
    const dlq = await app.integrationService.listDeadLetters(c);
    expect(dlq).toHaveLength(1);
    expect(bus.ofType('integration.dead_lettered')).toHaveLength(1);
    const down = await app.integrationService.get(c, i.id);
    expect(down?.health).toBe('down');
  });

  it('verifies an inbound webhook and rejects a replayed delivery id (§25.3)', async () => {
    const { app, clock } = makeHarness();
    const c = admin();
    const i = await app.integrationService.register(c, { category: 'tms', provider: 'AcmeTMS' });
    const secret = 'whsec';
    const body = '{"externalId":"TMS-1"}';
    const ts = clock.now().getTime();
    const sig = `sha256=${computeWebhookSignature(secret, ts, body)}`;

    const ok = await app.integrationService.verifyInboundWebhook(c, i.id, {
      signature: sig,
      timestampMs: ts,
      rawBody: body,
      deliveryId: 'd1',
      secret,
    });
    expect(ok.ok).toBe(true);

    // Log the delivery, then a second verify with the same id is a replay.
    await app.integrationService.recordCall(c, {
      integrationId: i.id,
      operation: 'webhook',
      requestId: 'd1',
      status: 'success',
    });
    const replay = await app.integrationService.verifyInboundWebhook(c, i.id, {
      signature: sig,
      timestampMs: ts,
      rawBody: body,
      deliveryId: 'd1',
      secret,
    });
    expect(replay).toMatchObject({ ok: false, category: 'replay' });
  });
});
