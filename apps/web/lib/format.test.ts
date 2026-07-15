import { describe, it, expect } from 'vitest';
import { usdCents, money, titleize, statusTone, relativeTime } from './format';

describe('formatters (G3.1)', () => {
  it('renders integer cents as USD', () => {
    expect(usdCents(200000)).toBe('$2,000.00');
    expect(usdCents(0)).toBe('$0.00');
    expect(usdCents(null)).toBe('—');
  });

  it('renders domain Money ({ cents }) and raw numbers', () => {
    expect(money({ currency: 'USD', cents: 180000 })).toBe('$1,800.00');
    expect(money(1800)).toBe('$1,800.00');
    expect(money(null)).toBe('—');
  });

  it('titleizes snake/kebab statuses', () => {
    expect(titleize('await_approval')).toBe('Await Approval');
    expect(titleize('pod_received')).toBe('Pod Received');
    expect(titleize(undefined)).toBe('—');
  });

  it('maps statuses to semantic tones', () => {
    expect(statusTone('booked')).toBe('success');
    expect(statusTone('blocked')).toBe('danger');
    expect(statusTone('negotiating')).toBe('warn');
    expect(statusTone('in_transit')).toBe('info');
    expect(statusTone('unknown-thing')).toBe('neutral');
  });

  it('formats relative time', () => {
    const now = Date.parse('2026-07-15T12:00:00Z');
    expect(relativeTime('2026-07-15T11:58:00Z', now)).toBe('2m ago');
    expect(relativeTime('2026-07-15T09:00:00Z', now)).toBe('3h ago');
    expect(relativeTime('2026-07-13T12:00:00Z', now)).toBe('2d ago');
  });
});
