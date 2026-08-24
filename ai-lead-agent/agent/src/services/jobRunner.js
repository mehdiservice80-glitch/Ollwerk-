import { query } from "../db.js";
import { logger } from "../logger.js";
import { notify } from "./notifications.js";

// Wraps every scheduled job: records start/end in job_runs (so the
// dashboard/health check can see what ran and when), and alerts on failure
// instead of failing silently — this is the "automatic recovery" hook: n8n
// retries the workflow on its own schedule, we just make sure a failure is
// visible and doesn't corrupt state (each job is written to be safely
// re-runnable / idempotent).
export async function runJob(jobName, fn) {
  const { rows } = await query(`INSERT INTO job_runs (job_name, status) VALUES ($1,'running') RETURNING id`, [jobName]);
  const runId = rows[0].id;
  try {
    const stats = await fn();
    await query(`UPDATE job_runs SET status='success', finished_at=now(), stats=$2 WHERE id=$1`, [runId, JSON.stringify(stats || {})]);
    logger.info("job_succeeded", { jobName, stats });
    return { ok: true, stats };
  } catch (err) {
    await query(`UPDATE job_runs SET status='failed', finished_at=now(), error=$2 WHERE id=$1`, [runId, err.message]);
    logger.error("job_failed", { jobName, error: err.message, stack: err.stack });
    await notify("job_failed", `Job "${jobName}" fehlgeschlagen: ${err.message}`).catch(() => {});
    return { ok: false, error: err.message };
  }
}
