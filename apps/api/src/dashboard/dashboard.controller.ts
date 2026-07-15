import { Controller, Get, Inject, Query, Req, UseGuards } from '@nestjs/common';
import type { AuditRecord } from '@relaygrid/contracts';
import type { Application } from '@relaygrid/app-core';
import { APP_TOKEN } from '../app.tokens';
import { AuthGuard } from '../common/auth.guard';
import { RbacGuard, RequirePermission } from '../common/rbac.guard';
import type { AuthedRequest } from '../common/request-context';

/** Load statuses that mean an active coverage campaign is in flight. */
const ACTIVE_STATUSES = ['matching', 'sourcing', 'negotiating'];
const OPEN_STATUSES = ['open', ...ACTIVE_STATUSES];
const BOOKED_STATUSES = ['booked', 'dispatched'];

/** Audit actions that represent autonomous agent activity (spec §41.1). */
const AGENT_ACTIONS = new Set([
  'outreach.plan_wave',
  'negotiation.decide',
  'review.raise',
  'review.decide',
  'coverload.complete',
  // Phase 2 autonomous activity
  'tms.sync',
  'tms.reconcile',
  'shipment.track',
  'shipment.exception',
  'document.classify',
  'email.process',
  // Phase 3 autonomous activity — carrier dispatcher side
  'driver.assign',
  'message.send',
  'recommendation.generate',
  'offer.send',
  'offer.counter',
  'appointment.schedule',
  'preference.infer',
  // Phase 4 autonomous activity — two-sided marketplace
  'fraud.assess',
  'fraud.decide',
  'relationship.update',
  'marketplace.match_graph',
  'marketplace.rate_recommend',
  'recovery.recover',
]);

/**
 * Broker dashboard & audit browsing (plan Epic 1.12, spec §41.1/§8.6). Read-only
 * aggregations over the tenant's loads, coverage campaigns, approval queue, and
 * the immutable audit log — the data surface the (deferred) web UI renders.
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

    const open = loads.filter((l) => OPEN_STATUSES.includes(l.status));
    const booked = loads.filter((l) => BOOKED_STATUSES.includes(l.status));
    const active = loads.filter((l) => ACTIVE_STATUSES.includes(l.status));

    // Tenant-scoped repository read (a lightweight count, not the gated queue).
    const reviews = await this.app.ports.reviews.list(ctx);
    const pendingApprovals = reviews.filter((r) => r.status === 'pending').length;

    // Phase 2 — in-flight shipments and open tracking exceptions (§20, §41.1).
    const shipments = await this.app.ports.shipments.list(ctx);
    const activeShipments = shipments.filter((s) => !['delivered', 'pod_received', 'closed'].includes(s.status)).length;
    const exceptions = await this.app.ports.exceptions.list(ctx);
    const openExceptions = exceptions.filter((e) => e.status === 'open' || e.status === 'acknowledged').length;

    // Phase 4 — open fraud review cases (§23.5).
    const fraudCases = await this.app.ports.fraudCases.list(ctx);
    const openFraudCases = fraudCases.filter((f) => f.status === 'open' || f.status === 'needs_info').length;

    return {
      totalLoads: loads.length,
      openLoads: open.length,
      bookedLoads: booked.length,
      activeCampaigns: active.length,
      pendingApprovals,
      activeShipments,
      openExceptions,
      openFraudCases,
      loadsByStatus: byStatus,
      uncovered: open.map((l) => ({ id: l.id, reference: l.reference, status: l.status })),
    };
  }

  /** Approval queue view (spec §24.3) — fully gated by `reviews:decide`. */
  @Get('reviews')
  @RequirePermission('reviews:decide')
  async reviews(@Req() req: AuthedRequest) {
    const pending = await this.app.reviewService.list(req.ctx!, { status: 'pending' });
    return pending.map((r) => ({
      id: r.id,
      kind: r.kind,
      loadId: r.loadId,
      triggers: r.triggers,
      requestedAt: r.requestedAt,
      context: r.context,
    }));
  }

  /**
   * Carrier dashboard read surface (spec §41.2 / plan Phase 3 Epic 3.6). The
   * tenant-scoped data the (deferred) mobile-first carrier portal renders:
   * available trucks, recommended loads, offers, negotiations, booked shipments,
   * driver assignments, tracking, documents, and preferences.
   */
  @Get('carrier')
  @RequirePermission('carrier_portal:read')
  async carrier(@Req() req: AuthedRequest) {
    const ctx = req.ctx!;
    const availability = await this.app.ports.availability.list(ctx);
    const loads = await this.app.loadService.list(ctx);
    const offers = await this.app.ports.offers.list(ctx);
    const shipments = await this.app.ports.shipments.list(ctx);
    const drivers = await this.app.ports.drivers.list(ctx);
    const documents = await this.app.ports.documents.list(ctx);
    const preferences = await this.app.ports.preferences.list(ctx);

    return {
      availableTrucks: availability.filter((a) => a.status === 'available').length,
      recommendedLoads: loads.filter((l) => ['open', 'matching', 'sourcing', 'negotiating'].includes(l.status)).length,
      offers: offers.length,
      activeNegotiations: offers.filter((o) => o.status === 'countered').length,
      bookedShipments: shipments.length,
      driverAssignments: drivers.filter((d) => d.assignedTruckId).length,
      activeTracking: shipments.filter((s) => !['delivered', 'pod_received', 'closed'].includes(s.status)).length,
      documents: documents.length,
      preferences: preferences.filter((p) => p.status === 'active' || p.status === 'confirmed').length,
    };
  }

  /** Recent autonomous agent activity feed (spec §41.1) derived from the audit log. */
  @Get('activity')
  @RequirePermission('loads:read')
  async activity(@Req() req: AuthedRequest, @Query('limit') limit?: string) {
    const ctx = req.ctx!;
    const max = Math.min(Math.max(Number(limit) || 50, 1), 200);
    return this.auditFor(ctx.tenantId)
      .filter((a) => AGENT_ACTIONS.has(a.action))
      .slice(-max)
      .reverse()
      .map((a) => ({
        action: a.action,
        resourceType: a.resourceType,
        resourceId: a.resourceId,
        outcome: a.outcome,
        actorId: a.actorId,
        occurredAt: a.occurredAt,
        metadata: a.metadata,
      }));
  }

  @Get('audit')
  @RequirePermission('loads:read')
  async audit(@Req() req: AuthedRequest) {
    return this.auditFor(req.ctx!.tenantId)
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

  private auditFor(tenantId: string): readonly AuditRecord[] {
    const sink = this.app.ports.audit as { all?: () => readonly AuditRecord[] };
    const all = sink.all ? sink.all() : [];
    return all.filter((a) => a.tenantId === tenantId);
  }
}
