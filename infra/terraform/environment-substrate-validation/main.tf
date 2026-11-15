# Validation harness only. The test run explicitly selects the substrate module.
# There is no deployment root or real-resource plan/apply in this harness.
terraform {
  required_version = "= 1.14.3"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "= 6.21.0"
    }
  }
}
