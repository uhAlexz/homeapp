/**
 * Server startup hook (Node runtime only): migrate the DB, close out
 * deployments interrupted by a restart, and start the scheduler.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { startHome } = await import("./lib/startup");
  await startHome();
}
