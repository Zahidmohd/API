# Health Check Flow

This document describes the complete lifecycle of a health check, from scheduling to notification.

---

## Health State Machine

### States

- **UP** - Endpoint is responding correctly
- **DOWN** - Endpoint is not responding or returning unexpected status codes

### Transition Rules

| Current State | Condition | New State |
|---------------|-----------|-----------|
| UP | 3 consecutive failures | DOWN |
| DOWN | 2 consecutive successes | UP |
| UP | Success | UP (counter reset) |
| DOWN | Failure | DOWN (counter incremented) |

### Why these thresholds?

- **3 failures before DOWN**: Prevents false alarms from transient network issues
- **2 successes before UP**: Allows faster recovery detection
- **Asymmetric thresholds**: It's better to be cautious going down, but quick to detect recovery

---

## Health Check Execution

### 1. HTTP Request Execution

**Location:** `services/worker/src/healthCheck.ts`

**Logic:**

```typescript
export async function runHealthCheck(
  url: string,
  timeoutMs: number
): Promise<number> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, { signal: controller.signal });
    return response.status;
  } catch (error) {
    // Timeout or network error
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
```

**Key Design Points:**

- **Timeout protection:** Request is aborted after `timeout_ms`
- **No retries:** Each check is independent; retries would corrupt state counters
- **Error handling:** Timeouts and network errors are treated as failures

---

### 2. Success/Failure Determination

A check is considered **successful** if:

1. HTTP request completes within timeout
2. Status code is in the `expected_status_codes` array

Otherwise, it's a **failure**.

**Example:**

- Endpoint configured with `expected_status_codes = [200, 204]`
- Response: `301 Redirect` → **Failure**
- Response: `200 OK` → **Success**

---

## State Evaluation Logic

### Algorithm

**Location:** `services/worker/src/stateEvaluator.ts`

**Input:**
```typescript
{
  currentState: "UP" | "DOWN",
  consecutiveSuccesses: number,
  consecutiveFailures: number,
  isSuccess: boolean
}
```

**Output:**
```typescript
{
  newState: "UP" | "DOWN",
  consecutiveSuccesses: number,
  consecutiveFailures: number,
  stateChanged: boolean
}
```

**Logic:**

```typescript
if (isSuccess) {
  consecutiveSuccesses += 1;
  consecutiveFailures = 0;
} else {
  consecutiveFailures += 1;
  consecutiveSuccesses = 0;
}

let newState = currentState;

if (currentState === "UP" && consecutiveFailures >= 3) {
  newState = "DOWN";
}

if (currentState === "DOWN" && consecutiveSuccesses >= 2) {
  newState = "UP";
}

return {
  newState,
  consecutiveSuccesses,
  consecutiveFailures,
  stateChanged: newState !== currentState
};
```

### Why this is correct

- **Pure function:** No side effects
- **Deterministic:** Same input always produces same output
- **Testable:** Easy to unit test all state transitions
- **Counter reset:** When a success occurs after failures, failure counter resets to 0 (and vice versa)

---

## Complete Flow Diagram

### Step-by-Step Flow

#### Phase 1: Scheduling

1. **Scheduler** runs every 5 seconds
2. Query:
   ```sql
   SELECT * FROM endpoint_state
   WHERE next_check_at <= NOW() AND is_paused = false
   FOR UPDATE SKIP LOCKED
   LIMIT 100;
   ```
3. For each selected endpoint:
   - Enqueue job to SQS
   - Update `next_check_at = NOW() + interval_seconds`
4. Commit transaction

#### Phase 2: Execution

5. **Worker** polls SQS queue
6. Receives job containing:
   - `endpoint_id`
   - `url`
   - `timeout_ms`
   - `expected_status_codes`

7. Execute HTTP health check
8. Determine success/failure

#### Phase 3: State Update

9. Begin database transaction
10. Lock current state:
    ```sql
    SELECT * FROM endpoint_state
    WHERE endpoint_id = $1
    FOR UPDATE;
    ```
11. Read current counters and state
12. Apply state evaluation logic (deterministic function)
13. Update database:
    ```sql
    UPDATE endpoint_state
    SET current_state = $1,
        consecutive_successes = $2,
        consecutive_failures = $3,
        last_checked_at = NOW()
    WHERE endpoint_id = $4;
    ```

#### Phase 4: Event Emission (Conditional)

14. **If state changed:**
    ```sql
    INSERT INTO events (id, endpoint_id, old_state, new_state, reason)
    VALUES (gen_random_uuid(), $1, $2, $3, $4);
    ```
15. Send webhook notification (best-effort)
16. Commit transaction

17. **If state unchanged:**
    - Skip event insertion
    - Skip notification
    - Commit transaction

18. Delete SQS message (acknowledge processing)

---

## Event Format

When a state change occurs, an event is written to the database:

```json
{
  "id": "uuid",
  "endpoint_id": "uuid",
  "old_state": "UP",
  "new_state": "DOWN",
  "reason": "Health check failed",
  "occurred_at": "2026-01-20T08:00:00Z"
}
```

This event then triggers a webhook notification with the same payload.

---

## Failure Scenarios

### What happens if...

| Scenario | Outcome |
|----------|---------|
| HTTP request times out | Treated as failure, counter incremented |
| Worker crashes before DB commit | Transaction rolls back, SQS message becomes visible again |
| Worker crashes after DB commit | SQS message is deleted, check recorded |
| Duplicate SQS delivery | Row lock prevents race condition, second worker waits or skips |
| Network partition during check | Timeout triggers, treated as failure |

---

## Concurrency Safety

### Why row-level locking matters

**Without locking:**
- Worker A reads `consecutive_failures = 2`
- Worker B reads `consecutive_failures = 2`
- Both increment to 3
- One write is lost

**With `FOR UPDATE`:**
- Worker A locks row, reads `consecutive_failures = 2`
- Worker B waits for lock
- Worker A increments to 3, commits
- Worker B reads updated value (3), processes correctly

This guarantees correctness under concurrent execution.

---

## Performance Characteristics

### Latency Breakdown

For a typical health check:

| Phase | Typical Duration |
|-------|-----------------|
| SQS poll | ~100ms |
| HTTP check | 50ms - 3000ms (timeout) |
| DB query + update | ~10ms |
| Event insertion | ~5ms |
| Webhook notification | 50ms - 500ms (async) |

**Total:** 200ms - 4000ms per check

### Throughput

With 10 workers:
- ~10 checks in parallel
- ~150 checks per minute (avg 400ms per check)
- ~9,000 checks per hour
- ~216,000 checks per day

Workers can be scaled linearly to increase throughput.

---

## Monitoring Points

To observe system health, monitor:

1. **Scheduler lag:** Time between `next_check_at` and actual enqueue
2. **Queue depth:** Number of messages in SQS
3. **Worker processing time:** Time from dequeue to completion
4. **State change rate:** Frequency of UP ↔ DOWN transitions
5. **Notification failures:** Failed webhook deliveries

---

## Summary

Workers perform health checks and apply **deterministic state transition logic** within a database transaction, ensuring correctness under concurrent execution.

The system is designed to:
- Prevent false alarms (3-failure threshold)
- Detect issues quickly (checks at user-defined intervals)
- Handle transient failures gracefully (counter-based state machine)
- Operate correctly under concurrent load (database locking)
