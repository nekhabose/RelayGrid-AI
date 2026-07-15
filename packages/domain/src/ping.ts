import type { TenantOwned } from '@relaygrid/contracts';

/**
 * Ping — the Phase 0 reference aggregate. It is deliberately trivial: its only
 * purpose is to give the hello-world flow (auth → policy → domain → repo → event
 * → workflow → audit) a real, tenant-owned entity to create and persist. Phase 1
 * replaces it with Load, Carrier, etc.
 */
export interface Ping extends TenantOwned {
  id: string;
  tenantId: string;
  message: string;
  createdBy: string;
  createdAt: string;
}

export function createPing(input: {
  id: string;
  tenantId: string;
  message: string;
  createdBy: string;
  createdAt: string;
}): Ping {
  const message = input.message.trim();
  if (message.length === 0) {
    throw new Error('Ping message must not be empty');
  }
  if (message.length > 500) {
    throw new Error('Ping message must be 500 characters or fewer');
  }
  return { ...input, message };
}
