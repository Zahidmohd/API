
import { runHealthCheck } from "./healthCheck";
import { evaluateState } from "./stateEvaluator";
import { sendNotification } from "./notifier";
import { receiveMessages, deleteMessage } from "./sqs";
import { pool } from "./db";

async function processJob(job: any) {
  const {
    endpoint_id,
    url,
    expected_status_codes,
    timeout_ms
  } = job;

  const client = await pool.connect();

  try {
    // 1. Execute health check
    const statusCode = await runHealthCheck(url, timeout_ms);
    const isSuccess = expected_status_codes.includes(statusCode);

    await client.query("BEGIN");

    // 2. Lock endpoint state row
    const stateRes = await client.query(
      `
      SELECT current_state, consecutive_successes, consecutive_failures
      FROM endpoint_state
      WHERE endpoint_id = $1
      FOR UPDATE
      `,
      [endpoint_id]
    );

    if (stateRes.rowCount === 0) {
      throw new Error(`Endpoint state not found for ID: ${endpoint_id}`);
    }

    const state = stateRes.rows[0];

    // 3. Evaluate new state
    const result = evaluateState({
      currentState: state.current_state,
      consecutiveSuccesses: state.consecutive_successes,
      consecutiveFailures: state.consecutive_failures,
      isSuccess
    });

    // 4. Update state in DB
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

    // 5. Emit event and notify if state changed
    if (result.stateChanged) {
      const reason = isSuccess ? "Recovered" : `Health check failed (Status: ${statusCode})`;

      await client.query(
        `
        INSERT INTO events (id, endpoint_id, old_state, new_state, reason)
        VALUES (gen_random_uuid(), $1, $2, $3, $4)
        `,
        [
          endpoint_id,
          state.current_state,
          result.newState,
          reason
        ]
      );

      // Send notification (non-blocking)
      sendNotification({
        endpoint_id,
        url,
        old_state: state.current_state,
        new_state: result.newState,
        reason,
        timestamp: new Date().toISOString()
      }).catch(err => console.error("Notification failed:", err));
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    console.error(`Error processing job for endpoint ${endpoint_id}:`, err);
    throw err; // Re-throw to prevent deleting message if needed (though we delete on success mostly)
  } finally {
    client.release();
  }
}

async function startWorker() {
  console.log("Worker service started...");

  while (true) {
    try {
      const messages = await receiveMessages(1, 20); // Long polling capability 

      if (messages.length === 0) {
        continue;
      }

      for (const message of messages) {
        if (!message.Body || !message.ReceiptHandle) continue;

        try {
          const job = JSON.parse(message.Body);
          await processJob(job);
          await deleteMessage(message.ReceiptHandle);
        } catch (err) {
          console.error("Failed to process message:", err);
          // Don't delete message, let SQS retry it
        }
      }
    } catch (err) {
      console.error("Worker loop error:", err);
      await new Promise(resolve => setTimeout(resolve, 5000)); // Backoff
    }
  }
}

// Start the worker
if (require.main === module) {
  startWorker().catch(console.error);
}
