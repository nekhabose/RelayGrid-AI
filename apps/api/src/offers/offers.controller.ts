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
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { parse } from '../http';

const RecommendBody = z.object({
  carrierId: z.string().min(1),
  availabilityId: z.string().min(1),
  options: z.object({ freshnessMaxAgeMs: z.number().optional(), maxRiskScore: z.number().optional() }).optional(),
});

const MakeOfferBody = z.object({
  carrierId: z.string().min(1),
  loadId: z.string().min(1),
  availabilityId: z.string().min(1),
  channel: z.string().min(1),
  offeredRateCents: z.number().int().positive(),
});

const CounterBody = z.object({ carrierAskCents: z.number().int().positive() });

/**
 * Carrier recommendations, offers & carrier-initiated negotiation HTTP surface
 * (plan Phase 3 Epic 3.3, spec §13/§18).
 */
@Controller('v1/offers')
@UseGuards(AuthGuard, RbacGuard)
export class OffersController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Post('recommendations')
  @HttpCode(200)
  @RequirePermission('matching:run')
  async recommend(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = parse(RecommendBody, body);
    return this.app.carrierRecommendationService.recommend(req.ctx!, b);
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('negotiation:manage')
  async makeOffer(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = parse(MakeOfferBody, body);
    return this.app.carrierRecommendationService.makeOffer(req.ctx!, b);
  }

  @Post(':id/counter')
  @HttpCode(200)
  @RequirePermission('negotiation:manage')
  async counter(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(CounterBody, body);
    return this.app.carrierRecommendationService.carrierCounter(req.ctx!, id, b.carrierAskCents);
  }

  @Get()
  @RequirePermission('negotiation:manage')
  async list(@Req() req: AuthedRequest, @Query('carrierId') carrierId?: string) {
    return this.app.carrierRecommendationService.list(req.ctx!, carrierId);
  }

  @Get(':id')
  @RequirePermission('negotiation:manage')
  async get(@Req() req: AuthedRequest, @Param('id') id: string) {
    const offer = await this.app.carrierRecommendationService.get(req.ctx!, id);
    if (!offer) throw new NotFoundException('Offer not found');
    return offer;
  }
}
