import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { TenantIsolationError } from '@relaygrid/contracts';
import { AUTH_VERIFIER } from '../app.tokens';
import { IS_PUBLIC_KEY } from './public.decorator';
import { ensureCorrelationId, type AuthedRequest, type TokenVerifier } from './request-context';

/**
 * Authenticates the request and attaches a RequestContext (Workstream G0.2).
 * Registered as a GLOBAL guard, so every route is authenticated unless it opts
 * out with `@Public()`. Also enforces edge-level tenant isolation: an
 * `x-tenant-id` header must match the token's tenant, so a caller can never
 * assert a different tenant than their (now cryptographically verified)
 * credentials grant (spec §4.6).
 *
 * Idempotent: if a prior guard pass already set `req.ctx` (e.g. a controller
 * still carries `@UseGuards(AuthGuard)` alongside the global registration), it
 * returns immediately without re-verifying.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(AUTH_VERIFIER) private readonly verify: TokenVerifier,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<AuthedRequest>();
    if (req.ctx) return true; // already authenticated by an earlier guard pass

    const correlationId = ensureCorrelationId(req);
    const ctx = this.verify(req.header('authorization'), correlationId);

    const assertedTenant = req.header('x-tenant-id');
    if (assertedTenant && assertedTenant !== ctx.tenantId) {
      throw new TenantIsolationError('x-tenant-id does not match authenticated tenant');
    }

    req.ctx = ctx;
    return true;
  }
}
