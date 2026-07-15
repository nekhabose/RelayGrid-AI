-- RelayGrid AI — Phase 1 freight schema (broker-side load coverage).
-- Adds loads, carriers, availability, negotiations, reservations, bookings, rate
-- confirmations, and the human-review queue. Every table is tenant-owned and
-- carries a version for optimistic locking (spec §18.4). The single most
-- important line in this file is the UNIQUE constraint on bookings
-- (tenant_id, availability_id) — the database-level guarantee that one truck can
-- be booked at most once (spec §45.2), backing the application reservation lock.

-- ---------------------------------------------------------------------------
-- Carriers (spec §10)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS carriers (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL,
  legal_name         text NOT NULL,
  mc_number          text NOT NULL,
  dot_number         text NOT NULL DEFAULT '',
  status             text NOT NULL DEFAULT 'prospect',
  equipment_types    jsonb NOT NULL DEFAULT '[]',
  operating_states   jsonb NOT NULL DEFAULT '[]',
  fleet_size         integer NOT NULL DEFAULT 1,
  contacts           jsonb NOT NULL DEFAULT '[]',
  on_time_pickup     numeric NOT NULL DEFAULT 0.9,
  on_time_delivery   numeric NOT NULL DEFAULT 0.9,
  acceptance_rate    numeric NOT NULL DEFAULT 0.5,
  risk_score         numeric NOT NULL DEFAULT 0.1,
  preferred          boolean NOT NULL DEFAULT false,
  blocked            boolean NOT NULL DEFAULT false,
  created_by         text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  version            integer NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS carriers_tenant_idx ON carriers (tenant_id);
CREATE UNIQUE INDEX IF NOT EXISTS carriers_tenant_mc_idx ON carriers (tenant_id, mc_number);

-- ---------------------------------------------------------------------------
-- Loads (spec §11)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS loads (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL,
  reference      text NOT NULL,
  status         text NOT NULL DEFAULT 'draft',
  source         text NOT NULL,
  equipment      text NOT NULL,
  commodity      text NOT NULL,
  weight_lbs     integer NOT NULL,
  hazmat         boolean NOT NULL DEFAULT false,
  team_required  boolean NOT NULL DEFAULT false,
  pickup         jsonb NOT NULL,
  delivery       jsonb NOT NULL,
  pickup_geo     geography(Point, 4326),
  delivery_geo   geography(Point, 4326),
  distance_miles integer NOT NULL DEFAULT 0,
  target_rate_cents integer NOT NULL,
  max_rate_cents    integer NOT NULL,
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  version        integer NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS loads_tenant_idx ON loads (tenant_id);
CREATE INDEX IF NOT EXISTS loads_status_idx ON loads (tenant_id, status);
CREATE INDEX IF NOT EXISTS loads_pickup_geo_idx ON loads USING GIST (pickup_geo);

-- Immutable per-load version history (spec §11.5).
CREATE TABLE IF NOT EXISTS load_revisions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL,
  load_id     uuid NOT NULL,
  version     integer NOT NULL,
  author      text NOT NULL,
  source      text NOT NULL,
  reason      text NOT NULL,
  changes     jsonb NOT NULL DEFAULT '[]',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS load_revisions_load_idx ON load_revisions (tenant_id, load_id);

-- ---------------------------------------------------------------------------
-- Truck availability (spec §12)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS truck_availability (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL,
  carrier_id         uuid NOT NULL,
  equipment          text NOT NULL,
  origin_city        text NOT NULL,
  origin_state       text NOT NULL,
  origin_geo         geography(Point, 4326),
  destination_state  text,
  available_from     timestamptz NOT NULL,
  available_until    timestamptz NOT NULL,
  status             text NOT NULL DEFAULT 'available',
  posted_at          timestamptz NOT NULL,
  expires_at         timestamptz NOT NULL,
  version            integer NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS availability_tenant_idx ON truck_availability (tenant_id);
CREATE INDEX IF NOT EXISTS availability_geo_idx ON truck_availability USING GIST (origin_geo);

-- ---------------------------------------------------------------------------
-- Negotiations (spec §18)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS negotiations (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL,
  load_id           uuid NOT NULL,
  availability_id   uuid NOT NULL,
  status            text NOT NULL DEFAULT 'not_started',
  round             integer NOT NULL DEFAULT 0,
  last_offer_cents  integer NOT NULL DEFAULT 0,
  last_ask_cents    integer,
  created_at        timestamptz NOT NULL DEFAULT now(),
  version           integer NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS negotiations_tenant_idx ON negotiations (tenant_id);

-- ---------------------------------------------------------------------------
-- Reservations (spec §19.2) — the exclusive truck lock.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reservations (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL,
  load_id           uuid NOT NULL,
  carrier_id        uuid NOT NULL,
  availability_id   uuid NOT NULL,
  agreed_rate_cents integer NOT NULL,
  status            text NOT NULL DEFAULT 'active',
  exclusive         boolean NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS reservations_tenant_idx ON reservations (tenant_id);
-- At most one ACTIVE reservation per truck (partial unique index).
CREATE UNIQUE INDEX IF NOT EXISTS reservations_active_truck_idx
  ON reservations (tenant_id, availability_id)
  WHERE status = 'active';

-- ---------------------------------------------------------------------------
-- Bookings (spec §19) — the double-booking guarantee (spec §45.2).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bookings (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL,
  load_id               uuid NOT NULL,
  carrier_id            uuid NOT NULL,
  availability_id       uuid NOT NULL,
  reservation_id        uuid NOT NULL,
  agreed_rate_cents     integer NOT NULL,
  rate_confirmation_id  uuid NOT NULL,
  confirmed_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bookings_tenant_idx ON bookings (tenant_id);
-- THE guarantee: one truck can be booked at most once.
CREATE UNIQUE INDEX IF NOT EXISTS bookings_unique_truck_idx
  ON bookings (tenant_id, availability_id);
-- A load is covered by at most one booking.
CREATE UNIQUE INDEX IF NOT EXISTS bookings_unique_load_idx
  ON bookings (tenant_id, load_id);

CREATE TABLE IF NOT EXISTS rate_confirmations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL,
  load_id       uuid NOT NULL,
  document      jsonb NOT NULL,
  accepted_via  text NOT NULL DEFAULT 'pending',
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rate_confirmations_tenant_idx ON rate_confirmations (tenant_id);

-- ---------------------------------------------------------------------------
-- Human review / approval queue (spec §24.3)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS review_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL,
  kind          text NOT NULL,
  load_id       uuid NOT NULL,
  triggers      jsonb NOT NULL DEFAULT '[]',
  status        text NOT NULL DEFAULT 'pending',
  context       jsonb NOT NULL DEFAULT '{}',
  requested_at  timestamptz NOT NULL DEFAULT now(),
  decided_at    timestamptz,
  decided_by    text
);
CREATE INDEX IF NOT EXISTS review_requests_tenant_idx ON review_requests (tenant_id);
CREATE INDEX IF NOT EXISTS review_requests_status_idx ON review_requests (tenant_id, status);

-- Broker operational + agent config (spec §9.2, §9.4).
CREATE TABLE IF NOT EXISTS broker_configs (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                 uuid NOT NULL,
  legal_name                text NOT NULL,
  max_rate_cents            integer NOT NULL,
  min_margin_cents          integer NOT NULL DEFAULT 0,
  approval_threshold_cents  integer NOT NULL,
  preferred_carrier_ids     jsonb NOT NULL DEFAULT '[]',
  blocked_carrier_ids       jsonb NOT NULL DEFAULT '[]',
  voice_enabled             boolean NOT NULL DEFAULT true,
  disclosure_required       boolean NOT NULL DEFAULT true,
  max_autonomous_neg_cents  integer NOT NULL,
  business_hours            jsonb NOT NULL DEFAULT '{}',
  freshness_max_age_ms      bigint NOT NULL DEFAULT 14400000,
  version                   integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS broker_configs_tenant_idx ON broker_configs (tenant_id);

-- ---------------------------------------------------------------------------
-- Row-level security for every new tenant-owned table (spec §4.6).
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'carriers','loads','load_revisions','truck_availability','negotiations',
    'reservations','bookings','rate_confirmations','review_requests','broker_configs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I_tenant_isolation ON %I USING (tenant_id = current_setting(''app.tenant_id'', true)::uuid)',
      t, t
    );
  END LOOP;
END $$;
