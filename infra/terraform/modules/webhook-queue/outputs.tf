output "source_queue_url" {
  description = "URL of the source queue."
  value       = aws_sqs_queue.source.id
}
output "source_queue_arn" {
  description = "ARN of the source queue."
  value       = aws_sqs_queue.source.arn
}
output "source_queue_name" {
  description = "Name of the source queue."
  value       = aws_sqs_queue.source.name
}
output "dlq_url" {
  description = "URL of the dead-letter queue."
  value       = aws_sqs_queue.dlq.id
}
output "dlq_arn" {
  description = "ARN of the dead-letter queue."
  value       = aws_sqs_queue.dlq.arn
}
output "dlq_name" {
  description = "Name of the dead-letter queue."
  value       = aws_sqs_queue.dlq.name
}
output "alarm_arn" {
  description = "ARN of the DLQ visible-message alarm."
  value       = aws_cloudwatch_metric_alarm.dlq_visible.arn
}
