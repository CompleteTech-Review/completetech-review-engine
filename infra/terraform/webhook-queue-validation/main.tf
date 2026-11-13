terraform {
  required_version = "= 1.14.3"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "= 6.21.0"
    }
  }
}

module "queue" {
  source                     = "../modules/webhook-queue"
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
