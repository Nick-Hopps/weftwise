CREATE TABLE IF NOT EXISTS `teaching_starts` (
	`user_id` text NOT NULL,
	`subject_id` text NOT NULL,
	`starting_point` text NOT NULL,
	PRIMARY KEY(`user_id`, `subject_id`),
	FOREIGN KEY (`subject_id`) REFERENCES `subjects`(`id`) ON UPDATE no action ON DELETE cascade
);
