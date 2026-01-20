variable "aws_region" {
    description = "AWS region for infrastructure deployment"
    type = string
  default     = "ap-south-1"
}

variable "db_user" {
    description = "PostgreSQL database username"
    type = string
  default     = "postgres"
}

variable "db_password" {
    description = "PostgreSQL database password"
    type = string
    sensitive = true
}
