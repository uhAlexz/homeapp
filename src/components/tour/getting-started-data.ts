/**
 * Server-only: what the Home "Get started" checklist can detect from real data.
 * Import from server components only (reads the database directly).
 */
import { asc, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { auditLog, integrations, projects, schedules, stacks } from "@/lib/db/schema";

/** Same as CLEANUP_ACTION in src/app/api/debloat/service.ts (not imported: it pulls in the Docker client). */
const CLEANUP_ACTION = "debloat.cleanup";

export interface GettingStartedStatus {
  /** Any stack Home deployed itself (template, inline compose or Git). */
  deployed: boolean;
  /** Any saved integration. */
  connected: boolean;
  /** Any schedule. */
  scheduled: boolean;
  /** Any Debloat cleanup in the audit log. */
  cleaned: boolean;
  /** Oldest project, for the "Set up a schedule" link (its Schedules tab). */
  firstProjectSlug: string | null;
}

/** Null when the database can't be read (the card then stays hidden rather than lying). */
export async function getGettingStartedStatus(): Promise<GettingStartedStatus | null> {
  try {
    const db = getDb();
    const count = sql<number>`count(*)`;
    const [deployed] = await db
      .select({ n: count })
      .from(stacks)
      .where(inArray(stacks.source, ["template", "inline", "git"]));
    const [connected] = await db.select({ n: count }).from(integrations);
    const [scheduled] = await db.select({ n: count }).from(schedules);
    const [cleaned] = await db.select({ n: count }).from(auditLog).where(eq(auditLog.action, CLEANUP_ACTION));
    const [first] = await db.select({ slug: projects.slug }).from(projects).orderBy(asc(projects.createdAt)).limit(1);
    return {
      deployed: Number(deployed?.n ?? 0) > 0,
      connected: Number(connected?.n ?? 0) > 0,
      scheduled: Number(scheduled?.n ?? 0) > 0,
      cleaned: Number(cleaned?.n ?? 0) > 0,
      firstProjectSlug: first?.slug ?? null,
    };
  } catch (err) {
    console.error("getting started status failed", err);
    return null;
  }
}
