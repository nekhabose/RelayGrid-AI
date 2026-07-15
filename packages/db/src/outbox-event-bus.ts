import type { Pool } from 'pg';
import type { EventBus, EventEnvelope, Logger, RequestContext } from '@relaygrid/contracts';
import { InMemoryEventBus } from '@relaygrid/events';
import { withTenantTransaction } from './client';
import { PgOutbox } from './pg-outbox';

/**
 * Durable {@link EventBus} backed by the transactional outbox (spec §30). It
 * preserves the exact publish/subscribe contract of {@link InMemoryEventBus} so
 * feature code is unchanged, but every published event is first STAGED to the
 * Postgres outbox (surviving a crash and relayed at-least-once to the broker),
 * then dispatched to in-process subscribers so single-node handlers (auto-start
 * tracking, relationship learning) keep firing synchronously within the request.
 *
 * NOTE on atomicity: `publish` stages on its own short transaction, so an event
 * is durable the instant a service publishes it. True single-transaction
 * atomicity with the aggregate write is available via `withOutboxTransaction`,
 * which services adopt incrementally in place of `publish` for money-critical
 * writes; see the Phase G1 notes in gap.md.
 */
export class OutboxEventBus implements EventBus {
  private readonly inner: InMemoryEventBus;
  private readonly outbox: PgOutbox;

  constructor(
    private readonly pool: Pool,
    private readonly logger?: Logger,
  ) {
    this.inner = new InMemoryEventBus(logger);
    this.outbox = new PgOutbox(pool, logger);
  }

  subscribe(type: string, handler: (event: EventEnvelope) => Promise<void> | void): void {
    this.inner.subscribe(type, handler);
  }

  async publish(event: EventEnvelope): Promise<void> {
    // 1. Durably stage (its own tenant-scoped transaction — RLS applies).
    const ctx: RequestContext = {
      tenantId: event.tenantId,
      userId: event.actor.id,
      roles: [],
      correlationId: event.correlationId,
      actorType: event.actor.type,
    };
    await withTenantTransaction(this.pool, ctx, async (client) => {
      await this.outbox.stage(client, event);
    });
    // 2. In-process fan-out for single-node subscribers (isolated failures).
    await this.inner.publish(event);
  }
}
