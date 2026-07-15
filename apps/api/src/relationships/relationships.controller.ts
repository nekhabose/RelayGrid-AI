import { Body, Controller, Get, HttpCode, Inject, NotFoundException, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { Application } from '@relaygrid/app-core';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { parse } from '../http';

const OutcomeBody = z.object({
  carrierId: z.string().min(1),
  outcome: z.enum(['offered', 'accepted', 'booked', 'fell_off', 'delivered_on_time', 'delivered_late']),
});

const RateObservationBody = z.object({
  originState: z.string().min(1),
  destState: z.string().min(1),
  equipment: z.string().min(1),
  rateCents: z.number().int().positive(),
});

const LaneQuery = z.object({
  originState: z.string().min(1),
  destState: z.string().min(1),
  equipment: z.string().min(1),
});

/**
 * Relationship memory & lane intelligence HTTP surface (plan Phase 4, spec §3.2).
 * Reads and explicit-feed writes are gated by `carriers:read`; the graphs also
 * grow autonomously from marketplace events (see the composition root).
 */
@Controller('v1/relationships')
@UseGuards(AuthGuard, RbacGuard)
export class RelationshipsController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Post('outcomes')
  @HttpCode(200)
  @RequirePermission('carriers:read')
  async recordOutcome(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = parse(OutcomeBody, body);
    return this.app.relationshipService.recordOutcome(req.ctx!, b);
  }

  @Post('lane-observations')
  @HttpCode(200)
  @RequirePermission('carriers:read')
  async recordRate(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = parse(RateObservationBody, body);
    return this.app.relationshipService.recordRate(req.ctx!, b);
  }

  @Get('carriers/:carrierId')
  @RequirePermission('carriers:read')
  async carrier(@Req() req: AuthedRequest, @Param('carrierId') carrierId: string) {
    const summary = await this.app.relationshipService.getCarrier(req.ctx!, carrierId);
    if (!summary) throw new NotFoundException('No relationship memory for carrier');
    return summary;
  }

  @Get('lanes')
  @RequirePermission('carriers:read')
  async lane(
    @Req() req: AuthedRequest,
    @Query('originState') originState: string,
    @Query('destState') destState: string,
    @Query('equipment') equipment: string,
  ) {
    const q = parse(LaneQuery, { originState, destState, equipment });
    const summary = await this.app.relationshipService.getLane(req.ctx!, q);
    if (!summary) throw new NotFoundException('No lane history');
    return summary;
  }
}
