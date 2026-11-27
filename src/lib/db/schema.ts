import { sqliteTable, text, integer, primaryKey } from "drizzle-orm/sqlite-core";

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
  onboardedAt: integer("onboarded_at", { mode: "timestamp_ms" }),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  kind: text("kind", { enum: ["compose", "folder"] }).notNull(),
  composePath: text("compose_path"),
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

export type User = typeof users.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type InstanceSettings = typeof instanceSettings.$inferSelect;
export type Project = typeof projects.$inferSelect;
export type ProjectContainer = typeof projectContainers.$inferSelect;
export type AuditEntry = typeof auditLog.$inferSelect;
