import type { RequestContext, TenantOwned } from './context';
import type { EventEnvelope } from './events';
import type { AuditRecord } from './audit';

/**
 * Ports (hexagonal boundaries). Domain and application code depends only on
 * these interfaces; concrete adapters (Postgres, SQS, Temporal, ...) are wired
 * at the composition root. This is what keeps future service extraction a
 * refactor rather than a rewrite (plan: boundary rule).
 */

export interface Clock {
  now(): Date;
}

export interface IdGenerator {
  uuid(): string;
}

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
  child(fields: Record<string, unknown>): Logger;
}

/**
 * Tenant-scoped repository. Every method takes a RequestContext; implementations
 * MUST scope all reads and writes to `ctx.tenantId` and reject cross-tenant
 * access (spec §4.6). There is no un-scoped query surface.
 */
export interface Repository<T extends TenantOwned> {
  insert(ctx: RequestContext, entity: T): Promise<T>;
  findById(ctx: RequestContext, id: string): Promise<T | null>;
  list(ctx: RequestContext): Promise<T[]>;
}

/** An aggregate that carries an optimistic-locking version (spec §18.4). */
export interface Versioned {
  version: number;
}

/**
 * Tenant-scoped repository that also supports updates with optimistic locking.
 * `update` rejects with OptimisticLockError when `expectedVersion` no longer
 * matches the stored row — the concurrency guard behind negotiation and load
 * state transitions (spec §18.4).
 */
export interface MutableRepository<T extends TenantOwned & Versioned> extends Repository<T> {
  update(ctx: RequestContext, entity: T, expectedVersion: number): Promise<T>;
}

export interface EventBus {
  publish(event: EventEnvelope): Promise<void>;
  /** In-process subscription for the reference bus; real bus uses SQS consumers. */
  subscribe(type: string, handler: (event: EventEnvelope) => Promise<void> | void): void;
}

/**
 * Message broker port (spec §28.4, §30) — the cross-process transport the
 * transactional-outbox relay drains staged events onto (SQS/SNS/Kafka in
 * production, in-memory for dev/test). The outbox in Postgres is the durability
 * boundary; the broker is at-least-once downstream delivery. A publish that
 * throws is retried by the relay; after the relay's max attempts the event is
 * dead-lettered rather than blocking the queue head.
 */
export interface Broker {
  publish(event: EventEnvelope): Promise<void>;
  /** Route an event the relay could not deliver to the dead-letter sink. */
  deadLetter(event: EventEnvelope, reason: string): Promise<void>;
}

/**
 * Transactional outbox port (spec §28.4, §30). `stage` enrolls an event in the
 * SAME unit of work as the state change it results from — implementations take a
 * transaction handle so the row commits or rolls back atomically with the write.
 * A separate relay later drains staged rows to the {@link Broker}, guaranteeing
 * no event is lost if the process crashes after commit and no phantom event is
 * emitted if the state change rolls back.
 */
export interface Outbox<Tx = unknown> {
  stage(tx: Tx, event: EventEnvelope): Promise<void>;
}

export interface StartWorkflowOptions {
  workflowId: string;
  tenantId: string;
  correlationId: string;
}

export interface WorkflowHandle {
  workflowId: string;
}

export interface WorkflowClient {
  start(
    name: string,
    args: Record<string, unknown>,
    options: StartWorkflowOptions,
  ): Promise<WorkflowHandle>;
}

/**
 * Idempotency store (spec §18.4, §26.5). `remember` runs `fn` at most once per
 * (tenant, key); a replay returns the stored result and reports replayed=true so
 * side effects (events, workflows) are not duplicated.
 */
export interface IdempotencyStore {
  remember<T>(
    tenantId: string,
    key: string,
    fn: () => Promise<T>,
  ): Promise<{ value: T; replayed: boolean }>;
}

export interface AuditSink {
  record(entry: AuditRecord): Promise<void>;
}

/**
 * Read-only, tenant-scoped query over the immutable audit log (spec §8.6). The
 * write path ({@link AuditSink}) and the read path are separate ports so the
 * durable Postgres backend can append via one and serve compliance reports via
 * the other without loading the whole log into process memory. Implementations
 * MUST scope to `ctx.tenantId` (RLS enforces it at the DB layer as well).
 */
export interface AuditQuery {
  query(
    ctx: RequestContext,
    options?: { from?: string; to?: string; limit?: number },
  ): Promise<AuditRecord[]>;
}
