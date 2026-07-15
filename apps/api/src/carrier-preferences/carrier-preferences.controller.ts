import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { Application } from '@relaygrid/app-core';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { idempotencyKey, parse } from '../http';

const ExplicitBody = z.object({
  carrierId: z.string().min(1),
  kind: z.string().min(1),
  value: z.string().min(1),
});

const ProposeBody = z.object({
  carrierId: z.string().min(1),
  kind: z.string().min(1),
  value: z.string().min(1),
  acceptedCount: z.number().int().nonnegative(),
  rejectedCount: z.number().int().nonnegative(),
  source: z.enum(['inferred', 'extracted']).optional(),
  config: z
    .object({ inferredLearningEnabled: z.boolean().optional(), confidenceThreshold: z.number().optional() })
    .optional(),
});

const ConfirmBody = z.object({ approve: z.boolean() });

/** Carrier preference learning HTTP surface (plan Phase 3 Epic 3.1, spec §10.5). */
@Controller('v1/carrier-preferences')
@UseGuards(AuthGuard, RbacGuard)
export class CarrierPreferencesController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Post()
  @HttpCode(201)
  @RequirePermission('carriers:edit')
  async record(@Req() req: AuthedRequest, @Body() body: unknown, @Headers('idempotency-key') key?: string) {
    const b = parse(ExplicitBody, body);
    return this.app.carrierPreferenceService.recordExplicit(req.ctx!, { ...b, idempotencyKey: idempotencyKey(key) });
  }

  @Post('proposals')
  @HttpCode(200)
  @RequirePermission('carriers:edit')
  async propose(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = parse(ProposeBody, body);
    return this.app.carrierPreferenceService.propose(req.ctx!, b);
  }

  @Post(':id/confirmation')
  @HttpCode(200)
  @RequirePermission('carriers:edit')
  async confirm(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(ConfirmBody, body);
    return this.app.carrierPreferenceService.confirm(req.ctx!, id, b.approve);
  }

  @Get()
  @RequirePermission('carriers:read')
  async list(@Req() req: AuthedRequest, @Query('carrierId') carrierId?: string) {
    return this.app.carrierPreferenceService.list(req.ctx!, carrierId);
  }
}
