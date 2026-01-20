# Failure Handling

This document describes how the system behaves under various failure scenarios and the design decisions that ensure reliability.

---

## Design Philosophy

### Core Principle

**Health checking correctness is more important than notification delivery or operational convenience.**

This means:
- State updates must be correct even if notifications fail
- The database is the single source of truth
- Services can crash and recovery is automatic
- No manual intervention should be required for transient failures

---

## Failure Categories

### 1. Health Check Failures (Expected Behavior)

These are not system failures - they are the signals the system is designed to detect.

| Failure Type | How Detected | System Response |
|--------------|--------------|-----------------|
| HTTP timeout | Request exceeds `timeout_ms` | Counted as failure |
| Connection refused | TCP connection fails | Counted as failure |
| Wrong status code | Status not in `expected_status_codes` | Counted as failure |
| Network unreachable | DNS or routing failure | Counted as failure |

**Handling:**
- All treated uniformly as "check failed"
- Counter incremented
- No retries (retries would corrupt state)
- State transition evaluated normally

---

### 2. Infrastructure Failures

#### API Service Crash

**Impact:**
- New endpoints cannot be created
- Existing monitoring continues normally

**Why system continues:**
- Scheduler and Worker are independent services
- Monitoring configuration is in the database
- No dependency on API service for health checks

**Recovery:**
- ECS/Fargate automatically restarts crashed tasks
- New requests are routed to healthy instances by ALB
- No data loss (all state in RDS)

---

#### Scheduler Crash

**Impact:**
- Health checks stop being scheduled temporarily

**Why this is safe:**
- Endpoints remain in database with stale `next_check_at`
- When scheduler restarts, it immediately picks up overdue checks
- Worker queue drains but no jobs are lost

**Recovery:**
```sql
-- Scheduler queries after restart:
SELECT * FROM endpoint_state
WHERE next_check_at <= NOW()  -- includes overdue checks
FOR UPDATE SKIP LOCKED;
```

**Result:** System "catches up" naturally.

**Maximum delay:** Scheduler restart time + check interval

---

#### Worker Crash

**Scenario 1: Crash before database commit**

**What happens:**
1. Worker receives SQS message
2. Executes health check
3. Crashes before committing transaction
4. SQS visibility timeout expires (60 seconds)
5. Message becomes visible again
6. Another worker processes it

**Result:** No data loss, check is re-executed

**Important:** Health check is re-run, which is correct behavior (idempotent operation)

---

**Scenario 2: Crash after database commit, before SQS delete**

**What happens:**
1. Worker executes check, commits state update
2. Crashes before deleting SQS message
3. SQS message becomes visible again
4. Another worker processes same job

**Result:**
- State already updated
- Worker locks row with `FOR UPDATE`
- Applies state logic again (idempotent)
- No corruption

**Why this is safe:** State evaluation is deterministic and based on database state, not message content.

---

**Scenario 3: All workers crash**

**Impact:**
- SQS queue builds up
- Health checks are delayed

**Recovery:**
- ECS restarts worker tasks automatically
- Workers drain queue at their processing rate
- System returns to normal operation

**No manual intervention required.**

---

### 3. Database Failures

#### Temporary Connection Loss

**Handling:**

```typescript
try {
  await client.query("BEGIN");
  // ... operations
  await client.query("COMMIT");
} catch (err) {
  await client.query("ROLLBACK");
  console.error("Database error:", err);
  // Do NOT delete SQS message
  // Message will be retried
}
```

**Result:** Transaction is rolled back, SQS message is retried

---

#### RDS Instance Failure

**Impact:**
- All services lose database access
- System halts temporarily

**Recovery (production setup):**
- RDS Multi-AZ automatic failover (30-60 seconds)
- Connection pool reconnects automatically
- Services resume operation

**Assignment note:**
Single-AZ RDS is acceptable for cost. Mention Multi-AZ in documentation as production enhancement.

---

### 4. SQS Failures

#### Queue Unavailable

**Impact:**
- Scheduler cannot enqueue jobs
- Workers cannot receive jobs

**Handling:**
- Scheduler's transaction fails
- `next_check_at` is NOT updated
- On next scheduler run, same endpoints are selected again

**Result:** System retries automatically

---

#### Message Visibility Timeout

**SQS configuration:** 60-second visibility timeout

**Scenario:** Worker takes longer than 60 seconds

**Result:**
- Message becomes visible to other workers
- Another worker may process it concurrently

**Protection:** Database row locking prevents race conditions

---

### 5. Notification Failures

#### Webhook Endpoint Down

**Handling:**

```typescript
try {
  await fetch(WEBHOOK_URL, { ... });
} catch (err) {
  console.error("Notification failed:", err);
  // State update already committed
  // Continue normal operation
}
```

**Why this is acceptable:**
- State change is recorded in `events` table
- Event serves as audit trail
- Webhook can be replayed from events table if needed
- **Health correctness is not compromised**

**Trade-off explicitly stated:**

> "Notifications are sent only on state changes and are treated as best-effort. Failures in notification delivery do not impact system correctness or health evaluation."

---

#### Webhook Timeout

**Current behavior:** Fire-and-forget, no timeout on notification

**Why:** Non-blocking. Worker continues processing other jobs.

**Alternative (production):**
- Use SNS to decouple notification delivery
- SNS provides retries and dead-letter queues

---

### 6. Concurrency Issues

#### Duplicate Scheduling (Multiple Schedulers)

**Protection:** `FOR UPDATE SKIP LOCKED`

**Scenario:**
1. Scheduler A locks row 1, 2, 3
2. Scheduler B tries to lock same rows
3. `SKIP LOCKED` causes Scheduler B to select different rows (4, 5, 6)

**Result:** No duplicate job enqueuing

---

#### Duplicate Job Processing (Multiple Workers)

**Protection:** `FOR UPDATE` (blocking lock)

**Scenario:**
1. Worker A receives job for endpoint X
2. Worker B receives duplicate job for endpoint X (SQS at-least-once delivery)
3. Worker A locks `endpoint_state` row
4. Worker B blocks waiting for lock
5. Worker A commits state update
6. Worker B acquires lock, reads updated state
7. Worker B applies state logic to current state
8. Both workers produce correct result

**Why this works:** State evaluation is idempotent relative to current database state

---

### 7. Network Partitions

#### Scheduler-Database Partition

**Impact:** Scheduler cannot query or update database

**Handling:**
- Transaction fails
- Scheduler logs error
- Next iteration tries again

**Result:** Health checks are delayed but system recovers when partition heals

---

#### Worker-Target Endpoint Partition

**Impact:** Worker cannot reach monitored endpoint

**Handling:**
- HTTP request times out
- Treated as health check failure
- Counters incremented normally

**Result:** Endpoint state transitions to DOWN if partition persists

**This is correct behavior** - from the monitoring system's perspective, the endpoint is unreachable.

---

## Operational Resilience

### Self-Healing Properties

| Component | Failure | Recovery Mechanism | Manual Action Required |
|-----------|---------|-------------------|----------------------|
| API | Crash | ECS auto-restart | No |
| Scheduler | Crash | ECS auto-restart + catch-up query | No |
| Worker | Crash | ECS auto-restart + SQS retry | No |
| RDS | Connection loss | Retry logic | No |
| SQS | Visibility timeout | Message reappears | No |
| Webhook | Unreachable | Logged, event stored | Optional: replay from events |

---

### Data Integrity Guarantees

**Guaranteed:**
- Every health check is recorded exactly once (transaction)
- State transitions are correct (locking)
- Events are append-only (audit trail)

**Not guaranteed:**
- Notification delivery (best-effort)

**Explicitly stated trade-off.**

---

## Monitoring and Observability

### What to Monitor

1. **Scheduler Lag**
   - Metric: `MAX(NOW() - next_check_at)` for overdue endpoints
   - Alert if > 2x check interval

2. **SQS Queue Depth**
   - Metric: Number of messages in queue
   - Alert if growing continuously (workers overwhelmed)

3. **Worker Error Rate**
   - Metric: Failed transactions / total attempts
   - Alert if > 5%

4. **Database Connection Pool**
   - Metric: Active connections vs. max pool size
   - Alert if nearing exhaustion

5. **State Change Rate**
   - Metric: Events inserted per minute
   - Anomaly detection (sudden spike may indicate issues)

---

## Failure Scenarios Summary Table

| Failure | Impact | Auto-Recovery | Data Loss | Notification Loss |
|---------|--------|---------------|-----------|-------------------|
| Target endpoint down | UP → DOWN transition | Yes | No | No |
| Worker crash before commit | Check delayed | Yes (SQS retry) | No | N/A |
| Worker crash after commit | None | Yes | No | Possible |
| Scheduler crash | Checks delayed | Yes (catch-up) | No | No |
| DB connection loss | Operations paused | Yes (retry) | No | No |
| SQS unavailable | Scheduling paused | Yes (retry) | No | No |
| Webhook down | None | No | No | Yes (best-effort) |

---

## Design Trade-offs Justification

### Why best-effort notifications are acceptable

**Alternative:** Use SNS + SQS for guaranteed notification delivery

**Cost:** Additional complexity, more moving parts

**Decision:** For this assignment, simplicity and correctness of health checking is prioritized. Production systems can add SNS trivially.

---

### Why single-AZ RDS is acceptable

**Alternative:** Multi-AZ RDS for automatic failover

**Cost:** ~2x cost, more complex setup

**Decision:** Assignment focuses on system design thinking, not production hardening. Multi-AZ mentioned in docs as clear extension path.

---

### Why no retry logic in health checks

**Alternative:** Retry failed checks immediately

**Problem:** Would make "transient failure" indistinguishable from "persistent failure"

**Decision:** Each check is independent. Consecutive failures over time (3 checks) indicate persistent issues. This is correct monitoring behavior.

---

## Summary

The system is designed to handle failures gracefully through:

- **Database transactions** for atomicity
- **Row-level locking** for concurrency control
- **Idempotent operations** for safe retries
- **Best-effort** notifications without impacting correctness
- **Self-healing** through automatic restarts and retries

No manual intervention is required for transient failures. State is always correct.
