import { NextResponse, type NextRequest } from "next/server";
import { isAuthError, requireApiUser } from "@/lib/auth/guards";
import { getCleanupJob, type CleanupJob } from "../../service";

export const dynamic = "force-dynamic";

/** Poll a background cleanup job. `result`/`plan` are set once status is done. */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ jobId: string }> },
): Promise<NextResponse> {
  const auth = await requireApiUser(req);
  if (isAuthError(auth)) return auth;

  const { jobId } = await ctx.params;
  const job: CleanupJob | null = getCleanupJob(jobId);
  if (!job) return NextResponse.json({ error: "Cleanup job not found." }, { status: 404 });
  return NextResponse.json({
    id: job.id,
    status: job.status,
    pass: job.pass,
    doneItems: job.doneItems,
    totalItems: job.totalItems,
    reclaimedBytes: job.reclaimedBytes,
    error: job.error,
    result: job.result,
    plan: job.plan,
    auditId: job.auditId,
  });
}
