# Log groups with 7-day retention, and alarms on the two signals that mean deliveries are in trouble.
variable "name" { type = string }
variable "queue_name" { type = string }
variable "dlq_name" { type = string }

variable "apps" {
  type    = list(string)
  default = ["api", "worker", "mock-receiver", "migrate"]
}

variable "log_retention_days" {
  type    = number
  default = 7
}

variable "alarm_email" {
  description = "Where alarms are emailed (confirm the subscription email). Empty: alarms only show in the console."
  type        = string
  default     = ""
}

resource "aws_cloudwatch_log_group" "app" {
  for_each          = toset(var.apps)
  name              = "/ecs/${var.name}/${each.key}"
  retention_in_days = var.log_retention_days
}

resource "aws_sns_topic" "alarms" {
  name = "${var.name}-alarms"
}

resource "aws_sns_topic_subscription" "email" {
  count     = var.alarm_email == "" ? 0 : 1
  topic_arn = aws_sns_topic.alarms.arn
  protocol  = "email"
  endpoint  = var.alarm_email
}

# Any dead letter means a delivery used all 8 attempts: look at it, then replay from the dashboard.
resource "aws_cloudwatch_metric_alarm" "dlq_messages" {
  alarm_name          = "${var.name}-dlq-not-empty"
  alarm_description   = "Deliveries ran out of attempts and were dead-lettered"
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = var.dlq_name }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarms.arn]
}

# Workers are falling behind. SQS leaves messages received 3+ times out of this metric, so messages in
# long retry backoff don't count; the rest wait at most a few minutes when workers keep up.
resource "aws_cloudwatch_metric_alarm" "queue_age" {
  alarm_name          = "${var.name}-queue-backlog"
  alarm_description   = "Oldest delivery message waiting over 15 minutes: workers are not keeping up"
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateAgeOfOldestMessage"
  dimensions          = { QueueName = var.queue_name }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 2
  comparison_operator = "GreaterThanThreshold"
  threshold           = 900
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarms.arn]
}

output "log_group_names" {
  value = { for k, g in aws_cloudwatch_log_group.app : k => g.name }
}
