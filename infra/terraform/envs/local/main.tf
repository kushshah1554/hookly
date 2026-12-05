# Floci (local AWS emulator): only the queues and the bucket. Compose runs everything else.
# Usage, with Floci running: terraform init && terraform apply
terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.0" }
  }
}

provider "aws" {
  region                      = "us-east-1"
  access_key                  = "test"
  secret_key                  = "test"
  skip_credentials_validation = true
  skip_metadata_api_check     = true
  skip_requesting_account_id  = true
  s3_use_path_style           = true

  endpoints {
    sqs  = "http://localhost:4566"
    s3   = "http://localhost:4566"
    logs = "http://localhost:4566"
    sts  = "http://localhost:4566"
  }
}

# Same names as .env.example and docker-compose.yml, so the apps need no changes.
module "queues" {
  source = "../../modules/queues"
  name   = "hookly-deliveries"
}

module "storage" {
  source      = "../../modules/storage"
  bucket_name = "hookly-payloads"
}

output "queue_url" { value = module.queues.queue_url }
output "bucket_name" { value = module.storage.bucket_name }
