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

const CreateDriverBody = z.object({
  carrierId: z.string().min(1),
  name: z.string().min(1),
  phone: z.string().min(1),
  email: z.string().optional(),
  licenseState: z.string().min(1),
  licenseVerificationStatus: z.enum(['unverified', 'pending', 'verified', 'failed']).optional(),
  hoursOfServiceRemaining: z.number().nonnegative().optional(),
  homeTimeDeadline: z.string().datetime().optional(),
  preferredDestinationState: z.string().optional(),
  communicationLanguage: z.string().optional(),
  trackingConsent: z.boolean().optional(),
});

const AssignBody = z.object({
  carrierId: z.string().min(1),
  loadId: z.string().min(1),
  truckId: z.string().optional(),
  trailerId: z.string().optional(),
  tripHoursEstimate: z.number().positive().optional(),
  deliveryMs: z.number().optional(),
});

const CheckInBody = z.object({
  location: z.object({ lat: z.number(), lng: z.number() }).optional(),
  hoursOfServiceRemaining: z.number().nonnegative().optional(),
  availableFrom: z.string().datetime().optional(),
});

/** Driver management HTTP surface (plan Phase 3 Epic 3.1 & 3.4, spec §10.4). */
@Controller('v1/drivers')
@UseGuards(AuthGuard, RbacGuard)
export class DriversController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Post()
  @HttpCode(201)
  @RequirePermission('drivers:manage')
  async create(@Req() req: AuthedRequest, @Body() body: unknown, @Headers('idempotency-key') key?: string) {
    const b = parse(CreateDriverBody, body);
    return this.app.driverService.create(req.ctx!, { ...b, idempotencyKey: idempotencyKey(key) });
  }

  @Post(':id/assignment')
  @HttpCode(200)
  @RequirePermission('drivers:manage')
  async assign(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(AssignBody, body);
    return this.app.driverService.assign(req.ctx!, { driverId: id, ...b });
  }

  @Post(':id/check-in')
  @HttpCode(200)
  @RequirePermission('drivers:manage')
  async checkIn(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(CheckInBody, body);
    return this.app.driverService.checkIn(req.ctx!, id, b);
  }

  @Get()
  @RequirePermission('carriers:read')
  async list(@Req() req: AuthedRequest, @Query('carrierId') carrierId?: string) {
    return this.app.driverService.list(req.ctx!, carrierId);
  }

  @Get(':id')
  @RequirePermission('carriers:read')
  async get(@Req() req: AuthedRequest, @Param('id') id: string) {
    const driver = await this.app.driverService.get(req.ctx!, id);
    if (!driver) throw new NotFoundException('Driver not found');
    return driver;
  }
}
