import { describe, it, expect } from 'vitest';
import { canContact, nextWave, shouldStop, type CampaignState, type OutreachTarget } from './outreach';
import { withinBusinessHours, type BusinessHours } from './broker-config';

const hours: BusinessHours = { timezoneOffsetMinutes: 0, startHour: 8, endHour: 18, days: [1, 2, 3, 4, 5] };
// 2026-07-14 is a Tuesday.
const workday = new Date('2026-07-14T15:00:00.000Z');
const offHours = new Date('2026-07-14T23:00:00.000Z');
const weekend = new Date('2026-07-18T15:00:00.000Z'); // Saturday

function campaign(overrides: Partial<CampaignState> = {}): CampaignState {
  return {
    contacted: new Set(),
    negotiatingAvailabilities: new Set(),
    attempts: 0,
    loadBooked: false,
    loadCancelled: false,
    paused: false,
    ...overrides,
  };
}

function target(overrides: Partial<OutreachTarget> = {}): OutreachTarget {
  return { carrierId: 'c1', availabilityId: 'a1', blocked: false, optedOut: false, ...overrides };
}

describe('business hours gate (§9.4)', () => {
  it('is open during weekday hours, closed off-hours and weekends', () => {
    expect(withinBusinessHours(hours, workday)).toBe(true);
    expect(withinBusinessHours(hours, offHours)).toBe(false);
    expect(withinBusinessHours(hours, weekend)).toBe(false);
  });
});

describe('contact protections (§14.3)', () => {
  it('allows a fresh, in-hours, unblocked target', () => {
    expect(canContact(target(), campaign(), hours, workday).allowed).toBe(true);
  });

  it('blocks blocked and opted-out carriers', () => {
    expect(canContact(target({ blocked: true }), campaign(), hours, workday).reason).toMatch(/blocked/);
    expect(canContact(target({ optedOut: true }), campaign(), hours, workday).reason).toMatch(/opted out/);
  });

  it('blocks a duplicate contact within the campaign', () => {
    const c = campaign({ contacted: new Set(['c1']) });
    expect(canContact(target(), c, hours, workday).reason).toMatch(/already contacted/);
  });

  it('blocks a second simultaneous negotiation for the same truck', () => {
    const c = campaign({ negotiatingAvailabilities: new Set(['a1']) });
    expect(canContact(target(), c, hours, workday).reason).toMatch(/already in an active negotiation/);
  });

  it('blocks off-hours contact', () => {
    expect(canContact(target(), campaign(), hours, offHours).reason).toMatch(/permitted contact hours/);
  });
});

describe('wave selection & stop conditions (§14.2, §14.4)', () => {
  it('selects only eligible targets up to the wave size', () => {
    const targets = [target({ carrierId: 'c1', availabilityId: 'a1' }), target({ carrierId: 'c2', availabilityId: 'a2', blocked: true }), target({ carrierId: 'c3', availabilityId: 'a3' })];
    const wave = nextWave(targets, campaign(), hours, workday, 5);
    expect(wave.map((t) => t.carrierId)).toEqual(['c1', 'c3']);
  });

  it('stops when booked, cancelled, paused, attempts exhausted, or past deadline', () => {
    const cond = { maxAttempts: 5, pickupDeadlineMs: Date.parse('2026-07-15T20:00:00.000Z') };
    const nowMs = workday.getTime();
    expect(shouldStop(campaign({ loadBooked: true }), cond, nowMs).stop).toBe(true);
    expect(shouldStop(campaign({ loadCancelled: true }), cond, nowMs).stop).toBe(true);
    expect(shouldStop(campaign({ paused: true }), cond, nowMs).stop).toBe(true);
    expect(shouldStop(campaign({ attempts: 5 }), cond, nowMs).stop).toBe(true);
    expect(shouldStop(campaign(), cond, Date.parse('2026-07-16T00:00:00.000Z')).stop).toBe(true);
    expect(shouldStop(campaign(), cond, nowMs).stop).toBe(false);
  });
});
