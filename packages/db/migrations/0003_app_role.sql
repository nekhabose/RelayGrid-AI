-- RelayGrid AI — Phase G0 application role (Workstream G0.1 / spec §4.6).
--
-- Row-level security is ONLY enforced against roles that are neither superusers
-- nor BYPASSRLS. The official Postgres images make POSTGRES_USER a superuser, so
-- if the API connected as that role every RLS policy in 0000–0002 would be
-- silently bypassed. This migration creates a dedicated, least-privilege role
-- `relaygrid_app` (NOLOGIN, NOSUPERUSER, NOBYPASSRLS) that owns the runtime DML
-- surface. Deployments create a LOGIN user that is a member of this role and
-- point DATABASE_URL at it (see README "Database roles & RLS").

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'relaygrid_app') THEN
    CREATE ROLE relaygrid_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO relaygrid_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO relaygrid_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO relaygrid_app;

-- Future tables (later migrations) inherit the same grants automatically.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO relaygrid_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO relaygrid_app;
