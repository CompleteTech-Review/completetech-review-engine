output "vpc_id" { value = aws_vpc.environment.id }
output "private_subnet_ids" { value = [for subnet in aws_subnet.private : subnet.id] }
output "workload_security_group_id" { value = aws_security_group.workload.id }
output "database_endpoint" { value = aws_db_instance.database.endpoint }
output "database_master_secret_arn" {
  description = "Reference only; this module never retrieves the RDS master secret value. Do not give the master role to application paths."
  value       = aws_db_instance.database.master_user_secret[0].secret_arn
}
output "storage_key_arn" { value = aws_kms_key.data.arn }
output "evidence_bucket_arn" { value = aws_s3_bucket.evidence.arn }
output "webhook_queue_url" { value = module.webhook_queue.source_queue_url }
output "webhook_queue_arn" { value = module.webhook_queue.source_queue_arn }
output "webhook_dlq_arn" { value = module.webhook_queue.dlq_arn }
