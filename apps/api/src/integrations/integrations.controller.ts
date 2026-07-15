import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { Application } from '@relaygrid/app-core';
import { INTEGRATION_CATEGORIES } from '@relaygrid/domain';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { parse } from '../http';

const RegisterBody = z.object({
  category: z.enum(INTEGRATION_CATEGORIES),
  provider: z.string().min(1),
  credentialsRef: z.string().optional(),
  webhookSecretRef: z.string().optional(),
  mappingConfig: z.record(z.string()).optional(),
});

const EnableBody = z.object({ enabled: z.boolean() });

const TmsStop = z.object({
  city: z.string().min(1),
  state: z.string().min(1),
  lat: z.number(),
  lng: z.number(),
  windowStart: z.string().datetime(),
  windowEnd: z.string().datetime(),
});

const TmsLoadBody = z.object({
  externalId: z.string().min(1),
  reference: z.string().optional(),
  equipment: z.string().min(1),
  commodity: z.string().min(1),
  weightLbs: z.number().positive(),
  hazmat: z.boolean().optional(),
  teamRequired: z.boolean().optional(),
  pickup: TmsStop,
  delivery: TmsStop,
  targetRateUsd: z.number().positive(),
  maxRateUsd: z.number().positive(),
  distanceMiles: z.number().positive().optional(),
});

/**
 * Integration platform HTTP surface (plan Phase 2, spec §25). Register/enable
 * connectors (`integrations:manage`), inspect the event log and dead-letter queue,
 * and ingest TMS loads via the connector's webhook (`integrations:sync`). The
 * webhook delivery id is taken from a header so redeliveries are idempotent (§25.3).
 */
@Controller('v1/integrations')
@UseGuards(AuthGuard, RbacGuard)
export class IntegrationsController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Post()
  @HttpCode(201)
  @RequirePermission('integrations:manage')
  async register(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = parse(RegisterBody, body);
    return this.app.integrationService.register(req.ctx!, b);
  }

  @Get()
  @RequirePermission('integrations:manage')
  async list(@Req() req: AuthedRequest) {
    return this.app.integrationService.list(req.ctx!);
  }

  @Get(':id')
  @RequirePermission('integrations:manage')
  async get(@Req() req: AuthedRequest, @Param('id') id: string) {
    const i = await this.app.integrationService.get(req.ctx!, id);
    if (!i) throw new NotFoundException('Integration not found');
    return i;
  }

  @Post(':id/enablement')
  @HttpCode(200)
  @RequirePermission('integrations:manage')
  async setEnabled(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(EnableBody, body);
    return this.app.integrationService.setEnabled(req.ctx!, id, b.enabled);
  }

  @Get(':id/calls')
  @RequirePermission('integrations:manage')
  async calls(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.app.integrationService.listCalls(req.ctx!, id);
  }

  @Get(':id/dead-letters')
  @RequirePermission('integrations:manage')
  async deadLetters(@Req() req: AuthedRequest) {
    return this.app.integrationService.listDeadLetters(req.ctx!);
  }

  /** TMS load webhook (spec §25.3) — creates or reconciles the mirrored load (§45.6). */
  @Post(':id/tms/loads')
  @HttpCode(200)
  @RequirePermission('integrations:sync')
  async syncTmsLoad(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('x-delivery-id') deliveryId?: string,
    @Query('deliveryId') deliveryIdQuery?: string,
  ) {
    const b = parse(TmsLoadBody, body);
    return this.app.tmsSyncService.syncLoad(req.ctx!, {
      integrationId: id,
      deliveryId: deliveryId ?? deliveryIdQuery,
      payload: b,
    });
  }
}
