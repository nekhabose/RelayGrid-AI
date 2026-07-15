import { describe, it, expect } from 'vitest';
import type { BusinessHours, CampaignState, OutreachTarget } from '@relaygrid/domain';
import { ctx, makeHarness, CLOCK_NOW } from './test-harness';

const OPEN: BusinessHours = { timezoneOffsetMinutes: 0, startHour: 0, endHour: 24, days: [0, 1, 2, 3, 4, 5, 6] };
const NOW = new Date(CLOCK_NOW); // 2026-07-14T09:00Z, a Tuesday

function freshCampaign(overrides: Partial<CampaignState> = {}): CampaignState {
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

function target(id: string, overrides: Partial<OutreachTarget> = {}): OutreachTarget {
  return { carrierId: `car-${id}`, availabilityId: `av-${id}`, blocked: false, optedOut: false, ...overrides };
}

describe('OutreachService (spec §14 / plan Epic 1.6)', () => {
  it('clears eligible targets up to the wave size and emits outreach.started', async () => {
    const { app, bus, audit } = makeHarness();
    const c = ctx();
    const { wave, skipped } = await app.outreachService.planWave(c, {
      loadId: 'load-1',
      targets: [target('1'), target('2'), target('3')],
      campaign: freshCampaign(),
      hours: OPEN,
      now: NOW,
      waveSize: 2,
    });
    expect(wave.map((w) => w.carrierId)).toEqual(['car-1', 'car-2']);
    expect(skipped).toHaveLength(0); // the 3rd was capped by wave size, not a protection
    expect(bus.ofType('outreach.started')).toHaveLength(1);
    expect(audit.all().some((a) => a.action === 'outreach.plan_wave')).toBe(true);
  });

  it('enforces §14.3 contact protections with a reason per skipped target', async () => {
    const { app } = makeHarness();
    const c = ctx();
    const campaign = freshCampaign({
      contacted: new Set(['car-dup']),
      negotiatingAvailabilities: new Set(['av-busy']),
    });
    const { wave, skipped } = await app.outreachService.planWave(c, {
      loadId: 'load-1',
      targets: [
        target('dup', { carrierId: 'car-dup' }),
        target('blocked', { blocked: true }),
        target('opted', { optedOut: true }),
        target('busy', { availabilityId: 'av-busy' }),
        target('ok'),
      ],
      campaign,
      hours: OPEN,
      now: NOW,
      waveSize: 10,
    });
    expect(wave.map((w) => w.carrierId)).toEqual(['car-ok']);
    const reasons = skipped.map((s) => s.reason);
    expect(reasons).toEqual(
      expect.arrayContaining([
        'carrier already contacted in this campaign',
        'carrier is blocked',
        'carrier has opted out',
        'truck already in an active negotiation',
      ]),
    );
  });

  it('contacts no one outside business hours and emits no start event', async () => {
    const { app, bus } = makeHarness();
    const c = ctx();
    const nightShift: BusinessHours = { timezoneOffsetMinutes: 0, startHour: 22, endHour: 23, days: [0, 1, 2, 3, 4, 5, 6] };
    const { wave } = await app.outreachService.planWave(c, {
      loadId: 'load-1',
      targets: [target('1')],
      campaign: freshCampaign(),
      hours: nightShift, // 09:00Z is outside 22:00–23:00
      now: NOW,
      waveSize: 5,
    });
    expect(wave).toHaveLength(0);
    expect(bus.ofType('outreach.started')).toHaveLength(0);
  });

  it('evaluates stop conditions (§14.4)', async () => {
    const { app } = makeHarness();
    expect(app.outreachService.evaluateStop(freshCampaign({ loadBooked: true }), { maxAttempts: 5, pickupDeadlineMs: Infinity }, 0).stop).toBe(true);
    expect(app.outreachService.evaluateStop(freshCampaign({ attempts: 5 }), { maxAttempts: 5, pickupDeadlineMs: Infinity }, 0).stop).toBe(true);
    expect(app.outreachService.evaluateStop(freshCampaign(), { maxAttempts: 5, pickupDeadlineMs: 100 }, 200).stop).toBe(true);
    expect(app.outreachService.evaluateStop(freshCampaign(), { maxAttempts: 5, pickupDeadlineMs: Infinity }, 0).stop).toBe(false);
  });
});
