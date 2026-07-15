import { Body, Controller, Headers, HttpCode, Inject, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { Application } from '@relaygrid/app-core';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { idempotencyKey, parse } from '../http';

const BookBody = z.object({
  loadId: z.string().min(1),
  availabilityId: z.string().min(1),
  carrierId: z.string().min(1),
  carrierName: z.string().min(1),
  carrierMc: z.string().default(''),
  brokerName: z.string().min(1),
  agreedRateUsd: z.number().positive(),
});

/**
 * Booking HTTP surface (plan Epic 1.10). The idempotency key is mandatory in
 * spirit — a retried booking must never double-book — so it is taken from the
 * header and enforced end to end by the service.
 */
@Controller('v1/bookings')
@UseGuards(AuthGuard, RbacGuard)
export class BookingsController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Post()
  @HttpCode(201)
  @RequirePermission('loads:book')
  async book(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Headers('idempotency-key') key?: string,
  ) {
    const b = parse(BookBody, body);
    return this.app.bookingService.book(req.ctx!, {
      loadId: b.loadId,
      availabilityId: b.availabilityId,
      carrierId: b.carrierId,
      carrierName: b.carrierName,
      carrierMc: b.carrierMc,
      brokerName: b.brokerName,
      agreedRateCents: Math.round(b.agreedRateUsd * 100),
      idempotencyKey: idempotencyKey(key),
    });
  }
}
