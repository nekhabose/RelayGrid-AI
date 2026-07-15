import type { BusinessHours } from './broker-config';
import { withinBusinessHours } from './broker-config';

/**
 * Outreach orchestration (spec §14). The contact protections (§14.3) are
 * safety-critical: no duplicate/blocked/opted-out/off-hours contact, and never
 * two simultaneous negotiations for the same truck. All checks here are pure;
 * the durable wave/retry loop runs as a Temporal workflow (plan Epic 1.6).
 */

export interface OutreachTarget {
  carrierId: string;
  availabilityId: string;
  blocked: boolean;
  optedOut: boolean;
}

export interface CampaignState {
  /** Carriers already contacted in this campaign. */
  contacted: Set<string>;
  /** Availabilities currently in an active negotiation (one truck, one talk). */
  negotiatingAvailabilities: Set<string>;
  attempts: number;
  loadBooked: boolean;
  loadCancelled: boolean;
  paused: boolean;
}

export interface ContactDecision {
  allowed: boolean;
  reason: string | null;
}

export function canContact(
  target: OutreachTarget,
  campaign: CampaignState,
  hours: BusinessHours,
  now: Date,
): ContactDecision {
  if (target.blocked) return { allowed: false, reason: 'carrier is blocked' };
  if (target.optedOut) return { allowed: false, reason: 'carrier has opted out' };
  if (campaign.contacted.has(target.carrierId)) {
    return { allowed: false, reason: 'carrier already contacted in this campaign' };
  }
  if (campaign.negotiatingAvailabilities.has(target.availabilityId)) {
    return { allowed: false, reason: 'truck already in an active negotiation' };
  }
  if (!withinBusinessHours(hours, now)) {
    return { allowed: false, reason: 'outside permitted contact hours' };
  }
  return { allowed: true, reason: null };
}

/** Select the next wave of eligible targets (§14.2), respecting protections. */
export function nextWave(
  targets: OutreachTarget[],
  campaign: CampaignState,
  hours: BusinessHours,
  now: Date,
  waveSize: number,
): OutreachTarget[] {
  const wave: OutreachTarget[] = [];
  for (const target of targets) {
    if (wave.length >= waveSize) break;
    if (canContact(target, campaign, hours, now).allowed) wave.push(target);
  }
  return wave;
}

export interface StopCondition {
  maxAttempts: number;
  /** Pickup window end; past this outreach is futile. */
  pickupDeadlineMs: number;
}

export interface StopDecision {
  stop: boolean;
  reason: string | null;
}

/** Campaign stop conditions (spec §14.4). */
export function shouldStop(
  campaign: CampaignState,
  condition: StopCondition,
  nowMs: number,
): StopDecision {
  if (campaign.loadBooked) return { stop: true, reason: 'load booked' };
  if (campaign.loadCancelled) return { stop: true, reason: 'load cancelled' };
  if (campaign.paused) return { stop: true, reason: 'paused by human' };
  if (campaign.attempts >= condition.maxAttempts) {
    return { stop: true, reason: 'maximum contact attempts reached' };
  }
  if (nowMs >= condition.pickupDeadlineMs) {
    return { stop: true, reason: 'pickup window no longer feasible' };
  }
  return { stop: false, reason: null };
}
