# Real AWS (Week 4). Same modules as envs/local; only the provider differs.
# Usage: terraform init && terraform apply -var image_tag=<git sha>
terraform {
  required_version = ">= 1.6"
  required_providers {
    aws    = { source = "hashicorp/aws", version = "~> 6.0" }
    random = { source = "hashicorp/random", version = "~> 3.6" }
  }
  # shortcut: local state file; move it to an S3 backend (with locking) once CD or a second person applies.
}

provider "aws" {
  region  = "ap-south-1"
  profile = var.aws_profile
  default_tags {
    tags = { Project = "hookly" }
  }
}

variable "aws_profile" {
  type    = string
  default = "hookly"
}

variable "image_tag" {
  description = "Git SHA of the images in ECR to run."
  type        = string
}

variable "alarm_email" {
  type    = string
  default = ""
}

locals {
  name = "hookly"
}

data "aws_caller_identity" "current" {}

module "network" {
  source = "../../modules/network"
  name   = local.name
  azs    = ["ap-south-1a", "ap-south-1b"]
}

module "queues" {
  source = "../../modules/queues"
  name   = "${local.name}-deliveries"
}

module "storage" {
  source      = "../../modules/storage"
  bucket_name = "${local.name}-payloads-${data.aws_caller_identity.current.account_id}" # bucket names are global
}

module "registry" {
  source = "../../modules/registry"
  name   = local.name
}

module "database" {
  source             = "../../modules/database"
  name               = local.name
  private_subnet_ids = module.network.private_subnet_ids
  security_group_id  = module.network.security_group_ids["database"]
}

module "iam" {
  source     = "../../modules/iam"
  name       = local.name
  queue_arn  = module.queues.queue_arn
  bucket_arn = module.storage.bucket_arn
}

module "monitoring" {
  source      = "../../modules/monitoring"
  name        = local.name
  queue_name  = module.queues.queue_name
  dlq_name    = module.queues.dlq_name
  alarm_email = var.alarm_email
}

module "compute" {
  source                     = "../../modules/compute"
  name                       = local.name
  vpc_id                     = module.network.vpc_id
  public_subnet_ids          = module.network.public_subnet_ids
  security_group_ids         = module.network.security_group_ids
  repository_urls            = module.registry.repository_urls
  log_group_names            = module.monitoring.log_group_names
  execution_role_arn         = module.iam.execution_role_arn
  api_task_role_arn          = module.iam.api_task_role_arn
  worker_task_role_arn       = module.iam.worker_task_role_arn
  database_url_parameter_arn = module.database.database_url_parameter_arn
  queue_url                  = module.queues.queue_url
  bucket_name                = module.storage.bucket_name
  image_tag                  = var.image_tag
}

output "load_balancer_url" { value = module.compute.load_balancer_url }
output "repository_urls" { value = module.registry.repository_urls }
output "mock_receiver_url" { value = module.compute.mock_receiver_url }
output "run_migrations" { value = module.compute.run_migrations }
