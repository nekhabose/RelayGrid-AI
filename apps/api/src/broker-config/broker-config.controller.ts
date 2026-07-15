import { Controller, Get, Inject, Body, Put, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { Application } from '@relaygrid/app-core';
import { usd } from '@relaygrid/domain';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { parse } from '../http';

const BusinessHoursSchema = z.object({
  timezoneOffsetMinutes: z.number().int(),
  startHour: z.number().int().min(0).max(23),
  endHour: z.number().int().min(1).max(24),
  days: z.array(z.number().int().min(0).max(6)).min(1),
});

const ConfigBody = z.object({
  legalName: z.string().min(1),
  maxRateUsd: z.number().positive(),
  approvalThresholdUsd: z.number().positive(),
  maxAutonomousNegotiationUsd: z.number().nonnegative(),
  minMarginCents: z.number().int().nonnegative().optional(),
  preferredCarrierIds: z.array(z.string()).optional(),
  blockedCarrierIds: z.array(z.string()).optional(),
  voiceEnabled: z.boolean().optional(),
  disclosureRequired: z.boolean().optional(),
  businessHours: BusinessHoursSchema.optional(),
  freshnessMaxAgeMs: z.number().int().positive().optional(),
});

/**
 * Broker onboarding & configuration HTTP surface (plan Epic 1.1, spec §9). The
 * tenant's operational + agent policy is a singleton read/written here; every
 * autonomous action downstream reads it. Guarded by `broker_config:manage`.
 */
@Controller('v1/config')
@UseGuards(AuthGuard, RbacGuard)
export class BrokerConfigController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Get()
  @RequirePermission('broker_config:manage')
  async get(@Req() req: AuthedRequest) {
    return this.app.brokerConfigService.get(req.ctx!, { required: true });
  }

  @Put()
  @RequirePermission('broker_config:manage')
  async put(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = parse(ConfigBody, body);
    return this.app.brokerConfigService.upsert(req.ctx!, {
      legalName: b.legalName,
      maxRate: usd(b.maxRateUsd),
      approvalThreshold: usd(b.approvalThresholdUsd),
      maxAutonomousNegotiation: usd(b.maxAutonomousNegotiationUsd),
      minMarginCents: b.minMarginCents,
      preferredCarrierIds: b.preferredCarrierIds,
      blockedCarrierIds: b.blockedCarrierIds,
      voiceEnabled: b.voiceEnabled,
      disclosureRequired: b.disclosureRequired,
      businessHours: b.businessHours,
      freshnessMaxAgeMs: b.freshnessMaxAgeMs,
    });
  }
}
