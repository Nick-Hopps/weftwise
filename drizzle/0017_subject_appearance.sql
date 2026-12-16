CREATE TABLE IF NOT EXISTS `subject_appearance` (
	`subject_id` text PRIMARY KEY NOT NULL,
	`icon` text DEFAULT 'book' NOT NULL,
	`color` text DEFAULT 'indigo' NOT NULL,
	FOREIGN KEY (`subject_id`) REFERENCES `subjects`(`id`) ON UPDATE no action ON DELETE cascade
);
