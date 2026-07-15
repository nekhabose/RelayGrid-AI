import { pgTable, text, timestamp, integer, jsonb, uuid, index } from 'drizzle-orm/pg-core';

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

// Reserved for Phase 1 geospatial matching (spec §28.1 PostGIS). The `geography`
// columns are added via raw SQL in the migration since drizzle-orm has no native
// PostGIS column type yet.
export const loadStopsPlaceholder = pgTable('load_stops', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  loadId: uuid('load_id').notNull(),
  kind: text('kind').notNull(), // pickup | delivery
  addressJson: jsonb('address_json').notNull(),
  version: integer('version').notNull().default(0),
});
