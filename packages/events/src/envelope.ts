import {
  EventEnvelopeSchema,
  type Clock,
  type EventEnvelope,
  type IdGenerator,
  type RequestContext,
} from '@relaygrid/contracts';

/**
 * Build and validate an event envelope (spec §30.2). `causationId` links this
 * event to the command/event that caused it; `correlationId` groups an entire
 * transaction across modules and channels.
 */
export function buildEnvelope(
  ids: IdGenerator,
  clock: Clock,
  input: {
    ctx: RequestContext;
    type: string;
    aggregateId: string;
    aggregateType: string;
    payload: Record<string, unknown>;
    causationId?: string | null;
    version?: number;
    schemaVersion?: number;
  },
): EventEnvelope {
  const envelope: EventEnvelope = {
    id: ids.uuid(),
    type: input.type,
    version: input.version ?? 0,
    tenantId: input.ctx.tenantId,
    aggregateId: input.aggregateId,
    aggregateType: input.aggregateType,
    occurredAt: clock.now().toISOString(),
    correlationId: input.ctx.correlationId,
    causationId: input.causationId ?? null,
    actor: { type: input.ctx.actorType, id: input.ctx.userId },
    payload: input.payload,
    schemaVersion: input.schemaVersion ?? 1,
  };
  // Fail fast on malformed events rather than poisoning the bus.
  return EventEnvelopeSchema.parse(envelope);
}
