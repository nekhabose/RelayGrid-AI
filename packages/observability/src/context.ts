import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Ambient correlation context propagated across async boundaries so every log
 * line and span within a request/agent-run shares a correlation id (spec §35,
 * §29.2). This carries only tracing identifiers — never tenant authority, which
 * always travels explicitly as a RequestContext argument.
 */
export interface TraceContext {
  correlationId: string;
  tenantId?: string;
}

const storage = new AsyncLocalStorage<TraceContext>();

export function runWithTrace<T>(ctx: TraceContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

export function currentTrace(): TraceContext | undefined {
  return storage.getStore();
}

export function currentCorrelationId(): string | undefined {
  return storage.getStore()?.correlationId;
}
