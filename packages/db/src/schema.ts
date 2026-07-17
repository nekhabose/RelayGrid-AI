import {
  pgTable,
  text,
  timestamp,
  integer,
  bigint,
  numeric,
  boolean,
  jsonb,
  uuid,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

/**
 * Core transactional schema (spec §28.2). Every tenant-owned table carries a
 * non-null `tenant_id`; row-level security policies (see migrations/0000_init.sql)
 * enforce isolation at the database layer as a belt-and-suspenders complement to
 * application-level scoping.
 */

export const organizations = pgTable('organizations', {
  id: uuid('id').primaryKey().defaultRandom(),
  type: text('type').notNull(), // freight_brokerage | motor_carrier | shipper | ...
  legalName: text('legal_name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull(),
    email: text('email').notNull(),
    displayName: text('display_name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ tenantIdx: index('users_tenant_idx').on(t.tenantId) }),
);

export const memberships = pgTable(
  'memberships',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull(),
    userId: uuid('user_id').notNull(),
    role: text('role').notNull(),
  },
  (t) => ({ tenantIdx: index('memberships_tenant_idx').on(t.tenantId) }),
);

/** Immutable audit log (spec §8.6). Append-only; never updated or deleted. */
export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull(),
    correlationId: text('correlation_id').notNull(),
    actorId: text('actor_id').notNull(),
    actorType: text('actor_type').notNull(),
    action: text('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id'),
    outcome: text('outcome').notNull(),
    reason: text('reason'),
    metadata: jsonb('metadata').notNull().default({}),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ tenantIdx: index('audit_tenant_idx').on(t.tenantId) }),
);

/** Transactional outbox (spec §28.4, §30). */
export const outbox = pgTable(
  'outbox',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull(),
    eventType: text('event_type').notNull(),
    envelope: jsonb('envelope').notNull(),
    status: text('status').notNull().default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ statusIdx: index('outbox_status_idx').on(t.status) }),
);

/** Idempotency keys (spec §18.4, §26.5): unique per (tenant, key). */
export const idempotencyKeys = pgTable('idempotency_keys', {
  tenantId: uuid('tenant_id').notNull(),
  key: text('key').notNull(),
  resultJson: jsonb('result_json'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Phase 0 reference aggregate. Replaced by Load/Carrier/etc. in Phase 1. */
export const pings = pgTable(
  'pings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull(),
    message: text('message').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ tenantIdx: index('pings_tenant_idx').on(t.tenantId) }),
);

// Phase 1 geospatial matching (spec §28.1 PostGIS). The `geography` columns are
// added via raw SQL in the migration since drizzle-orm has no native PostGIS
// column type yet.
export const loadStopsPlaceholder = pgTable('load_stops', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  loadId: uuid('load_id').notNull(),
  kind: text('kind').notNull(), // pickup | delivery
  addressJson: jsonb('address_json').notNull(),
  version: integer('version').notNull().default(0),
});

// ---------------------------------------------------------------------------
// Phase 1 freight tables (spec §10–§19). Full DDL incl. RLS lives in
// migrations/0001_phase1_freight.sql; these definitions keep the schema
// type-safe and self-documenting.
// ---------------------------------------------------------------------------

export const carriers = pgTable(
  'carriers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull(),
    legalName: text('legal_name').notNull(),
    mcNumber: text('mc_number').notNull(),
    dotNumber: text('dot_number').notNull().default(''),
    status: text('status').notNull().default('prospect'),
    equipmentTypes: jsonb('equipment_types').notNull().default([]),
    operatingStates: jsonb('operating_states').notNull().default([]),
    fleetSize: integer('fleet_size').notNull().default(1),
    contacts: jsonb('contacts').notNull().default([]),
    riskScore: numeric('risk_score').notNull().default('0.1'),
    preferred: boolean('preferred').notNull().default(false),
    blocked: boolean('blocked').notNull().default(false),
    createdBy: text('created_by').notNull(),
    version: integer('version').notNull().default(1),
  },
  (t) => ({ mcIdx: uniqueIndex('carriers_tenant_mc_idx').on(t.tenantId, t.mcNumber) }),
);

export const loads = pgTable(
  'loads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull(),
    reference: text('reference').notNull(),
    status: text('status').notNull().default('draft'),
    source: text('source').notNull(),
    equipment: text('equipment').notNull(),
    commodity: text('commodity').notNull(),
    weightLbs: integer('weight_lbs').notNull(),
    hazmat: boolean('hazmat').notNull().default(false),
    teamRequired: boolean('team_required').notNull().default(false),
    pickup: jsonb('pickup').notNull(),
    delivery: jsonb('delivery').notNull(),
    distanceMiles: integer('distance_miles').notNull().default(0),
    targetRateCents: integer('target_rate_cents').notNull(),
    maxRateCents: integer('max_rate_cents').notNull(),
    createdBy: text('created_by').notNull(),
    version: integer('version').notNull().default(1),
  },
  (t) => ({ statusIdx: index('loads_status_idx').on(t.tenantId, t.status) }),
);

export const truckAvailability = pgTable(
  'truck_availability',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull(),
    carrierId: uuid('carrier_id').notNull(),
    equipment: text('equipment').notNull(),
    originCity: text('origin_city').notNull(),
    originState: text('origin_state').notNull(),
    destinationState: text('destination_state'),
    availableFrom: timestamp('available_from', { withTimezone: true }).notNull(),
    availableUntil: timestamp('available_until', { withTimezone: true }).notNull(),
    status: text('status').notNull().default('available'),
    postedAt: timestamp('posted_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    version: integer('version').notNull().default(1),
  },
  (t) => ({ tenantIdx: index('availability_tenant_idx').on(t.tenantId) }),
);

/**
 * Carrier voice calls (use case 1, spec §15). Durable record of each outbound
 * availability call and its schema-validated extraction. Runtime persistence is
 * the document-store shape (see migrations/0007); these typed columns document
 * the queryable projection.
 */
export const carrierCalls = pgTable(
  'carrier_calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull(),
    loadId: uuid('load_id').notNull(),
    carrierId: uuid('carrier_id').notNull(),
    availabilityId: uuid('availability_id'),
    purpose: text('purpose').notNull().default('availability'),
    status: text('status').notNull().default('initiated'),
    correlationId: text('correlation_id').notNull(),
    providerCallId: text('provider_call_id'),
    outcome: text('outcome'),
    extraction: jsonb('extraction'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
  },
  (t) => ({
    tenantIdx: index('carrier_calls_tenant_idx').on(t.tenantId),
    correlationIdx: index('carrier_calls_correlation_idx').on(t.tenantId, t.correlationId),
  }),
);

/** Bookings carry the double-booking guarantee: unique per (tenant, truck). */
export const bookings = pgTable(
  'bookings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull(),
    loadId: uuid('load_id').notNull(),
    carrierId: uuid('carrier_id').notNull(),
    availabilityId: uuid('availability_id').notNull(),
    reservationId: uuid('reservation_id').notNull(),
    agreedRateCents: integer('agreed_rate_cents').notNull(),
    rateConfirmationId: uuid('rate_confirmation_id').notNull(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uniqueTruck: uniqueIndex('bookings_unique_truck_idx').on(t.tenantId, t.availabilityId),
    uniqueLoad: uniqueIndex('bookings_unique_load_idx').on(t.tenantId, t.loadId),
  }),
);

export const reservations = pgTable(
  'reservations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull(),
    loadId: uuid('load_id').notNull(),
    carrierId: uuid('carrier_id').notNull(),
    availabilityId: uuid('availability_id').notNull(),
    agreedRateCents: integer('agreed_rate_cents').notNull(),
    status: text('status').notNull().default('active'),
    exclusive: boolean('exclusive').notNull().default(true),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => ({ tenantIdx: index('reservations_tenant_idx').on(t.tenantId) }),
);

export const reviewRequests = pgTable(
  'review_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull(),
    kind: text('kind').notNull(),
    loadId: uuid('load_id').notNull(),
    triggers: jsonb('triggers').notNull().default([]),
    status: text('status').notNull().default('pending'),
    context: jsonb('context').notNull().default({}),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decidedBy: text('decided_by'),
  },
  (t) => ({ statusIdx: index('review_requests_status_idx').on(t.tenantId, t.status) }),
);

export const brokerConfigs = pgTable('broker_configs', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  legalName: text('legal_name').notNull(),
  maxRateCents: integer('max_rate_cents').notNull(),
  minMarginCents: integer('min_margin_cents').notNull().default(0),
  approvalThresholdCents: integer('approval_threshold_cents').notNull(),
  maxAutonomousNegCents: integer('max_autonomous_neg_cents').notNull(),
  businessHours: jsonb('business_hours').notNull().default({}),
  freshnessMaxAgeMs: bigint('freshness_max_age_ms', { mode: 'number' }).notNull().default(14_400_000),
  version: integer('version').notNull().default(1),
});
