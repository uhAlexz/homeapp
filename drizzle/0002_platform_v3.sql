CREATE TABLE `backups` (
	`id` text PRIMARY KEY NOT NULL,
	`stack_id` text NOT NULL,
	`volumes` text,
	`status` text NOT NULL,
	`bytes` integer,
	`path` text,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`error` text,
	`trigger` text NOT NULL,
	FOREIGN KEY (`stack_id`) REFERENCES `stacks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `backups_stack_started_idx` ON `backups` (`stack_id`,`started_at`);--> statement-breakpoint
CREATE TABLE `deployments` (
	`id` text PRIMARY KEY NOT NULL,
	`stack_id` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`trigger` text NOT NULL,
	`commit_sha` text,
	`commit_message` text,
	`summary` text,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`error` text,
	`log_path` text,
	FOREIGN KEY (`stack_id`) REFERENCES `stacks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `deployments_stack_started_idx` ON `deployments` (`stack_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `deployments_status_idx` ON `deployments` (`status`);--> statement-breakpoint
CREATE TABLE `domains` (
	`id` text PRIMARY KEY NOT NULL,
	`stack_id` text NOT NULL,
	`service` text NOT NULL,
	`container_port` integer NOT NULL,
	`hostname` text,
	`provider` text NOT NULL,
	`host_port` integer,
	`path` text,
	`integration_id` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`last_error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`stack_id`) REFERENCES `stacks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`integration_id`) REFERENCES `integrations`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `domains_stack_id_idx` ON `domains` (`stack_id`);--> statement-breakpoint
CREATE INDEX `domains_integration_id_idx` ON `domains` (`integration_id`);--> statement-breakpoint
CREATE TABLE `integrations` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`base_url` text,
	`secret_enc` text,
	`account` text,
	`scopes` text,
	`status` text DEFAULT 'ok' NOT NULL,
	`last_checked_at` integer,
	`last_error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `integrations_kind_idx` ON `integrations` (`kind`);--> statement-breakpoint
CREATE TABLE `schedule_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`schedule_id` text NOT NULL,
	`status` text NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`output` text,
	`error` text,
	FOREIGN KEY (`schedule_id`) REFERENCES `schedules`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `schedule_runs_schedule_started_idx` ON `schedule_runs` (`schedule_id`,`started_at`);--> statement-breakpoint
CREATE TABLE `schedules` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text,
	`stack_id` text,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`cron` text NOT NULL,
	`timezone` text,
	`enabled` integer DEFAULT 1 NOT NULL,
	`config` text,
	`next_run_at` integer,
	`last_run_at` integer,
	`last_status` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`stack_id`) REFERENCES `stacks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `schedules_next_run_at_idx` ON `schedules` (`next_run_at`);--> statement-breakpoint
CREATE INDEX `schedules_project_id_idx` ON `schedules` (`project_id`);--> statement-breakpoint
CREATE INDEX `schedules_stack_id_idx` ON `schedules` (`stack_id`);--> statement-breakpoint
CREATE TABLE `stacks` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`name` text NOT NULL,
	`slug` text NOT NULL,
	`compose_project` text NOT NULL,
	`source` text NOT NULL,
	`compose_path` text,
	`managed` integer DEFAULT 0 NOT NULL,
	`template_id` text,
	`git` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `stacks_compose_project_unique` ON `stacks` (`compose_project`);--> statement-breakpoint
CREATE UNIQUE INDEX `stacks_project_slug_unique` ON `stacks` (`project_id`,`slug`);--> statement-breakpoint
CREATE INDEX `stacks_project_id_idx` ON `stacks` (`project_id`);--> statement-breakpoint
-- Data migration: one 'local' stack per legacy compose project (folder projects stay as-is).
INSERT OR IGNORE INTO `stacks` (`id`, `project_id`, `name`, `slug`, `compose_project`, `source`, `compose_path`, `managed`, `template_id`, `git`, `created_at`, `updated_at`)
SELECT
	lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))),
	`id`,
	`name`,
	coalesce(nullif(trim(replace(replace(lower(`compose_project`), '_', '-'), '.', '-'), '-'), ''), 'stack'),
	`compose_project`,
	'local',
	`compose_path`,
	0,
	NULL,
	NULL,
	`created_at`,
	`updated_at`
FROM `projects`
WHERE `kind` = 'compose' AND `compose_project` IS NOT NULL AND `compose_project` <> '';
