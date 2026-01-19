output "sqs_queue_url" {
  value = module.sqs.queue_url
}

output "db_endpoint" {
  value = module.rds.endpoint
}
