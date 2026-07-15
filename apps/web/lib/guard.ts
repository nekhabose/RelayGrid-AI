import 'server-only';
import { redirect } from 'next/navigation';
import type { Permission } from '@relaygrid/contracts';
import { can } from '@relaygrid/domain';
import { getSession, type Session } from './session';

/**
 * Page-level access helpers (Workstream G3.1). `pageSession` bounces an
 * unauthenticated visitor to /login; `canDo` mirrors the API RbacGuard so a page
 * can render a Forbidden surface instead of a broken data fetch. The API still
 * enforces the permission on every call — these are UX guards, not the boundary.
 */

export async function pageSession(): Promise<Session> {
  const session = await getSession();
  if (!session) redirect('/login');
  return session;
}

export function canDo(session: Session, permission: Permission): boolean {
  return can(session.roles, permission);
}
