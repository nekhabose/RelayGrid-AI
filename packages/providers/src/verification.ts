import { httpJson } from './http';
import type {
  CarrierAuthorityStatus,
  ComplianceProvider,
  HealthStatus,
  InsuranceStatus,
  InsuranceVerifier,
} from './types';

/**
 * FMCSA carrier-authority feed (spec §23 / Workstream G2.6). Backed by the FMCSA
 * QCMobile API, which returns operating authority and out-of-service status for a
 * carrier by MC (docket) number. Replaces the request-body `authorityActive`
 * boolean the fraud path used to trust — the verdict now comes from the feed.
 */
export interface FmcsaOptions {
  /** FMCSA-issued webKey (query param). */
  webKey: string;
  /** Defaults to the FMCSA host; a fake server URL in tests. */
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface QcMobileCarrier {
  content?: {
    carrier?: {
      legalName?: string;
      allowedToOperate?: string; // 'Y' | 'N'
      carrierOperation?: { carrierOperationDesc?: string };
      oosDate?: string | null;
    };
  };
}

export class FmcsaComplianceProvider implements ComplianceProvider {
  readonly name = 'fmcsa-compliance';
  private readonly opts: Required<FmcsaOptions>;

  constructor(options: FmcsaOptions) {
    this.opts = {
      webKey: options.webKey,
      baseUrl: options.baseUrl ?? 'https://mobile.fmcsa.dot.gov/qc/services',
      timeoutMs: options.timeoutMs ?? 15_000,
      fetchImpl: options.fetchImpl ?? fetch,
    };
  }

  async health(): Promise<HealthStatus> {
    return { provider: this.name, healthy: true };
  }

  async lookupAuthority(mcNumber: string): Promise<CarrierAuthorityStatus> {
    const docket = mcNumber.replace(/^MC-?/i, '');
    const json = await httpJson<QcMobileCarrier>(
      `${this.opts.baseUrl}/carriers/docket-number/${encodeURIComponent(docket)}?webKey=${encodeURIComponent(this.opts.webKey)}`,
      { provider: 'fmcsa', timeoutMs: this.opts.timeoutMs, fetchImpl: this.opts.fetchImpl },
    );
    const carrier = json.content?.carrier;
    const active = carrier?.allowedToOperate === 'Y';
    return {
      mcNumber,
      active,
      authorityType: carrier?.carrierOperation?.carrierOperationDesc ?? 'unknown',
      legalName: carrier?.legalName,
      outOfService: Boolean(carrier?.oosDate),
    };
  }
}

/**
 * Insurance verification over a generic HTTP feed (spec §23). Returns coverage
 * amounts and expiry so the fraud/compliance path can require cargo/liability
 * minimums instead of trusting a request-body `insuranceValid` boolean.
 */
export interface HttpInsuranceOptions {
  apiKey: string;
  baseUrl: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface InsuranceFeedResponse {
  active?: boolean;
  cargoCoverageCents?: number | null;
  liabilityCoverageCents?: number | null;
  expiresOn?: string | null;
}

export class HttpInsuranceVerifier implements InsuranceVerifier {
  readonly name = 'http-insurance';
  private readonly opts: Required<HttpInsuranceOptions>;

  constructor(options: HttpInsuranceOptions) {
    this.opts = {
      apiKey: options.apiKey,
      baseUrl: options.baseUrl,
      timeoutMs: options.timeoutMs ?? 15_000,
      fetchImpl: options.fetchImpl ?? fetch,
    };
  }

  async health(): Promise<HealthStatus> {
    return { provider: this.name, healthy: true };
  }

  async verify(mcNumber: string): Promise<InsuranceStatus> {
    const json = await httpJson<InsuranceFeedResponse>(
      `${this.opts.baseUrl}/insurance/${encodeURIComponent(mcNumber)}`,
      {
        provider: 'insurance',
        headers: { authorization: `Bearer ${this.opts.apiKey}` },
        timeoutMs: this.opts.timeoutMs,
        fetchImpl: this.opts.fetchImpl,
      },
    );
    return {
      mcNumber,
      active: Boolean(json.active),
      cargoCoverageCents: json.cargoCoverageCents ?? null,
      liabilityCoverageCents: json.liabilityCoverageCents ?? null,
      expiresOn: json.expiresOn ?? null,
    };
  }
}
