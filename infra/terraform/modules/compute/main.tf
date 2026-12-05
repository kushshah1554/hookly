# ECS Fargate: the API behind a load balancer, the worker, the mock receiver, and a one-off migration task.
data "aws_region" "current" {}

locals {
  region             = data.aws_region.current.region
  mock_receiver_host = "mock-receiver.${var.name}.local"
  image              = { for app, url in var.repository_urls : app => "${url}:${var.image_tag}" }
  database_url       = [{ name = "DATABASE_URL", valueFrom = var.database_url_parameter_arn }]

  base_env = [
    { name = "NODE_ENV", value = var.node_env },
    { name = "AWS_REGION", value = local.region },
    # Endpoint URLs may point at the mock receiver's private address (the SSRF check allows only this host).
    { name = "ALLOW_PRIVATE_WEBHOOK_HOSTS", value = local.mock_receiver_host },
  ]

  logs = {
    for app, group in var.log_group_names : app => {
      logDriver = "awslogs"
      options = {
        awslogs-group         = group
        awslogs-region        = local.region
        awslogs-stream-prefix = app
      }
    }
  }
}

resource "aws_ecs_cluster" "this" {
  name = var.name
}

# ---- Load balancer (public, HTTP). shortcut: no HTTPS until there's a domain for an ACM certificate.

resource "aws_lb" "this" {
  name               = var.name
  load_balancer_type = "application"
  subnets            = var.public_subnet_ids
  security_groups    = [var.security_group_ids["alb"]]
}

resource "aws_lb_target_group" "api" {
  name                 = "${var.name}-api"
  port                 = 3000
  protocol             = "HTTP"
  target_type          = "ip"
  vpc_id               = var.vpc_id
  deregistration_delay = 30 # let in-flight requests finish during a rolling deploy
  health_check {
    path    = "/healthz"
    matcher = "200"
  }
}

resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.this.arn
  port              = 80
  protocol          = "HTTP"
  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api.arn
  }
}

# ---- Private DNS so the worker reaches the mock receiver at a stable name inside the VPC.

resource "aws_service_discovery_private_dns_namespace" "this" {
  name = "${var.name}.local"
  vpc  = var.vpc_id
}

resource "aws_service_discovery_service" "mock_receiver" {
  name = "mock-receiver"
  dns_config {
    namespace_id = aws_service_discovery_private_dns_namespace.this.id
    dns_records {
      type = "A"
      ttl  = 10
    }
  }
}

# The receiver needs each endpoint's signing secret, which only exists after an endpoint is created.
# Terraform creates a placeholder; set the real value with `aws ssm put-parameter --overwrite`.
resource "aws_ssm_parameter" "webhook_secrets" {
  name  = "/${var.name}/webhook-secrets"
  type  = "SecureString"
  value = "whsec_placeholder"
  lifecycle { ignore_changes = [value] }
}

# ---- Task definitions

resource "aws_ecs_task_definition" "api" {
  family                   = "${var.name}-api"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = var.execution_role_arn
  task_role_arn            = var.api_task_role_arn
  container_definitions = jsonencode([{
    name         = "api"
    image        = local.image["api"]
    essential    = true
    portMappings = [{ containerPort = 3000 }]
    environment = concat(local.base_env, [
      { name = "PORT", value = "3000" },
      { name = "SQS_DELIVERY_QUEUE_URL", value = var.queue_url },
      { name = "S3_PAYLOAD_BUCKET", value = var.bucket_name },
    ])
    secrets          = local.database_url
    logConfiguration = local.logs["api"]
  }])
}

resource "aws_ecs_task_definition" "worker" {
  family                   = "${var.name}-worker"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = var.execution_role_arn
  task_role_arn            = var.worker_task_role_arn
  container_definitions = jsonencode([{
    name      = "worker"
    image     = local.image["worker"]
    essential = true
    environment = concat(local.base_env, [
      { name = "SQS_DELIVERY_QUEUE_URL", value = var.queue_url },
      { name = "WORKER_CONCURRENCY", value = "10" },
    ])
    secrets = local.database_url
    # SIGTERM waits for the current 20s long poll plus in-flight requests (10s timeout); ECS default is 30s.
    stopTimeout      = 40
    logConfiguration = local.logs["worker"]
  }])
}

resource "aws_ecs_task_definition" "mock_receiver" {
  family                   = "${var.name}-mock-receiver"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = var.execution_role_arn
  container_definitions = jsonencode([{
    name         = "mock-receiver"
    image        = local.image["mock-receiver"]
    essential    = true
    portMappings = [{ containerPort = 4000 }]
    environment = [
      { name = "MOCK_RECEIVER_PORT", value = "4000" },
      { name = "FAIL_RATE", value = var.mock_receiver_fail_rate },
    ]
    secrets          = [{ name = "WEBHOOK_SECRETS", valueFrom = aws_ssm_parameter.webhook_secrets.arn }]
    logConfiguration = local.logs["mock-receiver"]
  }])
}

# Run once per deploy, before the services update (see the run_migrations output).
resource "aws_ecs_task_definition" "migrate" {
  family                   = "${var.name}-migrate"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = var.execution_role_arn
  container_definitions = jsonencode([{
    name             = "migrate"
    image            = local.image["api"]
    essential        = true
    workingDirectory = "/app/packages/db"
    command          = ["node_modules/.bin/prisma", "migrate", "deploy"]
    secrets          = local.database_url
    logConfiguration = local.logs["migrate"]
  }])
}

# ---- Services. CD (Day 24) registers new task definition revisions, so Terraform doesn't revert them.

resource "aws_ecs_service" "api" {
  name                              = "api"
  cluster                           = aws_ecs_cluster.this.id
  task_definition                   = aws_ecs_task_definition.api.arn
  desired_count                     = var.api_count
  launch_type                       = "FARGATE"
  health_check_grace_period_seconds = 30
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  network_configuration {
    subnets          = var.public_subnet_ids
    security_groups  = [var.security_group_ids["api"]]
    assign_public_ip = true # public subnets instead of a NAT gateway
  }
  load_balancer {
    target_group_arn = aws_lb_target_group.api.arn
    container_name   = "api"
    container_port   = 3000
  }
  depends_on = [aws_lb_listener.http]
  lifecycle { ignore_changes = [task_definition] }
}

resource "aws_ecs_service" "worker" {
  name            = "worker"
  cluster         = aws_ecs_cluster.this.id
  task_definition = aws_ecs_task_definition.worker.arn
  desired_count   = var.worker_count
  launch_type     = "FARGATE"
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  network_configuration {
    subnets          = var.public_subnet_ids
    security_groups  = [var.security_group_ids["worker"]]
    assign_public_ip = true
  }
  lifecycle { ignore_changes = [task_definition] }
}

resource "aws_ecs_service" "mock_receiver" {
  name            = "mock-receiver"
  cluster         = aws_ecs_cluster.this.id
  task_definition = aws_ecs_task_definition.mock_receiver.arn
  desired_count   = 1
  launch_type     = "FARGATE"
  network_configuration {
    subnets          = var.public_subnet_ids
    security_groups  = [var.security_group_ids["mock_receiver"]]
    assign_public_ip = true
  }
  service_registries {
    registry_arn = aws_service_discovery_service.mock_receiver.arn
  }
  lifecycle { ignore_changes = [task_definition] }
}
