// Job dispatch: hands a queued job to the GitHub Actions runner via
// repository_dispatch. The runner downloads, transcribes, translates,
// uploads to Google Drive, then reports back on POST /internal/job-update.
//
// Runner authorization (v6): the job owner's own **Connect to GitHub** token
// (sealed per account in D1 by /auth/github/connect) is preferred; the
// deploy-level GHA_TOKEN secret remains as a fallback for self-hosted setups.
// Every account authorizes its own runner access with one click on GitHub's
// official page — nobody hand-makes a PAT.

import type { Env } from "../env";
import { jobLog } from "./log";
import { getGithubRunnerToken, getGithubRunnerRepo } from "../auth/providers";

export interface DispatchJob {
  id: string;
  kind: string; // "acquire" | "subtitle"
  payload: string; // JSON: { magnet, releaseName, titleName, year, makeSubtitle, titleId }
}

async function markError(env: Env, jobId: string, message: string): Promise<void> {
  await jobLog(env, jobId, `error: ${message}`);
  await env.DB.prepare("UPDATE jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ?")
    .bind(message.slice(0, 500), Date.now(), jobId)
    .run();
}

/** The GitHub token that may dispatch this job: the job owner's connected
 *  account token first, then the deploy-wide GHA_TOKEN fallback. */
async function runnerToken(env: Env, jobId: string): Promise<string | null> {
  const job = await env.DB.prepare("SELECT user_id FROM jobs WHERE id = ?")
    .bind(jobId)
    .first<{ user_id: string }>();
  if (job?.user_id) {
    const perUser = await getGithubRunnerToken(env, job.user_id).catch(() => null);
    if (perUser) return perUser;
  }
  return env.GHA_TOKEN ?? null;
}

export async function dispatchJob(env: Env, job: DispatchJob): Promise<void> {
  try {
    const owner = await env.DB.prepare("SELECT user_id FROM jobs WHERE id = ?").bind(job.id).first<{ user_id: string }>();
    const own = owner?.user_id ? await getGithubRunnerRepo(env, owner.user_id).catch(() => null) : null;
    const repo = own || env.github_repo;
    if (!repo || repo.includes("your-org/")) {
      await markError(env, job.id, "runner not configured: add your GitHub token and repository in Settings, then re-run the job");
      return;
    }
    const token = await runnerToken(env, job.id);
    if (!token) {
      await markError(
        env,
        job.id,
        "runner not authorized: press Connect to GitHub in Settings (per-account, one click) — or set the GHA_TOKEN secret — then re-run the job",
      );
      return;
    }

    const payload = JSON.parse(job.payload) as Record<string, unknown>;
    const eventType = job.kind === "subtitle" ? "niva-subtitle" : "niva-acquire";

    const res = await fetch(`https://api.github.com/repos/${repo}/dispatches`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "user-agent": "niva-worker",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        event_type: eventType,
        client_payload: { jobId: job.id, ...payload }, // GitHub max: 10 keys
      }),
      signal: AbortSignal.timeout(15_000),
    });

    if (res.ok) await jobLog(env, job.id, `sent to GitHub Actions: ${repo}`);
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const hint = res.status === 401 ? " — the GitHub connection expired, press Connect to GitHub again in Settings" : "";
      await markError(env, job.id, `dispatch failed: HTTP ${res.status} ${text.slice(0, 200)}${hint}`);
    }
  } catch (err) {
    await markError(env, job.id, `dispatch error: ${err instanceof Error ? err.message : "unknown"}`);
  }
}
