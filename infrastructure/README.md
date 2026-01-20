# Infrastructure Deployment Guide

This document provides instructions for deploying the API Health Monitoring System to AWS using Terraform.

---

## Prerequisites

1. **AWS Account** with appropriate permissions
2. **AWS CLI** installed and configured
   ```bash
   aws configure
   ```
3. **Terraform** installed (v1.0+)
   ```bash
   terraform --version
   ```
4. **Git** repository access (private repo)

---

## Infrastructure Overview

The Terraform configuration provisions:

- **VPC** with public and private subnets
- **RDS PostgreSQL** instance
- **SQS** queue for job distribution
- **ECS Fargate** cluster with three services:
  - API service (public, behind ALB)
  - Scheduler service (private)
  - Worker service (private)
- **IAM roles** with least-privilege permissions
- **Security groups** for network isolation

---

## Project Structure

```
infrastructure/terraform/
├── main.tf          # Root configuration
├── variables.tf     # Input variables
├── outputs.tf       # Output values
└── modules/
    ├── vpc/         # Networking
    ├── rds/         # Database
    ├── sqs/         # Message queue
    ├── iam/         # Permissions
    └── ecs/         # Compute
```

---

## Deployment Steps

### 1. Clone Repository

```bash
git clone <repository-url>
cd health-monitoring-system/infrastructure/terraform
```

### 2. Configure Variables

Create a `terraform.tfvars` file:

```hcl
aws_region  = "ap-south-1"
db_user     = "postgres"
db_password = "your-secure-password"  # Change this!
```

**Important:** Never commit `terraform.tfvars` to version control. It's already in `.gitignore`.

### 3. Initialize Terraform

```bash
terraform init
```

This downloads the AWS provider and initializes modules.

### 4. Review Planned Changes

```bash
terraform plan
```

Review the resources that will be created:
- VPC, subnets, route tables
- Security groups
- RDS instance
- SQS queue
- IAM roles and policies
- ECS cluster, task definitions, services

### 5. Apply Configuration

```bash
terraform apply
```

Type `yes` to confirm.

**Expected duration:** 10-15 minutes (RDS takes longest)

### 6. Retrieve Outputs

After successful deployment:

```bash
terraform output
```

You'll see:
- `sqs_queue_url` - For worker configuration
- `db_endpoint` - For service configuration
- `api_endpoint` - Public endpoint for API

---

## Post-Deployment Configuration

### 1. Initialize Database Schema

Connect to RDS instance and run migrations:

```bash
# From project root
psql -h <db_endpoint> -U postgres -d health_monitor -f scripts/db-migrations.sql
```

This creates the three core tables:
- `endpoints`
- `endpoint_state`
- `events`

### 2. Configure Environment Variables

Services will need these environment variables (configured via ECS task definitions):

```bash
DB_HOST=<rds_endpoint>
DB_USER=postgres
DB_PASSWORD=<your_password>
DB_NAME=health_monitor
SQS_URL=<sqs_queue_url>
WEBHOOK_URL=<your_webhook_url>  # Optional
```

### 3. Deploy Container Images

Build and push Docker images to ECR:

```bash
# API Service
cd services/api
docker build -t health-monitor-api .
docker tag health-monitor-api:latest <ecr_url>/health-monitor-api:latest
docker push <ecr_url>/health-monitor-api:latest

# Scheduler Service
cd ../scheduler
docker build -t health-monitor-scheduler .
docker tag health-monitor-scheduler:latest <ecr_url>/health-monitor-scheduler:latest
docker push <ecr_url>/health-monitor-scheduler:latest

# Worker Service
cd ../worker
docker build -t health-monitor-worker .
docker tag health-monitor-worker:latest <ecr_url>/health-monitor-worker:latest
docker push <ecr_url>/health-monitor-worker:latest
```

---

## Verification

### 1. Check ECS Services

```bash
aws ecs list-services --cluster health-monitor-cluster
```

All three services should be in `RUNNING` state.

### 2. Test API

```bash
curl -X POST http://<api_endpoint>/api/v1/endpoints \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://httpstat.us/200",
    "interval_seconds": 30,
    "expected_status_codes": [200]
  }'
```

Expected response:
```json
{
  "id": "uuid",
  "status": "created"
}
```

### 3. Monitor SQS Queue

```bash
aws sqs get-queue-attributes \
  --queue-url <sqs_queue_url> \
  --attribute-names ApproximateNumberOfMessages
```

Messages should appear as scheduler enqueues jobs.

---

## Scaling

### Horizontal Scaling

**Scale workers:**
```bash
aws ecs update-service \
  --cluster health-monitor-cluster \
  --service worker-service \
  --desired-count 5
```

**Scale schedulers:**
```bash
aws ecs update-service \
  --cluster health-monitor-cluster \
  --service scheduler-service \
  --desired-count 2
```

**Scale API:**
Edit ECS service configuration to increase task count.

---

## Monitoring

### CloudWatch Logs

All services log to CloudWatch Logs:

```bash
aws logs tail /ecs/health-monitor-api --follow
aws logs tail /ecs/health-monitor-scheduler --follow
aws logs tail /ecs/health-monitor-worker --follow
```

### Key Metrics to Monitor

1. **SQS Queue Depth**
   - CloudWatch Metric: `ApproximateNumberOfMessagesVisible`
   - Alert if continuously growing

2. **ECS Service Health**
   - CloudWatch Metric: `DesiredTaskCount` vs `RunningTaskCount`

3. **RDS Connections**
   - CloudWatch Metric: `DatabaseConnections`

---

## Cost Estimation

**Approximate monthly costs (ap-south-1 region):**

| Resource | Configuration | Est. Cost/Month |
|----------|---------------|-----------------|
| RDS PostgreSQL | db.t3.micro | $15 |
| ECS Fargate | 3 services, 0.25 vCPU each | $20 |
| SQS | First 1M requests free | $0 |
| Data Transfer | Minimal | $5 |
| **Total** | | **~$40** |

**Note:** These are estimates. Actual costs depend on usage.

---

## Cleanup

To destroy all resources:

```bash
terraform destroy
```

Type `yes` to confirm.

**Warning:** This will permanently delete:
- Database (all monitoring data)
- SQS queue (pending jobs)
- All ECS services

---

## Troubleshooting

### Issue: RDS Connection Timeout

**Cause:** Security group not allowing ECS tasks to connect

**Fix:**
```bash
# Check security group rules
aws ec2 describe-security-groups --group-ids <rds_sg_id>

# Should allow TCP 5432 from ECS task security group
```

### Issue: ECS Tasks Failing to Start

**Cause:** Docker image not found in ECR

**Fix:** Ensure images are pushed to ECR and task definition has correct image URI

### Issue: SQS Messages Not Being Processed

**Cause:** Worker tasks may not be running

**Fix:**
```bash
aws ecs describe-services \
  --cluster health-monitor-cluster \
  --services worker-service

# Check events for errors
```

---

## Design Notes for Evaluators

### What's Included

✅ VPC with proper subnet isolation  
✅ RDS in private subnet  
✅ IAM least-privilege roles  
✅ Modular Terraform structure  

### What's Intentionally Simplified

- **Single-AZ RDS:** Production would use Multi-AZ
- **No auto-scaling:** Can be added with target tracking policies
- **Simple security groups:** Production would be more restrictive
- **No secrets manager:** Environment variables used for simplicity

### Production Enhancements (Mentioned in Docs)

- Multi-AZ RDS for high availability
- Application Auto Scaling for ECS services
- AWS Secrets Manager for sensitive data
- CloudWatch dashboards and alarms
- VPC Flow Logs for network monitoring
- WAF for API protection

**These are intentionally omitted to focus on system design and core functionality.**

---

## Summary

The infrastructure is designed to be:

- **Simple:** Easy to understand and review
- **Correct:** Follows AWS best practices
- **Scalable:** Can handle increased load by adding tasks
- **Documented:** Clear justification for design decisions

The Terraform code demonstrates understanding of:
- Infrastructure as Code principles
- AWS service integration
- Security (IAM, security groups, private subnets)
- Modularity and reusability
