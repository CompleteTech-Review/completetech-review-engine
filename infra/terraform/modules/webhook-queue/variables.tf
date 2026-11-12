variable "environment" {
  type        = string
  description = "Unique environment identifier used as the queue name prefix."
  validation {
    condition     = can(regex("^[a-z]([a-z0-9]|-[a-z0-9])*$", var.environment)) && length(var.environment) <= 20
    error_message = "Environment must start with a lowercase letter and contain at most 20 lowercase letters, digits or hyphens."
  }
}
variable "queue_name" {
  type        = string
  description = "Standard queue name suffix, without the environment prefix."
  validation {
    condition     = can(regex("^[A-Za-z0-9][A-Za-z0-9_-]*$", var.queue_name)) && length("${var.environment}-${var.queue_name}-dlq") <= 80
    error_message = "Queue name must contain only letters, digits, underscores or hyphens and leave room for the environment and DLQ suffix within 80 characters."
  }
}
variable "visibility_timeout_seconds" {
  description = "Source queue visibility timeout in seconds."
  type        = number
  validation {
    condition     = var.visibility_timeout_seconds == floor(var.visibility_timeout_seconds) && var.visibility_timeout_seconds >= 0 && var.visibility_timeout_seconds <= 43200
    error_message = "Visibility must be an integer between 0 and 43200 seconds."
  }
}
variable "source_retention_seconds" {
  description = "Source queue message retention in seconds."
  type        = number
  validation {
    condition     = var.source_retention_seconds == floor(var.source_retention_seconds) && var.source_retention_seconds >= 60 && var.source_retention_seconds <= 1209600
    error_message = "Source retention must be an integer between 60 and 1209600 seconds."
  }
}
variable "dlq_retention_seconds" {
  description = "Dead-letter queue message retention in seconds."
  type        = number
  validation {
    condition     = var.dlq_retention_seconds == floor(var.dlq_retention_seconds) && var.dlq_retention_seconds >= 60 && var.dlq_retention_seconds <= 1209600 && var.dlq_retention_seconds > var.source_retention_seconds
    error_message = "DLQ retention must be an integer up to 1209600 seconds and strictly greater than source retention."
  }
}
variable "max_receive_count" {
  description = "Receive attempts before a message is moved to the DLQ."
  type        = number
  validation {
    condition     = var.max_receive_count == floor(var.max_receive_count) && var.max_receive_count >= 1 && var.max_receive_count <= 1000
    error_message = "Maximum receive count must be an integer between 1 and 1000."
  }
}
variable "partition" {
  type        = string
  description = "Partition of the caller's AWS provider and SNS topic."
  validation {
    condition     = contains(["aws", "aws-us-gov", "aws-cn"], var.partition)
    error_message = "Partition must be aws, aws-us-gov or aws-cn."
  }
}
variable "region" {
  type        = string
  description = "Region configured on the caller's AWS provider."
  validation {
    condition     = can(regex("^[a-z]{2}(-[a-z0-9]+)+-[0-9]+$", var.region))
    error_message = "Region must be a syntactically valid AWS region identifier."
  }
}
variable "account_id" {
  type        = string
  description = "Caller-asserted account ID owning the SNS topic; verify it matches the provider account."
  validation {
    condition     = can(regex("^[0-9]{12}$", var.account_id))
    error_message = "Account ID must contain twelve digits."
  }
}
variable "alarm_action_arn" {
  type        = string
  description = "Existing SNS topic ARN; the caller owns delivery and subscriptions."
  validation {
    condition     = can(regex("^arn:${var.partition}:sns:${var.region}:${var.account_id}:[A-Za-z0-9_-]{1,256}$", var.alarm_action_arn))
    error_message = "Alarm action must be a standard SNS topic ARN in the supplied partition, region and account."
  }
}
variable "alarm_period_seconds" {
  description = "CloudWatch alarm evaluation period in seconds."
  type        = number
  validation {
    condition     = var.alarm_period_seconds == floor(var.alarm_period_seconds) && var.alarm_period_seconds >= 60 && var.alarm_period_seconds % 60 == 0 && var.alarm_period_seconds <= 86400
    error_message = "Alarm period must be a whole multiple of 60 seconds between 60 and 86400."
  }
}
variable "alarm_evaluation_periods" {
  description = "Number of consecutive alarm evaluation periods."
  type        = number
  validation {
    condition     = var.alarm_evaluation_periods == floor(var.alarm_evaluation_periods) && var.alarm_evaluation_periods >= 1 && var.alarm_period_seconds * var.alarm_evaluation_periods <= 86400 && var.alarm_period_seconds * var.alarm_evaluation_periods < var.dlq_retention_seconds
    error_message = "Evaluation periods must be a positive integer with a window at most one day and shorter than DLQ retention."
  }
}
variable "treat_missing_data" {
  description = "CloudWatch policy for missing DLQ metric data."
  type        = string
  validation {
    condition     = contains(["breaching", "notBreaching", "ignore", "missing"], var.treat_missing_data)
    error_message = "Missing data policy must be breaching, notBreaching, ignore or missing."
  }
}
variable "tags" {
  type        = map(string)
  description = "Non-secret ownership and environment metadata."
  validation {
    condition     = length(var.tags) > 0 && length(var.tags) <= 50 && alltrue([for k, v in var.tags : length(trimspace(k)) > 0 && length(k) <= 128 && !startswith(lower(k), "aws:") && length(trimspace(v)) > 0 && length(v) <= 256 && !startswith(lower(v), "aws:") && can(regex("^[\\p{L}\\p{N}\\p{Zs}_.:/=+@-]+$", k)) && can(regex("^[\\p{L}\\p{N}\\p{Zs}_.:/=+@-]+$", v))])
    error_message = "Supply 1 to 50 nonblank tags with keys up to 128 and values up to 256 characters, using Unicode letters, numbers, spaces or _ . : / = + @ -; neither may start with aws:."
  }
}
