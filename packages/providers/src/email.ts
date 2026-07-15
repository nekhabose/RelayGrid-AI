import { httpJson } from './http';
import type { EmailProvider, HealthStatus, SendEmail } from './types';

/**
 * Transactional email provider over a generic HTTP send API (spec §19 /
 * Workstream G2.4). Modeled on the Postmark/SendGrid/Resend shape — a single
 * authenticated JSON POST returning a message id — which is the modern
 * alternative to raw SMTP and avoids a socket-level SMTP dependency. Inbound
 * (IMAP/OAuth) ingest arrives via the existing email webhook seam; this covers
 * the send half. A real SMTP transport can implement the same port later.
 */
export interface HttpEmailOptions {
  apiKey: string;
  /** Send endpoint, e.g. https://api.postmarkapp.com/email . */
  endpoint: string;
  /** Header carrying the key (Postmark: X-Postmark-Server-Token; else Authorization). */
  authHeader?: string;
  authScheme?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class HttpEmailProvider implements EmailProvider {
  readonly name = 'http-email';
  private readonly opts: Required<HttpEmailOptions>;

  constructor(options: HttpEmailOptions) {
    this.opts = {
      apiKey: options.apiKey,
      endpoint: options.endpoint,
      authHeader: options.authHeader ?? 'authorization',
      authScheme: options.authScheme ?? 'Bearer ',
      timeoutMs: options.timeoutMs ?? 15_000,
      fetchImpl: options.fetchImpl ?? fetch,
    };
  }

  private authValue(): string {
    return this.opts.authScheme ? `${this.opts.authScheme}${this.opts.apiKey}` : this.opts.apiKey;
  }

  async health(): Promise<HealthStatus> {
    return { provider: this.name, healthy: true };
  }

  async send(input: SendEmail): Promise<{ messageId: string }> {
    const json = await httpJson<{ MessageID?: string; id?: string; messageId?: string }>(this.opts.endpoint, {
      method: 'POST',
      provider: 'email',
      headers: { 'content-type': 'application/json', [this.opts.authHeader]: this.authValue() },
      body: JSON.stringify({
        From: input.from,
        To: input.to,
        Subject: input.subject,
        TextBody: input.body,
        // The correlation id rides as a custom header for provider-side tracing.
        Headers: [{ Name: 'X-Correlation-Id', Value: input.correlationId }],
      }),
      timeoutMs: this.opts.timeoutMs,
      fetchImpl: this.opts.fetchImpl,
    });
    return { messageId: json.MessageID ?? json.id ?? json.messageId ?? '' };
  }
}
