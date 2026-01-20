variable "vpc_id" {
  description = "VPC ID where ECS tasks will run"
  type        = string
}

variable "public_subnets" {
  description = "List of public subnet IDs"
  type        = list(string)
}

variable "private_subnets" {
  description = "List of private subnet IDs"
  type        = list(string)
}

variable "db_endpoint" {
  description = "Database endpoint"
  type        = string
}

variable "sqs_url" {
  description = "SQS Queue URL"
  type        = string
}

variable "task_execution_role_arn" {
  description = "IAM Role ARN for task execution"
  type        = string
}

variable "task_role_arn" {
  description = "IAM Role ARN for task"
  type        = string
}
