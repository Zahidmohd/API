resource "aws_sqs_queue" "this" {
  name                      = "health-check-queue"
  visibility_timeout_seconds = 60
}

output "queue_url" {
  value = aws_sqs_queue.this.url
}

output "queue_arn" {
  value = aws_sqs_queue.this.arn
}
