import { randomUUID } from 'node:crypto';
import type {
  CallHandle,
  ComplianceProvider,
  EmailProvider,
  HealthStatus,
  MapsProvider,
  SmsProvider,
  TelephonyProvider,
} from './types';

/**
 * No-op provider adapters used as Phase 0 defaults. They satisfy the interfaces
 * and report healthy without contacting any vendor, so the platform boots and
 * the reference flow runs with zero external credentials.
 */

const healthy = (name: string): HealthStatus => ({ provider: name, healthy: true });

export class NoopTelephonyProvider implements TelephonyProvider {
  readonly name = 'noop-telephony';
  async health(): Promise<HealthStatus> {
    return healthy(this.name);
  }
  async placeCall(): Promise<CallHandle> {
    return { callId: randomUUID(), status: 'initiated' };
  }
}

export class NoopEmailProvider implements EmailProvider {
  readonly name = 'noop-email';
  async health(): Promise<HealthStatus> {
    return healthy(this.name);
  }
  async send(): Promise<{ messageId: string }> {
    return { messageId: randomUUID() };
  }
}

export class NoopSmsProvider implements SmsProvider {
  readonly name = 'noop-sms';
  async health(): Promise<HealthStatus> {
    return healthy(this.name);
  }
  async send(): Promise<{ messageId: string }> {
    return { messageId: randomUUID() };
  }
}

export class NoopMapsProvider implements MapsProvider {
  readonly name = 'noop-maps';
  async health(): Promise<HealthStatus> {
    return healthy(this.name);
  }
  async geocode(address: string): Promise<{ lat: number; lng: number; normalized: string }> {
    return { lat: 0, lng: 0, normalized: address };
  }
  async distanceMiles(): Promise<number> {
    return 0;
  }
}

export class NoopComplianceProvider implements ComplianceProvider {
  readonly name = 'noop-compliance';
  async health(): Promise<HealthStatus> {
    return healthy(this.name);
  }
  async lookupAuthority(
    mcNumber: string,
  ): Promise<{ mcNumber: string; active: boolean; authorityType: string }> {
    return { mcNumber, active: true, authorityType: 'common' };
  }
}
