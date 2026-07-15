import { StateMachine } from './state-machine';

/** Load lifecycle statuses (spec §11.4). */
export const LOAD_STATUSES = [
  'draft',
  'validating',
  'open',
  'matching',
  'sourcing',
  'negotiating',
  'reserved',
  'booked',
  'dispatched',
  'in_transit',
  'delivered',
  'closed',
  'cancelled',
  'failed',
  'requires_review',
] as const;

export type LoadStatus = (typeof LOAD_STATUSES)[number];

/**
 * Legal load transitions. Encoded once here and reused by the loads module in
 * Phase 1; defined in Phase 0 to prove the state-machine pattern end to end.
 * `cancelled`, `failed`, and `requires_review` are reachable from most active
 * states; terminal states have no outgoing transitions.
 */
export const loadStateMachine = new StateMachine<LoadStatus>({
  draft: ['validating', 'cancelled'],
  validating: ['open', 'failed', 'requires_review'],
  open: ['matching', 'cancelled', 'requires_review'],
  matching: ['sourcing', 'open', 'cancelled', 'requires_review'],
  sourcing: ['negotiating', 'matching', 'cancelled', 'requires_review'],
  negotiating: ['reserved', 'sourcing', 'cancelled', 'requires_review'],
  reserved: ['booked', 'sourcing', 'cancelled', 'requires_review'],
  booked: ['dispatched', 'cancelled', 'requires_review'],
  dispatched: ['in_transit', 'requires_review'],
  in_transit: ['delivered', 'requires_review'],
  delivered: ['closed', 'requires_review'],
  closed: [],
  cancelled: [],
  failed: ['validating'],
  requires_review: ['open', 'sourcing', 'negotiating', 'cancelled'],
});
