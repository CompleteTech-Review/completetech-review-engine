variable "environment" {
  description = "Security boundary identifier. This source milestone supports dev and staging only."
  type        = string
  validation {
    condition     = contains(["dev", "staging"], var.environment)
    error_message = "Environment must be dev or staging; production requires a separate reviewed rollout."
  }
}
variable "region" {
  description = "Explicit caller-selected AWS region; not an approved deployment region."
  type        = string
  validation {
    condition     = can(regex("^[a-z]{2}(-[a-z0-9]+)+-[0-9]+$", var.region))
    error_message = "Supply an AWS region identifier."
  }
}
variable "account_id" {
  description = "Expected AWS account; checked against the configured provider."
  type        = string
  validation {
    condition     = can(regex("^[0-9]{12}$", var.account_id))
    error_message = "Account ID must contain twelve digits."
  }
}
variable "availability_zone_allocations" {
  description = "Two distinct regional AZs mapped to stable, distinct subnet ordinals from 0 to 15."
  type        = map(number)
  validation {
    condition = length(var.availability_zone_allocations) == 2 && length(distinct(values(var.availability_zone_allocations))) == 2 && alltrue([
      for az, ordinal in var.availability_zone_allocations :
      can(regex("^${var.region}[a-z]$", az)) && try(ordinal >= 0 && ordinal <= 15 && ordinal == floor(ordinal), false)
    ])
    error_message = "Supply two distinct availability zones in the selected region with distinct integer subnet ordinals from 0 through 15."
  }
}
variable "vpc_cidr" {
  description = "Caller-owned canonical RFC1918 IPv4 /16 through /20; subnets are derived without overlap."
  type        = string
  validation {
    condition = can(cidrnetmask(var.vpc_cidr)) && can(regex("/(16|17|18|19|20)$", var.vpc_cidr)) && try(cidrhost(var.vpc_cidr, 0) == split("/", var.vpc_cidr)[0], false) && (
      can(regex("^10\\.", var.vpc_cidr)) || can(regex("^192\\.168\\.", var.vpc_cidr)) || can(regex("^172\\.(1[6-9]|2[0-9]|3[01])\\.", var.vpc_cidr))
    )
    error_message = "Supply a canonical RFC1918 IPv4 network with prefix /16 through /20."
  }
}
variable "evidence_bucket_name" {
  description = "Globally unique, explicitly supplied evidence bucket name."
  type        = string
  validation {
    condition     = length(var.evidence_bucket_name) >= 3 && length(var.evidence_bucket_name) <= 63 && can(regex("^[a-z0-9][a-z0-9-]+[a-z0-9]$", var.evidence_bucket_name)) && !startswith(var.evidence_bucket_name, "xn--") && !startswith(var.evidence_bucket_name, "sthree-") && !startswith(var.evidence_bucket_name, "amzn-s3-demo-") && !endswith(var.evidence_bucket_name, "-s3alias") && !endswith(var.evidence_bucket_name, "--ol-s3") && !endswith(var.evidence_bucket_name, "--x-s3") && !endswith(var.evidence_bucket_name, "--table-s3") && !endswith(var.evidence_bucket_name, "-an")
    error_message = "Supply a standard S3 bucket name using lowercase letters, digits and hyphens, without reserved prefixes/suffixes."
  }
}
variable "db_instance_class" {
  description = "Explicit cost/capacity choice; no workload qualification is implied."
  type        = string
  validation {
    condition     = can(regex("^db\\.[a-z0-9]+\\.[a-z0-9]+$", var.db_instance_class))
    error_message = "Supply an RDS instance class."
  }
}
variable "db_storage_gib" {
  type        = number
  description = "Initial encrypted gp3 storage in GiB."
  validation {
    condition     = var.db_storage_gib == floor(var.db_storage_gib) && var.db_storage_gib >= 20 && var.db_storage_gib <= 65536
    error_message = "RDS storage must be an integer between 20 and 65536 GiB."
  }
}
variable "db_max_storage_gib" {
  type        = number
  description = "Autoscaling ceiling; explicit to make the storage cost boundary visible."
  validation {
    condition     = var.db_max_storage_gib == floor(var.db_max_storage_gib) && var.db_max_storage_gib >= ceil(var.db_storage_gib * 1.1) && var.db_max_storage_gib <= 65536
    error_message = "Storage ceiling must be an integer at least 10% above initial storage and no more than 65536 GiB."
  }
}
variable "db_multi_az" {
  type        = bool
  description = "Explicit availability/cost choice; not an accepted availability target."
}
variable "alarm_action_arn" {
  type        = string
  description = "Existing subscribed SNS topic owned by operators; no invented on-call destination."
}
variable "tags" {
  type        = map(string)
  description = "Non-secret ownership tags; the environment tag is imposed by this module."
  validation {
    condition     = contains(keys(var.tags), "owner") && try(length(trimspace(var.tags.owner)) > 0, false) && (!contains(keys(var.tags), "environment") || try(var.tags.environment == var.environment, false))
    error_message = "Supply a nonblank owner tag and do not override environment identity."
  }
}
