import type { Env } from "../env";

/** Saved per job; a logging failure must never break the job itself. */
export async function jobLog(env: Env, jobId: string, message: string): Promise<void> {
  try {
    await env.DB.prepare("INSERT INTO job_logs (job_id, ts, message) VALUES (?, ?, ?)")
      .bind(jobId, Date.now(), message.slice(0, 6000))
      .run();
  } catch (err) {
    console.error("job log failed", err);
  }
}
