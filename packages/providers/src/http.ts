/**
 * A tiny, dependency-free HTTP client shared by the vendor adapters. It speaks
 * `fetch`, enforces a timeout (a hung vendor must never pin a worker — spec
 * §33.3), and normalizes non-2xx responses into a typed error the circuit
 * breaker can count. Injecting `fetchImpl` lets every adapter be exercised
 * against a local fake server with no vendor account.
 */

export class HttpError extends Error {
  constructor(
    readonly provider: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(`${provider} HTTP ${status}: ${body.slice(0, 300)}`);
    this.name = 'HttpError';
  }
}

export interface HttpOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  headers?: Record<string, string>;
  /** Raw string/Buffer body, or an object serialized per `bodyKind`. */
  body?: string | Buffer;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  provider?: string;
}

export interface HttpResponse {
  status: number;
  headers: Headers;
  text: string;
}

export async function httpRequest(url: string, options: HttpOptions = {}): Promise<HttpResponse> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const provider = options.provider ?? 'http';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 30_000);
  try {
    const res = await fetchImpl(url, {
      method: options.method ?? 'GET',
      headers: options.headers,
      body: options.body as Uint8Array | string | undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) throw new HttpError(provider, res.status, text);
    return { status: res.status, headers: res.headers, text };
  } finally {
    clearTimeout(timer);
  }
}

export interface HttpBytesResponse {
  status: number;
  headers: Headers;
  bytes: Buffer;
}

/**
 * Like `httpRequest` but returns the raw response bytes — for binary vendor
 * payloads such as synthesized speech audio. Same timeout + typed-error contract.
 */
export async function httpBytes(url: string, options: HttpOptions = {}): Promise<HttpBytesResponse> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const provider = options.provider ?? 'http';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 30_000);
  try {
    const res = await fetchImpl(url, {
      method: options.method ?? 'GET',
      headers: options.headers,
      body: options.body as Uint8Array | string | undefined,
      signal: controller.signal,
    });
    const buf = Buffer.from(await res.arrayBuffer());
    if (!res.ok) throw new HttpError(provider, res.status, buf.toString('utf8'));
    return { status: res.status, headers: res.headers, bytes: buf };
  } finally {
    clearTimeout(timer);
  }
}

export async function httpJson<T = unknown>(url: string, options: HttpOptions = {}): Promise<T> {
  const res = await httpRequest(url, options);
  try {
    return JSON.parse(res.text) as T;
  } catch {
    throw new Error(`${options.provider ?? 'http'} returned non-JSON body`);
  }
}

/** application/x-www-form-urlencoded body (Twilio, OAuth token endpoints, …). */
export function formBody(fields: Record<string, string>): string {
  return Object.entries(fields)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

/** HTTP Basic auth header value. */
export function basicAuth(user: string, pass: string): string {
  return `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
}
