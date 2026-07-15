output "postgres_endpoint" {
  description = "RDS Postgres endpoint (host:port)."
  value       = aws_db_instance.postgres.endpoint
}

output "redis_endpoint" {
  description = "ElastiCache Redis primary endpoint."
  value       = aws_elasticache_cluster.redis.cache_nodes[0].address
}

output "events_queue_url" {
  description = "SQS queue URL for the outbox relay (Phase G1)."
  value       = aws_sqs_queue.events.url
}

output "app_secret_arn" {
  description = "Secrets Manager ARN holding the application connection strings."
  value       = aws_secretsmanager_secret.app.arn
}
