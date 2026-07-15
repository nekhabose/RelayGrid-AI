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
import { REVIEW_STATUSES } from '@relaygrid/domain';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { parse } from '../http';

const StatusQuery = z.enum(REVIEW_STATUSES).optional();

const DecisionBody = z.object({
  approve: z.boolean(),
  approvedRateUsd: z.number().positive().optional(),
});

/**
 * Human-in-the-loop approval queue HTTP surface (plan Epic 1.9, spec §24.3). An
 * operator lists pending reviews and approves/rejects them; a decision emits
 * `review.completed`, the signal the cover-load workflow awaits. Guarded by
 * `reviews:decide`.
 */
@Controller('v1/reviews')
@UseGuards(AuthGuard, RbacGuard)
export class ReviewsController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Get()
  @RequirePermission('reviews:decide')
  async list(@Req() req: AuthedRequest, @Query('status') status?: string) {
    const parsed = parse(StatusQuery, status);
    return this.app.reviewService.list(req.ctx!, { status: parsed });
  }

  @Get(':id')
  @RequirePermission('reviews:decide')
  async get(@Req() req: AuthedRequest, @Param('id') id: string) {
    const review = await this.app.reviewService.get(req.ctx!, id);
    if (!review) throw new NotFoundException('Review not found');
    return review;
  }

  @Post(':id/decision')
  @HttpCode(200)
  @RequirePermission('reviews:decide')
  async decide(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const b = parse(DecisionBody, body);
    return this.app.reviewService.decide(req.ctx!, id, {
      approve: b.approve,
      approvedRateCents: b.approvedRateUsd === undefined ? undefined : Math.round(b.approvedRateUsd * 100),
    });
  }
}
