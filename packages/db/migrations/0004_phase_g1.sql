-- RelayGrid AI — Phase G1 durable execution & eventing.
--
-- Remediation §3.4 / Workstream G1.2. Turns the dead-code outbox into a working
-- transactional outbox: events are STAGED in the same transaction as the state
-- change (withOutboxTransaction), then a relay drains pending rows to the real
-- broker with retry + dead-lettering. This migration adds the relay bookkeeping
-- columns and the cross-tenant access boundary the relay needs.

-- ---------------------------------------------------------------------------
-- Relay bookkeeping on the existing `outbox` table (created in 0000_init).
--   attempts     — delivery attempts so far (drives backoff + DLQ cutover);
--   available_at — not-before time for the next attempt (exponential backoff);
--   last_error   — most recent broker failure, for operability;
--   sent_at      — set once the row is durably delivered (status='sent');
-- status transitions: pending -> sent | dead (after max attempts).
-- ---------------------------------------------------------------------------
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS attempts     integer NOT NULL DEFAULT 0;
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS available_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS last_error   text;
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS sent_at      timestamptz;

-- The relay drain query is `... WHERE status='pending' AND available_at <= now()
-- ORDER BY created_at FOR UPDATE SKIP LOCKED` — index it so draining stays O(batch)
-- as the sent-history grows.
CREATE INDEX IF NOT EXISTS outbox_pending_idx ON outbox (available_at) WHERE status = 'pending';

-- ---------------------------------------------------------------------------
-- Cross-tenant relay access boundary.
--
-- `outbox` has FORCE ROW LEVEL SECURITY with a per-tenant policy (0000), so a
-- staging INSERT is correctly scoped to the writer's tenant. But the relay must
-- drain EVERY tenant's rows from one connection. Rather than grant BYPASSRLS
-- (which would also expose business tables), we add a second permissive policy
-- that opens `outbox` — and only `outbox` — to members of a dedicated
-- `relaygrid_relay` role. The API's runtime role is NOT a member, so even with
-- raw SQL it can never read another tenant's staged events; only the relay can.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'relaygrid_relay') THEN
    CREATE ROLE relaygrid_relay NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END $$;

-- The relay reads/updates outbox rows; grants flow through relaygrid_app, so a
-- deployment's relay LOGIN role is a member of BOTH relaygrid_app (table DML) and
-- relaygrid_relay (this policy).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'outbox' AND policyname = 'outbox_relay_access'
  ) THEN
    CREATE POLICY outbox_relay_access ON outbox
      USING (pg_has_role(current_user, 'relaygrid_relay', 'MEMBER'));
  END IF;
END $$;
