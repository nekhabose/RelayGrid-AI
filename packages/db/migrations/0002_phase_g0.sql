-- RelayGrid AI — Phase G0 durable persistence for every business aggregate.
--
-- Remediation §3.1 / Workstream G0.1. Until this migration, only `pings` had a
-- durable path; ~25 aggregates lived in in-memory Maps and vanished on restart.
--
-- Persistence convention (G0.1): each aggregate is stored as a document —
-- `(id, tenant_id, version, data jsonb, created_at, updated_at)`. `id` is `text`
-- because aggregate identity is not always a UUID — lane stats use a composite
-- business key (e.g. `IL-TX-dry_van`), TMS links key on an external id, and
-- lookups may carry arbitrary path params — matching the string-keyed in-memory
-- stores exactly. `tenant_id` and `version` are promoted to real columns so that:
--   * row-level security isolates tenants at the database layer (spec §4.6), and
--   * optimistic concurrency is enforced by `UPDATE ... WHERE version = $` (spec §18.4).
-- The aggregate body lives in `data`, letting one generic adapter (PgStore /
-- PgRepository) serve every aggregate with behaviour identical to the in-memory
-- stores, so no service or domain code changes.
--
-- The Phase-1 aggregate tables loads / carriers / truck_availability /
-- broker_configs / review_requests were created with typed columns in 0001 but
-- never had a repository reading them (only `pings` did). They are re-created here
-- in the document shape. bookings + reservations KEEP their typed columns and
-- UNIQUE constraints from 0001 — that is where the double-booking guarantee lives
-- (spec §45.2), consumed by PgBookingStore. Geospatial columns/indexes on the
-- dropped tables are re-introduced with real geocoding in Phase G2 (§13).

-- ---------------------------------------------------------------------------
-- Replace the unused typed Phase-1 aggregate tables with the document shape.
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS loads CASCADE;
DROP TABLE IF EXISTS carriers CASCADE;
DROP TABLE IF EXISTS truck_availability CASCADE;
DROP TABLE IF EXISTS broker_configs CASCADE;
DROP TABLE IF EXISTS review_requests CASCADE;

-- ---------------------------------------------------------------------------
-- Document-store tables for every tenant-owned aggregate (spec §28.2).
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
  doc_tables text[] := ARRAY[
    -- Phase 1 (re-created in document shape)
    'loads','carriers','truck_availability','broker_configs','review_requests',
    -- Phase 2 — TMS, tracking, documents, email
    'integrations','integration_calls','tms_links','shipments','tracking_events',
    'exception_cases','documents','emails',
    -- Phase 3 — carrier dispatcher side
    'drivers','carrier_preferences','messages','carrier_offers','appointments',
    -- Phase 4 — two-sided marketplace
    'fraud_cases','carrier_relationships','lane_stats',
    -- Phase 5 — enterprise platform
    'idp_configs','managed_users','custom_roles','tenant_key_rings','sla_targets'
  ];
BEGIN
  FOREACH t IN ARRAY doc_tables
  LOOP
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS %I (
         id          text PRIMARY KEY,
         tenant_id   uuid NOT NULL,
         version     integer NOT NULL DEFAULT 1,
         data        jsonb NOT NULL,
         created_at  timestamptz NOT NULL DEFAULT now(),
         updated_at  timestamptz NOT NULL DEFAULT now()
       )', t);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I (tenant_id)', t || '_tenant_idx', t);

    -- Row-level security: isolation holds at the database independent of
    -- application query correctness (spec §4.6). Mirrors 0000/0001.
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I_tenant_isolation ON %I USING (tenant_id = current_setting(''app.tenant_id'', true)::uuid)',
      t, t
    );
  END LOOP;
END $$;
