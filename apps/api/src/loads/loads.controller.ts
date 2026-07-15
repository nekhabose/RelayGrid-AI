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
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { Application } from '@relaygrid/app-core';
import { usd, type LoadStatus, type LoadStop } from '@relaygrid/domain';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { StopSchema, idempotencyKey, parse, type StopBody } from '../http';

const CreateLoadBody = z.object({
  reference: z.string().min(1),
  equipment: z.string().min(1),
  commodity: z.string().min(1),
  weightLbs: z.number().positive(),
  hazmat: z.boolean().optional(),
  teamRequired: z.boolean().optional(),
  pickup: StopSchema,
  delivery: StopSchema,
  targetRateUsd: z.number().positive(),
  maxRateUsd: z.number().positive(),
  distanceMiles: z.number().positive().optional(),
});

const TransitionBody = z.object({ to: z.string().min(1) });

function toStop(kind: 'pickup' | 'delivery', s: StopBody): LoadStop {
  return {
    kind,
    city: s.city,
    state: s.state,
    location: { lat: s.lat, lng: s.lng },
    windowStart: s.windowStart,
    windowEnd: s.windowEnd,
  };
}

/**
 * Load management HTTP surface (plan Epic 1.3). Every handler runs the same
 * guarded path the Phase 0 ping endpoint established: AuthGuard → RbacGuard →
 * service (policy → domain → repo → event → audit).
 */
@Controller('v1/loads')
@UseGuards(AuthGuard, RbacGuard)
export class LoadsController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Post()
  @HttpCode(201)
  @RequirePermission('loads:create')
  async create(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    const b = parse(CreateLoadBody, body);
    return this.app.loadService.create(req.ctx!, {
      reference: b.reference,
      source: 'internal_api',
      equipment: b.equipment,
      commodity: b.commodity,
      weightLbs: b.weightLbs,
      hazmat: b.hazmat,
      teamRequired: b.teamRequired,
      pickup: toStop('pickup', b.pickup),
      delivery: toStop('delivery', b.delivery),
      distanceMiles: b.distanceMiles,
      targetRate: usd(b.targetRateUsd),
      maxRate: usd(b.maxRateUsd),
      idempotencyKey: idempotencyKey(key),
    });
  }

  @Get()
  @RequirePermission('loads:read')
  async list(@Req() req: AuthedRequest) {
    return this.app.loadService.list(req.ctx!);
  }

  @Get(':id')
  @RequirePermission('loads:read')
  async get(@Req() req: AuthedRequest, @Param('id') id: string) {
    const load = await this.app.loadService.get(req.ctx!, id);
    if (!load) throw new NotFoundException('Load not found');
    return load;
  }

  @Post(':id/transition')
  @RequirePermission('loads:create')
  async transition(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(TransitionBody, body);
    return this.app.loadService.transition(req.ctx!, id, b.to as LoadStatus);
  }

  @Post(':id/matches')
  @HttpCode(200)
  @RequirePermission('matching:run')
  async matches(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.app.matchingService.generate(req.ctx!, id);
  }
}
