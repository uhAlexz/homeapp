import { recoverInterruptedBackups } from "@/lib/backups/engine";
import { getDb } from "@/lib/db/client";
import { recoverInterruptedDeployments } from "@/lib/deploy/engine";
import { startScheduler } from "@/lib/scheduler";

const g = globalThis as unknown as { __homeStarted?: boolean };

/** Idempotent server boot. Never throws: a failing step is logged and the server still starts. */
export async function startHome(): Promise<void> {
  if (g.__homeStarted) return;
  g.__homeStarted = true;
  try {
    const db = getDb();
    const n = await recoverInterruptedDeployments(db);
    if (n > 0) console.warn(`home: marked ${n} interrupted deployment(s) as failed`);
    const b = await recoverInterruptedBackups(db);
    if (b > 0) console.warn(`home: marked ${b} interrupted backup(s) as failed`);
  } catch (err) {
    console.error("home: deployment recovery failed", err);
  }
  if (process.env.HOME_SCHEDULER !== "off") {
    try {
      startScheduler();
    } catch (err) {
      console.error("home: scheduler failed to start", err);
    }
    try {
      const { startGitPoller } = await import("@/lib/git/poller");
      startGitPoller();
    } catch (err) {
      console.error("home: git poller failed to start", err);
    }
  }
}
