CREATE TABLE IF NOT EXISTS page_reading_progress (
  subject_id TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  revision TEXT NOT NULL,
  location_json TEXT NOT NULL,
  location_version TEXT NOT NULL,
  furthest INTEGER NOT NULL CHECK (furthest BETWEEN 1 AND 100),
  current_version TEXT NOT NULL,
  seen_version TEXT,
  seen_body BLOB,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(subject_id, slug)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS page_reading_progress_recent_idx
  ON page_reading_progress(subject_id, updated_at);
