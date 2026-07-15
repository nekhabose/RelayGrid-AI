# Managed dependencies for a RelayGrid environment (Workstream G0.4):
#   - Postgres (RLS-enforced durable state)      → RDS PostgreSQL + PostGIS
#   - Redis    (distributed rate limit / cache)  → ElastiCache
#   - Queue    (transactional-outbox relay, G1)  → SQS (+ DLQ)
#   - Secrets  (DB creds, JWT/KMS keys, G0.3)    → Secrets Manager
#
# This is the reference skeleton the G0 plan calls for. Sizing/HA/observability
# are hardened in Phase G4; the shape here is what the pipeline provisions.

locals {
  name = "relaygrid-${var.environment}"
}

# ---------------------------------------------------------------------------
# Postgres (durable, tenant-isolated state)
# ---------------------------------------------------------------------------
resource "random_password" "postgres" {
  length  = 32
  special = false
}

resource "aws_db_subnet_group" "postgres" {
  name       = "${local.name}-pg"
  subnet_ids = var.private_subnet_ids
}

resource "aws_security_group" "postgres" {
  name   = "${local.name}-pg"
  vpc_id = var.vpc_id
  ingress {
    from_port       = 5432
    to_port         = 5432
    protocol        = "tcp"
    security_groups = [var.app_security_group_id]
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_db_instance" "postgres" {
  identifier              = "${local.name}-pg"
  engine                  = "postgres"
  engine_version          = "16"
  instance_class          = var.postgres_instance_class
  allocated_storage       = var.postgres_allocated_storage
  db_name                 = "relaygrid"
  username                = "relaygrid_admin"
  password                = random_password.postgres.result
  db_subnet_group_name    = aws_db_subnet_group.postgres.name
  vpc_security_group_ids  = [aws_security_group.postgres.id]
  storage_encrypted       = true
  multi_az                = var.environment == "production"
  backup_retention_period = 14
  deletion_protection     = var.environment == "production"
  skip_final_snapshot     = var.environment != "production"
  # PostGIS is enabled by the application migrations (CREATE EXTENSION postgis).
}

# ---------------------------------------------------------------------------
# Redis (distributed rate limiting + cache)
# ---------------------------------------------------------------------------
resource "aws_elasticache_subnet_group" "redis" {
  name       = "${local.name}-redis"
  subnet_ids = var.private_subnet_ids
}

resource "aws_elasticache_cluster" "redis" {
  cluster_id           = "${local.name}-redis"
  engine               = "redis"
  node_type            = var.redis_node_type
  num_cache_nodes      = 1
  subnet_group_name    = aws_elasticache_subnet_group.redis.name
  security_group_ids   = [var.app_security_group_id]
}

# ---------------------------------------------------------------------------
# Queue (transactional-outbox relay target — consumed in Phase G1)
# ---------------------------------------------------------------------------
resource "aws_sqs_queue" "events_dlq" {
  name = "${local.name}-events-dlq"
}

resource "aws_sqs_queue" "events" {
  name = "${local.name}-events"
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.events_dlq.arn
    maxReceiveCount     = 5
  })
}

# ---------------------------------------------------------------------------
# Secrets (no plaintext .env in a deployed environment — G0.3)
# ---------------------------------------------------------------------------
resource "aws_secretsmanager_secret" "app" {
  name = "${local.name}-app"
}

resource "aws_secretsmanager_secret_version" "app" {
  secret_id = aws_secretsmanager_secret.app.id
  secret_string = jsonencode({
    DATABASE_URL = "postgres://relaygrid_api:${random_password.postgres.result}@${aws_db_instance.postgres.address}:5432/relaygrid"
    REDIS_URL    = "redis://${aws_elasticache_cluster.redis.cache_nodes[0].address}:6379"
    SQS_QUEUE_URL = aws_sqs_queue.events.url
    # AUTH_JWT_* / KMS key refs are injected out-of-band by the platform operator.
  })
}
