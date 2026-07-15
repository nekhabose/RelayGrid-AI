import { describe, it, expect } from 'vitest';
import { ValidationError } from '@relaygrid/contracts';
import {
  computeWebhookSignature,
  createIntegration,
  isRetryable,
  setIntegrationEnabled,
  verifyWebhook,
} from './integration';

const NOW = '2026-07-15T09:00:00.000Z';

describe('integration connector (§25)', () => {
  it('registers a connector in the registered state', () => {
    const i = createIntegration({ id: 'i1', tenantId: 't1', category: 'tms', provider: 'AcmeTMS', now: NOW });
    expect(i.status).toBe('registered');
    expect(i.health).toBe('unknown');
    expect(i.version).toBe(1);
  });

  it('rejects an unknown integration category', () => {
    expect(() =>
      createIntegration({ id: 'i', tenantId: 't', category: 'nope', provider: 'X', now: NOW }),
    ).toThrow(ValidationError);
  });

  it('enable/disable bumps the version and flips status (§25.2 tenant enablement)', () => {
    const i = createIntegration({ id: 'i1', tenantId: 't1', category: 'tms', provider: 'AcmeTMS', now: NOW });
    const enabled = setIntegrationEnabled(i, true, NOW);
    expect(enabled.status).toBe('enabled');
    expect(enabled.version).toBe(2);
    const disabled = setIntegrationEnabled(enabled, false, NOW);
    expect(disabled.status).toBe('disabled');
    expect(disabled.version).toBe(3);
  });

  it('classifies retryable vs terminal error categories (§25.2)', () => {
    expect(isRetryable('rate_limit')).toBe(true);
    expect(isRetryable('timeout')).toBe(true);
    expect(isRetryable('server')).toBe(true);
    expect(isRetryable('auth')).toBe(false);
    expect(isRetryable('validation')).toBe(false);
  });
});

describe('webhook verification (§25.3)', () => {
  const secret = 'whsec_test';
  const body = JSON.stringify({ externalId: 'TMS-1', event: 'load.updated' });
  const nowMs = Date.parse('2026-07-15T09:00:00.000Z');

  function sign(ts: number, b = body): string {
    return computeWebhookSignature(secret, ts, b);
  }

  it('accepts a correctly signed, fresh, first-seen delivery', () => {
    const res = verifyWebhook({
      secret,
      signature: `sha256=${sign(nowMs)}`,
      timestampMs: nowMs,
      rawBody: body,
      nowMs,
      deliveryId: 'd1',
      seen: () => false,
    });
    expect(res.ok).toBe(true);
  });

  it('rejects a bad signature (tamper) as a signature failure', () => {
    const res = verifyWebhook({
      secret,
      signature: `sha256=${sign(nowMs, '{"tampered":true}')}`,
      timestampMs: nowMs,
      rawBody: body,
      nowMs,
      deliveryId: 'd1',
      seen: () => false,
    });
    expect(res).toMatchObject({ ok: false, category: 'signature' });
  });

  it('rejects a stale timestamp beyond tolerance (replay window)', () => {
    const res = verifyWebhook({
      secret,
      signature: `sha256=${sign(nowMs - 60 * 60 * 1000)}`,
      timestampMs: nowMs - 60 * 60 * 1000,
      rawBody: body,
      nowMs,
      deliveryId: 'd1',
      seen: () => false,
    });
    expect(res).toMatchObject({ ok: false, category: 'timestamp' });
  });

  it('rejects a duplicate delivery id as a replay', () => {
    const res = verifyWebhook({
      secret,
      signature: `sha256=${sign(nowMs)}`,
      timestampMs: nowMs,
      rawBody: body,
      nowMs,
      deliveryId: 'd1',
      seen: () => true,
    });
    expect(res).toMatchObject({ ok: false, category: 'replay' });
  });
});
