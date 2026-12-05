variable "name" { type = string }
variable "vpc_id" { type = string }
variable "public_subnet_ids" { type = list(string) }
variable "security_group_ids" { type = map(string) } # alb, api, worker, mock_receiver
variable "repository_urls" { type = map(string) }    # api, worker, mock-receiver
variable "log_group_names" { type = map(string) }    # api, worker, mock-receiver, migrate
variable "execution_role_arn" { type = string }
variable "api_task_role_arn" { type = string }
variable "worker_task_role_arn" { type = string }
variable "database_url_parameter_arn" { type = string }
variable "queue_url" { type = string }
variable "bucket_name" { type = string }

variable "image_tag" {
  description = "Image tag to run (a git SHA, pushed by CD)."
  type        = string
}

variable "node_env" {
  # Not "production": the demo worker delivers to the in-VPC mock receiver over plain HTTP,
  # which the production URL policy (https only, no private hosts) rightly refuses.
  description = "NODE_ENV for the app containers."
  type        = string
  default     = "demo"
}

variable "api_count" {
  type    = number
  default = 1
}

variable "worker_count" {
  type    = number
  default = 1
}

variable "mock_receiver_fail_rate" {
  type    = string
  default = "0"
}
