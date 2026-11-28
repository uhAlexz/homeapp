/**
 * Client-safe schedule shapes shared by the API routes and the Schedules tab.
 * No server imports here.
 */

export const SCHEDULE_KIND_LABEL = {
  restart: "Restart",
  redeploy: "Redeploy",
  pull: "Pull updates",
  backup: "Backup",
  command: "Run command",
  cleanup: "Cleanup",
} as const;

export type ScheduleKindId = keyof typeof SCHEDULE_KIND_LABEL;

/** Kinds the scheduler can execute today (dispatched through the deploy engine). */
export const SUPPORTED_SCHEDULE_KINDS = ["restart", "redeploy", "pull"] as const;
export type SupportedScheduleKind = (typeof SUPPORTED_SCHEDULE_KINDS)[number];

/** Shown in the kind picker but disabled with a "Coming soon" badge. */
export const UPCOMING_SCHEDULE_KINDS = ["backup", "command", "cleanup"] as const;

export const SCHEDULE_KIND_DESCRIPTION: Record<ScheduleKindId, string> = {
  restart: "Restart the stack's containers.",
  redeploy: "Pull images and recreate the containers.",
  pull: "Pull newer images without restarting.",
  backup: "Archive the stack's named volumes.",
  command: "Run a command inside a container.",
  cleanup: "Remove unused images and build cache.",
};

export type ScheduleRunStatus = "running" | "success" | "failed";

export interface ScheduleView {
  id: string;
  projectId: string | null;
  /** null = every stack of the project. */
  stackId: string | null;
  stackName: string | null;
  kind: ScheduleKindId;
  name: string;
  cron: string;
  timezone: string | null;
  enabled: boolean;
  /** ISO timestamps. */
  nextRunAt: string | null;
  lastRunAt: string | null;
  /** "success" | "failed" | "invalid" | null */
  lastStatus: string | null;
  createdAt: string;
  /** A run is in flight right now. */
  running: boolean;
}

export interface ScheduleRunView {
  id: string;
  scheduleId: string;
  status: ScheduleRunStatus;
  startedAt: string;
  finishedAt: string | null;
  /** finishedAt - startedAt in ms; null while running. */
  durationMs: number | null;
  output: string | null;
  error: string | null;
}

/** Body of POST /api/projects/[id]/schedules (PATCH /api/schedules/[id] takes any subset). */
export interface ScheduleInput {
  name: string;
  kind: SupportedScheduleKind;
  stackId: string | null;
  cron: string;
  timezone: string | null;
  enabled: boolean;
}
