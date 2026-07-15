import {
  ForbiddenError,
  TenantIsolationError,
  type Permission,
  type RequestContext,
} from '@relaygrid/contracts';
import { can } from '@relaygrid/domain';

/**
 * Deterministic authorization used by every application service (spec §4.2,
 * §26.5). Two independent checks:
 *   1. the actor's roles must grant `permission` (RBAC), and
 *   2. any explicitly targeted tenant must equal the actor's tenant.
 * Both failures throw typed errors the HTTP layer maps to 403.
 */
export function authorize(
  ctx: RequestContext,
  permission: Permission,
  targetTenantId?: string,
): void {
  if (targetTenantId !== undefined && targetTenantId !== ctx.tenantId) {
    throw new TenantIsolationError();
  }
  if (!can(ctx.roles, permission)) {
    throw new ForbiddenError(`Missing permission: ${permission}`);
  }
}
