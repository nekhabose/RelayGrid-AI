import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { Application } from '@relaygrid/app-core';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { parse } from '../http';

const InitiateBody = z.object({
  loadId: z.string().min(1),
  carrierId: z.string().min(1),
  availabilityId: z.string().min(1).nullish(),
  brokerName: z.string().min(1).optional(),
});

const WebhookBody = z.object({
  correlationId: z.string().min(1),
  // The extraction is re-validated inside the service against the domain schema;
  // accept it as an opaque object at the HTTP boundary.
  extraction: z.record(z.unknown()),
});

/**
 * Use case 1 — carrier availability call HTTP surface (spec §15, §27.3).
 *   - POST /v1/voice/availability-call → place the call (records a CarrierCall).
 *   - GET  /v1/voice/context/:correlationId → the load facts the voice-service
 *     uses to ground the conversation.
 *   - POST /v1/voice/webhook → settle the schema-validated call outcome.
 * Every route is authenticated + `voice:manage`-gated; the voice-service calls
 * the last two with a service token bearing that permission.
 */
@Controller('v1/voice')
@UseGuards(AuthGuard, RbacGuard)
export class VoiceController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Post('availability-call')
  @HttpCode(202)
  @RequirePermission('voice:manage')
  async initiate(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = parse(InitiateBody, body);
    return this.app.availabilityCallService.initiate(req.ctx!, {
      loadId: b.loadId,
      carrierId: b.carrierId,
      availabilityId: b.availabilityId ?? null,
      brokerName: b.brokerName,
    });
  }

  @Get('context/:correlationId')
  @RequirePermission('voice:manage')
  async context(@Req() req: AuthedRequest, @Param('correlationId') correlationId: string) {
    return this.app.availabilityCallService.context(req.ctx!, correlationId);
  }

  @Get('calls/:loadId')
  @RequirePermission('voice:manage')
  async history(@Req() req: AuthedRequest, @Param('loadId') loadId: string) {
    return this.app.availabilityCallService.history(req.ctx!, loadId);
  }

  @Post('webhook')
  @HttpCode(200)
  @RequirePermission('voice:manage')
  async webhook(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = parse(WebhookBody, body);
    return this.app.availabilityCallService.settle(req.ctx!, {
      correlationId: b.correlationId,
      extraction: b.extraction,
    });
  }
}
