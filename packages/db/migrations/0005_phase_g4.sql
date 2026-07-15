-- RelayGrid AI — Phase G4: observability, resilience & compliance hardening.
--
-- Remediation §3.7 + Phase G4 workstreams. Three durable concerns land here:
--
--   1. Immutable audit log (spec §8.6). The `audit_log` table (0000) had zero
--      writers and, despite being called "append-only," offered no DB-level
--      immutability. `PgAuditSink` now appends to it; this migration makes the
--      rows physically immutable — a BEFORE UPDATE/DELETE trigger rejects any
--      mutation (defends even the table owner), and UPDATE/DELETE are REVOKEd
--      from the runtime role. A time-ordered index serves compliance queries.
--
--   2. DR drill ledger (spec §33.4). Disaster-recovery readiness was self-
--      reported; the `dr_drills` document table records each *measured* game-day
--      drill (RPO/RTO observed, healthy regions) so `assessDrReadiness` reads a
--      real, durable observation instead of a caller-supplied one.
--
-- All new tenant-owned tables are RLS-isolated, matching 0000–0002.

-- ---------------------------------------------------------------------------
-- 1. Immutable audit log
-- ---------------------------------------------------------------------------

-- Time-ordered read path for the compliance report (PgAuditQuery).
CREATE INDEX IF NOT EXISTS audit_log_occurred_idx ON audit_log (tenant_id, occurred_at);

CREATE OR REPLACE FUNCTION relaygrid_reject_audit_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only (spec §8.6): % is not permitted', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'audit_log_immutable'
  ) THEN
    CREATE TRIGGER audit_log_immutable
      BEFORE UPDATE OR DELETE ON audit_log
      FOR EACH ROW EXECUTE FUNCTION relaygrid_reject_audit_mutation();
  END IF;
END $$;

-- Belt-and-braces: the runtime role can INSERT + SELECT audit rows but never
-- UPDATE/DELETE them. The trigger holds even for the table owner; this REVOKE
-- stops the application role from ever attempting a mutation in the first place.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'relaygrid_app') THEN
    REVOKE UPDATE, DELETE ON audit_log FROM relaygrid_app;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. DR drill ledger (document shape, RLS-isolated) — mirrors 0002.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS dr_drills (
  id          text PRIMARY KEY,
  tenant_id   uuid NOT NULL,
  version     integer NOT NULL DEFAULT 1,
  data        jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dr_drills_tenant_idx ON dr_drills (tenant_id);

DO $$
BEGIN
  ALTER TABLE dr_drills ENABLE ROW LEVEL SECURITY;
  ALTER TABLE dr_drills FORCE ROW LEVEL SECURITY;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'dr_drills' AND policyname = 'dr_drills_tenant_isolation'
  ) THEN
    CREATE POLICY dr_drills_tenant_isolation ON dr_drills
      USING (tenant_id = current_setting('app.tenant_id', true)::uuid);
  END IF;
END $$;
