data "aws_region" "current" {}
data "aws_partition" "current" {}
data "aws_caller_identity" "current" {}

locals {
  name    = "ctr-${var.environment}"
  tags    = merge(var.tags, { environment = var.environment })
  subnets = { for zone, ordinal in var.availability_zone_allocations : zone => try(cidrsubnet(var.vpc_cidr, 4, ordinal), null) }
}

resource "aws_vpc" "environment" {
  cidr_block           = var.vpc_cidr
  enable_dns_support   = true
  enable_dns_hostnames = true
  tags                 = merge(local.tags, { Name = local.name })
  lifecycle {
    prevent_destroy = true
    precondition {
      condition     = data.aws_region.current.region == var.region && data.aws_partition.current.partition == "aws" && data.aws_caller_identity.current.account_id == var.account_id
      error_message = "Provider must use the expected commercial AWS account and region."
    }
  }
}
resource "aws_default_security_group" "deny" {
  vpc_id  = aws_vpc.environment.id
  ingress = []
  egress  = []
  tags    = local.tags
}
resource "aws_subnet" "private" {
  for_each                = local.subnets
  vpc_id                  = aws_vpc.environment.id
  availability_zone       = each.key
  cidr_block              = each.value
  map_public_ip_on_launch = false
  tags                    = merge(local.tags, { Name = "${local.name}-${each.key}" })
}
resource "aws_route_table" "private" {
  route  = []
  vpc_id = aws_vpc.environment.id
  tags   = local.tags
}
resource "aws_route_table_association" "private" {
  for_each       = aws_subnet.private
  subnet_id      = each.value.id
  route_table_id = aws_route_table.private.id
}
resource "aws_security_group" "workload" {
  name_prefix = "${local.name}-workload-"
  description = "Future application tasks; no public ingress or internet egress"
  vpc_id      = aws_vpc.environment.id
  tags        = local.tags
}
resource "aws_security_group" "database" {
  name_prefix = "${local.name}-database-"
  description = "Database accepts only the environment workload security group"
  vpc_id      = aws_vpc.environment.id
  tags        = local.tags
}
resource "aws_security_group" "endpoints" {
  name_prefix = "${local.name}-endpoints-"
  description = "Private AWS API endpoints accept only environment workloads"
  vpc_id      = aws_vpc.environment.id
  tags        = local.tags
}
resource "aws_vpc_security_group_ingress_rule" "database" {
  security_group_id            = aws_security_group.database.id
  referenced_security_group_id = aws_security_group.workload.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}
resource "aws_vpc_security_group_egress_rule" "database" {
  security_group_id            = aws_security_group.workload.id
  referenced_security_group_id = aws_security_group.database.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}
resource "aws_vpc_security_group_ingress_rule" "endpoints" {
  security_group_id            = aws_security_group.endpoints.id
  referenced_security_group_id = aws_security_group.workload.id
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
}
resource "aws_vpc_security_group_egress_rule" "endpoints" {
  security_group_id            = aws_security_group.workload.id
  referenced_security_group_id = aws_security_group.endpoints.id
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
}
resource "aws_vpc_endpoint" "api" {
  for_each            = toset(["sqs", "secretsmanager", "logs", "kms"])
  vpc_id              = aws_vpc.environment.id
  service_name        = "com.amazonaws.${var.region}.${each.key}"
  vpc_endpoint_type   = "Interface"
  private_dns_enabled = true
  subnet_ids          = [for subnet in aws_subnet.private : subnet.id]
  security_group_ids  = [aws_security_group.endpoints.id]
  tags                = local.tags
}
resource "aws_vpc_endpoint" "s3" {
  vpc_id            = aws_vpc.environment.id
  service_name      = "com.amazonaws.${var.region}.s3"
  vpc_endpoint_type = "Gateway"
  route_table_ids   = [aws_route_table.private.id]
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = "*", Action = "s3:*", Resource = [aws_s3_bucket.evidence.arn, "${aws_s3_bucket.evidence.arn}/*"] }]
  })
  tags = local.tags
}
resource "aws_vpc_security_group_egress_rule" "s3" {
  security_group_id = aws_security_group.workload.id
  prefix_list_id    = aws_vpc_endpoint.s3.prefix_list_id
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}

resource "aws_kms_key" "data" {
  description             = "${local.name} environment storage encryption; not per-tenant envelope encryption"
  enable_key_rotation     = true
  deletion_window_in_days = 30
  tags                    = local.tags
  lifecycle { prevent_destroy = true }
}
resource "aws_kms_alias" "data" {
  name          = "alias/${local.name}-data"
  target_key_id = aws_kms_key.data.key_id
}
resource "aws_db_subnet_group" "database" {
  name       = "${local.name}-database"
  subnet_ids = [for subnet in aws_subnet.private : subnet.id]
  tags       = local.tags
}
resource "aws_db_parameter_group" "database" {
  name_prefix = "${local.name}-postgres16-"
  family      = "postgres16"
  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }
  tags = local.tags
}
resource "aws_db_instance" "database" {
  identifier                      = "${local.name}-database"
  engine                          = "postgres"
  engine_version                  = "16"
  instance_class                  = var.db_instance_class
  allocated_storage               = var.db_storage_gib
  max_allocated_storage           = var.db_max_storage_gib
  storage_type                    = "gp3"
  storage_encrypted               = true
  kms_key_id                      = aws_kms_key.data.arn
  db_name                         = "ctr"
  username                        = "ctr_admin"
  manage_master_user_password     = true
  master_user_secret_kms_key_id   = aws_kms_key.data.arn
  db_subnet_group_name            = aws_db_subnet_group.database.name
  parameter_group_name            = aws_db_parameter_group.database.name
  vpc_security_group_ids          = [aws_security_group.database.id]
  publicly_accessible             = false
  multi_az                        = var.db_multi_az
  backup_retention_period         = 7
  copy_tags_to_snapshot           = true
  deletion_protection             = true
  skip_final_snapshot             = false
  final_snapshot_identifier       = "${local.name}-database-final"
  auto_minor_version_upgrade      = true
  allow_major_version_upgrade     = false
  enabled_cloudwatch_logs_exports = ["postgresql", "upgrade"]
  tags                            = local.tags
  lifecycle { prevent_destroy = true }
}
resource "aws_s3_bucket" "evidence" {
  bucket        = var.evidence_bucket_name
  force_destroy = false
  tags          = local.tags
  lifecycle { prevent_destroy = true }
}
resource "aws_s3_bucket_public_access_block" "evidence" {
  bucket                  = aws_s3_bucket.evidence.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}
resource "aws_s3_bucket_ownership_controls" "evidence" {
  bucket = aws_s3_bucket.evidence.id
  rule { object_ownership = "BucketOwnerEnforced" }
}
resource "aws_s3_bucket_versioning" "evidence" {
  bucket = aws_s3_bucket.evidence.id
  versioning_configuration { status = "Enabled" }
}
resource "aws_s3_bucket_server_side_encryption_configuration" "evidence" {
  bucket = aws_s3_bucket.evidence.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.data.arn
    }
    bucket_key_enabled = true
  }
}
resource "aws_s3_bucket_policy" "evidence" {
  bucket = aws_s3_bucket.evidence.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "DenyInsecureTransport", Effect = "Deny", Principal = "*", Action = "s3:*"
      Resource  = [aws_s3_bucket.evidence.arn, "${aws_s3_bucket.evidence.arn}/*"]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
  })
  depends_on = [aws_s3_bucket_public_access_block.evidence]
}
module "webhook_queue" {
  source                     = "../webhook-queue"
  environment                = var.environment
  queue_name                 = "webhook"
  visibility_timeout_seconds = 60
  source_retention_seconds   = 345600
  dlq_retention_seconds      = 1209600
  max_receive_count          = 5
  partition                  = "aws"
  region                     = var.region
  account_id                 = var.account_id
  alarm_action_arn           = var.alarm_action_arn
  alarm_period_seconds       = 60
  alarm_evaluation_periods   = 1
  treat_missing_data         = "missing"
  tags                       = local.tags
}
