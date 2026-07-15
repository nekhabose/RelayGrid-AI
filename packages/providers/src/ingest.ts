import { httpJson, httpRequest } from './http';
import type {
  EdiInbound,
  EdiTransport,
  ExternalLoad,
  HealthStatus,
  LoadBoardProvider,
  TelematicsPosition,
  TelematicsProvider,
} from './types';

/**
 * Load-board ingest over a generic HTTP feed (spec §11 / Workstream G2.8). DAT and
 * Truckstop both expose authenticated JSON search endpoints; this normalizes their
 * result into `ExternalLoad` so a downstream service can create loads through the
 * guarded LoadService (never bypassing validation). A per-provider mapping can be
 * layered on the same port.
 */
export interface HttpLoadBoardOptions {
  apiKey: string;
  baseUrl: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface LoadBoardResponse {
  loads?: Array<{
    id: string;
    reference?: string;
    equipment: string;
    origin: { city: string; state: string };
    destination: { city: string; state: string };
    pickupWindow: string;
    deliveryWindow: string;
    weightLbs: number;
    rateCents?: number | null;
  }>;
}

export class HttpLoadBoardProvider implements LoadBoardProvider {
  readonly name = 'http-load-board';
  private readonly opts: Required<HttpLoadBoardOptions>;

  constructor(options: HttpLoadBoardOptions) {
    this.opts = {
      apiKey: options.apiKey,
      baseUrl: options.baseUrl,
      timeoutMs: options.timeoutMs ?? 20_000,
      fetchImpl: options.fetchImpl ?? fetch,
    };
  }

  async health(): Promise<HealthStatus> {
    return { provider: this.name, healthy: true };
  }

  async fetchLoads(input: { equipment?: string; since?: string }): Promise<ExternalLoad[]> {
    const params = new URLSearchParams();
    if (input.equipment) params.set('equipment', input.equipment);
    if (input.since) params.set('since', input.since);
    const json = await httpJson<LoadBoardResponse>(
      `${this.opts.baseUrl}/loads/search?${params.toString()}`,
      {
        provider: 'load-board',
        headers: { authorization: `Bearer ${this.opts.apiKey}` },
        timeoutMs: this.opts.timeoutMs,
        fetchImpl: this.opts.fetchImpl,
      },
    );
    return (json.loads ?? []).map((l) => ({
      externalId: l.id,
      reference: l.reference ?? l.id,
      equipment: l.equipment,
      originCity: l.origin.city,
      originState: l.origin.state,
      destCity: l.destination.city,
      destState: l.destination.state,
      pickupWindow: l.pickupWindow,
      deliveryWindow: l.deliveryWindow,
      weightLbs: l.weightLbs,
      offeredRateCents: l.rateCents ?? null,
    }));
  }
}

/**
 * EDI transport over HTTPS (spec §25 / Workstream G2.8). Trading-partner networks
 * increasingly front their VAN/AS2 mailbox with an HTTPS gateway: `GET /inbound`
 * drains queued interchanges, `POST /outbound` sends a 990/997 back. The X12
 * payloads themselves feed the existing deterministic `parseX12` — this only moves
 * bytes. A native AS2/SFTP transport can implement the same port.
 */
export interface HttpEdiTransportOptions {
  apiKey: string;
  baseUrl: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface EdiInboundResponse {
  messages?: { id: string; payload: string }[];
}

export class HttpEdiTransport implements EdiTransport {
  readonly name = 'http-edi-transport';
  private readonly opts: Required<HttpEdiTransportOptions>;

  constructor(options: HttpEdiTransportOptions) {
    this.opts = {
      apiKey: options.apiKey,
      baseUrl: options.baseUrl,
      timeoutMs: options.timeoutMs ?? 20_000,
      fetchImpl: options.fetchImpl ?? fetch,
    };
  }

  async health(): Promise<HealthStatus> {
    return { provider: this.name, healthy: true };
  }

  async receive(): Promise<EdiInbound[]> {
    const json = await httpJson<EdiInboundResponse>(`${this.opts.baseUrl}/inbound`, {
      provider: 'edi-transport',
      headers: { authorization: `Bearer ${this.opts.apiKey}` },
      timeoutMs: this.opts.timeoutMs,
      fetchImpl: this.opts.fetchImpl,
    });
    return (json.messages ?? []).map((m) => ({ transportId: m.id, payload: m.payload }));
  }

  async send(input: { partnerId: string; payload: string }): Promise<{ transportId: string }> {
    const res = await httpRequest(`${this.opts.baseUrl}/outbound`, {
      method: 'POST',
      provider: 'edi-transport',
      headers: {
        authorization: `Bearer ${this.opts.apiKey}`,
        'content-type': 'application/edi-x12',
        'x-partner-id': input.partnerId,
      },
      body: input.payload,
      timeoutMs: this.opts.timeoutMs,
      fetchImpl: this.opts.fetchImpl,
    });
    return { transportId: res.headers.get('x-transport-id') ?? '' };
  }
}

/**
 * Telematics/ELD positions over a generic HTTP feed (spec §16 / Workstream G2.8).
 * Project44/FourKites/MacroPoint expose per-shipment position lookups; this
 * normalizes them into `TelematicsPosition` so the tracking service can record
 * real GPS location events instead of trusting an API-asserted status.
 */
export interface HttpTelematicsOptions {
  apiKey: string;
  baseUrl: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface TelematicsResponse {
  positions?: Array<{
    ref: string;
    lat: number;
    lng: number;
    speedMph?: number | null;
    recordedAt: string;
  }>;
}

export class HttpTelematicsProvider implements TelematicsProvider {
  readonly name = 'http-telematics';
  private readonly opts: Required<HttpTelematicsOptions>;

  constructor(options: HttpTelematicsOptions) {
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

  async positions(refs: string[]): Promise<TelematicsPosition[]> {
    if (refs.length === 0) return [];
    const json = await httpJson<TelematicsResponse>(
      `${this.opts.baseUrl}/positions?refs=${encodeURIComponent(refs.join(','))}`,
      {
        provider: 'telematics',
        headers: { authorization: `Bearer ${this.opts.apiKey}` },
        timeoutMs: this.opts.timeoutMs,
        fetchImpl: this.opts.fetchImpl,
      },
    );
    return (json.positions ?? []).map((p) => ({
      shipmentRef: p.ref,
      lat: p.lat,
      lng: p.lng,
      speedMph: p.speedMph ?? null,
      recordedAt: p.recordedAt,
    }));
  }
}
