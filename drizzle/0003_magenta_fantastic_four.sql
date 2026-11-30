CREATE TABLE `worldbook_events` (
	`owner_id` text NOT NULL,
	`world_id` text NOT NULL,
	`mutation_id` text NOT NULL,
	`event_json` text NOT NULL,
	`revision` integer NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	PRIMARY KEY(`owner_id`, `mutation_id`)
);
--> statement-breakpoint
CREATE INDEX `worldbook_events_world_revision_idx` ON `worldbook_events` (`owner_id`,`world_id`,`revision`);