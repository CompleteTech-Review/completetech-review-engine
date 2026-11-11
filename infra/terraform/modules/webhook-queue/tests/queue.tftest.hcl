mock_provider "aws" {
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
    condition     = aws_cloudwatch_metric_alarm.dlq_visible.metric_name == "ApproximateNumberOfMessagesVisible" && aws_cloudwatch_metric_alarm.dlq_visible.namespace == "AWS/SQS" && aws_cloudwatch_metric_alarm.dlq_visible.dimensions.QueueName == "test-webhook-dlq" && aws_cloudwatch_metric_alarm.dlq_visible.threshold == 1 && aws_cloudwatch_metric_alarm.dlq_visible.statistic == "Maximum" && tolist(aws_cloudwatch_metric_alarm.dlq_visible.alarm_actions)[0] == var.alarm_action_arn
    error_message = "Alarm must observe the DLQ visible count and route to the supplied topic."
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
