import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Post,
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

const PostAvailabilityBody = z.object({
  carrierId: z.string().min(1),
  equipment: z.string().min(1),
  originCity: z.string().min(1),
  originState: z.string().min(1),
  lat: z.number(),
  lng: z.number(),
  destinationState: z.string().nullish(),
  availableFrom: z.string().datetime(),
  availableUntil: z.string().datetime(),
  postedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
});

/** Truck availability HTTP surface (plan Epic 1.4). */
@Controller('v1/availability')
@UseGuards(AuthGuard, RbacGuard)
export class AvailabilityController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Post()
  @HttpCode(201)
  @RequirePermission('availability:manage')
  async post(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    const b = parse(PostAvailabilityBody, body);
    return this.app.availabilityService.post(req.ctx!, {
      carrierId: b.carrierId,
      equipment: b.equipment,
      originCity: b.originCity,
      originState: b.originState,
      origin: { lat: b.lat, lng: b.lng },
      destinationState: b.destinationState ?? null,
      availableFrom: b.availableFrom,
      availableUntil: b.availableUntil,
      postedAt: b.postedAt,
      expiresAt: b.expiresAt,
      idempotencyKey: idempotencyKey(key),
    });
  }

  @Get()
  @RequirePermission('availability:manage')
  async list(@Req() req: AuthedRequest) {
    return this.app.availabilityService.listActive(req.ctx!);
  }
}
