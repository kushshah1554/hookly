# Delivery queue plus its dead-letter queue. Must match MAX_DELIVERY_ATTEMPTS in packages/shared.
variable "name" {
  type    = string
  default = "hookly-deliveries"
}

variable "max_receive_count" {
  description = "Receives before SQS moves a message to the DLQ: the worker's last attempt."
  type        = number
  default     = 8
}

resource "aws_sqs_queue" "dlq" {
  name                      = "${var.name}-dlq"
  message_retention_seconds = 1209600 # 14 days, the SQS maximum: time to notice and replay
}

# Default 4-day retention comfortably covers the ~11h retry schedule.
resource "aws_sqs_queue" "main" {
  name = var.name
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dlq.arn
    maxReceiveCount     = var.max_receive_count
  })
}

output "queue_url" { value = aws_sqs_queue.main.url }
output "queue_arn" { value = aws_sqs_queue.main.arn }
output "queue_name" { value = aws_sqs_queue.main.name }
output "dlq_name" { value = aws_sqs_queue.dlq.name }
