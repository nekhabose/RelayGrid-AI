# RelayGrid infrastructure (Terraform)

Provisions the managed dependencies for a RelayGrid environment (Workstream
G0.4): RLS-enforced Postgres (RDS + PostGIS), Redis (ElastiCache) for
distributed rate limiting, an SQS queue + DLQ for the transactional-outbox relay
(wired in Phase G1), and Secrets Manager for connection strings and keys.

## Usage

```bash
cd infra/terraform
terraform init                          # configure the S3 backend first
terraform workspace select staging      # or: new staging
terraform apply \
  -var environment=staging \
  -var vpc_id=vpc-xxxx \
  -var 'private_subnet_ids=["subnet-a","subnet-b"]' \
  -var app_security_group_id=sg-xxxx
```

After `apply`:

1. Run the schema migrations against the new database — `DATABASE_URL=... pnpm db:migrate`
   (creates tables, RLS policies, and the `relaygrid_app` role).
2. Create the API login role — `ADMIN_DATABASE_URL=... APP_DB_PASSWORD=... bash scripts/create-app-role.sh`.
3. Point the service `DATABASE_URL` at `relaygrid_api` (a NON-superuser member of
   `relaygrid_app`) so row-level security is actually enforced.

## Scope

This is the G0 reference skeleton. Multi-region DR, autoscaling, backups/PITR
tuning, and full observability wiring are hardened in Phase G4.
