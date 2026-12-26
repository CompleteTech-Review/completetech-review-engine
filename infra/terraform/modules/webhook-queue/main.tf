data "aws_region" "current" {}
data "aws_partition" "current" {}

resource "aws_sqs_queue" "source" {
  name                       = "${var.environment}-${var.queue_name}"
  fifo_queue                 = false
  sqs_managed_sse_enabled    = true
  visibility_timeout_seconds = var.visibility_timeout_seconds
  message_retention_seconds  = var.source_retention_seconds
  tags                       = var.tags

  lifecycle {
    prevent_destroy = true
    precondition {
      condition     = data.aws_region.current.region == var.region && data.aws_partition.current.partition == var.partition
      error_message = "Declared region and partition must match the AWS provider."
    }
  }
}

resource "aws_sqs_queue" "dlq" {
  name                      = "${var.environment}-${var.queue_name}-dlq"
  fifo_queue                = false
  sqs_managed_sse_enabled   = true
  message_retention_seconds = var.dlq_retention_seconds
  tags                      = var.tags

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_sqs_queue_redrive_allow_policy" "dlq" {
  queue_url = aws_sqs_queue.dlq.id
  redrive_allow_policy = jsonencode({
    redrivePermission = "byQueue"
    sourceQueueArns   = [aws_sqs_queue.source.arn]
  })
}

resource "aws_sqs_queue_redrive_policy" "source" {
  queue_url = aws_sqs_queue.source.id
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dlq.arn
    maxReceiveCount     = var.max_receive_count
  })
  depends_on = [aws_sqs_queue_redrive_allow_policy.dlq]
}

resource "aws_cloudwatch_metric_alarm" "dlq_visible" {
  alarm_name          = "${var.environment}-${var.queue_name}-dlq-visible"
  alarm_description   = "Visible messages in the webhook dead-letter queue. Runbook: https://github.com/CompleteTech-Review/completetech-review-engine/blob/main/docs/operations/webhook-queue.md#alarm-and-response"
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = aws_sqs_queue.dlq.name }
  statistic           = "Maximum"
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 1
  period              = var.alarm_period_seconds
  evaluation_periods  = var.alarm_evaluation_periods
  treat_missing_data  = var.treat_missing_data
  alarm_actions       = [var.alarm_action_arn]
  tags                = var.tags
}
