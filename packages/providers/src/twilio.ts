import { basicAuth, formBody, httpJson } from './http';
import type {
  CallHandle,
  HealthStatus,
  PlaceCall,
  SendSms,
  SendWhatsApp,
  SmsProvider,
  TelephonyProvider,
  WhatsAppProvider,
} from './types';

/**
 * Twilio adapters for telephony, SMS, and WhatsApp (spec §15, §17 / Workstreams
 * G2.2–G2.3). All three hit Twilio's REST API with the same account credentials
 * and the standard `application/x-www-form-urlencoded` bodies, so they share one
 * signed request path. WhatsApp reuses the Messages endpoint with the
 * `whatsapp:` address scheme, which is exactly how Twilio models it.
 *
 * Dependency-free (no SDK): the wire format is Twilio's public API, so these run
 * against a local fake Twilio server in tests. Wrap every call in the platform
 * `CircuitBreaker` at the composition root.
 */
export interface TwilioOptions {
  accountSid: string;
  authToken: string;
  /** Defaults to Twilio; a fake server URL in tests. Path `/2010-04-01/...`. */
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface TwilioCall {
  sid: string;
  status: string;
}
interface TwilioMessage {
  sid: string;
}

function mapCallStatus(status: string): CallHandle['status'] {
  switch (status) {
    case 'queued':
    case 'initiated':
      return 'initiated';
    case 'ringing':
      return 'ringing';
    case 'in-progress':
    case 'answered':
    case 'completed':
      return 'answered';
    default:
      return 'failed';
  }
}

abstract class TwilioBase {
  protected readonly opts: Required<Omit<TwilioOptions, never>>;
  constructor(options: TwilioOptions) {
    this.opts = {
      accountSid: options.accountSid,
      authToken: options.authToken,
      baseUrl: options.baseUrl ?? 'https://api.twilio.com',
      timeoutMs: options.timeoutMs ?? 15_000,
      fetchImpl: options.fetchImpl ?? fetch,
    };
  }

  protected async post<T>(resource: string, fields: Record<string, string>): Promise<T> {
    return httpJson<T>(
      `${this.opts.baseUrl}/2010-04-01/Accounts/${this.opts.accountSid}/${resource}`,
      {
        method: 'POST',
        provider: 'twilio',
        headers: {
          authorization: basicAuth(this.opts.accountSid, this.opts.authToken),
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: formBody(fields),
        timeoutMs: this.opts.timeoutMs,
        fetchImpl: this.opts.fetchImpl,
      },
    );
  }

  protected async ping(name: string): Promise<HealthStatus> {
    try {
      await httpJson(`${this.opts.baseUrl}/2010-04-01/Accounts/${this.opts.accountSid}.json`, {
        provider: 'twilio',
        headers: { authorization: basicAuth(this.opts.accountSid, this.opts.authToken) },
        timeoutMs: this.opts.timeoutMs,
        fetchImpl: this.opts.fetchImpl,
      });
      return { provider: name, healthy: true };
    } catch (err) {
      return { provider: name, healthy: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }
}

export class TwilioTelephonyProvider extends TwilioBase implements TelephonyProvider {
  readonly name = 'twilio-telephony';
  /** TwiML/streaming URL Twilio fetches when the call connects (the voice-service). */
  constructor(
    options: TwilioOptions & { voiceUrl?: string },
    private readonly voiceUrl = options.voiceUrl ?? 'https://relaygrid.example/voice/twiml',
  ) {
    super(options);
  }
  async health(): Promise<HealthStatus> {
    return this.ping(this.name);
  }
  async placeCall(input: PlaceCall): Promise<CallHandle> {
    const call = await this.post<TwilioCall>('Calls.json', {
      To: input.to,
      From: input.from,
      Url: this.voiceUrl,
      StatusCallbackMethod: 'POST',
    });
    return { callId: call.sid, status: mapCallStatus(call.status) };
  }
}

export class TwilioSmsProvider extends TwilioBase implements SmsProvider {
  readonly name = 'twilio-sms';
  async health(): Promise<HealthStatus> {
    return this.ping(this.name);
  }
  async send(input: SendSms): Promise<{ messageId: string }> {
    const msg = await this.post<TwilioMessage>('Messages.json', {
      To: input.to,
      From: input.from,
      Body: input.body,
    });
    return { messageId: msg.sid };
  }
}

export class TwilioWhatsAppProvider extends TwilioBase implements WhatsAppProvider {
  readonly name = 'twilio-whatsapp';
  async health(): Promise<HealthStatus> {
    return this.ping(this.name);
  }
  async send(input: SendWhatsApp): Promise<{ messageId: string }> {
    const wa = (addr: string) => (addr.startsWith('whatsapp:') ? addr : `whatsapp:${addr}`);
    const msg = await this.post<TwilioMessage>('Messages.json', {
      To: wa(input.to),
      From: wa(input.from),
      Body: input.body,
    });
    return { messageId: msg.sid };
  }
}
