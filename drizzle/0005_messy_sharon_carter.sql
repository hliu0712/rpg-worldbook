CREATE TABLE `worldbook_autosave_buffers` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`world_id` text NOT NULL,
	`branch_id` text NOT NULL,
	`base_checkpoint_id` text NOT NULL,
	`base_read_version` text NOT NULL,
	`mutation_id` text NOT NULL,
	`active_slot` text,
	`status` text DEFAULT 'collecting' NOT NULL,
	`version` integer DEFAULT 0 NOT NULL,
	`turn_count` integer DEFAULT 0 NOT NULL,
	`char_count` integer DEFAULT 0 NOT NULL,
	`has_boundary` integer DEFAULT 0 NOT NULL,
	`write_token` text,
	`submission_digest` text,
	`submission_payload` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `autosave_active_slot_idx` ON `worldbook_autosave_buffers` (`owner_id`,`active_slot`);--> statement-breakpoint
CREATE INDEX `autosave_world_status_idx` ON `worldbook_autosave_buffers` (`owner_id`,`world_id`,`status`);--> statement-breakpoint
CREATE TABLE `worldbook_autosave_turns` (
	`owner_id` text NOT NULL,
	`turn_id` text NOT NULL,
	`world_id` text NOT NULL,
	`buffer_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`raw_text` text NOT NULL,
	`digest` text NOT NULL,
	`source_checkpoint_id` text NOT NULL,
	`source_read_version` text NOT NULL,
	`boundary_json` text,
	`created_at` text NOT NULL,
	PRIMARY KEY(`owner_id`, `turn_id`),
	FOREIGN KEY (`buffer_id`) REFERENCES `worldbook_autosave_buffers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `autosave_turn_sequence_idx` ON `worldbook_autosave_turns` (`owner_id`,`buffer_id`,`sequence`);