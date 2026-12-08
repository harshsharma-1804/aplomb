CREATE TABLE `vault_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`config` text DEFAULT '{}' NOT NULL,
	`credential_secret_id` text,
	`created_by` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `vault_connections_name_unique` ON `vault_connections` (`name`);
--> statement-breakpoint
ALTER TABLE `secrets` ADD `source` text DEFAULT 'aplomb' NOT NULL;
--> statement-breakpoint
ALTER TABLE `secrets` ADD `vault_id` text;
--> statement-breakpoint
ALTER TABLE `secrets` ADD `vault_path` text;
--> statement-breakpoint
ALTER TABLE `secrets` ADD `vault_key` text;
