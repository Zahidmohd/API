import { pool } from "./db";
// import { sendToQueue } from "./sqs"; // placeholder

const BATCH_SIZE = 100;

async function schedule() {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const result = await client.query(
      `
      SELECT es.endpoint_id, e.url, e.interval_seconds
      FROM endpoint_state es
      JOIN endpoints e ON e.id = es.endpoint_id
      WHERE es.next_check_at <= NOW()
        AND e.is_paused = false
      FOR UPDATE SKIP LOCKED
      LIMIT $1
      `,
      [BATCH_SIZE]
    );

    for (const row of result.rows) {
      // enqueue job to SQS
      // await sendToQueue(row);

      await client.query(
        `
        UPDATE endpoint_state
        SET next_check_at = NOW() + ($1 || ' seconds')::INTERVAL
        WHERE endpoint_id = $2
        `,
        [row.interval_seconds, row.endpoint_id]
      );
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Scheduler error:", err);
  } finally {
    client.release();
  }
}

setInterval(schedule, 5000);
