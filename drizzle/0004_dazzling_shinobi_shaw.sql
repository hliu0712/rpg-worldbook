CREATE TABLE `worldbook_save_drafts` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`world_id` text NOT NULL,
	`mutation_id` text NOT NULL,
	`payload` text NOT NULL,
	`payload_digest` text NOT NULL,
	`diagnostics` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `save_drafts_world_status_idx` ON `worldbook_save_drafts` (`owner_id`,`world_id`,`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `save_drafts_mutation_idx` ON `worldbook_save_drafts` (`owner_id`,`mutation_id`);