CREATE TABLE endpoints (
    id UUID PRIMARY KEY,
    url TEXT NOT NULL,
    method VARCHAR(10) DEFAULT 'GET',
    interval_seconds INT NOT NULL,
    expected_status_codes INT[] NOT NULL,
    timeout_ms INT DEFAULT 3000,

    is_paused BOOLEAN DEFAULT FALSE,

    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);


CREATE TABLE endpoint_state (
    endpoint_id UUID PRIMARY KEY REFERENCES endpoints(id) ON DELETE CASCADE,

    current_state VARCHAR(10) NOT NULL CHECK (current_state IN ('UP', 'DOWN')),

    consecutive_successes INT NOT NULL DEFAULT 0,
    consecutive_failures INT NOT NULL DEFAULT 0,

    last_checked_at TIMESTAMP,
    next_check_at TIMESTAMP NOT NULL,

    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);


CREATE TABLE events (
    id UUID PRIMARY KEY,
    endpoint_id UUID REFERENCES endpoints(id) ON DELETE CASCADE,

    old_state VARCHAR(10) NOT NULL,
    new_state VARCHAR(10) NOT NULL,

    reason TEXT,
    occurred_at TIMESTAMP NOT NULL DEFAULT NOW()
);


CREATE INDEX idx_next_check
ON endpoint_state (next_check_at);

CREATE INDEX idx_endpoint_events
ON events (endpoint_id, occurred_at DESC);
