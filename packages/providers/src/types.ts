/**
 * Provider abstractions (spec §44.4, §25). Feature code depends on these
 * interfaces only; concrete vendors (Twilio/Telnyx, Gmail/M365, maps, compliance
 * data) are swapped without touching the domain, avoiding lock-in.
 */

export interface HealthStatus {
  provider: string;
  healthy: boolean;
  detail?: string;
}

export interface Healthful {
  readonly name: string;
  health(): Promise<HealthStatus>;
}

export interface PlaceCall {
  to: string;
  from: string;
  correlationId: string;
}
export interface CallHandle {
  callId: string;
  status: 'initiated' | 'ringing' | 'answered' | 'failed';
}
export interface TelephonyProvider extends Healthful {
  placeCall(input: PlaceCall): Promise<CallHandle>;
}

export interface SendEmail {
  to: string;
  from: string;
  subject: string;
  body: string;
  correlationId: string;
}
export interface EmailProvider extends Healthful {
  send(input: SendEmail): Promise<{ messageId: string }>;
}

export interface SendSms {
  to: string;
  from: string;
  body: string;
  correlationId: string;
}
export interface SmsProvider extends Healthful {
  send(input: SendSms): Promise<{ messageId: string }>;
}

export interface GeocodeResult {
  lat: number;
  lng: number;
  normalized: string;
}
export interface MapsProvider extends Healthful {
  geocode(address: string): Promise<GeocodeResult>;
  distanceMiles(a: GeocodeResult, b: GeocodeResult): Promise<number>;
}

export interface CarrierAuthorityStatus {
  mcNumber: string;
  active: boolean;
  authorityType: string;
}
export interface ComplianceProvider extends Healthful {
  lookupAuthority(mcNumber: string): Promise<CarrierAuthorityStatus>;
}
