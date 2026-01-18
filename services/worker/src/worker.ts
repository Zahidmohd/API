import { runHealthCheck } from "./healthCheck";
import { evaluateState } from "./stateEvaluator";
import { pool } from "./db"; // same DB config as others

async function processJob(job: any) {
  const {
    endpoint_id,
    url,
    expected_status_codes,
    timeout_ms
  } = job;

  const client = await pool.connect();

  try {
    const statusCode = await runHealthCheck(url, timeout_ms);
    const isSuccess = expected_status_codes.includes(statusCode);

    await client.query("BEGIN");

    const stateRes = await client.query(
      `
      SELECT current_state, consecutive_successes, consecutive_failures
      FROM endpoint_state
      WHERE endpoint_id = $1
      FOR UPDATE
      `,
      [endpoint_id]
    );

    const state = stateRes.rows[0];

    const result = evaluateState({
      currentState: state.current_state,
      consecutiveSuccesses: state.consecutive_successes,
      consecutiveFailures: state.consecutive_failures,
      isSuccess
    });

    await client.query(
      `
      UPDATE endpoint_state
      SET
        current_state = $1,
        consecutive_successes = $2,
        consecutive_failures = $3,
        last_checked_at = NOW(),
        updated_at = NOW()
      WHERE endpoint_id = $4
      `,
      [
        result.newState,
        result.consecutiveSuccesses,
        result.consecutiveFailures,
        endpoint_id
      ]
    );

    if (result.stateChanged) {
      await client.query(
        `
        INSERT INTO events (id, endpoint_id, old_state, new_state, reason)
        VALUES (gen_random_uuid(), $1, $2, $3, $4)
        `,
        [
          endpoint_id,
          state.current_state,
          result.newState,
          isSuccess ? "Recovered" : "Health check failed"
        ]
      );
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Worker error:", err);
  } finally {
    client.release();
  }
}
