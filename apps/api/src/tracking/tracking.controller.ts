import {
  Body,
  Controller,
  Get,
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
import {
  EXCEPTION_CASE_STATUSES,
  SHIPMENT_STATUSES,
  TRACKING_EVENT_TYPES,
  TRACKING_SOURCES,
  type TrackingSignals,
} from '@relaygrid/domain';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { parse } from '../http';

const StartBody = z.object({
  loadId: z.string().min(1),
  bookingId: z.string().min(1),
  carrierId: z.string().min(1),
  eta: z.string().datetime().optional(),
});

const EventBody = z.object({
  type: z.enum(TRACKING_EVENT_TYPES),
  source: z.enum(TRACKING_SOURCES),
  assertedStatus: z.enum(SHIPMENT_STATUSES).optional(),
  location: z.object({ lat: z.number(), lng: z.number() }).optional(),
  locationName: z.string().optional(),
  accuracyMeters: z.number().optional(),
  evidence: z.string().optional(),
  confidence: z.number().min(0).max(1).optional(),
  notes: z.string().optional(),
  eta: z.string().datetime().optional(),
});

// Signals for exception detection (§20.4) — all times ISO or epoch ms.
const CheckExceptionsBody = z.record(z.unknown());

const ResolveBody = z.object({
  status: z.enum(['acknowledged', 'resolved', 'escalated']),
  resolution: z.string().optional(),
});

/**
 * Shipment tracking HTTP surface (plan Phase 2, spec §20). Read the shipment
 * timeline (`tracking:read`); post tracking events, run exception detection, and
 * resolve exception cases (`tracking:manage`). Status advances only through the
 * domain state machine — an illegal transition is a 409/400 at the edge.
 */
@Controller('v1/shipments')
@UseGuards(AuthGuard, RbacGuard)
export class TrackingController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Post()
  @HttpCode(201)
  @RequirePermission('tracking:manage')
  async start(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = parse(StartBody, body);
    return this.app.trackingService.startShipment(req.ctx!, b);
  }

  @Get()
  @RequirePermission('tracking:read')
  async list(@Req() req: AuthedRequest) {
    return this.app.trackingService.listShipments(req.ctx!);
  }

  @Get('exceptions')
  @RequirePermission('tracking:read')
  async exceptions(@Req() req: AuthedRequest, @Query('status') status?: string) {
    const parsed = parse(z.enum(EXCEPTION_CASE_STATUSES).optional(), status);
    return this.app.trackingService.listExceptions(req.ctx!, { status: parsed });
  }

  @Get(':id')
  @RequirePermission('tracking:read')
  async get(@Req() req: AuthedRequest, @Param('id') id: string) {
    const s = await this.app.trackingService.getShipment(req.ctx!, id);
    if (!s) throw new NotFoundException('Shipment not found');
    return s;
  }

  @Get(':id/events')
  @RequirePermission('tracking:read')
  async events(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.app.trackingService.listEvents(req.ctx!, id);
  }

  @Post(':id/events')
  @HttpCode(200)
  @RequirePermission('tracking:manage')
  async recordEvent(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(EventBody, body);
    return this.app.trackingService.recordEvent(req.ctx!, { shipmentId: id, ...b });
  }

  @Post(':id/check-exceptions')
  @HttpCode(200)
  @RequirePermission('tracking:manage')
  async checkExceptions(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const signals = parse(CheckExceptionsBody, body ?? {}) as unknown as Partial<TrackingSignals>;
    return this.app.trackingService.checkExceptions(req.ctx!, id, signals);
  }

  @Post('exceptions/:caseId/resolution')
  @HttpCode(200)
  @RequirePermission('tracking:manage')
  async resolveException(@Req() req: AuthedRequest, @Param('caseId') caseId: string, @Body() body: unknown) {
    const b = parse(ResolveBody, body);
    return this.app.trackingService.resolveException(req.ctx!, caseId, b);
  }
}
