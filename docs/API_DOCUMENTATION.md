# API Documentation

This document describes the RESTful API endpoints provided by the API service.

**Base URL:** `http://<api-endpoint>/api/v1`

---

## Authentication

Currently, no authentication is implemented. This is intentional for assignment simplicity.

**Production consideration:** Would add API keys, OAuth2, or JWT authentication.

---

## Endpoints

### 1. Create Endpoint

Register a new API endpoint for monitoring.

**HTTP Method:** `POST`

**Path:** `/endpoints`

**Request Body:**

```json
{
  "url": "https://example.com/health",
  "method": "GET",
  "interval_seconds": 30,
  "expected_status_codes": [200, 204],
  "timeout_ms": 3000
}
```

**Field Descriptions:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `url` | string | Yes | Full URL to monitor (including protocol) |
| `method` | string | No | HTTP method (default: GET) |
| `interval_seconds` | integer | Yes | Check interval in seconds (minimum: 10) |
| `expected_status_codes` | array[integer] | Yes | List of HTTP status codes considered healthy |
| `timeout_ms` | integer | No | Request timeout in milliseconds (default: 3000) |

**Validation Rules:**

- `url` must be a valid URL
- `interval_seconds` must be >= 10 seconds
- `expected_status_codes` must be a non-empty array
- `timeout_ms` must be > 0 if provided

**Success Response:**

**Status Code:** `201 Created`

```json
{
  "id": "c1a5f2d0-9a1b-4c34-9f5e-82d3c89b12aa",
  "status": "created"
}
```

**Error Response:**

**Status Code:** `400 Bad Request`

```json
{
  "error": "Invalid interval_seconds. Must be >= 10"
}
```

**Example:**

```bash
curl -X POST http://localhost:3000/api/v1/endpoints \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://httpstat.us/200",
    "interval_seconds": 30,
    "expected_status_codes": [200]
  }'
```

---

### 2. Pause Endpoint

Temporarily pause monitoring for an endpoint.

**HTTP Method:** `POST`

**Path:** `/endpoints/{id}/pause`

**Path Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `id` | UUID | Endpoint ID (from create response) |

**Request Body:** None

**Success Response:**

**Status Code:** `200 OK`

```json
{
  "id": "c1a5f2d0-9a1b-4c34-9f5e-82d3c89b12aa",
  "paused": true
}
```

**Error Response:**

**Status Code:** `404 Not Found`

```json
{
  "error": "Endpoint not found"
}
```

**Example:**

```bash
curl -X POST http://localhost:3000/api/v1/endpoints/c1a5f2d0-9a1b-4c34-9f5e-82d3c89b12aa/pause
```

**Why Pause Instead of Delete:**

- Preserves historical data in `events` table
- Can be resumed without losing configuration
- Safer for operational changes

---

### 3. Resume Endpoint

Resume monitoring for a paused endpoint.

**HTTP Method:** `POST`

**Path:** `/endpoints/{id}/resume`

**Path Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `id` | UUID | Endpoint ID |

**Request Body:** None

**Success Response:**

**Status Code:** `200 OK`

```json
{
  "id": "c1a5f2d0-9a1b-4c34-9f5e-82d3c89b12aa",
  "resumed": true
}
```

**Behavior:**

- Sets `is_paused = false` in database
- Sets `next_check_at = NOW()` to trigger immediate check
- Scheduler will pick it up on next run

**Example:**

```bash
curl -X POST http://localhost:3000/api/v1/endpoints/c1a5f2d0-9a1b-4c34-9f5e-82d3c89b12aa/resume
```

---

### 4. List Endpoints (Optional)

Retrieve all registered endpoints with their current state.

**HTTP Method:** `GET`

**Path:** `/endpoints`

**Request Body:** None

**Success Response:**

**Status Code:** `200 OK`

```json
[
  {
    "id": "c1a5f2d0-9a1b-4c34-9f5e-82d3c89b12aa",
    "url": "https://example.com/health",
    "interval_seconds": 30,
    "current_state": "UP",
    "is_paused": false,
    "last_checked_at": "2026-01-20T08:00:00Z",
    "created_at": "2026-01-19T10:00:00Z"
  },
  {
    "id": "d2b6g3e1-0b2c-5d45-0g6f-93e4d90c23bb",
    "url": "https://api.example.com/status",
    "interval_seconds": 60,
    "current_state": "DOWN",
    "is_paused": false,
    "last_checked_at": "2026-01-20T08:05:00Z",
    "created_at": "2026-01-19T11:00:00Z"
  }
]
```

**Example:**

```bash
curl http://localhost:3000/api/v1/endpoints
```

**Use Case:**

- Debugging
- Manual verification during review
- Integration with external dashboards

---

## Error Handling

All endpoints follow a consistent error response format:

```json
{
  "error": "Human-readable error message"
}
```

**HTTP Status Codes:**

| Code | Meaning |
|------|---------|
| `200 OK` | Request succeeded |
| `201 Created` | Resource created successfully |
| `400 Bad Request` | Invalid input (validation error) |
| `404 Not Found` | Endpoint ID not found |
| `500 Internal Server Error` | Server error (database connection, etc.) |

---

## Database Actions

### Create Endpoint Flow

1. Generate UUID for new endpoint
2. Insert into `endpoints` table:
   ```sql
   INSERT INTO endpoints (id, url, interval_seconds, expected_status_codes, ...)
   VALUES ($1, $2, $3, $4, ...);
   ```
3. Insert initial state into `endpoint_state` table:
   ```sql
   INSERT INTO endpoint_state (endpoint_id, current_state, next_check_at)
   VALUES ($1, 'UP', NOW());
   ```
4. Commit transaction
5. Return endpoint ID

**Initial state assumptions:**
- `current_state = UP` (optimistic assumption)
- `next_check_at = NOW()` (immediate first check)
- Counters initialized to 0

---

### Pause Endpoint Flow

1. Update `endpoints` table:
   ```sql
   UPDATE endpoints SET is_paused = true WHERE id = $1;
   ```
2. Scheduler will skip paused endpoints:
   ```sql
   WHERE is_paused = false
   ```

**State preservation:**
- `endpoint_state` is NOT modified
- Historical events remain in `events` table
- Can resume with current state intact

---

### Resume Endpoint Flow

1. Update `endpoints` table:
   ```sql
   UPDATE endpoints SET is_paused = false WHERE id = $1;
   ```
2. Update `endpoint_state` to trigger immediate check:
   ```sql
   UPDATE endpoint_state SET next_check_at = NOW() WHERE endpoint_id = $1;
   ```

---

## What is NOT Included

The following features are intentionally omitted:

| Feature | Reason |
|---------|--------|
| Update endpoint configuration | Increases complexity, not required |
| Delete endpoint | Destroys audit trail (use pause instead) |
| Query events by endpoint | Can be added easily, but not core requirement |
| Health history/metrics | Out of assignment scope |
| Batch operations | Single-endpoint operations are sufficient |

These are clearly documented in `/docs/DESIGN_DECISIONS.md`.

---

## API Design Principles

### 1. Minimal Surface Area

Only essential operations are exposed. Each endpoint has a single, clear purpose.

### 2. Idempotent Where Possible

- Creating with the same data multiple times creates multiple endpoints (not idempotent by design)
- Pausing an already-paused endpoint is safe (idempotent)
- Resuming an already-active endpoint is safe (idempotent)

### 3. Explicit Intent

- Separate pause/resume operations (not a generic PATCH)
- State changes are explicit, not inferred

### 4. Stateless API Layer

- All state stored in PostgreSQL
- API service has no in-memory state
- Horizontally scalable behind load balancer

---

## Testing the API

### Using httpstat.us (Test Service)

`https://httpstat.us/{code}` returns the specified HTTP status code.

**Examples:**

Create endpoint that should stay UP:
```bash
curl -X POST http://localhost:3000/api/v1/endpoints \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://httpstat.us/200",
    "interval_seconds": 20,
    "expected_status_codes": [200]
  }'
```

Create endpoint that will go DOWN:
```bash
curl -X POST http://localhost:3000/api/v1/endpoints \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://httpstat.us/500",
    "interval_seconds": 20,
    "expected_status_codes": [200]
  }'
```

After 3 checks (3 × 20s = 60s), the second endpoint will transition to DOWN and trigger a notification.

---

## Integration with System Components

**API → Database:**
- Writes to `endpoints` and `endpoint_state` tables
- No interaction with `events` table

**Scheduler reads from Database:**
- Queries `endpoints` JOIN `endpoint_state`
- Never calls API

**Worker reads from Database:**
- Updates `endpoint_state`
- Writes to `events`
- Never calls API

**Clear separation of concerns.**

---

## Future Enhancements

If extending the API in production:

1. **Authentication & Authorization**
   - API keys per user
   - Rate limiting
   - User-specific endpoint isolation

2. **Query Endpoints**
   - Filter by state (UP/DOWN)
   - Filter by paused status
   - Pagination for large lists

3. **Webhooks Management**
   - Per-endpoint webhook URLs
   - Webhook authentication tokens

4. **Metrics Endpoint**
   - Query event history
   - Uptime percentages
   - Response time tracking (would require schema changes)

---

## Summary

The API provides a **minimal, clear interface** for endpoint management:

- **Create** to register new endpoints
- **Pause/Resume** for operational control
- **List** for inspection and debugging

All business logic (scheduling, health checking, state transitions) is handled by separate services, demonstrating clear **separation of concerns**.

**Design philosophy:** The API is a thin layer over the database. All intelligence lives in the scheduler and worker.
