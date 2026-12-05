# Event payload archive: private, and objects expire after 30 days.
variable "bucket_name" { type = string }

variable "force_destroy" {
  description = "Let terraform destroy delete a non-empty bucket (fine for a demo archive)."
  type        = bool
  default     = true
}

resource "aws_s3_bucket" "payloads" {
  bucket        = var.bucket_name
  force_destroy = var.force_destroy
}

resource "aws_s3_bucket_public_access_block" "payloads" {
  bucket                  = aws_s3_bucket.payloads.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_lifecycle_configuration" "payloads" {
  bucket = aws_s3_bucket.payloads.id
  rule {
    id     = "expire-after-30-days"
    status = "Enabled"
    filter {}
    expiration { days = 30 }
  }
}

output "bucket_name" { value = aws_s3_bucket.payloads.bucket }
output "bucket_arn" { value = aws_s3_bucket.payloads.arn }
