# One ECR repository per image. Tags are git SHAs (Day 24) and immutable, so a tag always means one build.
variable "name" { type = string }

variable "repositories" {
  type    = list(string)
  default = ["api", "worker", "mock-receiver"]
}

resource "aws_ecr_repository" "this" {
  for_each             = toset(var.repositories)
  name                 = "${var.name}/${each.key}"
  image_tag_mutability = "IMMUTABLE"
  force_delete         = true # let terraform destroy remove images too
  image_scanning_configuration { scan_on_push = true }
}

# Storage is billed per GB: keep only the last 10 images of each app.
resource "aws_ecr_lifecycle_policy" "this" {
  for_each   = aws_ecr_repository.this
  repository = each.value.name
  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Keep the last 10 images"
      selection    = { tagStatus = "any", countType = "imageCountMoreThan", countNumber = 10 }
      action       = { type = "expire" }
    }]
  })
}

output "repository_urls" {
  value = { for k, r in aws_ecr_repository.this : k => r.repository_url }
}
