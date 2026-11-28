import {
  sqliteTable,
  text,
  integer,
  primaryKey,
  index,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const instanceSettings = sqliteTable("instance_settings", {
  id: integer("id").primaryKey(),
  title: text("title").notNull().default("Home"),
  slogan: text("slogan").notNull().default("There's nothing like Home."),
  accent: text("accent").notNull().default("#FAFAFA"),
  logoType: text("logo_type", { enum: ["preset", "upload"] })
    .notNull()
    .default("preset"),
  logoPreset: text("logo_preset").notNull().default("house"),
  logoFile: text("logo_file"),
  loginBackground: text("login_background").notNull().default("preset:graphite"),
  loginMessage: text("login_message").notNull().default(""),
  /** Home app-grid prefs: {order: project-slug[], tint: 'mono'|'color', iconSize: 'sm'|'md'|'lg', widgets: string[]}. */
  gridPrefs: text("grid_prefs", { mode: "json" }).$type<Record<string, unknown>>(),
  onboardedAt: integer("onboarded_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  /**
   * Legacy (v1/v2). v3 derives behaviour from stacks; kept NOT NULL because a
   * SQLite table rebuild of `projects` would cascade-delete child rows inside
   * drizzle's migration transaction. New projects write 'compose' when they
   * start with a stack, 'folder' otherwise.
   */
  kind: text("kind", { enum: ["compose", "folder"] }).notNull(),
  /** Legacy, superseded by stacks.compose_path. */
  composePath: text("compose_path"),
  /** Legacy, superseded by stacks.compose_project. */
  composeProject: text("compose_project"),
  description: text("description"),
  icon: text("icon"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const projectContainers = sqliteTable(
  "project_containers",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    containerName: text("container_name").notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.containerName] })],
);

export const auditLog = sqliteTable("audit_log", {
  id: text("id").primaryKey(),
  at: integer("at", { mode: "timestamp_ms" }).notNull(),
  userId: text("user_id"),
  action: text("action").notNull(),
  target: text("target"),
  details: text("details"),
  bytesReclaimed: integer("bytes_reclaimed"),
});

// ---------------------------------------------------------------------------
// Platform v3
// ---------------------------------------------------------------------------

export const STACK_SOURCES = ["local", "inline", "template", "git"] as const;
export type StackSource = (typeof STACK_SOURCES)[number];

export interface StackGitConfig {
  integrationId: string | null;
  repo: string;
  branch: string;
  composeFile: string;
  autoDeploy: boolean;
  pollIntervalMin: number | null;
  webhookSecretEnc: string | null;
  lastCommitSha: string | null;
  /** ISO timestamp of the last remote-head check (poller / manual check). */
  lastCheckedAt?: string | null;
}

export const stacks = sqliteTable(
  "stacks",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    composeProject: text("compose_project").notNull(),
    source: text("source", { enum: STACK_SOURCES }).notNull(),
    composePath: text("compose_path"),
    managed: integer("managed", { mode: "boolean" }).notNull().default(false),
    templateId: text("template_id"),
    git: text("git", { mode: "json" }).$type<StackGitConfig>(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    uniqueIndex("stacks_compose_project_unique").on(t.composeProject),
    uniqueIndex("stacks_project_slug_unique").on(t.projectId, t.slug),
    index("stacks_project_id_idx").on(t.projectId),
  ],
);

export const DEPLOYMENT_STATUSES = ["queued", "running", "success", "failed", "cancelled"] as const;
export type DeploymentStatus = (typeof DEPLOYMENT_STATUSES)[number];
export const DEPLOYMENT_TRIGGERS = [
  "manual",
  "create",
  "template",
  "git_push",
  "git_poll",
  "schedule",
  "rollback",
] as const;
export type DeploymentTrigger = (typeof DEPLOYMENT_TRIGGERS)[number];

export const deployments = sqliteTable(
  "deployments",
  {
    id: text("id").primaryKey(),
    stackId: text("stack_id")
      .notNull()
      .references(() => stacks.id, { onDelete: "cascade" }),
    status: text("status", { enum: DEPLOYMENT_STATUSES }).notNull().default("queued"),
    trigger: text("trigger", { enum: DEPLOYMENT_TRIGGERS }).notNull(),
    commitSha: text("commit_sha"),
    commitMessage: text("commit_message"),
    summary: text("summary"),
    /** Enqueue time; reset to the actual start when the job begins running. */
    startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
    finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
    /** JSON `{ code?, message, hint? }` — use parseDeploymentError(). */
    error: text("error"),
    logPath: text("log_path"),
  },
  (t) => [
    index("deployments_stack_started_idx").on(t.stackId, t.startedAt),
    index("deployments_status_idx").on(t.status),
  ],
);

export const INTEGRATION_KINDS = [
  "github",
  "gitea",
  "gitlab",
  "gitbucket",
  "cloudflare",
  "tailscale",
] as const;
export type IntegrationKind = (typeof INTEGRATION_KINDS)[number];

export const integrations = sqliteTable(
  "integrations",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: INTEGRATION_KINDS }).notNull(),
    name: text("name").notNull(),
    baseUrl: text("base_url"),
    secretEnc: text("secret_enc"),
    account: text("account", { mode: "json" }).$type<Record<string, unknown>>(),
    scopes: text("scopes", { mode: "json" }).$type<string[]>(),
    status: text("status", { enum: ["ok", "error"] }).notNull().default("ok"),
    lastCheckedAt: integer("last_checked_at", { mode: "timestamp_ms" }),
    lastError: text("last_error"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("integrations_kind_idx").on(t.kind)],
);

export const domains = sqliteTable(
  "domains",
  {
    id: text("id").primaryKey(),
    stackId: text("stack_id")
      .notNull()
      .references(() => stacks.id, { onDelete: "cascade" }),
    service: text("service").notNull(),
    containerPort: integer("container_port").notNull(),
    hostname: text("hostname"),
    provider: text("provider", { enum: ["cloudflare", "tailscale", "port"] }).notNull(),
    hostPort: integer("host_port"),
    path: text("path"),
    integrationId: text("integration_id").references(() => integrations.id, {
      onDelete: "set null",
    }),
    status: text("status", { enum: ["pending", "active", "error"] }).notNull().default("pending"),
    lastError: text("last_error"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    index("domains_stack_id_idx").on(t.stackId),
    index("domains_integration_id_idx").on(t.integrationId),
  ],
);

export const SCHEDULE_KINDS = ["backup", "restart", "redeploy", "pull", "command", "cleanup"] as const;
export type ScheduleKind = (typeof SCHEDULE_KINDS)[number];

export const schedules = sqliteTable(
  "schedules",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id").references(() => projects.id, { onDelete: "cascade" }),
    stackId: text("stack_id").references(() => stacks.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: SCHEDULE_KINDS }).notNull(),
    name: text("name").notNull(),
    cron: text("cron").notNull(),
    timezone: text("timezone"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    config: text("config", { mode: "json" }).$type<Record<string, unknown>>(),
    nextRunAt: integer("next_run_at", { mode: "timestamp_ms" }),
    lastRunAt: integer("last_run_at", { mode: "timestamp_ms" }),
    lastStatus: text("last_status"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    index("schedules_next_run_at_idx").on(t.nextRunAt),
    index("schedules_project_id_idx").on(t.projectId),
    index("schedules_stack_id_idx").on(t.stackId),
  ],
);

export const scheduleRuns = sqliteTable(
  "schedule_runs",
  {
    id: text("id").primaryKey(),
    scheduleId: text("schedule_id")
      .notNull()
      .references(() => schedules.id, { onDelete: "cascade" }),
    status: text("status", { enum: ["running", "success", "failed"] }).notNull(),
    startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
    finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
    output: text("output"),
    error: text("error"),
  },
  (t) => [index("schedule_runs_schedule_started_idx").on(t.scheduleId, t.startedAt)],
);

export const backups = sqliteTable(
  "backups",
  {
    id: text("id").primaryKey(),
    stackId: text("stack_id")
      .notNull()
      .references(() => stacks.id, { onDelete: "cascade" }),
    volumes: text("volumes", { mode: "json" }).$type<string[]>(),
    status: text("status", { enum: ["queued", "running", "success", "failed"] }).notNull(),
    bytes: integer("bytes"),
    path: text("path"),
    startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
    finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
    error: text("error"),
    trigger: text("trigger", { enum: ["manual", "schedule"] }).notNull(),
  },
  (t) => [index("backups_stack_started_idx").on(t.stackId, t.startedAt)],
);

export const NOTIFICATION_CHANNEL_KINDS = ["discord", "webhook", "ntfy"] as const;
export type NotificationChannelKind = (typeof NOTIFICATION_CHANNEL_KINDS)[number];

/** Outbound alert destinations (Discord webhook, generic webhook, ntfy topic). */
export const notificationChannels = sqliteTable("notification_channels", {
  id: text("id").primaryKey(),
  kind: text("kind", { enum: NOTIFICATION_CHANNEL_KINDS }).notNull(),
  name: text("name").notNull(),
  /** kind-specific fields: {url} for discord/webhook, {baseUrl, topic, token?} for ntfy. Secrets encrypted. */
  config: text("config", { mode: "json" }).$type<Record<string, string>>().notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  lastStatus: text("last_status", { enum: ["ok", "error"] }),
  lastError: text("last_error"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});

export const NOTIFICATION_KINDS = [
  "deployment.success",
  "deployment.failed",
  "backup.success",
  "backup.failed",
  "schedule.failed",
  "domain.error",
  "update.available",
  "info",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** One row per notable event — feeds the bell/feed UI and outbound dispatch. */
export const notificationEvents = sqliteTable(
  "notification_events",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: NOTIFICATION_KINDS }).notNull(),
    title: text("title").notNull(),
    body: text("body"),
    /** e.g. "media/jellyfin" — human-readable subject. */
    target: text("target"),
    href: text("href"),
    read: integer("read", { mode: "boolean" }).notNull().default(false),
    dispatched: integer("dispatched", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("notification_events_created_idx").on(t.createdAt)],
);

export const webauthnCredentials = sqliteTable(
  "webauthn_credentials",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** base64url credential id — unique per authenticator. */
    credentialId: text("credential_id").notNull().unique(),
    publicKey: text("public_key").notNull(),
    counter: integer("counter").notNull().default(0),
    transports: text("transports", { mode: "json" }).$type<string[]>(),
    name: text("name").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("webauthn_user_idx").on(t.userId)],
);

export type User = typeof users.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type InstanceSettings = typeof instanceSettings.$inferSelect;
export type Project = typeof projects.$inferSelect;
export type ProjectContainer = typeof projectContainers.$inferSelect;
export type AuditEntry = typeof auditLog.$inferSelect;
export type Stack = typeof stacks.$inferSelect;
export type Deployment = typeof deployments.$inferSelect;
export type Integration = typeof integrations.$inferSelect;
export type Domain = typeof domains.$inferSelect;
export type Schedule = typeof schedules.$inferSelect;
export type ScheduleRun = typeof scheduleRuns.$inferSelect;
export type Backup = typeof backups.$inferSelect;
export type NotificationChannel = typeof notificationChannels.$inferSelect;
export type NotificationEvent = typeof notificationEvents.$inferSelect;
export type WebauthnCredential = typeof webauthnCredentials.$inferSelect;
