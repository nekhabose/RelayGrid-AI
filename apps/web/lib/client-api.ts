/**
 * Browser-side API helper (Workstream G3.1). Client components call the BFF
 * proxy at `/api/rg/...`; the proxy attaches the session token server-side. This
 * wrapper only builds requests and normalizes the API's error envelope, so it is
 * pure enough to unit-test in node.
 */

export interface ClientError {
  status: number;
  message: string;
  correlationId?: string;
}

export function proxyUrl(apiPath: string): string {
  const clean = apiPath.startsWith('/') ? apiPath.slice(1) : apiPath;
  return `/api/rg/${clean}`;
}

export async function callApi<T = unknown>(
  apiPath: string,
  init: { method?: string; body?: unknown; idempotencyKey?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.idempotencyKey) headers['idempotency-key'] = init.idempotencyKey;
  const res = await fetch(proxyUrl(apiPath), {
    method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const env = (data ?? {}) as { error?: string; correlationId?: string };
    const err: ClientError = { status: res.status, message: env.error ?? `Request failed (${res.status})`, correlationId: env.correlationId };
    throw err;
  }
  return data as T;
}
