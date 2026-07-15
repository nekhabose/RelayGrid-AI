import { z } from 'zod';

/**
 * Immutable audit record (spec §8.6, §18.5, §26.1). Every authz decision,
 * agent action, tool call, and state change writes one of these.
 */
export const AuditRecordSchema = z.object({
  id: z.string().min(1),
  tenantId: z.string().min(1),
  correlationId: z.string().min(1),
  actorId: z.string().min(1),
  actorType: z.enum(['user', 'system', 'agent']),
  action: z.string().min(1),
  resourceType: z.string().min(1),
  resourceId: z.string().nullable(),
  outcome: z.enum(['success', 'failure', 'denied']),
  reason: z.string().nullable(),
  metadata: z.record(z.unknown()).default({}),
  occurredAt: z.string().datetime(),
});

export type AuditRecord = z.infer<typeof AuditRecordSchema>;
