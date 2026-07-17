-- RelayGrid AI — Use Case 1: carrier availability calls.
-- Adds the durable record of every outbound voice call to a carrier. Uses the
-- same document-store shape as the other aggregates (see 0002_phase_g0.sql):
-- (id, tenant_id, version, data jsonb, created_at, updated_at), with the aggregate
-- body — including the schema-validated call extraction — living in `data`.
-- Row-level security enforces tenant isolation at the database layer, matching
-- every other aggregate table.

CREATE TABLE IF NOT EXISTS carrier_calls (
  id          text PRIMARY KEY,
  tenant_id   uuid NOT NULL,
  version     integer NOT NULL DEFAULT 1,
  data        jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS carrier_calls_tenant_idx ON carrier_calls (tenant_id);
-- Settling a call resolves it by its correlation id (the webhook key), so index it.
CREATE INDEX IF NOT EXISTS carrier_calls_correlation_idx
  ON carrier_calls ((data ->> 'correlationId'));

ALTER TABLE carrier_calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE carrier_calls FORCE ROW LEVEL SECURITY;
CREATE POLICY carrier_calls_tenant_isolation ON carrier_calls
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid);
