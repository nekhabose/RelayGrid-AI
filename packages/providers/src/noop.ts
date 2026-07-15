import { randomUUID } from 'node:crypto';
import type {
  CallHandle,
  ComplianceProvider,
  EdiInbound,
  EdiTransport,
  EmailProvider,
  ExternalLoad,
  HealthStatus,
  InsuranceStatus,
  InsuranceVerifier,
  LoadBoardProvider,
  MapsProvider,
  MalwareScanner,
  ObjectStore,
  PutObjectInput,
  ScanResult,
  SendWhatsApp,
  SmsProvider,
  TelematicsPosition,
  TelematicsProvider,
  TelephonyProvider,
  WhatsAppProvider,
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

export class NoopWhatsAppProvider implements WhatsAppProvider {
  readonly name = 'noop-whatsapp';
  async health(): Promise<HealthStatus> {
    return healthy(this.name);
  }
  async send(_input: SendWhatsApp): Promise<{ messageId: string }> {
    return { messageId: randomUUID() };
  }
}

/**
 * In-memory object store default. Unlike the old fabricated-URL seam, it actually
 * holds the bytes (in this process) and returns a real, opaque signed URL — so
 * the document flow is exercisable with zero cloud credentials. A real S3/GCS
 * adapter swaps in behind the same port.
 */
export class InMemoryObjectStore implements ObjectStore {
  readonly name = 'memory-object-store';
  private readonly objects = new Map<string, { body: Buffer; contentType: string }>();

  async health(): Promise<HealthStatus> {
    return healthy(this.name);
  }
  async put(input: PutObjectInput): Promise<{ uri: string }> {
    this.objects.set(input.key, { body: input.body, contentType: input.contentType });
    return { uri: `memory://relaygrid/${input.key}` };
  }
  async signedGetUrl(key: string, ttlSeconds: number): Promise<string> {
    const expires = Math.floor(Date.now() / 1000) + ttlSeconds;
    const sig = randomUUID().replace(/-/g, '');
    return `memory://relaygrid/${key}?expires=${expires}&sig=${sig}`;
  }
  get(key: string): { body: Buffer; contentType: string } | undefined {
    return this.objects.get(key);
  }
}

/** Default scanner: everything is clean (matches the pre-G2 client-boolean default). */
export class AllowAllScanner implements MalwareScanner {
  readonly name = 'allow-all-scanner';
  async health(): Promise<HealthStatus> {
    return healthy(this.name);
  }
  async scan(_bytes: Buffer): Promise<ScanResult> {
    return { clean: true, signature: null };
  }
}

export class NoopInsuranceVerifier implements InsuranceVerifier {
  readonly name = 'noop-insurance';
  async health(): Promise<HealthStatus> {
    return healthy(this.name);
  }
  async verify(mcNumber: string): Promise<InsuranceStatus> {
    return {
      mcNumber,
      active: true,
      cargoCoverageCents: 10_000_00,
      liabilityCoverageCents: 1_000_000_00,
      expiresOn: null,
    };
  }
}

export class NoopLoadBoardProvider implements LoadBoardProvider {
  readonly name = 'noop-load-board';
  async health(): Promise<HealthStatus> {
    return healthy(this.name);
  }
  async fetchLoads(): Promise<ExternalLoad[]> {
    return [];
  }
}

export class NoopEdiTransport implements EdiTransport {
  readonly name = 'noop-edi-transport';
  async health(): Promise<HealthStatus> {
    return healthy(this.name);
  }
  async receive(): Promise<EdiInbound[]> {
    return [];
  }
  async send(): Promise<{ transportId: string }> {
    return { transportId: randomUUID() };
  }
}

export class NoopTelematicsProvider implements TelematicsProvider {
  readonly name = 'noop-telematics';
  async health(): Promise<HealthStatus> {
    return healthy(this.name);
  }
  async positions(): Promise<TelematicsPosition[]> {
    return [];
  }
}
