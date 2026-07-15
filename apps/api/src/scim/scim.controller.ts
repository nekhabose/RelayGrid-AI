import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ROLES } from '@relaygrid/contracts';
import type { Application } from '@relaygrid/app-core';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { parse } from '../http';

const ScimUserBody = z.object({
  externalId: z.string().min(1),
  email: z.string().min(1),
  displayName: z.string().optional(),
  roles: z.array(z.enum(ROLES)).min(1),
});

/**
 * SCIM 2.0 provisioning surface (plan Phase 5, spec §8.1). A trimmed SCIM Users
 * endpoint driven by the customer's directory (Okta/Entra/etc.): create-or-
 * replace and deactivate managed users. Gated by `scim:provision`, the
 * service-account permission the IdP's SCIM connector authenticates with.
 */
@Controller('v1/scim/v2')
@UseGuards(AuthGuard, RbacGuard)
export class ScimController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Post('Users')
  @HttpCode(200)
  @RequirePermission('scim:provision')
  async provision(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.app.enterpriseIdentityService.scimProvision(req.ctx!, parse(ScimUserBody, body));
  }

  @Get('Users')
  @RequirePermission('scim:provision')
  async list(@Req() req: AuthedRequest) {
    return this.app.enterpriseIdentityService.listUsers(req.ctx!);
  }

  @Post('Users/:externalId/deactivation')
  @HttpCode(200)
  @RequirePermission('scim:provision')
  async deactivate(@Req() req: AuthedRequest, @Param('externalId') externalId: string) {
    return this.app.enterpriseIdentityService.scimDeactivate(req.ctx!, externalId);
  }
}
