import { NextResponse } from 'next/server';
import { getSession } from '@/lib/session';
import { rawFetch } from '@/lib/server-api';

/**
 * BFF proxy (Workstream G3.1). Client components and forms call
 * `/api/rg/<api-path>` and this handler forwards the request to the RelayGrid
 * API with the session's bearer token attached server-side. The browser never
 * sees the token; the API still verifies it and enforces RBAC + tenant
 * isolation, so this is a convenience transport, not a trust boundary.
 *
 * Only whitelisted request headers are forwarded (idempotency-key, x-delivery-id,
 * x-tenant-id) to keep the surface tight.
 */

const FORWARD_HEADERS = ['idempotency-key', 'x-delivery-id', 'x-tenant-id'];
const BODYLESS = new Set(['GET', 'HEAD']);

async function handle(req: Request, ctx: { params: Promise<{ path: string[] }> }): Promise<Response> {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }
  const { path } = await ctx.params;
  const search = new URL(req.url).search;
  const target = `/${path.join('/')}${search}`;

  const headers: Record<string, string> = {};
  for (const name of FORWARD_HEADERS) {
    const value = req.headers.get(name);
    if (value) headers[name] = value;
  }

  let body: unknown;
  if (!BODYLESS.has(req.method)) {
    const text = await req.text();
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
      }
    }
  }

  const upstream = await rawFetch(target, session.token, { method: req.method, body, headers });
  const payload = await upstream.text();
  return new NextResponse(payload, {
    status: upstream.status,
    headers: { 'content-type': upstream.headers.get('content-type') ?? 'application/json' },
  });
}

export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE };
