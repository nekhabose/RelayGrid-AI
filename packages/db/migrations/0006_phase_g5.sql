-- RelayGrid AI — Phase G5: launch readiness.
--
-- Two durable ledgers back the production cutover, both tenant-owned document
-- tables in the 0002/0005 shape (id/tenant_id/version/data jsonb) and RLS-isolated:
--
--   1. rollouts (progressive delivery). Each canary / blue-green rollout and its
--      observed promote/hold/rollback steps, so the tested rollback path is durable
--      evidence — not a transient in-memory decision.
--
--   2. pilot_provisionings (data migration / backfill). One row per pilot-tenant
--      backfill run (carriers/loads imported through the guarded services), read by
--      the launch-readiness go/no-go to confirm the pilot data is in place.
--
-- New tenant-owned tables are RLS-isolated and granted to the runtime role, matching
-- 0000–0005.

-- ---------------------------------------------------------------------------
-- 1. Progressive-delivery rollout ledger
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS rollouts (
  id          text PRIMARY KEY,
  tenant_id   uuid NOT NULL,
  version     integer NOT NULL DEFAULT 1,
  data        jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rollouts_tenant_idx ON rollouts (tenant_id);

DO $$
BEGIN
  ALTER TABLE rollouts ENABLE ROW LEVEL SECURITY;
  ALTER TABLE rollouts FORCE ROW LEVEL SECURITY;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'rollouts' AND policyname = 'rollouts_tenant_isolation'
  ) THEN
    CREATE POLICY rollouts_tenant_isolation ON rollouts
      USING (tenant_id = current_setting('app.tenant_id', true)::uuid);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Pilot-tenant backfill ledger
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pilot_provisionings (
  id          text PRIMARY KEY,
  tenant_id   uuid NOT NULL,
  version     integer NOT NULL DEFAULT 1,
  data        jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pilot_provisionings_tenant_idx ON pilot_provisionings (tenant_id);

DO $$
BEGIN
  ALTER TABLE pilot_provisionings ENABLE ROW LEVEL SECURITY;
  ALTER TABLE pilot_provisionings FORCE ROW LEVEL SECURITY;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'pilot_provisionings' AND policyname = 'pilot_provisionings_tenant_isolation'
  ) THEN
    CREATE POLICY pilot_provisionings_tenant_isolation ON pilot_provisionings
      USING (tenant_id = current_setting('app.tenant_id', true)::uuid);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Grant runtime DML to the least-privilege app role (belt-and-braces alongside
-- the ALTER DEFAULT PRIVILEGES set in 0003, in case these tables are created by a
-- different owner than the one the default-privilege grant follows).
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'relaygrid_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON rollouts, pilot_provisionings TO relaygrid_app;
  END IF;
END $$;
