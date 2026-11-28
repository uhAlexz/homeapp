import { z } from "zod";
import { ServiceError } from "@/lib/errors";

/**
 * Per-kind schedule config (schedules.config json). Validated on save and
 * re-parsed at run time, so a stale/-edited row fails with a clear run
 * error instead of a server error.
 *
 * Keep this module import-light: both the schedules service (validation) and
 * the scheduler (dispatch) use it, and the client-safe types mirror it in
 * types.ts.
 */

export const CLEANUP_CATEGORY_KEYS = [
  "danglingImages",
  "unusedImages",
  "orphanedVolumes",
  "exitedContainers",
  "buildCache",
] as const;

export const backupScheduleConfigSchema = z.object({
  /** "all" = every named volume of the stack at run time. */
  volumes: z
    .union([z.literal("all"), z.array(z.string().trim().min(1).max(200)).min(1, "Pick at least one volume.").max(200)])
    .default("all"),
  /** Include the stack's managed files (compose, .env, extra files). */
  includeFiles: z.boolean().default(true),
  /** Stop containers while archiving (consistent but with downtime). */
  stopContainers: z.boolean().default(false),
  /** Delete older backups beyond this many successful ones. null = keep all. */
  keepLastN: z.number().int().min(1).max(365).nullish(),
});

export const commandScheduleConfigSchema = z.object({
  /** Container name (matched at run time; ids change on recreate). */
  containerName: z.string().trim().min(1, "Pick a container.").max(200),
  /** Runs as `sh -lc <command>` inside the container. */
  command: z.string().trim().min(1, "Enter a command.").max(4000),
  timeoutSec: z.number().int().min(1).max(3600).default(60),
});

export const cleanupScheduleConfigSchema = z.object({
  categories: z
    .array(z.enum(CLEANUP_CATEGORY_KEYS))
    .min(1, "Pick at least one thing to clean.")
    .max(CLEANUP_CATEGORY_KEYS.length),
});

export type BackupScheduleConfig = z.infer<typeof backupScheduleConfigSchema>;
export type CommandScheduleConfig = z.infer<typeof commandScheduleConfigSchema>;
export type CleanupScheduleConfig = z.infer<typeof cleanupScheduleConfigSchema>;
export type ScheduleKindConfig = BackupScheduleConfig | CommandScheduleConfig | CleanupScheduleConfig;

function firstIssue(err: z.ZodError): { message: string; field?: string } {
  const issue = err.issues[0];
  const path = issue?.path?.length ? `config.${issue.path.join(".")}` : "config";
  return { message: issue?.message ?? "Invalid schedule options.", field: path };
}

/**
 * Validate/normalize the config for a kind. Deploy kinds store no config.
 * Throws ServiceError(400) with a field pointer for the form.
 */
export function parseScheduleConfig(kind: string, raw: unknown): ScheduleKindConfig | null {
  try {
    switch (kind) {
      case "backup":
        return backupScheduleConfigSchema.parse(raw ?? {});
      case "command":
        return commandScheduleConfigSchema.parse(raw ?? {});
      case "cleanup":
        return cleanupScheduleConfigSchema.parse(raw ?? {});
      default:
        return null;
    }
  } catch (err) {
    if (err instanceof z.ZodError) {
      const issue = firstIssue(err);
      throw new ServiceError(400, issue.message, {
        code: "invalid_config",
        field: issue.field,
        hint: "Open the schedule and fill in its options.",
      });
    }
    throw err;
  }
}
