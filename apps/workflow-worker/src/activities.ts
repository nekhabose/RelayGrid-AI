/**
 * Activities are the only place workflows may perform side effects (I/O, calls
 * to domain services). They must be idempotent (spec §27.2) because Temporal may
 * retry them after failures. Phase 0 ships a trivial activity; Phase 1 activities
 * call the real domain services (validate load, reserve carrier, ...).
 */
export async function recordPingHandled(input: {
  pingId: string;
}): Promise<{ pingId: string; handledAt: string }> {
  return { pingId: input.pingId, handledAt: new Date().toISOString() };
}
