import { NextResponse } from 'next/server';
import { loadWebConfig } from '@/lib/config';
import { mintDevToken } from '@/lib/jwt-dev';
import { personaById } from '@/lib/personas';
import { setSessionCookie, clearSessionCookie } from '@/lib/session';
import { firstAccessibleHref } from '@/lib/nav';

/**
 * Login / logout (Workstream G3.1).
 *
 * POST — DEV login only: given a persona id (and optional tenant), mint a signed
 * HS256 JWT the API accepts (mirrors scripts/smoke.sh) and store it in the
 * httpOnly session cookie. In production `devLoginEnabled` is false and this
 * returns 404 — the real IdP (WorkOS/Auth0) redirect issues the token instead.
 *
 * DELETE — clear the session cookie (logout).
 */

interface LoginBody {
  persona?: string;
  tenantId?: string;
}

export async function POST(req: Request): Promise<Response> {
  const config = loadWebConfig();
  if (!config.devLoginEnabled) {
    return NextResponse.json({ error: 'Dev login disabled; use the identity provider.' }, { status: 404 });
  }
  let body: LoginBody;
  try {
    body = (await req.json()) as LoginBody;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const persona = personaById(body.persona ?? '');
  if (!persona) {
    return NextResponse.json({ error: 'Unknown persona' }, { status: 400 });
  }
  const tenantId = body.tenantId?.trim() || config.defaultTenantId;
  const token = mintDevToken(
    { sub: `${persona.id}@relaygrid.dev`, tenant_id: tenantId, roles: persona.roles },
    config.devJwtSecret,
    config.tokenTtlSeconds,
  );
  await setSessionCookie(token);
  const redirectTo = firstAccessibleHref(persona.roles) === '/login' ? persona.home : persona.home;
  return NextResponse.json({ ok: true, redirectTo, roles: persona.roles, tenantId });
}

export async function DELETE(): Promise<Response> {
  await clearSessionCookie();
  return NextResponse.json({ ok: true });
}
