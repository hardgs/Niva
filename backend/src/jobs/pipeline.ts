// Job dispatch: hands a queued job to the GitHub Actions runner via
// repository_dispatch. The runner downloads, transcribes, translates,
// uploads to Google Drive, then reports back on POST /internal/job-update.

import type { Env } from "../env";

export interface DispatchJob {
  id: string;
  kind: string; // "acquire" | "subtitle"
  payload: string; // JSON: { magnet, releaseName, titleName, year, makeSubtitle, titleId }
}

async function markError(env: Env, jobId: string, message: string): Promise<void> {
  await env.DB.prepare("UPDATE jobs SET error = ?, updated_at = ? WHERE id = ?")
    .bind(message.slice(0, 500), Date.now(), jobId)
    .run();
}

export async function dispatchJob(env: Env, job: DispatchJob): Promise<void> {
  try {
    if (!env.GHA_TOKEN || !env.github_repo || env.github_repo.includes("your-org/")) {
      await markError(
        env,
        job.id,
        "runner not configured: set the GHA_TOKEN secret and the github_repo var, then re-run the job",
      );
      return;
    }

    const payload = JSON.parse(job.payload) as Record<string, unknown>;
    const eventType = job.kind === "subtitle" ? "niva-subtitle" : "niva-acquire";

    const res = await fetch(`https://api.github.com/repos/${env.github_repo}/dispatches`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.GHA_TOKEN}`,
        accept: "application/vnd.github+json",
        "user-agent": "niva-worker",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        event_type: eventType,
        client_payload: { jobId: job.id, kind: job.kind, ...payload },
      }),
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      await markError(env, job.id, `dispatch failed: HTTP ${res.status} ${text.slice(0, 200)}`);
    }
  } catch (err) {
    await markError(env, job.id, `dispatch error: ${err instanceof Error ? err.message : "unknown"}`);
  }
}
