import { Body, Controller, Get, HttpCode, Inject, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { Application } from '@relaygrid/app-core';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { parse } from '../http';

const ErasureBody = z.object({
  subjectType: z.literal('driver'),
  subjectId: z.string().min(1),
  reason: z.string().optional(),
});

/**
 * Data-retention & right-to-erasure surface (Phase G4 — compliance program, §32).
 * `compliance:erase`-gated. Erasure irreversibly redacts a subject's PII and
 * writes the action to the immutable audit log.
 */
@Controller('v1/enterprise/compliance')
@UseGuards(AuthGuard, RbacGuard)
export class ComplianceController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Get('retention-policy')
  @RequirePermission('compliance:erase')
  policy(@Req() req: AuthedRequest) {
    return this.app.retentionService.policy(req.ctx!);
  }

  @Post('erasure')
  @HttpCode(200)
  @RequirePermission('compliance:erase')
  async erase(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.app.retentionService.eraseSubject(req.ctx!, parse(ErasureBody, body));
  }
}
