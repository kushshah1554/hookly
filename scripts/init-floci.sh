#!/usr/bin/env bash
# Creates Hookly's queues and bucket in Floci. Safe to re-run.
# shortcut: hand-rolled until Week 3, when Terraform owns these resources.
set -euo pipefail
cd "$(dirname "$0")/.."
source floci.env
export AWS_PAGER=""

DLQ_URL=$(aws sqs create-queue --queue-name hookly-deliveries-dlq --query QueueUrl --output text)
DLQ_ARN=$(aws sqs get-queue-attributes --queue-url "$DLQ_URL" --attribute-names QueueArn --query Attributes.QueueArn --output text)
QUEUE_URL=$(aws sqs create-queue --queue-name hookly-deliveries --query QueueUrl --output text)
aws sqs set-queue-attributes --queue-url "$QUEUE_URL" --attributes \
  "{\"RedrivePolicy\":\"{\\\"deadLetterTargetArn\\\":\\\"$DLQ_ARN\\\",\\\"maxReceiveCount\\\":\\\"8\\\"}\"}"

aws s3api head-bucket --bucket hookly-payloads 2>/dev/null || aws s3api create-bucket --bucket hookly-payloads >/dev/null

echo "SQS_DELIVERY_QUEUE_URL=$QUEUE_URL"
echo "S3_PAYLOAD_BUCKET=hookly-payloads"
