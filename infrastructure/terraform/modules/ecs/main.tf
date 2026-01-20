resource "aws_ecs_cluster" "this" {
  name = "health-monitor-cluster"
}

# Task definitions and Services are managed via CI/CD pipelines
# to allow for independent deployments.
