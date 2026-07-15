variable "region" {
  description = "AWS region for the environment."
  type        = string
  default     = "us-east-1"
}

variable "environment" {
  description = "Environment name (staging | production)."
  type        = string
  default     = "staging"
}

variable "vpc_id" {
  description = "VPC the managed dependencies are provisioned into."
  type        = string
}

variable "private_subnet_ids" {
  description = "Private subnets for RDS / ElastiCache."
  type        = list(string)
}

variable "app_security_group_id" {
  description = "Security group of the API/worker compute, allowed to reach the datastores."
  type        = string
}

variable "postgres_instance_class" {
  description = "RDS instance class for Postgres."
  type        = string
  default     = "db.t4g.medium"
}

variable "postgres_allocated_storage" {
  description = "RDS allocated storage (GiB)."
  type        = number
  default     = 50
}

variable "redis_node_type" {
  description = "ElastiCache node type for the rate-limit / cache Redis."
  type        = string
  default     = "cache.t4g.small"
}
