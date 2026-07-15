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
import { FRAUD_CASE_STATUSES, SAFETY_RATINGS } from '@relaygrid/domain';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { parse } from '../http';

const VerificationSchema = z.object({
  mcVerified: z.boolean(),
  dotVerified: z.boolean(),
  authorityActive: z.boolean(),
  insuranceValid: z.boolean(),
  safetyRating: z.enum(SAFETY_RATINGS),
  contactVerified: z.boolean(),
  addressVerified: z.boolean(),
  emailDomainAgeDays: z.number().nullable(),
  phoneOwnershipVerified: z.boolean(),
  bankChangeRequested: z.boolean(),
  factoringVerified: z.boolean(),
});

const SignalsSchema = z
  .object({
    newOrChangedContact: z.boolean().optional(),
    newEmailDomain: z.boolean().optional(),
    bankAccountChange: z.boolean().optional(),
    multipleCarriersOneNumber: z.boolean().optional(),
    ipAnomaly: z.boolean().optional(),
    deviceAnomaly: z.boolean().optional(),
    locationMismatch: z.boolean().optional(),
    repeatedFailedVerification: z.number().nonnegative().optional(),
    suspiciousLaneInterest: z.boolean().optional(),
    reBrokeringPattern: z.boolean().optional(),
    historicalClaims: z.number().nonnegative().optional(),
    unusualDocumentMetadata: z.boolean().optional(),
  })
  .optional();

const AssessBody = z.object({
  carrierId: z.string().min(1),
  loadId: z.string().optional(),
  verification: VerificationSchema,
  signals: SignalsSchema,
  relatedCommunications: z.array(z.string()).optional(),
  reviewThreshold: z.number().min(0).max(1).optional(),
});

const DecisionBody = z.object({
  decision: z.enum(['clear', 'block', 'request_info']),
  notes: z.string().optional(),
  disposition: z.string().optional(),
});

const StatusQuery = z.enum(FRAUD_CASE_STATUSES).optional();

/**
 * Fraud & compliance HTTP surface (plan Phase 4, spec §23). Assessing a carrier
 * is available to any role that can read carriers; the review-case queue and
 * decisions are gated by `fraud:review` (§23.5, §24).
 */
@Controller('v1/fraud')
@UseGuards(AuthGuard, RbacGuard)
export class FraudController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Post('assessments')
  @HttpCode(200)
  @RequirePermission('carriers:read')
  async assess(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = parse(AssessBody, body);
    return this.app.fraudService.assess(req.ctx!, b);
  }

  @Get('cases')
  @RequirePermission('fraud:review')
  async list(@Req() req: AuthedRequest, @Query('status') status?: string) {
    const parsed = parse(StatusQuery, status);
    return this.app.fraudService.list(req.ctx!, { status: parsed });
  }

  @Get('cases/:id')
  @RequirePermission('fraud:review')
  async get(@Req() req: AuthedRequest, @Param('id') id: string) {
    const fraudCase = await this.app.fraudService.get(req.ctx!, id);
    if (!fraudCase) throw new NotFoundException('Fraud case not found');
    return fraudCase;
  }

  @Post('cases/:id/decision')
  @HttpCode(200)
  @RequirePermission('fraud:review')
  async decide(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(DecisionBody, body);
    return this.app.fraudService.decide(req.ctx!, id, b);
  }
}
