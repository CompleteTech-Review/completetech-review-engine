output "source_queue_url" { value = aws_sqs_queue.source.id }
output "source_queue_arn" { value = aws_sqs_queue.source.arn }
output "source_queue_name" { value = aws_sqs_queue.source.name }
output "dlq_url" { value = aws_sqs_queue.dlq.id }
output "dlq_arn" { value = aws_sqs_queue.dlq.arn }
output "dlq_name" { value = aws_sqs_queue.dlq.name }
output "alarm_arn" { value = aws_cloudwatch_metric_alarm.dlq_visible.arn }
