CREATE TABLE IF NOT EXISTS `subject_generated_descriptions` (
  `subject_id` text PRIMARY KEY NOT NULL,
  FOREIGN KEY (`subject_id`) REFERENCES `subjects`(`id`) ON UPDATE no action ON DELETE cascade
);
