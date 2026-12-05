# RDS PostgreSQL: smallest instance, single-AZ, private subnets, not publicly accessible.
# The connection string goes to SSM Parameter Store (SecureString); tasks get it injected at start.
variable "name" { type = string }
variable "private_subnet_ids" { type = list(string) }
variable "security_group_id" { type = string }

variable "instance_class" {
  type    = string
  default = "db.t4g.micro"
}

# Generated, never written in a file. It does live in Terraform state, which is why state is never committed.
resource "random_password" "db" {
  length  = 32
  special = false # safe inside a URL without escaping
}

resource "aws_db_subnet_group" "this" {
  name       = var.name
  subnet_ids = var.private_subnet_ids
}

resource "aws_db_instance" "this" {
  identifier              = var.name
  engine                  = "postgres"
  engine_version          = "17"
  instance_class          = var.instance_class
  allocated_storage       = 20
  storage_type            = "gp3"
  storage_encrypted       = true
  db_name                 = "hookly"
  username                = "hookly"
  password                = random_password.db.result
  db_subnet_group_name    = aws_db_subnet_group.this.name
  vpc_security_group_ids  = [var.security_group_id]
  publicly_accessible     = false
  multi_az                = false # Multi-AZ doubles the hourly cost
  backup_retention_period = 1
  skip_final_snapshot     = true # demo data; a leftover snapshot keeps billing after destroy
  deletion_protection     = false
  apply_immediately       = true
}

resource "aws_ssm_parameter" "database_url" {
  name = "/${var.name}/database-url"
  type = "SecureString"
  # RDS PostgreSQL requires TLS. shortcut: encrypted but the certificate isn't verified
  # (libpq "require"); bundle the RDS CA and use verify-full if the network isn't trusted.
  value = "postgresql://hookly:${random_password.db.result}@${aws_db_instance.this.address}:${aws_db_instance.this.port}/hookly?sslmode=require&uselibpqcompat=true"
}

output "database_url_parameter_arn" { value = aws_ssm_parameter.database_url.arn }
output "address" { value = aws_db_instance.this.address }
