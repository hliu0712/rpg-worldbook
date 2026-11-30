CREATE TABLE `worldbook_heads` (
	`owner_id` text PRIMARY KEY NOT NULL,
	`world_ids` text NOT NULL,
	`session_ids` text NOT NULL,
	`active_world_id` text NOT NULL,
	`deleted_world_ids` text DEFAULT '[]' NOT NULL,
	`revision` integer NOT NULL,
	`write_token` text NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE `worldbook_mutations` (
	`owner_id` text NOT NULL,
	`mutation_id` text NOT NULL,
	`digest` text NOT NULL,
	`revision` integer NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	PRIMARY KEY(`owner_id`, `mutation_id`)
);
--> statement-breakpoint
CREATE TABLE `worldbook_parts` (
	`owner_id` text NOT NULL,
	`kind` text NOT NULL,
	`item_id` text NOT NULL,
	`part_index` integer NOT NULL,
	`payload` text NOT NULL,
	PRIMARY KEY(`owner_id`, `kind`, `item_id`, `part_index`)
);
