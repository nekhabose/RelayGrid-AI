import type { Pool, PoolClient } from 'pg';
import type { Broker, EventEnvelope, Logger, Outbox, RequestContext } from '@relaygrid/contracts';
import { withTenantTransaction } from './client';

export interface RelayOptions {
  /** Rows drained per relay pass. */
  batchSize?: number;
  /** Delivery attempts before a row is dead-lettered. */
  maxAttempts?: number;
  /** Base backoff; the nth failed attempt waits base * 2^(n-1). */
  backoffBaseMs?: number;
}

export interface RelayResult {
  sent: number;
  failed: number;
  deadLettered: number;
}

/**
 * Postgres-backed transactional outbox (spec §28.4, §30) — the durability
 * boundary of the eventing pipeline and the working replacement for the dead-code
 * {@link InMemoryOutbox}.
 *
 *   - `stage(client, event)` writes the event row on the SAME transaction as the
 *     state change (see {@link withOutboxTransaction}); the row commits or rolls
 *     back atomically with the write, so there is never a committed state change
 *     without its event, nor a phantom event without its state change.
 *   - `relayBatch(broker)` drains committed-but-unsent rows to the broker with
 *     `FOR UPDATE SKIP LOCKED` (safe to run on many relay replicas), exponential
 *     backoff on transient broker failures, and dead-lettering after
 *     `maxAttempts` so one poison event never blocks the queue head.
 *
 * Staging is keyed on the event id (PRIMARY KEY), so re-staging the same event is
 * a no-op — the relay therefore delivers each event at-least-once and the outbox
 * itself never duplicates a row.
 */
export class PgOutbox implements Outbox<PoolClient> {
  constructor(
    private readonly pool: Pool,
    private readonly logger?: Logger,
  ) {}

  async stage(client: PoolClient, event: EventEnvelope): Promise<void> {
    await client.query(
      `INSERT INTO outbox (id, tenant_id, event_type, envelope, status)
       VALUES ($1, $2, $3, $4, 'pending')
       ON CONFLICT (id) DO NOTHING`,
      [event.id, event.tenantId, event.type, JSON.stringify(event)],
    );
  }

  /**
   * Drain one batch of pending events to the broker. Runs as the relay role (a
   * member of `relaygrid_relay`, see migration 0004) so the cross-tenant policy
   * lets a single connection see every tenant's staged rows. Each row is locked
   * with SKIP LOCKED so concurrent relays never process the same event.
   */
  async relayBatch(broker: Broker, options: RelayOptions = {}): Promise<RelayResult> {
    const batchSize = options.batchSize ?? 100;
    const maxAttempts = options.maxAttempts ?? 8;
    const backoffBaseMs = options.backoffBaseMs ?? 1_000;
    const result: RelayResult = { sent: 0, failed: 0, deadLettered: 0 };

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `SELECT id, envelope, attempts FROM outbox
          WHERE status = 'pending' AND available_at <= now()
          ORDER BY created_at
          FOR UPDATE SKIP LOCKED
          LIMIT $1`,
        [batchSize],
      );

      for (const row of rows) {
        const event = row.envelope as EventEnvelope;
        const attempts = (row.attempts as number) + 1;
        try {
          await broker.publish(event);
          await client.query(
            `UPDATE outbox SET status = 'sent', sent_at = now(), attempts = $2, last_error = NULL
              WHERE id = $1`,
            [row.id, attempts],
          );
          result.sent += 1;
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          if (attempts >= maxAttempts) {
            await broker.deadLetter(event, reason);
            await client.query(
              `UPDATE outbox SET status = 'dead', attempts = $2, last_error = $3 WHERE id = $1`,
              [row.id, attempts, reason],
            );
            result.deadLettered += 1;
          } else {
            const backoffMs = backoffBaseMs * 2 ** (attempts - 1);
            await client.query(
              `UPDATE outbox
                  SET attempts = $2, last_error = $3,
                      available_at = now() + ($4::bigint * interval '1 millisecond')
                WHERE id = $1`,
              [row.id, attempts, reason, backoffMs],
            );
            result.failed += 1;
          }
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    if (result.sent + result.deadLettered > 0) {
      this.logger?.debug('outbox relay pass', result as unknown as Record<string, unknown>);
    }
    return result;
  }

  /** Count rows in a given status (observability / tests). */
  async count(status: 'pending' | 'sent' | 'dead'): Promise<number> {
    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `SELECT count(*)::int AS n FROM outbox WHERE status = $1`,
        [status],
      );
      return rows[0].n as number;
    } finally {
      client.release();
    }
  }
}

/**
 * Run a state change and its resulting events in a single atomic unit of work
 * (spec §28.4). The callback receives the transaction `client` (for the state
 * write) and a `stage` function that enrolls an event on the same transaction.
 * If the callback throws, both the state change and every staged event roll back
 * together — no phantom events; if it commits, every staged event is durably
 * queued for the relay — no lost events. This is the shared helper services adopt
 * in place of a direct `events.publish`.
 */
export async function withOutboxTransaction<T>(
  pool: Pool,
  outbox: PgOutbox,
  ctx: RequestContext,
  fn: (uow: { client: PoolClient; stage: (event: EventEnvelope) => Promise<void> }) => Promise<T>,
): Promise<T> {
  return withTenantTransaction(pool, ctx, async (client) => {
    return fn({ client, stage: (event) => outbox.stage(client, event) });
  });
}
