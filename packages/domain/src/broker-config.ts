import type { TenantOwned } from '@relaygrid/contracts';
import type { Money } from './primitives';

/**
 * Broker onboarding & configuration (spec §9). Operational config (§9.2) and
 * agent config (§9.4) are the tenant-scoped policy inputs every autonomous
 * action reads: rate ceilings, margins, approval thresholds, disclosure, and
 * business hours (which gate off-hours outreach, §14.3).
 */

export interface BusinessHours {
  timezoneOffsetMinutes: number;
  startHour: number;
  endHour: number;
  /** 0=Sunday … 6=Saturday. */
  days: number[];
}

export interface BrokerConfig extends TenantOwned {
  id: string;
  tenantId: string;
  legalName: string;
  /** Operational config (§9.2). */
  maxRate: Money;
  minMarginCents: number;
  approvalThreshold: Money;
  preferredCarrierIds: string[];
  blockedCarrierIds: string[];
  /** Agent config (§9.4). */
  voiceEnabled: boolean;
  disclosureRequired: boolean;
  maxAutonomousNegotiation: Money;
  businessHours: BusinessHours;
  /** Availability older than this requires reconfirmation before booking (§12.4). */
  freshnessMaxAgeMs: number;
  version: number;
}

export interface NewBrokerConfigInput {
  id: string;
  tenantId: string;
  legalName: string;
  maxRate: Money;
  minMarginCents?: number;
  approvalThreshold: Money;
  preferredCarrierIds?: string[];
  blockedCarrierIds?: string[];
  voiceEnabled?: boolean;
  disclosureRequired?: boolean;
  maxAutonomousNegotiation: Money;
  businessHours?: BusinessHours;
  freshnessMaxAgeMs?: number;
}

const DEFAULT_HOURS: BusinessHours = {
  timezoneOffsetMinutes: 0,
  startHour: 8,
  endHour: 18,
  days: [1, 2, 3, 4, 5],
};

export function createBrokerConfig(input: NewBrokerConfigInput): BrokerConfig {
  if (input.approvalThreshold.cents > input.maxRate.cents) {
    throw new Error('approvalThreshold must not exceed maxRate');
  }
  return {
    id: input.id,
    tenantId: input.tenantId,
    legalName: input.legalName,
    maxRate: input.maxRate,
    minMarginCents: input.minMarginCents ?? 0,
    approvalThreshold: input.approvalThreshold,
    preferredCarrierIds: input.preferredCarrierIds ?? [],
    blockedCarrierIds: input.blockedCarrierIds ?? [],
    voiceEnabled: input.voiceEnabled ?? true,
    disclosureRequired: input.disclosureRequired ?? true,
    maxAutonomousNegotiation: input.maxAutonomousNegotiation,
    businessHours: input.businessHours ?? DEFAULT_HOURS,
    freshnessMaxAgeMs: input.freshnessMaxAgeMs ?? 4 * 60 * 60 * 1000,
    version: 1,
  };
}

/**
 * Is `date` within the broker's configured business hours (§9.4)? Used as a
 * contact protection so the agent never calls off-hours (§14.3).
 */
export function withinBusinessHours(hours: BusinessHours, date: Date): boolean {
  const shifted = new Date(date.getTime() + hours.timezoneOffsetMinutes * 60_000);
  const day = shifted.getUTCDay();
  const hour = shifted.getUTCHours();
  if (!hours.days.includes(day)) return false;
  return hour >= hours.startHour && hour < hours.endHour;
}
