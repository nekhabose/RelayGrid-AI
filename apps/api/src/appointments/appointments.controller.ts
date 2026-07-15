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
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { idempotencyKey, parse } from '../http';

const schedulingChannel = z.enum(['facility_api', 'email', 'phone', 'edi', 'web_portal', 'manual']);

const RequestBody = z.object({
  loadId: z.string().min(1),
  shipmentId: z.string().optional(),
  stop: z.enum(['pickup', 'delivery']),
  facilityName: z.string().min(1),
  schedulingChannel,
  requestedStart: z.string().datetime(),
  requestedEnd: z.string().datetime(),
  contactName: z.string().optional(),
  instructions: z.string().optional(),
});

const AttemptBody = z.object({
  attempt: z.object({
    schedulingChannel,
    automationConfidence: z.number().min(0).max(1).optional(),
    facilityConfirmed: z.boolean().optional(),
    confirmationNumber: z.string().nullable().optional(),
  }),
  details: z
    .object({
      confirmedStart: z.string().datetime().optional(),
      confirmedEnd: z.string().datetime().optional(),
      confirmationNumber: z.string().nullable().optional(),
      dock: z.string().nullable().optional(),
    })
    .optional(),
  config: z.object({ automationConfidenceThreshold: z.number().optional() }).optional(),
});

const RescheduleBody = z.object({
  requestedStart: z.string().datetime(),
  requestedEnd: z.string().datetime(),
});

/** Appointment scheduling HTTP surface (plan Phase 3 Epic 3.5, spec §21). */
@Controller('v1/appointments')
@UseGuards(AuthGuard, RbacGuard)
export class AppointmentsController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Post()
  @HttpCode(201)
  @RequirePermission('appointments:manage')
  async request(@Req() req: AuthedRequest, @Body() body: unknown, @Headers('idempotency-key') key?: string) {
    const b = parse(RequestBody, body);
    return this.app.appointmentService.request(req.ctx!, { ...b, idempotencyKey: idempotencyKey(key) });
  }

  @Post(':id/attempt')
  @HttpCode(200)
  @RequirePermission('appointments:manage')
  async attempt(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(AttemptBody, body);
    return this.app.appointmentService.submitAttempt(req.ctx!, id, b);
  }

  @Post(':id/reschedule-request')
  @HttpCode(200)
  @RequirePermission('appointments:manage')
  async rescheduleRequest(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.app.appointmentService.requestReschedule(req.ctx!, id);
  }

  @Post(':id/reschedule')
  @HttpCode(200)
  @RequirePermission('appointments:manage')
  async reschedule(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(RescheduleBody, body);
    return this.app.appointmentService.reschedule(req.ctx!, id, b);
  }

  @Get()
  @RequirePermission('appointments:manage')
  async list(@Req() req: AuthedRequest, @Query('loadId') loadId?: string) {
    return this.app.appointmentService.list(req.ctx!, loadId);
  }

  @Get(':id')
  @RequirePermission('appointments:manage')
  async get(@Req() req: AuthedRequest, @Param('id') id: string) {
    const appt = await this.app.appointmentService.get(req.ctx!, id);
    if (!appt) throw new NotFoundException('Appointment not found');
    return appt;
  }
}
