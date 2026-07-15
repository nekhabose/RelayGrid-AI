-- RelayGrid AI — Phase 0 initial schema.
-- Establishes core identity/audit/outbox tables, the reference `pings` table,
-- PostGIS for Phase 1 geospatial matching, and row-level security enforcing
-- tenant isolation (spec §4.6, §28).

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ---------------------------------------------------------------------------
-- Identity
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS organizations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type        text NOT NULL,
  legal_name  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL,
  email         text NOT NULL,
  display_name  text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS users_tenant_idx ON users (tenant_id);
CREATE UNIQUE INDEX IF NOT EXISTS users_tenant_email_idx ON users (tenant_id, email);

CREATE TABLE IF NOT EXISTS memberships (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL,
  user_id    uuid NOT NULL,
  role       text NOT NULL
);
CREATE INDEX IF NOT EXISTS memberships_tenant_idx ON memberships (tenant_id);

-- ---------------------------------------------------------------------------
-- Audit (append-only), outbox, idempotency
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS audit_log (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL,
  correlation_id text NOT NULL,
  actor_id       text NOT NULL,
  actor_type     text NOT NULL,
  action         text NOT NULL,
  resource_type  text NOT NULL,
  resource_id    text,
  outcome        text NOT NULL,
  reason         text,
  metadata       jsonb NOT NULL DEFAULT '{}',
  occurred_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_tenant_idx ON audit_log (tenant_id);

CREATE TABLE IF NOT EXISTS outbox (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL,
  event_type  text NOT NULL,
  envelope    jsonb NOT NULL,
  status      text NOT NULL DEFAULT 'pending',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS outbox_status_idx ON outbox (status);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  tenant_id   uuid NOT NULL,
  key         text NOT NULL,
  result_json jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key)
);

-- ---------------------------------------------------------------------------
-- Reference aggregate (Phase 0)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL,
  message     text NOT NULL,
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pings_tenant_idx ON pings (tenant_id);

-- Phase 1 groundwork: geospatial stop table (spec §28.1 PostGIS).
CREATE TABLE IF NOT EXISTS load_stops (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL,
  load_id      uuid NOT NULL,
  kind         text NOT NULL,
  address_json jsonb NOT NULL,
  location     geography(Point, 4326),
  version      integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS load_stops_geo_idx ON load_stops USING GIST (location);

-- ---------------------------------------------------------------------------
-- Row-level security: every tenant-owned table is isolated by app.tenant_id,
-- set per-transaction by withTenantTransaction(). Isolation therefore holds at
-- the database layer independent of application query correctness.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users','memberships','audit_log','outbox','idempotency_keys','pings','load_stops']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I_tenant_isolation ON %I USING (tenant_id = current_setting(''app.tenant_id'', true)::uuid)',
      t, t
    );
  END LOOP;
END $$;
