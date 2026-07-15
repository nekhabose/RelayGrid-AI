#!/usr/bin/env bash
# Create the least-privilege login role the API connects as (Workstream G0.1).
#
# Row-level security is only enforced against a NON-superuser, non-BYPASSRLS role.
# Migration 0003 creates the `relaygrid_app` group role + grants; this adds a
# LOGIN member for the running service. Run AFTER `pnpm db:migrate`, as a DB
# superuser, e.g.:
#
#   ADMIN_DATABASE_URL=postgres://postgres:postgres@localhost:5432/relaygrid \
#   APP_DB_PASSWORD=change-me bash scripts/create-app-role.sh
#
# Then point the API's DATABASE_URL at postgres://relaygrid_api:<pw>@host/db.
set -euo pipefail

ADMIN_URL="${ADMIN_DATABASE_URL:?set ADMIN_DATABASE_URL to a superuser connection string}"
APP_USER="${APP_DB_USER:-relaygrid_api}"
APP_PASSWORD="${APP_DB_PASSWORD:?set APP_DB_PASSWORD}"

psql "$ADMIN_URL" -v ON_ERROR_STOP=1 \
  -c "DO \$\$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_USER}') THEN
          CREATE ROLE ${APP_USER} LOGIN PASSWORD '${APP_PASSWORD}'
            NOSUPERUSER NOBYPASSRLS IN ROLE relaygrid_app;
        ELSE
          ALTER ROLE ${APP_USER} WITH LOGIN PASSWORD '${APP_PASSWORD}' NOSUPERUSER NOBYPASSRLS;
        END IF;
      END \$\$;" \
  -c "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO relaygrid_app;"

echo "app login role '${APP_USER}' ready (member of relaygrid_app; RLS enforced)"
