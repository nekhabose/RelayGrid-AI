import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { TenantIsolationError } from '@relaygrid/contracts';
import { type AuthedRequest, decodeMockToken, ensureCorrelationId } from './request-context';

/**
 * Authenticates the request and attaches a RequestContext. Also enforces
 * edge-level tenant isolation: if an `x-tenant-id` header is present it must
 * match the token's tenant, so a caller can never assert a different tenant than
 * their credentials grant (spec §4.6).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const correlationId = ensureCorrelationId(req);
    const ctx = decodeMockToken(req.header('authorization'), correlationId);

    const assertedTenant = req.header('x-tenant-id');
    if (assertedTenant && assertedTenant !== ctx.tenantId) {
      throw new TenantIsolationError('x-tenant-id does not match authenticated tenant');
    }

    req.ctx = ctx;
    return true;
  }
}
