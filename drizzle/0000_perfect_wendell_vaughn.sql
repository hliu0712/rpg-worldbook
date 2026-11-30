CREATE TABLE `worldbook_libraries` (
	`owner_id` text PRIMARY KEY NOT NULL,
	`library_json` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
