import { Injectable, SetMetadata, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ForbiddenError, UnauthorizedError, type Permission } from '@relaygrid/contracts';
import { can } from '@relaygrid/domain';
import type { AuthedRequest } from './request-context';

export const PERMISSION_KEY = 'relaygrid:permission';

/** Route decorator declaring the permission required to invoke a handler. */
export const RequirePermission = (permission: Permission) =>
  SetMetadata(PERMISSION_KEY, permission);

/**
 * Deterministic RBAC enforcement at the edge (spec §8.5). Application services
 * authorize again defensively, so this is defense-in-depth, not the sole gate.
 */
@Injectable()
export class RbacGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<Permission | undefined>(PERMISSION_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required) return true;

    const req = context.switchToHttp().getRequest<AuthedRequest>();
    if (!req.ctx) throw new UnauthorizedError();
    if (!can(req.ctx.roles, required)) {
      throw new ForbiddenError(`Missing permission: ${required}`);
    }
    return true;
  }
}
