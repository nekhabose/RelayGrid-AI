import { Body, Controller, Get, HttpCode, Inject, Post, Put, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ROLES } from '@relaygrid/contracts';
import type { Application } from '@relaygrid/app-core';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { parse } from '../http';

const IdpBody = z.object({
  protocol: z.enum(['saml', 'oidc']),
  issuer: z.string().min(1),
  enforcedDomains: z.array(z.string()).optional(),
  jitProvisioning: z.boolean().optional(),
  defaultRole: z.enum(ROLES).optional(),
  attributeMappings: z
    .array(z.object({ attribute: z.string().min(1), equals: z.string().min(1), role: z.enum(ROLES) }))
    .optional(),
  scimEnabled: z.boolean().optional(),
  signingAlg: z.enum(['RS256', 'RS384', 'RS512', 'HS256']).optional(),
  signingKeys: z.array(z.string().min(1)).optional(),
  audience: z.string().optional(),
});

const JitBody = z.object({
  // A signed SSO assertion (compact JWS). Subject/email/attributes are taken
  // from the verified payload — no caller-supplied identity is trusted (§8.3).
  assertion: z.string().min(1),
  audience: z.string().optional(),
  displayName: z.string().optional(),
});

const RoleBody = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  permissions: z.array(z.string()).min(1),
  derivedFrom: z.array(z.enum(ROLES)).min(1),
});

/**
 * Enterprise identity HTTP surface (plan Phase 5, spec §8). SSO/OIDC IdP config,
 * JIT provisioning from an assertion, and tenant-defined custom RBAC roles — all
 * gated by `identity:manage` (JIT is a `scim:provision` service action).
 */
@Controller('v1/enterprise/identity')
@UseGuards(AuthGuard, RbacGuard)
export class EnterpriseIdentityController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Put('idp')
  @RequirePermission('identity:manage')
  async configureIdp(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.app.enterpriseIdentityService.configureIdp(req.ctx!, parse(IdpBody, body));
  }

  @Get('idp')
  @RequirePermission('identity:manage')
  async getIdp(@Req() req: AuthedRequest) {
    return this.app.enterpriseIdentityService.getIdp(req.ctx!);
  }

  @Post('idp/jit')
  @HttpCode(200)
  @RequirePermission('scim:provision')
  async jit(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.app.enterpriseIdentityService.jitProvision(req.ctx!, parse(JitBody, body));
  }

  @Post('roles')
  @RequirePermission('identity:manage')
  async defineRole(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.app.enterpriseIdentityService.defineRole(req.ctx!, parse(RoleBody, body));
  }

  @Get('roles')
  @RequirePermission('identity:manage')
  async listRoles(@Req() req: AuthedRequest) {
    return this.app.enterpriseIdentityService.listRoles(req.ctx!);
  }
}
