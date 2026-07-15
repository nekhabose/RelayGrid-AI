import { Controller, Get, Inject, Req, UseGuards } from '@nestjs/common';
import type { AuditRecord } from '@relaygrid/contracts';
import type { Application } from '@relaygrid/app-core';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';

/**
 * Broker dashboard & audit browsing (plan Epic 1.12, spec §41.1/§8.6). Read-only
 * aggregations over the tenant's loads, bookings, and the immutable audit log.
 */
@Controller('v1/dashboard')
@UseGuards(AuthGuard, RbacGuard)
export class DashboardController {
  constructor(@Inject(APP_TOKEN) private readonly app: Application) {}

  @Get()
  @RequirePermission('loads:read')
  async summary(@Req() req: AuthedRequest) {
    const ctx = req.ctx!;
    const loads = await this.app.loadService.list(ctx);
    const byStatus: Record<string, number> = {};
    for (const load of loads) byStatus[load.status] = (byStatus[load.status] ?? 0) + 1;

    const open = loads.filter((l) => ['open', 'matching', 'sourcing', 'negotiating'].includes(l.status));
    const booked = loads.filter((l) => l.status === 'booked' || l.status === 'dispatched');
    return {
      totalLoads: loads.length,
      openLoads: open.length,
      bookedLoads: booked.length,
      loadsByStatus: byStatus,
      uncovered: open.map((l) => ({ id: l.id, reference: l.reference, status: l.status })),
    };
  }

  @Get('audit')
  @RequirePermission('loads:read')
  async audit(@Req() req: AuthedRequest) {
    const ctx = req.ctx!;
    const sink = this.app.ports.audit as { all?: () => readonly AuditRecord[] };
    const all = sink.all ? sink.all() : [];
    return all
      .filter((a) => a.tenantId === ctx.tenantId)
      .slice(-100)
      .map((a) => ({
        action: a.action,
        resourceType: a.resourceType,
        resourceId: a.resourceId,
        outcome: a.outcome,
        actorId: a.actorId,
        occurredAt: a.occurredAt,
      }));
  }
}
