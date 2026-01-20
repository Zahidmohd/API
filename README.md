# API Health Monitoring System

A self-hosted, scalable API health monitoring system that periodically checks the health of user-defined API endpoints and notifies when their health status changes.

## Overview

This system monitors API endpoints based on user-defined configurations, evaluates their health status, detects meaningful state changes, and sends notifications when endpoints transition between UP and DOWN states.

**Key Features:**
- Health state management with configurable thresholds
- Horizontal scalability without coordination overhead
- Transaction-safe state transitions
- Queue-based job distribution
- Best-effort webhook notifications

## Architecture

The system consists of three independent services:

### API Service
RESTful API for managing monitored endpoints. Handles:
- Creating new endpoints to monitor
- Pausing/resuming monitoring
- Configuring check intervals and health criteria

### Scheduler Service
Selects endpoints due for health checks and enqueues jobs to SQS. Uses PostgreSQL's `FOR UPDATE SKIP LOCKED` to enable safe concurrent execution across multiple scheduler instances.

### Worker Service
Consumes jobs from SQS, executes HTTP health checks, evaluates state transitions, and sends notifications when health status changes.

### Supporting Infrastructure
- **PostgreSQL (RDS)** - Single source of truth for configuration and state
- **SQS** - Decouples scheduling from execution
- **Webhook** - Notification delivery

For detailed architecture, see: [docs/architecture.md](docs/architecture.md)

## Health Logic

Each endpoint has a health state: **UP** or **DOWN**

**State transition rules:**
- UP → DOWN after **3 consecutive failures**
- DOWN → UP after **2 consecutive successes**

Events are emitted only when state changes occur, preventing alert storms.

See: [docs/health-check-flow.md](docs/health-check-flow.md)

## Database Schema

Three core tables:

```sql
endpoints       -- Endpoint configuration (url, interval, expected status codes)
endpoint_state  -- Current health state, counters, scheduling metadata
events          -- State change history (audit trail)
```

Indexes optimize scheduler queries and event lookups.

Schema: [scripts/db-migrations.sql](scripts/db-migrations.sql)

## API Endpoints

**Base URL:** `/api/v1`

### Create Endpoint
```bash
POST /endpoints
Content-Type: application/json

{
  "url": "https://example.com/health",
  "interval_seconds": 30,
  "expected_status_codes": [200, 204],
  "timeout_ms": 3000
}
```

### Pause/Resume
```bash
POST /endpoints/{id}/pause
POST /endpoints/{id}/resume
```

Full API documentation: [docs/API_DOCUMENTATION.md](docs/API_DOCUMENTATION.md)

## Quick Start

### Prerequisites

- Docker and Docker Compose
- Node.js 16+
- PostgreSQL client (optional)

### Local Setup

1. **Start PostgreSQL:**
   ```bash
   docker-compose up -d
   ```

2. **Initialize database:**
   ```bash
   psql -h localhost -U postgres -d health_monitor -f scripts/db-migrations.sql
   ```

3. **Install dependencies:**
   ```bash
   cd services/api && npm install
   cd ../scheduler && npm install
   cd ../worker && npm install
   ```

4. **Configure environment variables:**

   Create `.env` files for each service:
   
   ```bash
   # services/api/.env
   DB_HOST=localhost
   DB_USER=postgres
   DB_PASSWORD=postgres
   DB_NAME=health_monitor
   PORT=3000
   
   # services/scheduler/.env
   DB_HOST=localhost
   DB_USER=postgres
   DB_PASSWORD=postgres
   DB_NAME=health_monitor
   SQS_URL=<sqs-url>
   
   # services/worker/.env
   DB_HOST=localhost
   DB_USER=postgres
   DB_PASSWORD=postgres
   DB_NAME=health_monitor
   SQS_URL=<sqs-url>
   WEBHOOK_URL=https://webhook.site/your-unique-url
   ```

5. **Run services** (in separate terminals):
   ```bash
   # Terminal 1
   cd services/api && npm run dev
   
   # Terminal 2
   cd services/scheduler && npm start
   
   # Terminal 3
   cd services/worker && npm start
   ```

6. **Test the system:**
   ```bash
   curl -X POST http://localhost:3000/api/v1/endpoints \
     -H "Content-Type: application/json" \
     -d '{
       "url": "https://httpstat.us/200",
       "interval_seconds": 30,
       "expected_status_codes": [200]
     }'
   ```

## Infrastructure Deployment

Infrastructure is managed with Terraform for AWS.

### Deploy to AWS

1. **Configure AWS credentials:**
   ```bash
   aws configure
   ```

2. **Initialize Terraform:**
   ```bash
   cd infrastructure/terraform
   terraform init
   ```

3. **Create `terraform.tfvars`:**
   ```hcl
   aws_region  = "ap-south-1"
   db_user     = "postgres"
   db_password = "your-secure-password"
   ```

4. **Deploy:**
   ```bash
   terraform plan
   terraform apply
   ```

5. **Initialize database:**
   ```bash
   psql -h <rds_endpoint> -U postgres -d health_monitor -f ../../scripts/db-migrations.sql
   ```

Deployment guide: [infrastructure/README.md](infrastructure/README.md)

## Design Decisions

Key architectural choices:

- **PostgreSQL over NoSQL** - Strong consistency required for state transitions; `FOR UPDATE SKIP LOCKED` enables safe concurrent scheduling
- **Best-effort notifications** - Health state correctness is prioritized over notification delivery guarantees
- **Event emission on state change only** - Prevents database bloat and alert storms
- **SQS for job distribution** - Natural back-pressure and decoupling between scheduler and workers
- **ECS Fargate** - Simpler operations compared to managing EC2 instances

See [architecture.md](docs/architecture.md) for detailed design rationale.

## Scalability

The system scales horizontally:

- **API Service** - Add instances behind load balancer
- **Scheduler Service** - Run multiple instances (safe via `SKIP LOCKED`)
- **Worker Service** - Scale based on SQS queue depth

Database coordination eliminates need for leader election or distributed locks.

## Failure Handling

The system is designed for resilience:

- **Worker crashes** - SQS redelivery ensures job completion
- **Scheduler crashes** - Overdue checks picked up on restart
- **Database errors** - Transaction rollback, job retry
- **Notification failures** - Logged, state update proceeds

Detailed failure analysis: [docs/failure-handling.md](docs/failure-handling.md)

## Documentation

- [Architecture](docs/architecture.md) - System design and component interactions
- [Health Check Flow](docs/health-check-flow.md) - State machine and concurrency control
- [Failure Handling](docs/failure-handling.md) - Resilience and recovery mechanisms
- [API Documentation](docs/API_DOCUMENTATION.md) - Endpoint specifications
- [System Diagrams](docs/diagrams/TEXT_DIAGRAMS.md) - Architecture visualizations

## Project Structure

```
├── services/
│   ├── api/          # REST API service
│   ├── scheduler/    # Job scheduling service
│   └── worker/       # Health check execution service
│
├── infrastructure/
│   └── terraform/    # AWS infrastructure as code
│       ├── modules/  # VPC, RDS, SQS, IAM, ECS
│       └── ...
│
├── docs/            # Architecture and design documentation
├── scripts/         # Database migrations
└── docker-compose.yml  # Local development setup
```

## Technology Stack

- **Backend:** Node.js, TypeScript
- **Database:** PostgreSQL
- **Queue:** AWS SQS
- **Infrastructure:** Terraform, AWS (ECS, RDS, SQS, IAM)
- **Local Development:** Docker Compose

## Contributing

### Code Style

- Use TypeScript for all services
- Keep functions pure and testable
- Use transactions for database operations
- Document design decisions

### Testing Locally

```bash
# View endpoint states
psql -h localhost -U postgres -d health_monitor -c \
  "SELECT e.url, es.current_state, es.consecutive_failures 
   FROM endpoints e 
   JOIN endpoint_state es ON e.id = es.endpoint_id;"

# View state change events
psql -h localhost -U postgres -d health_monitor -c \
  "SELECT * FROM events ORDER BY occurred_at DESC;"
```

### Terraform Validation

```bash
cd infrastructure/terraform
terraform validate
```

## License

MIT
