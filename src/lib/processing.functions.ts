import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/**
 * Server boundary for the real processing pipeline.
 *
 * Execution lives entirely on the backend: `startProcessing` kicks a job off and
 * the scheduled hook (`/api/public/hooks/process-jobs`) keeps advancing it, so
 * the browser only creates the job and polls its persisted state.
 *
 * The first run is awaited on purpose. Detaching it (`waitUntil`) made the
 * invocation return immediately and the work was dropped, leaving jobs without
 * heartbeat. Since every stage persists its own state, closing the tab mid-run
 * is safe: the scheduled sweep resumes from the next pending unit of work.
 */

/** Kept short so the initial browser call returns quickly; the sweep continues. */
const KICKOFF_BUDGET_MS = 15_000;

export const startProcessing = createServerFn({ method: "POST" })
  .inputValidator((input: { jobId: string }) => {
    const jobId = input?.jobId?.trim();
    if (!jobId || !/^[0-9a-f-]{36}$/i.test(jobId)) throw new Error("jobId inválido.");
    return { jobId };
  })
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    const { data: job, error } = await context.supabase
      .from("processing_jobs")
      .select("id")
      .eq("id", data.jobId)
      .maybeSingle();
    if (error || !job) throw new Error("Job não encontrado ou acesso não autorizado.");

    const { runJob } = await import("@/services/processing/runner.server");

    const result = await runJob(data.jobId, KICKOFF_BUDGET_MS);
    return {
      jobId: result.jobId,
      claimed: result.claimed,
      steps: result.steps,
      reason: result.reason as string,
      snapshot: result.snapshot,
    };
  });

/**
 * Kept as an explicit "retry now" escape hatch: it runs a bounded backend run
 * for a single job. It is NOT used to drive normal progress.
 */
export const advanceProcessing = startProcessing;

export const getProcessingCapabilities = createServerFn({ method: "GET" }).handler(async () => {
  const { getCapabilities } = await import("@/services/processing/pipeline.server");
  return getCapabilities();
});

export const getClipPlaybackUrl = createServerFn({ method: "POST" })
  .inputValidator((input: { storagePath: string }) => {
    const storagePath = input?.storagePath?.trim();
    if (
      !storagePath ||
      storagePath.length > 1024 ||
      storagePath.startsWith("/") ||
      storagePath.split("/").some((part) => part === "." || part === "..")
    ) {
      throw new Error("storagePath inválido.");
    }
    const projectId = storagePath.split("/")[0];
    if (!/^[0-9a-f-]{36}$/i.test(projectId)) throw new Error("storagePath inválido.");
    return { storagePath, projectId };
  })
  .middleware([requireSupabaseAuth])
  .handler(async ({ data, context }) => {
    const { data: project, error } = await context.supabase
      .from("projects")
      .select("id")
      .eq("id", data.projectId)
      .maybeSingle();
    if (error || !project) throw new Error("Projeto não encontrado ou acesso não autorizado.");

    const { createSignedClipUrl } = await import("@/services/processing/media.server");
    return { url: await createSignedClipUrl(data.storagePath) };
  });
