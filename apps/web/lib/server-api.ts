import 'server-only';
import { randomUUID } from 'node:crypto';
import { loadWebConfig } from './config';
import { getSession } from './session';

/**
 * Server-side API client (Workstream G3.1). Used by React Server Components to
 * fetch the tenant's data directly from the RelayGrid API — the token comes from
 * the httpOnly session cookie and is attached as a Bearer, alongside a
 * correlation id that threads the request through the API's structured logs.
 *
 * This is a thin, typed transport: it never caches (every render reflects live
 * state) and surfaces the API's `{ error, correlationId }` envelope as ApiError.
 */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    override readonly message: string,
    readonly correlationId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ApiRequest {
  method?: string;
  body?: unknown;
  /** Optional idempotency-key header for POSTs. */
  idempotencyKey?: string;
  /** Extra headers (e.g. x-delivery-id for TMS webhooks). */
  headers?: Record<string, string>;
}

async function rawFetch(path: string, token: string | undefined, req: ApiRequest): Promise<Response> {
  const config = loadWebConfig();
  const headers: Record<string, string> = {
    'x-correlation-id': randomUUID(),
    ...req.headers,
  };
  if (token) headers.authorization = `Bearer ${token}`;
  if (req.idempotencyKey) headers['idempotency-key'] = req.idempotencyKey;
  if (req.body !== undefined) headers['content-type'] = 'application/json';
  return fetch(`${config.apiBaseUrl}${path}`, {
    method: req.method ?? (req.body !== undefined ? 'POST' : 'GET'),
    headers,
    body: req.body !== undefined ? JSON.stringify(req.body) : undefined,
    cache: 'no-store',
  });
}

async function toResult<T>(res: Response): Promise<T> {
  const text = await res.text();
  const data = text ? safeJson(text) : undefined;
  if (!res.ok) {
    const envelope = (data ?? {}) as { error?: string; correlationId?: string };
    throw new ApiError(res.status, envelope.error ?? `API error ${res.status}`, envelope.correlationId);
  }
  return data as T;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Authenticated call using the current session token. Throws if unauthenticated. */
export async function api<T = unknown>(path: string, req: ApiRequest = {}): Promise<T> {
  const session = await getSession();
  const res = await rawFetch(path, session?.token, req);
  return toResult<T>(res);
}

/**
 * GET that resolves to `null` on 404 (a routine "not created yet" for singletons
 * like broker config) and `[]`-safe reads, instead of throwing.
 */
export async function apiGetOrNull<T = unknown>(path: string): Promise<T | null> {
  try {
    return await api<T>(path);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/** Low-level call with an explicit token (used by the BFF proxy + login probe). */
export async function apiWithToken<T = unknown>(path: string, token: string | undefined, req: ApiRequest = {}): Promise<T> {
  const res = await rawFetch(path, token, req);
  return toResult<T>(res);
}

export { rawFetch };
