mock_provider "aws" {
  override_during = plan
  override_resource {
    target          = aws_security_group.workload
    override_during = plan
    values          = { id = "sg-11111111111111111" }
  }
  override_resource {
    target          = aws_security_group.database
    override_during = plan
    values          = { id = "sg-22222222222222222" }
  }
  override_resource {
    target          = aws_security_group.endpoints
    override_during = plan
    values          = { id = "sg-33333333333333333" }
  }
  override_resource {
    target = aws_subnet.private["us-east-1a"]
    values = { id = "subnet-11111111111111111" }
  }
  override_resource {
    target = aws_subnet.private["us-east-1b"]
    values = { id = "subnet-22222222222222222" }
  }
  mock_data "aws_region" { defaults = { region = "us-east-1" } }
  mock_data "aws_partition" { defaults = { partition = "aws" } }
  mock_data "aws_caller_identity" { defaults = { account_id = "123456789012" } }
  mock_resource "aws_db_instance" {
    defaults = { master_user_secret = [{ secret_arn = "arn:aws:secretsmanager:us-east-1:123456789012:secret:reference-master", secret_status = "active", kms_key_id = "reference" }] }
  }
  mock_resource "aws_s3_bucket" {
    defaults = { arn = "arn:aws:s3:::ctr-reference-only-evidence" }
  }
  mock_resource "aws_kms_key" {
    defaults = { arn = "arn:aws:kms:us-east-1:123456789012:key/11111111-1111-1111-1111-111111111111" }
  }
  mock_resource "aws_sqs_queue" {
    defaults = { arn = "arn:aws:sqs:us-east-1:123456789012:reference", id = "https://sqs.us-east-1.amazonaws.com/123456789012/reference" }
  }
}
variables {
  environment                   = "dev"
  region                        = "us-east-1"
  account_id                    = "123456789012"
  availability_zone_allocations = { "us-east-1a" = 0, "us-east-1b" = 1 }
  vpc_cidr                      = "10.40.0.0/16"
  evidence_bucket_name          = "ctr-reference-only-evidence"
  db_instance_class             = "db.t4g.small"
  db_storage_gib                = 20
  db_max_storage_gib            = 40
  db_multi_az                   = false
  alarm_action_arn              = "arn:aws:sns:us-east-1:123456789012:reference-only"
  tags                          = { owner = "reference-only" }
}
run "private_encrypted_substrate" {
  command = plan
  module { source = "../modules/environment-substrate" }
  assert {
    condition     = aws_vpc.environment.cidr_block == "10.40.0.0/16" && aws_vpc.environment.enable_dns_support && aws_vpc.environment.enable_dns_hostnames && length(aws_subnet.private) == 2 && alltrue([for subnet in aws_subnet.private : !subnet.map_public_ip_on_launch]) && aws_subnet.private["us-east-1a"].cidr_block == "10.40.0.0/20" && aws_subnet.private["us-east-1b"].cidr_block == "10.40.16.0/20"
    error_message = "Subnets must be private, disjoint and derived inside the caller network."
  }
  assert {
    condition     = length(aws_route_table.private.route) == 0 && length(aws_default_security_group.deny.ingress) == 0 && length(aws_default_security_group.deny.egress) == 0
    error_message = "No internet route or default security-group access may be introduced."
  }
  assert {
    condition     = aws_vpc_security_group_ingress_rule.database.from_port == 5432 && aws_vpc_security_group_ingress_rule.database.to_port == 5432 && aws_vpc_security_group_ingress_rule.database.referenced_security_group_id == aws_security_group.workload.id && aws_vpc_security_group_ingress_rule.database.security_group_id == aws_security_group.database.id && aws_vpc_security_group_ingress_rule.database.cidr_ipv4 == null && aws_vpc_security_group_ingress_rule.database.cidr_ipv6 == null
    error_message = "Only the workload group may reach PostgreSQL."
  }
  assert {
    condition     = length(aws_vpc_endpoint.api) == 4 && alltrue([for endpoint in aws_vpc_endpoint.api : endpoint.vpc_endpoint_type == "Interface" && endpoint.private_dns_enabled]) && aws_vpc_endpoint.s3.vpc_endpoint_type == "Gateway" && aws_vpc_security_group_egress_rule.s3.to_port == 443
    error_message = "AWS dependencies must use private endpoints and bounded HTTPS egress."
  }
  assert {
    condition = alltrue([for endpoint in aws_vpc_endpoint.api :
      toset(endpoint.security_group_ids) == toset([aws_security_group.endpoints.id]) &&
      toset(endpoint.subnet_ids) == toset([for subnet in aws_subnet.private : subnet.id])
    ]) && aws_vpc_security_group_ingress_rule.endpoints.security_group_id == aws_security_group.endpoints.id && aws_vpc_security_group_ingress_rule.endpoints.referenced_security_group_id == aws_security_group.workload.id && aws_vpc_security_group_ingress_rule.endpoints.ip_protocol == "tcp" && aws_vpc_security_group_ingress_rule.endpoints.from_port == 443 && aws_vpc_security_group_ingress_rule.endpoints.to_port == 443 && aws_vpc_security_group_ingress_rule.endpoints.cidr_ipv4 == null && aws_vpc_security_group_ingress_rule.endpoints.cidr_ipv6 == null && aws_vpc_security_group_egress_rule.endpoints.security_group_id == aws_security_group.workload.id && aws_vpc_security_group_egress_rule.endpoints.referenced_security_group_id == aws_security_group.endpoints.id && aws_vpc_security_group_egress_rule.endpoints.ip_protocol == "tcp" && aws_vpc_security_group_egress_rule.endpoints.from_port == 443 && aws_vpc_security_group_egress_rule.endpoints.to_port == 443
    error_message = "Private API endpoints must accept only workload HTTPS traffic in the private subnets."
  }
  assert {
    condition     = aws_db_instance.database.engine == "postgres" && aws_db_instance.database.engine_version == "16" && aws_db_instance.database.storage_encrypted && aws_db_instance.database.kms_key_id == aws_kms_key.data.arn && !aws_db_instance.database.publicly_accessible && aws_db_instance.database.manage_master_user_password && aws_db_instance.database.password == null && aws_db_instance.database.password_wo == null && aws_db_instance.database.master_user_secret_kms_key_id == aws_kms_key.data.arn
    error_message = "PostgreSQL must be private, encrypted and use an RDS-managed password without plaintext inputs."
  }
  assert {
    condition     = aws_db_instance.database.deletion_protection && !aws_db_instance.database.skip_final_snapshot && aws_db_instance.database.backup_retention_period == 7 && aws_db_instance.database.max_allocated_storage == 40 && !aws_db_instance.database.allow_major_version_upgrade && one(aws_db_parameter_group.database.parameter).name == "rds.force_ssl" && one(aws_db_parameter_group.database.parameter).value == "1"
    error_message = "Database recovery, TLS, capacity and upgrade boundaries must be explicit."
  }
  assert {
    condition     = aws_s3_bucket_public_access_block.evidence.block_public_acls && aws_s3_bucket_public_access_block.evidence.block_public_policy && aws_s3_bucket_public_access_block.evidence.ignore_public_acls && aws_s3_bucket_public_access_block.evidence.restrict_public_buckets && one(aws_s3_bucket_ownership_controls.evidence.rule).object_ownership == "BucketOwnerEnforced" && one(aws_s3_bucket_versioning.evidence.versioning_configuration).status == "Enabled" && !aws_s3_bucket.evidence.force_destroy
    error_message = "Evidence storage must reject public access and ACLs and retain versions."
  }
  assert {
    condition     = one(one(aws_s3_bucket_server_side_encryption_configuration.evidence.rule).apply_server_side_encryption_by_default).kms_master_key_id == aws_kms_key.data.arn && one(one(aws_s3_bucket_server_side_encryption_configuration.evidence.rule).apply_server_side_encryption_by_default).sse_algorithm == "aws:kms" && aws_kms_key.data.enable_key_rotation && aws_kms_key.data.deletion_window_in_days == 30
    error_message = "Storage must use rotating KMS keys and deny insecure transport."
  }
  assert {
    condition = anytrue([for statement in jsondecode(aws_s3_bucket_policy.evidence.policy).Statement :
      statement.Effect == "Deny" && statement.Principal == "*" && statement.Action == "s3:*" &&
      toset(statement.Resource) == toset([aws_s3_bucket.evidence.arn, "${aws_s3_bucket.evidence.arn}/*"]) &&
      statement.Condition == { Bool = { "aws:SecureTransport" = "false" } }
    ])
    error_message = "Insecure transport denial must cover all principals, all S3 actions, and both bucket and object resources."
  }
  assert {
    condition     = module.webhook_queue.source_queue_name == "dev-webhook" && module.webhook_queue.dlq_name == "dev-webhook-dlq" && output.database_master_secret_arn == "arn:aws:secretsmanager:us-east-1:123456789012:secret:reference-master"
    error_message = "Existing queue module and secret reference outputs must be wired."
  }
}

run "reject_production" {
  command = plan
  module { source = "../modules/environment-substrate" }
  variables { environment = "production" }
  expect_failures = [var.environment]
}

run "reject_public_network" {
  command = plan
  module { source = "../modules/environment-substrate" }
  variables { vpc_cidr = "8.40.0.0/16" }
  expect_failures = [var.vpc_cidr]
}

run "reject_noncanonical_network" {
  command = plan
  module { source = "../modules/environment-substrate" }
  variables { vpc_cidr = "10.40.1.0/16" }
  expect_failures = [var.vpc_cidr]
}

run "reordered_zones_keep_cidrs" {
  command = plan
  module { source = "../modules/environment-substrate" }
  variables { availability_zone_allocations = { "us-east-1b" = 1, "us-east-1a" = 0 } }
  assert {
    condition     = aws_subnet.private["us-east-1a"].cidr_block == "10.40.0.0/20" && aws_subnet.private["us-east-1b"].cidr_block == "10.40.16.0/20"
    error_message = "Reordering the same AZs must preserve their derived CIDRs."
  }
}

run "replacement_zone_keeps_retained_cidr" {
  command = plan
  module { source = "../modules/environment-substrate" }
  variables { availability_zone_allocations = { "us-east-1b" = 1, "us-east-1c" = 2 } }
  assert {
    condition     = aws_subnet.private["us-east-1b"].cidr_block == "10.40.16.0/20" && aws_subnet.private["us-east-1c"].cidr_block == "10.40.32.0/20"
    error_message = "Replacing an AZ must retain the surviving AZ's CIDR and use a distinct new allocation."
  }
}

run "reject_duplicate_allocation" {
  command = plan
  module { source = "../modules/environment-substrate" }
  variables { availability_zone_allocations = { "us-east-1a" = 0, "us-east-1b" = 0 } }
  expect_failures = [var.availability_zone_allocations]
}

run "reject_foreign_az" {
  command = plan
  module { source = "../modules/environment-substrate" }
  variables { availability_zone_allocations = { "us-east-1a" = 0, "eu-west-1b" = 1 } }
  expect_failures = [var.availability_zone_allocations]
}

run "reject_wrong_zone_count" {
  command = plan
  module { source = "../modules/environment-substrate" }
  variables { availability_zone_allocations = { "us-east-1a" = 0 } }
  expect_failures = [var.availability_zone_allocations]
}

run "reject_out_of_range_ordinal" {
  command = plan
  module { source = "../modules/environment-substrate" }
  variables { availability_zone_allocations = { "us-east-1a" = 0, "us-east-1b" = 16 } }
  expect_failures = [var.availability_zone_allocations]
}

run "reject_fractional_ordinal" {
  command = plan
  module { source = "../modules/environment-substrate" }
  variables { availability_zone_allocations = { "us-east-1a" = 0, "us-east-1b" = 1.5 } }
  expect_failures = [var.availability_zone_allocations]
}

run "reject_null_ordinal" {
  command = plan
  module { source = "../modules/environment-substrate" }
  variables { availability_zone_allocations = { "us-east-1a" = 0, "us-east-1b" = null } }
  expect_failures = [var.availability_zone_allocations]
}

run "reject_storage_ceiling" {
  command = plan
  module { source = "../modules/environment-substrate" }
  variables { db_max_storage_gib = 20 }
  expect_failures = [var.db_max_storage_gib]
}

run "reject_environment_tag" {
  command = plan
  module { source = "../modules/environment-substrate" }
  variables { tags = { owner = "reference-only", environment = "staging" } }
  expect_failures = [var.tags]
}

run "reject_bucket_reserved_name" {
  command = plan
  module { source = "../modules/environment-substrate" }
  variables { evidence_bucket_name = "amzn-s3-demo-evidence" }
  expect_failures = [var.evidence_bucket_name]
}

run "reject_foreign_account" {
  command = plan
  module { source = "../modules/environment-substrate" }
  variables {
    account_id       = "999999999999"
    alarm_action_arn = "arn:aws:sns:us-east-1:999999999999:reference-only"
  }
  expect_failures = [aws_vpc.environment]
}

run "staging_identity" {
  command = plan
  module { source = "../modules/environment-substrate" }
  variables {
    environment          = "staging"
    evidence_bucket_name = "ctr-reference-only-staging"
  }
  assert {
    condition     = aws_db_instance.database.identifier == "ctr-staging-database" && aws_vpc.environment.tags.environment == "staging" && module.webhook_queue.source_queue_name == "staging-webhook" && aws_s3_bucket.evidence.bucket == "ctr-reference-only-staging"
    error_message = "Environment identities must remain distinct while using the same module."
  }
}

run "reject_account_namespace_bucket" {
  command = plan
  module { source = "../modules/environment-substrate" }
  variables { evidence_bucket_name = "ctr-review-invalid-an" }
  expect_failures = [var.evidence_bucket_name]
}
