import 'server-only';
import { cookies } from 'next/headers';
import type { Role } from '@relaygrid/contracts';
import { loadWebConfig } from './config';
import { decodeClaims, isExpired } from './jwt-dev';

/**
 * Server-side session (Workstream G3.1). The bearer token the API verifies lives
 * in an httpOnly, SameSite=Lax cookie — never exposed to client JS, so an XSS
 * cannot exfiltrate it. `getSession` decodes (does not trust) the claims to drive
 * role-aware rendering; the API remains the cryptographic authority.
 */

export interface Session {
  token: string;
  userId: string;
  tenantId: string;
  roles: Role[];
}

export async function getSession(): Promise<Session | null> {
  const config = loadWebConfig();
  const store = await cookies();
  const token = store.get(config.sessionCookie)?.value;
  if (!token) return null;
  const claims = decodeClaims(token);
  if (!claims || isExpired(claims)) return null;
  return { token, userId: claims.sub, tenantId: claims.tenantId, roles: claims.roles };
}

export async function setSessionCookie(token: string): Promise<void> {
  const config = loadWebConfig();
  const claims = decodeClaims(token);
  const store = await cookies();
  store.set(config.sessionCookie, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.nodeEnv === 'production',
    path: '/',
    maxAge: claims?.exp ? Math.max(0, claims.exp - Math.floor(Date.now() / 1000)) : config.tokenTtlSeconds,
  });
}

export async function clearSessionCookie(): Promise<void> {
  const config = loadWebConfig();
  const store = await cookies();
  store.delete(config.sessionCookie);
}
