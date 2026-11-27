PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_instance_settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`title` text DEFAULT 'Home' NOT NULL,
	`slogan` text DEFAULT 'There''s nothing like Home.' NOT NULL,
	`accent` text DEFAULT '#FAFAFA' NOT NULL,
	`logo_type` text DEFAULT 'preset' NOT NULL,
	`logo_preset` text DEFAULT 'house' NOT NULL,
	`logo_file` text,
	`login_background` text DEFAULT 'preset:graphite' NOT NULL,
	`login_message` text DEFAULT '' NOT NULL,
	`onboarded_at` integer,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_instance_settings`("id", "title", "slogan", "accent", "logo_type", "logo_preset", "logo_file", "login_background", "login_message", "onboarded_at", "updated_at") SELECT "id", "title", "slogan", "accent", "logo_type", "logo_preset", "logo_file", "login_background", "login_message", "onboarded_at", "updated_at" FROM `instance_settings`;--> statement-breakpoint
DROP TABLE `instance_settings`;--> statement-breakpoint
ALTER TABLE `__new_instance_settings` RENAME TO `instance_settings`;--> statement-breakpoint
PRAGMA foreign_keys=ON;