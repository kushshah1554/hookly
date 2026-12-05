output "load_balancer_url" { value = "http://${aws_lb.this.dns_name}" }
output "cluster_name" { value = aws_ecs_cluster.this.name }
output "mock_receiver_url" { value = "http://${local.mock_receiver_host}:4000/hooks" }

output "run_migrations" {
  description = "Command that runs the one-off migration task."
  value = join(" ", [
    "aws ecs run-task --cluster ${aws_ecs_cluster.this.name} --launch-type FARGATE",
    "--task-definition ${aws_ecs_task_definition.migrate.family}",
    "--network-configuration 'awsvpcConfiguration={subnets=[${join(",", var.public_subnet_ids)}],securityGroups=[${var.security_group_ids["api"]}],assignPublicIp=ENABLED}'",
  ])
}
