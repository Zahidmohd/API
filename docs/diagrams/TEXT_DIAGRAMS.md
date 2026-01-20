# System Diagrams (Text Format)

Since creating visual diagrams may be time-consuming, here are text-based representations that clearly convey the architecture.

**Note:** These can be converted to visual diagrams using tools like draw.io, Lucidchart, or PlantUML if time permits.

---

## 1. High-Level System Architecture

```
┌──────────────────────────────────────────────────────────────┐
│                         USER/CLIENT                           │
└────────────────────┬─────────────────────────────────────────┘
                     │ HTTP Requests
                     │ (Create/Pause/Resume endpoints)
                     ▼
┌──────────────────────────────────────────────────────────────┐
│                       API SERVICE                             │
│  - Express.js REST API                                        │
│  - Validates input                                            │
│  - Writes to database                                         │
└────────────────────┬─────────────────────────────────────────┘
                     │ Writes
                     ▼
┌──────────────────────────────────────────────────────────────┐
│                   POSTGRESQL (RDS)                            │
│                                                               │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐       │
│  │  endpoints   │  │endpoint_state│  │   events     │       │
│  │  (config)    │  │ (state+ctrs) │  │  (history)   │       │
│  └──────────────┘  └──────────────┘  └──────────────┘       │
└──────────┬────────────────────┬──────────────────────────────┘
           │                    │
           │ Reads (scheduled)  │ Reads/Writes (state updates)
           ▼                    │
┌────────────────────────┐      │
│   SCHEDULER SERVICE    │      │
│  - Queries due checks  │      │
│  - FOR UPDATE SKIP     │      │
│    LOCKED              │      │
│  - Enqueues to SQS     │      │
└────────┬───────────────┘      │
         │ Enqueues jobs        │
         ▼                      │
┌────────────────────────┐      │
│     SQS QUEUE          │      │
│  - Job distribution    │      │
│  - Back-pressure       │      │
└────────┬───────────────┘      │
         │ Consumes jobs        │
         ▼                      │
┌────────────────────────┐      │
│    WORKER SERVICE      │      │
│  - HTTP health check   │      │
│  - State evaluation    │      │
│  - Event emission      ├──────┘
│  - Notification        │
└────────┬───────────────┘
         │ Sends webhook
         ▼
┌────────────────────────┐
│   WEBHOOK ENDPOINT     │
│  (User-defined)        │
└────────────────────────┘
```

**Key Flows:**
1. User → API → Database (endpoint registration)
2. Scheduler → Database → SQS (job scheduling)
3. Worker → SQS → Database → Webhook (health checking)

---

## 2. Data Flow Diagram

```
ENDPOINT CREATION
─────────────────
1. POST /api/v1/endpoints
   │
   ├─→ INSERT INTO endpoints (id, url, interval, ...)
   │
   └─→ INSERT INTO endpoint_state (endpoint_id, state='UP', next_check=NOW())


SCHEDULING FLOW
───────────────
Scheduler (every 5s)
   │
   ├─→ SELECT * FROM endpoint_state
   │   WHERE next_check_at <= NOW()
   │   FOR UPDATE SKIP LOCKED
   │   LIMIT 100
   │
   ├─→ For each row:
   │   ├─→ Enqueue to SQS: {endpoint_id, url, timeout, ...}
   │   └─→ UPDATE endpoint_state SET next_check_at = NOW() + interval
   │
   └─→ COMMIT


HEALTH CHECK FLOW
─────────────────
Worker polls SQS
   │
   ├─→ Receive message: {endpoint_id, url, ...}
   │
   ├─→ HTTP GET/POST to target URL (with timeout)
   │
   ├─→ Success? → isSuccess = true
   │   Failure/Timeout? → isSuccess = false
   │
   ├─→ BEGIN TRANSACTION
   │   │
   │   ├─→ SELECT * FROM endpoint_state
   │   │   WHERE endpoint_id = X
   │   │   FOR UPDATE
   │   │
   │   ├─→ Apply state logic:
   │   │   - Update counters (consecutive_successes/failures)
   │   │   - Evaluate transition (UP→DOWN or DOWN→UP?)
   │   │
   │   ├─→ UPDATE endpoint_state
   │   │   SET state=X, counters=Y, last_checked=NOW()
   │   │
   │   ├─→ IF state changed:
   │   │   ├─→ INSERT INTO events (old_state, new_state, ...)
   │   │   └─→ Send webhook notification (best-effort)
   │   │
   │   └─→ COMMIT
   │
   └─→ Delete SQS message (acknowledge)


STATE TRANSITION LOGIC
──────────────────────
Current State: UP
  ├─→ Success → consecutive_successes++, consecutive_failures=0
  │             State remains UP
  │
  └─→ Failure → consecutive_failures++, consecutive_successes=0
                If consecutive_failures >= 3:
                  State becomes DOWN
                  ├─→ INSERT event (UP→DOWN)
                  └─→ Send notification

Current State: DOWN
  ├─→ Failure → consecutive_failures++, consecutive_successes=0
  │             State remains DOWN
  │
  └─→ Success → consecutive_successes++, consecutive_failures=0
                If consecutive_successes >= 2:
                  State becomes UP
                  ├─→ INSERT event (DOWN→UP)
                  └─→ Send notification
```

---

## 3. AWS Deployment Layout

```
┌─────────────────────────────────────────────────────────────────┐
│                           AWS REGION                             │
│                                                                   │
│  ┌────────────────────────────────────────────────────────────┐ │
│  │                         VPC (10.0.0.0/16)                   │ │
│  │                                                              │ │
│  │  ┌──────────────────┐           ┌──────────────────┐       │ │
│  │  │  Public Subnet   │           │  Public Subnet   │       │ │
│  │  │  (10.0.0.0/24)   │           │  (10.0.1.0/24)   │       │ │
│  │  │                  │           │                  │       │ │
│  │  │  ┌────────────┐  │           │                  │       │ │
│  │  │  │    ALB     │  │           │  (NAT Gateway)   │       │ │
│  │  │  └─────┬──────┘  │           │                  │       │ │
│  │  └────────┼─────────┘           └──────────────────┘       │ │
│  │           │                                                 │ │
│  │           │ Routes to ECS Tasks                            │ │
│  │           ▼                                                 │ │
│  │  ┌──────────────────┐           ┌──────────────────┐       │ │
│  │  │ Private Subnet   │           │ Private Subnet   │       │ │
│  │  │ (10.0.10.0/24)   │           │ (10.0.11.0/24)   │       │ │
│  │  │                  │           │                  │       │ │
│  │  │ ┌──────────────┐ │           │ ┌──────────────┐ │       │ │
│  │  │ │ ECS Tasks    │ │           │ │ ECS Tasks    │ │       │ │
│  │  │ ├──────────────┤ │           │ ├──────────────┤ │       │ │
│  │  │ │ API (public) │ │           │ │ API (public) │ │       │ │
│  │  │ │ Scheduler    │ │           │ │ Scheduler    │ │       │ │
│  │  │ │ Worker       │ │           │ │ Worker       │ │       │ │
│  │  │ └──────────────┘ │           │ └──────────────┘ │       │ │
│  │  │                  │           │                  │       │ │
│  │  │ ┌──────────────┐ │           │ ┌──────────────┐ │       │ │
│  │  │ │     RDS      │ │           │ │     RDS      │ │       │ │
│  │  │ │  PostgreSQL  │ │           │ │  (standby)   │ │       │ │
│  │  │ │  (primary)   │ ◄───────────┤ │  Multi-AZ    │ │       │ │
│  │  │ └──────────────┘ │           │ └──────────────┘ │       │ │
│  │  └──────────────────┘           └──────────────────┘       │ │
│  │                                                              │ │
│  └──────────────────────────────────────────────────────────────┘ │
│                                                                   │
│  ┌────────────────────────────────────────────────────────────┐ │
│  │                      SQS Queue                              │ │
│  │               (health-check-queue)                          │ │
│  └────────────────────────────────────────────────────────────┘ │
│                                                                   │
│  ┌────────────────────────────────────────────────────────────┐ │
│  │                      IAM Roles                              │ │
│  │  - ECS Task Execution Role (logs, ECR)                     │ │
│  │  - ECS Task Role (RDS, SQS)                                │ │
│  └────────────────────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────┘
```

**Security:**
- RDS only accessible from private subnets
- Worker and Scheduler have no public IPs
- API accessible via ALB only
- IAM roles follow least privilege

**Note:** Diagram shows Multi-AZ for completeness, but assignment uses Single-AZ.

---

## 4. Concurrency Control

```
SCENARIO: Multiple Schedulers
─────────────────────────────

Scheduler A (Instance 1)          Scheduler B (Instance 2)
      │                                  │
      │  SELECT ... FOR UPDATE           │
      │  SKIP LOCKED LIMIT 100           │
      ▼                                  ▼
┌─────────────┐                    ┌─────────────┐
│ Locks       │                    │ Locks       │
│ Rows 1-100  │                    │ Rows 101-200│
└─────────────┘                    └─────────────┘
      │                                  │
      │  Update next_check_at            │  Update next_check_at
      │  Enqueue to SQS                  │  Enqueue to SQS
      │  COMMIT                          │  COMMIT
      ▼                                  ▼
No overlap, no duplicates!


SCENARIO: Multiple Workers
──────────────────────────

Worker A                          Worker B
    │                                 │
    │  Receive job for                │  Receive job for
    │  endpoint X                     │  endpoint Y
    ▼                                 ▼
    BEGIN TRANSACTION                 BEGIN TRANSACTION
    │                                 │
    │  SELECT * FROM                  │  SELECT * FROM
    │  endpoint_state                 │  endpoint_state
    │  WHERE id = X                   │  WHERE id = Y
    │  FOR UPDATE                     │  FOR UPDATE
    ▼                                 ▼
    Locks row X                       Locks row Y
    │                                 │
    │  Update counters                │  Update counters
    │  Evaluate state                 │  Evaluate state
    │  Insert event (if changed)      │  Insert event (if changed)
    ▼                                 ▼
    COMMIT                            COMMIT

No conflict! Each worker processes different endpoints.


SCENARIO: Duplicate SQS Message (Race Condition)
─────────────────────────────────────────────────

Worker A                          Worker B
    │                                 │
    │  Receive job for                │  Receive SAME job for
    │  endpoint X                     │  endpoint X (duplicate)
    ▼                                 ▼
    BEGIN TRANSACTION                 BEGIN TRANSACTION
    │                                 │
    │  SELECT * FROM                  │  SELECT * FROM
    │  endpoint_state                 │  endpoint_state
    │  WHERE id = X                   │  WHERE id = X
    │  FOR UPDATE                     │  FOR UPDATE
    ▼                                 │
    Locks row X                       │  ← WAITS for lock
    │                                 │
    │  Update counters (e.g., fail=1) │
    │  State still UP                 │
    │  No event                       │
    ▼                                 │
    COMMIT                            │
    │                                 ▼
    │                                 Now acquires lock
    │                                 Reads fail=1 (updated value)
    │                                 Applies same logic
    │                                 Updates to fail=2 (correct!)
    │                                 ▼
    │                                 COMMIT

Result: Both updates are correct. State counters remain accurate.
```

---

## 5. Failure Recovery Diagram

```
SCHEDULER CRASH
───────────────
Before crash:
  endpoint_state: next_check_at = 08:00:00

  [CRASH at 08:00:05]

After restart (08:01:00):
  SELECT * FROM endpoint_state
  WHERE next_check_at <= NOW()   ← Includes 08:00:00 (overdue)

Result: Overdue checks are picked up immediately


WORKER CRASH (Before Commit)
─────────────────────────────
  Worker receives SQS message
  Executes health check
  BEGIN TRANSACTION
  [CRASH]

  SQS visibility timeout expires (60s)
  Message becomes visible again
  Another worker processes it ✓


WORKER CRASH (After Commit)
────────────────────────────
  Worker receives SQS message
  Executes health check
  BEGIN TRANSACTION
  Update database
  COMMIT ✓
  [CRASH before deleting SQS message]

  SQS message becomes visible again
  Another worker receives it
  Applies same state logic
  Result is idempotent ✓


DATABASE CONNECTION LOSS
────────────────────────
  Worker executes health check
  Tries to BEGIN TRANSACTION
  [Connection lost]

  catch (err):
    Do NOT delete SQS message
    Message will be retried ✓
```

---

## Summary

These text-based diagrams provide clear architectural understanding:

1. **System Architecture** - Component relationships
2. **Data Flow** - Step-by-step processing
3. **AWS Deployment** - Infrastructure layout
4. **Concurrency Control** - How locking prevents races
5. **Failure Recovery** - Self-healing behavior

**For visual diagrams:**
- Use PlantUML with these descriptions
- Convert to PNG using draw.io
- Include in `docs/diagrams/` folder

**Time permitting, create visual versions. Text diagrams are sufficient for submission.**
