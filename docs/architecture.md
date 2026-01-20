# System Architecture

## Overview

The API Health Monitoring System is designed as a distributed, event-driven architecture with three core services that operate independently but coordinate through a shared database and message queue.

---

## Core Components

### 1. API Service

**Responsibility:** Endpoint management

**Functionality:**
- Accepts HTTP requests to create, pause, and resume monitored endpoints
- Validates user input
- Writes configuration to the database
- Does NOT perform any monitoring or scheduling

**Scaling Strategy:**
- Horizontally scalable behind an Application Load Balancer
- Stateless - all state stored in PostgreSQL
- Can run multiple instances without coordination

**Technology:**
- Node.js / TypeScript
- Express.js
- PostgreSQL client

---

### 2. Scheduler Service

**Responsibility:** Job scheduling and enqueueing

**Functionality:**
- Runs on a fixed interval (e.g., every 5 seconds)
- Queries the database for endpoints due for health checks
- Uses row-level locking to prevent duplicate scheduling
- Enqueues jobs to SQS
- Updates `next_check_at` timestamp

**Key Design Decision:**

The scheduler uses PostgreSQL's `FOR UPDATE SKIP LOCKED` feature:

```sql
SELECT *
FROM endpoint_state
WHERE next_check_at <= NOW()
  AND is_paused = false
FOR UPDATE SKIP LOCKED
LIMIT 100;
```

**Why this matters:**
- Multiple schedulers can run safely in parallel
- No duplicate job enqueueing
- Horizontal scalability without coordination or leader election
- No need for distributed locks (like Redis, Zookeeper)

**Scaling Strategy:**
- Can run multiple scheduler instances
- Database handles coordination automatically
- Batch size (`LIMIT 100`) prevents queue flooding

---

### 3. Worker Service

**Responsibility:** Health check execution and state evaluation

**Functionality:**
- Consumes jobs from SQS
- Executes HTTP health checks with timeout protection
- Applies deterministic state transition logic
- Updates database within a transaction
- Emits events only on state changes
- Sends webhook notifications

**Key Design Decision:**

Workers use database transactions with row-level locking:

```sql
BEGIN;
SELECT * FROM endpoint_state WHERE endpoint_id = $1 FOR UPDATE;
-- evaluate state transition
UPDATE endpoint_state SET ...;
-- if state changed:
INSERT INTO events ...;
COMMIT;
```

**Why this matters:**
- Prevents race conditions between concurrent workers
- Guarantees correctness of state counters
- Event emission is atomic with state update

**Scaling Strategy:**
- Horizontally scalable - add more workers to process faster
- SQS provides natural back-pressure
- Each worker is stateless and independent

---

## Data Flow

### Endpoint Creation Flow

1. User sends `POST /api/v1/endpoints`
2. API service validates input
3. Inserts into `endpoints` table
4. Inserts initial state into `endpoint_state` table (state = `UP`, `next_check_at = NOW()`)
5. Returns endpoint ID to user

### Health Check Flow

1. **Scheduler** queries for due endpoints
2. Locks selected rows with `FOR UPDATE SKIP LOCKED`
3. Enqueues job to SQS with endpoint details
4. Updates `next_check_at = NOW() + interval`
5. Commits transaction

6. **Worker** receives job from SQS
7. Executes HTTP request to target URL
8. Compares status code against expected values
9. Locks `endpoint_state` row
10. Evaluates state transition based on counters
11. Updates state and counters
12. If state changed: inserts event, sends notification
13. Commits transaction
14. Deletes message from SQS

---

## Persistence Layer

### PostgreSQL (RDS)

**Why PostgreSQL:**
- Strong consistency required for state transitions
- Supports advanced locking primitives (`FOR UPDATE SKIP LOCKED`)
- Mature, well-understood in production
- Easy to extend with indexes and partitions

**Tables:**

| Table | Purpose | Write Frequency |
|-------|---------|----------------|
| `endpoints` | Configuration | Low (user-driven) |
| `endpoint_state` | Current state | High (every check) |
| `events` | Audit trail | Medium (only on state change) |

**Why separate `endpoint_state` table:**
- Isolates high-frequency writes
- Reduces lock contention on `endpoints`
- Enables efficient scheduler queries with index on `next_check_at`

---

## Message Queue

### AWS SQS

**Why SQS:**
- Decouples scheduler from workers
- Provides automatic retries on failure
- Handles back-pressure naturally
- Fully managed, no operational overhead

**Queue Configuration:**
- Visibility timeout: 60 seconds
- Dead-letter queue: (optional) for failed jobs

**Alternative Consideration:**
In a non-AWS environment, RabbitMQ or Redis Streams could be used with similar semantics.

---

## Notification System

### Webhook-based Notifications

**Design Philosophy:**
- Notifications are **best-effort**
- Failures do not impact system correctness
- State is the source of truth, not notifications

**Why this trade-off:**
- Health monitoring correctness > notification reliability
- Allows system to remain available even if webhook endpoint is down
- Events table provides audit trail for missed notifications

**Future Extensions:**
- SNS/SQS for guaranteed delivery
- Email notifications
- Slack/PagerDuty integrations

---

## AWS Deployment Architecture

### Networking

**VPC Layout:**
- 1 VPC
- 2 Public subnets (for ALB and NAT Gateway)
- 2 Private subnets (for ECS tasks and RDS)

**Why private subnets:**
- Scheduler and Worker do not need public IPs
- RDS must not be publicly accessible
- Reduces attack surface

### Compute

**ECS Fargate:**
- API service: Public ALB → ECS tasks in private subnets
- Scheduler: ECS tasks in private subnets
- Worker: ECS tasks in private subnets

**Why Fargate:**
- No server management
- Pay-per-use
- Auto-scaling support
- Suitable for assignment scope

### IAM

**Least Privilege Principle:**

| Service | Permissions |
|---------|------------|
| API | RDS access only |
| Scheduler | RDS read/write, SQS SendMessage |
| Worker | RDS read/write, SQS ReceiveMessage/DeleteMessage |

---

## Scalability Considerations

### How the system scales

| Load Increase | Scaling Response |
|---------------|------------------|
| More endpoints | Add scheduler instances |
| Faster checks | Add worker instances |
| Higher request rate | Add API instances behind ALB |

### Database Scaling

**Current:**
- Single RDS instance (acceptable for assignment)

**Future:**
- Read replicas for `endpoints` table queries
- Partition `events` table by time
- Connection pooling (PgBouncer)

---

## Design Justifications

### Why NOT use a time-series database?

State transitions are infrequent events, not metrics. PostgreSQL is sufficient and simpler.

### Why NOT use Lambda?

Fixed-interval scheduling and SQS polling are more predictable with long-running containers. Lambda cold starts could affect check timing.

### Why NOT use Kubernetes?

ECS is simpler for this assignment scope and aligns with AWS infrastructure requirements.

---

## Summary

The system is deployed on **ECS Fargate** for operational simplicity. Stateless services are horizontally scalable, while **PostgreSQL acts as the single source of truth** for scheduling and state transitions.

The architecture prioritizes:
- **Correctness** over performance
- **Clarity** over complexity
- **Reliability** over feature richness
