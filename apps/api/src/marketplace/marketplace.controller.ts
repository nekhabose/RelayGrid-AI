import { Body, Controller, Get, HttpCode, Inject, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { Application } from '@relaygrid/app-core';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';
import { parse } from '../http';

const RateRecBody = z.object({
  loadId: z.string().min(1),
  minObservations: z.number().int().positive().optional(),
});

/**
 * Two-sided marketplace HTTP surface (plan Phase 4, spec §18/§36.2). The shared
 * match graph, deterministic rate recommendations, and liquidity reads — all
 * gated by `marketplace:read`.
 */
@Controller('v1/marketplace')
@UseGuards(AuthGuard, RbacGuard)
export class MarketplaceController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Get('match-graph')
  @RequirePermission('marketplace:read')
  async matchGraph(@Req() req: AuthedRequest) {
    return this.app.marketplaceService.matchGraph(req.ctx!);
  }

  @Post('rate-recommendation')
  @HttpCode(200)
  @RequirePermission('marketplace:read')
  async recommendRate(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = parse(RateRecBody, body);
    return this.app.marketplaceService.recommendRateForLoad(req.ctx!, b.loadId, {
      minObservations: b.minObservations,
    });
  }

  @Get('liquidity')
  @RequirePermission('marketplace:read')
  async liquidity(
    @Req() req: AuthedRequest,
    @Query('originState') originState?: string,
    @Query('destState') destState?: string,
    @Query('equipment') equipment?: string,
  ) {
    return this.app.marketplaceService.liquidity(req.ctx!, { originState, destState, equipment });
  }
}
