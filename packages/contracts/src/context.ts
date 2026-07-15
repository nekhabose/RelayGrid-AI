import { z } from 'zod';
import { ROLES, type Role } from './permissions';

/**
 * The authenticated, tenant-scoped context that accompanies every request,
 * event, workflow, and audit record (spec §4.6 tenant isolation, §8.6 audit).
 * Every domain operation requires one — there is no ambient/global tenant.
 */
export const RequestContextSchema = z.object({
  tenantId: z.string().min(1),
  userId: z.string().min(1),
  roles: z.array(z.enum(ROLES)).default([]),
  correlationId: z.string().min(1),
  actorType: z.enum(['user', 'system', 'agent']).default('user'),
});

export type RequestContext = {
  tenantId: string;
  userId: string;
  roles: Role[];
  correlationId: string;
  actorType: 'user' | 'system' | 'agent';
};

/** A persisted entity is always owned by exactly one tenant. */
export interface TenantOwned {
  id: string;
  tenantId: string;
}
