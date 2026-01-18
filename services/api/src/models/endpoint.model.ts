import { pool } from "../db/connection";
import { v4 as uuid } from "uuid";

export async function create(data: any) {
  const id = uuid();

  await pool.query(
    `INSERT INTO endpoints (id, url, interval_seconds, expected_status_codes)
     VALUES ($1, $2, $3, $4)`,
    [id, data.url, data.interval_seconds, data.expected_status_codes]
  );

  await pool.query(
    `INSERT INTO endpoint_state (endpoint_id, current_state, next_check_at)
     VALUES ($1, 'UP', NOW())`,
    [id]
  );

  return id;
}

export async function pause(id: string) {
  await pool.query(
    `UPDATE endpoints SET is_paused = true WHERE id = $1`,
    [id]
  );
}

export async function resume(id: string) {
  await pool.query(
    `UPDATE endpoints SET is_paused = false WHERE id = $1`,
    [id]
  );
}
