# RelayGrid AI — managed dependency provisioning (Workstream G0.4).
# Declares the infrastructure the platform depends on so environments are
# reproducible and reviewable, rather than hand-clicked. Kept provider-agnostic
# at the module boundary; the reference implementation targets AWS.

terraform {
  required_version = ">= 1.6.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }

  # Configure remote state per environment (S3 + DynamoDB lock) before `apply`.
  # backend "s3" {}
}

provider "aws" {
  region = var.region
  default_tags {
    tags = {
      Project     = "relaygrid-ai"
      Environment = var.environment
      ManagedBy   = "terraform"
    }
  }
}
