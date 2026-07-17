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
  /** Legal/operating name from the feed, when returned. */
  legalName?: string;
  outOfService?: boolean;
}
export interface ComplianceProvider extends Healthful {
  lookupAuthority(mcNumber: string): Promise<CarrierAuthorityStatus>;
}

// ---- Messaging: WhatsApp (spec §17) ----
export interface SendWhatsApp {
  to: string;
  from: string;
  body: string;
  correlationId: string;
}
export interface WhatsAppProvider extends Healthful {
  send(input: SendWhatsApp): Promise<{ messageId: string }>;
}

// ---- Object storage (spec §20/§22.4) ----
export interface PutObjectInput {
  key: string;
  body: Buffer;
  contentType: string;
}
export interface ObjectStore extends Healthful {
  /** Store bytes at a tenant-prefixed key; returns the canonical object URI. */
  put(input: PutObjectInput): Promise<{ uri: string }>;
  /** A time-limited signed GET URL — bytes are never proxied through the API. */
  signedGetUrl(key: string, ttlSeconds: number): Promise<string>;
}

// ---- Malware scanning (spec §22.3) ----
export interface ScanResult {
  clean: boolean;
  /** Signature name when infected, else null. */
  signature: string | null;
}
export interface MalwareScanner extends Healthful {
  scan(bytes: Buffer): Promise<ScanResult>;
}

// ---- Insurance verification (spec §23) ----
export interface InsuranceStatus {
  mcNumber: string;
  active: boolean;
  cargoCoverageCents: number | null;
  liabilityCoverageCents: number | null;
  expiresOn: string | null;
}
export interface InsuranceVerifier extends Healthful {
  verify(mcNumber: string): Promise<InsuranceStatus>;
}

// ---- Load boards / DAT / Truckstop ingest (spec §11) ----
export interface ExternalLoad {
  externalId: string;
  reference: string;
  equipment: string;
  originCity: string;
  originState: string;
  destCity: string;
  destState: string;
  pickupWindow: string;
  deliveryWindow: string;
  weightLbs: number;
  offeredRateCents: number | null;
}
export interface LoadBoardProvider extends Healthful {
  /** Pull loads posted since a checkpoint (spec §11 ingest). */
  fetchLoads(input: { equipment?: string; since?: string }): Promise<ExternalLoad[]>;
}

// ---- EDI transport (spec §25 — VAN / AS2 / SFTP) ----
export interface EdiInbound {
  /** Transport-level message id (VAN control ref / AS2 message-id). */
  transportId: string;
  payload: string;
}
export interface EdiTransport extends Healthful {
  /** Receive queued interchanges from the trading-partner mailbox. */
  receive(): Promise<EdiInbound[]>;
  /** Send an outbound interchange (e.g. a 990 response) to a partner. */
  send(input: { partnerId: string; payload: string }): Promise<{ transportId: string }>;
}

// ---- Telematics / ELD / GPS (spec §16) ----
export interface TelematicsPosition {
  shipmentRef: string;
  lat: number;
  lng: number;
  /** Ground speed in mph, when reported. */
  speedMph: number | null;
  recordedAt: string;
}
export interface TelematicsProvider extends Healthful {
  /** Poll current positions for the given external shipment/tracking refs. */
  positions(refs: string[]): Promise<TelematicsPosition[]>;
}

// ---- Voice: speech-to-text (spec §15 — carrier availability/negotiation calls) ----
export interface TranscriptionResult {
  transcript: string;
  /** Vendor confidence 0..1 when reported, else null. */
  confidence: number | null;
}
export interface SpeechToText extends Healthful {
  /**
   * Transcribe a chunk/utterance of caller audio. `encoding`/`sampleRateHz`
   * describe the bytes (Twilio media is `mulaw` @ 8000 Hz).
   */
  transcribe(
    audio: Buffer,
    opts?: { encoding?: string; sampleRateHz?: number },
  ): Promise<TranscriptionResult>;
}

// ---- Voice: text-to-speech ----
export interface Speech {
  audio: Buffer;
  contentType: string;
}
export interface TextToSpeech extends Healthful {
  /**
   * Synthesize speech for one agent line. `format` selects the wire encoding —
   * request `ulaw_8000` to stream straight back over the Twilio media socket.
   */
  synthesize(text: string, opts?: { voiceId?: string; format?: string }): Promise<Speech>;
}
