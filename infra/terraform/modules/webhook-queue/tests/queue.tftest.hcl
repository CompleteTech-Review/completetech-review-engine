mock_provider "aws" {
  mock_data "aws_region" {
    defaults = { region = "us-east-1" }
  }
  mock_data "aws_partition" {
    defaults = { partition = "aws" }
  }
  override_resource {
    override_during = plan
    target          = aws_sqs_queue.source
    values          = { arn = "arn:aws:sqs:us-east-1:123456789012:test-webhook", id = "source-url" }
  }
  override_resource {
    override_during = plan
    target          = aws_sqs_queue.dlq
    values          = { arn = "arn:aws:sqs:us-east-1:123456789012:test-webhook-dlq", id = "dlq-url" }
  }
}

variables {
  environment                = "test"
  queue_name                 = "webhook"
  visibility_timeout_seconds = 30
  source_retention_seconds   = 3600
  dlq_retention_seconds      = 7200
  max_receive_count          = 5
  partition                  = "aws"
  region                     = "us-east-1"
  account_id                 = "123456789012"
  alarm_action_arn           = "arn:aws:sns:us-east-1:123456789012:alerts"
  alarm_period_seconds       = 60
  alarm_evaluation_periods   = 1
  treat_missing_data         = "missing"
  tags                       = { owner = "platform" }
}

run "wiring" {
  command = plan
  assert {
    condition     = aws_sqs_queue.source.name == "test-webhook" && aws_sqs_queue.dlq.name == "test-webhook-dlq" && aws_sqs_queue.source.sqs_managed_sse_enabled && aws_sqs_queue.dlq.sqs_managed_sse_enabled && !aws_sqs_queue.source.fifo_queue && !aws_sqs_queue.dlq.fifo_queue
    error_message = "Queues must be environment scoped, standard and encrypted."
  }
  assert {
    condition     = jsondecode(aws_sqs_queue_redrive_allow_policy.dlq.redrive_allow_policy).redrivePermission == "byQueue" && jsondecode(aws_sqs_queue_redrive_allow_policy.dlq.redrive_allow_policy).sourceQueueArns == [aws_sqs_queue.source.arn]
    error_message = "Only the source queue may use this DLQ."
  }
  assert {
    condition     = jsondecode(aws_sqs_queue_redrive_policy.source.redrive_policy).deadLetterTargetArn == aws_sqs_queue.dlq.arn && jsondecode(aws_sqs_queue_redrive_policy.source.redrive_policy).maxReceiveCount == 5
    error_message = "Redrive must target the DLQ with the configured receive count."
  }
  assert {
    condition     = can(regex("https://github.com/CompleteTech-Review/completetech-review-engine/blob/main/docs/operations/webhook-queue.md#alarm-and-response", aws_cloudwatch_metric_alarm.dlq_visible.alarm_description))
    error_message = "Alarm description must link to the DLQ response runbook."
  }
  assert {
    condition     = aws_cloudwatch_metric_alarm.dlq_visible.metric_name == "ApproximateNumberOfMessagesVisible" && aws_cloudwatch_metric_alarm.dlq_visible.namespace == "AWS/SQS" && aws_cloudwatch_metric_alarm.dlq_visible.dimensions.QueueName == "test-webhook-dlq" && aws_cloudwatch_metric_alarm.dlq_visible.threshold == 1 && aws_cloudwatch_metric_alarm.dlq_visible.statistic == "Maximum" && tolist(aws_cloudwatch_metric_alarm.dlq_visible.alarm_actions)[0] == var.alarm_action_arn
    error_message = "Alarm must observe the DLQ visible count and route to the supplied topic."
  }
  assert {
    condition     = aws_sqs_queue.source.message_retention_seconds == var.source_retention_seconds && aws_sqs_queue.source.tags == var.tags && aws_sqs_queue.dlq.tags == var.tags && aws_cloudwatch_metric_alarm.dlq_visible.tags == var.tags
    error_message = "Retention and tags must use the caller inputs."
  }
  assert {
    condition     = aws_cloudwatch_metric_alarm.dlq_visible.comparison_operator == "GreaterThanOrEqualToThreshold" && aws_cloudwatch_metric_alarm.dlq_visible.period == var.alarm_period_seconds && aws_cloudwatch_metric_alarm.dlq_visible.evaluation_periods == var.alarm_evaluation_periods && aws_cloudwatch_metric_alarm.dlq_visible.treat_missing_data == var.treat_missing_data && length(aws_cloudwatch_metric_alarm.dlq_visible.alarm_actions) == 1
    error_message = "Alarm evaluation and its sole action must use the required inputs."
  }
  assert {
    condition     = output.source_queue_name == "test-webhook" && output.dlq_name == "test-webhook-dlq"
    error_message = "Names must be exposed to callers."
  }
}

run "invalid_retention" {
  command = plan
  variables { dlq_retention_seconds = 3600 }
  expect_failures = [var.dlq_retention_seconds]
}
run "invalid_source_retention" {
  command = plan
  variables { source_retention_seconds = 59 }
  expect_failures = [var.source_retention_seconds]
}
run "invalid_name" {
  command = plan
  variables { queue_name = "webhook.fifo" }
  expect_failures = [var.queue_name]
}
run "invalid_visibility" {
  command = plan
  variables { visibility_timeout_seconds = 43201 }
  expect_failures = [var.visibility_timeout_seconds]
}
run "invalid_receive_count" {
  command = plan
  variables { max_receive_count = 1001 }
  expect_failures = [var.max_receive_count]
}
run "invalid_action_region" {
  command = plan
  variables { alarm_action_arn = "arn:aws:sns:us-west-2:123456789012:alerts" }
  expect_failures = [var.alarm_action_arn]
}
run "invalid_alarm_window" {
  command = plan
  variables { alarm_evaluation_periods = 120 }
  expect_failures = [var.alarm_evaluation_periods]
}
run "invalid_missing_data" {
  command = plan
  variables { treat_missing_data = "healthy" }
  expect_failures = [var.treat_missing_data]
}

run "lower_bounds" {
  command = plan
  variables {
    visibility_timeout_seconds = 0
    source_retention_seconds   = 60
    dlq_retention_seconds      = 120
    max_receive_count          = 1
  }
  assert {
    condition     = aws_sqs_queue.source.visibility_timeout_seconds == 0 && jsondecode(aws_sqs_queue_redrive_policy.source.redrive_policy).maxReceiveCount == 1
    error_message = "Valid lower bounds must be accepted."
  }
}
run "upper_bounds" {
  command = plan
  variables {
    visibility_timeout_seconds = 43200
    source_retention_seconds   = 1209599
    dlq_retention_seconds      = 1209600
    max_receive_count          = 1000
  }
  assert {
    condition     = aws_sqs_queue.source.visibility_timeout_seconds == 43200 && aws_sqs_queue.dlq.message_retention_seconds == 1209600
    error_message = "Valid upper bounds must be accepted."
  }
}
run "invalid_receive_lower" {
  command = plan
  variables { max_receive_count = 0 }
  expect_failures = [var.max_receive_count]
}
run "invalid_dlq_upper" {
  command = plan
  variables { dlq_retention_seconds = 1209601 }
  expect_failures = [var.dlq_retention_seconds]
}
run "invalid_environment" {
  command = plan
  variables { environment = "Production!" }
  expect_failures = [var.environment]
}
run "invalid_period" {
  command = plan
  variables { alarm_period_seconds = 61 }
  expect_failures = [var.alarm_period_seconds]
}
run "invalid_account" {
  command = plan
  variables { account_id = "bad" }
  expect_failures = [var.account_id]
}

run "partition_invalid" {
  command = plan
  variables {
    partition = "aws-iso"
  }
  expect_failures = [var.partition]
}

run "region_invalid" {
  command = plan
  variables {
    region = "useast1"
  }
  expect_failures = [var.region]
}

run "empty_tags" {
  command = plan
  variables {
    tags = {}
  }
  expect_failures = [var.tags]
}

run "blank_tag_value" {
  command = plan
  variables {
    tags = { k = " " }
  }
  expect_failures = [var.tags]
}

run "blank_tag_key" {
  command = plan
  variables {
    tags = { " " = "value" }
  }
  expect_failures = [var.tags]
}

run "action_partition" {
  command = plan
  variables {
    alarm_action_arn = "arn:aws-cn:sns:us-east-1:123456789012:alerts"
  }
  expect_failures = [var.alarm_action_arn]
}

run "action_account" {
  command = plan
  variables {
    alarm_action_arn = "arn:aws:sns:us-east-1:123456789013:alerts"
  }
  expect_failures = [var.alarm_action_arn]
}

run "fractional_visibility" {
  command = plan
  variables {
    visibility_timeout_seconds = 30.5
  }
  expect_failures = [var.visibility_timeout_seconds]
}

run "fractional_source_retention" {
  command = plan
  variables {
    source_retention_seconds = 3600.5
  }
  expect_failures = [var.source_retention_seconds]
}

run "fractional_dlq_retention" {
  command = plan
  variables {
    dlq_retention_seconds = 7200.5
  }
  expect_failures = [var.dlq_retention_seconds]
}

run "fractional_receive" {
  command = plan
  variables {
    max_receive_count = 5.5
  }
  expect_failures = [var.max_receive_count]
}

run "name_too_long" {
  command = plan
  variables {
    queue_name = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  }
  expect_failures = [var.queue_name]
}

run "evaluation_day_limit" {
  command = plan
  variables {
    alarm_period_seconds     = 3600
    alarm_evaluation_periods = 25
    dlq_retention_seconds    = 100000
  }
  expect_failures = [var.alarm_evaluation_periods]
}

run "evaluation_zero" {
  command = plan
  variables {
    alarm_evaluation_periods = 0
  }
  expect_failures = [var.alarm_evaluation_periods]
}

run "period_too_large" {
  command = plan
  variables {
    alarm_period_seconds  = 86460
    dlq_retention_seconds = 100000
  }
  expect_failures = [var.alarm_period_seconds]
}

run "source_too_large" {
  command = plan
  variables {
    source_retention_seconds = 1209601
  }
  expect_failures = [var.source_retention_seconds]
}

run "visibility_negative" {
  command = plan
  variables {
    visibility_timeout_seconds = -1
  }
  expect_failures = [var.visibility_timeout_seconds]
}

run "environment_trailing_hyphen" {
  command = plan
  variables {
    environment = "prod-"
  }
  expect_failures = [var.environment]
}

run "environment_double_hyphen" {
  command = plan
  variables {
    environment = "prod--a"
  }
  expect_failures = [var.environment]
}

run "environment_too_long" {
  command = plan
  variables {
    environment = "abcdefghijklmnopqrstu"
  }
  expect_failures = [var.environment]
}

run "name_leading_hyphen" {
  command = plan
  variables {
    queue_name = "-queue"
  }
  expect_failures = [var.queue_name]
}

run "name_leading_underscore" {
  command = plan
  variables {
    queue_name = "_queue"
  }
  expect_failures = [var.queue_name]
}

run "reserved_tag" {
  command = plan
  variables {
    tags = { "AwS:owner" = "x" }
  }
  expect_failures = [var.tags]
}

run "long_tag_key" {
  command = plan
  variables {
    tags = { "kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk" = "x" }
  }
  expect_failures = [var.tags]
}

run "long_tag_value" {
  command = plan
  variables {
    tags = { k = "vvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvv" }
  }
  expect_failures = [var.tags]
}

run "valid_name_and_tag_boundaries" {
  command = plan
  variables {
    environment = "abcdefghijklmnopqrst"
    queue_name  = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ012"
    tags        = { (join("", [for i in range(128) : "k"])) = join("", [for i in range(256) : "v"]) }
  }
  assert {
    condition     = length(aws_sqs_queue.dlq.name) == 80 && length(keys(aws_sqs_queue.source.tags)[0]) == 128
    error_message = "Valid maximum name and tag lengths must be accepted."
  }
}
run "provider_region_mismatch" {
  command = plan
  override_data {
    target = data.aws_region.current
    values = { region = "us-west-2" }
  }
  expect_failures = [aws_sqs_queue.source]
}
run "provider_partition_mismatch" {
  command = plan
  override_data {
    target = data.aws_partition.current
    values = { partition = "aws-cn" }
  }
  expect_failures = [aws_sqs_queue.source]
}

run "fractional_evaluation" {
  command = plan
  variables { alarm_evaluation_periods = 1.5 }
  expect_failures = [var.alarm_evaluation_periods]
}

run "too_many_tags" {
  command = plan
  variables { tags = { for i in range(51) : "tag${i}" => "value" } }
  expect_failures = [var.tags]
}

run "invalid_tag_key_character" {
  command = plan
  variables { tags = { "owner#!" = "value" } }
  expect_failures = [var.tags]
}

run "invalid_tag_value_character" {
  command = plan
  variables { tags = { owner = "a<b>" } }
  expect_failures = [var.tags]
}

run "reserved_tag_value" {
  command = plan
  variables { tags = { owner = "AWS:reserved" } }
  expect_failures = [var.tags]
}

run "valid_tag_count_unicode_and_symbols" {
  command = plan
  variables { tags = merge({ "équipe _.:/=+@-" = "東京 １２ _.:/=+@-" }, { for i in range(49) : "tag${i}" => "value" }) }
  assert {
    condition     = length(aws_sqs_queue.source.tags) == 50
    error_message = "Fifty tags with Unicode letters, numbers and allowed symbols must be accepted."
  }
}
