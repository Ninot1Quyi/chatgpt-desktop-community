CREATE TABLE feedback (
  id TEXT PRIMARY KEY NOT NULL,
  created INTEGER NOT NULL,
  client TEXT NOT NULL,
  title TEXT,
  body TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  lease INTEGER NOT NULL DEFAULT 0,
  issue INTEGER UNIQUE
);
--> statement-breakpoint
CREATE INDEX feedback_pending ON feedback (created) WHERE issue IS NULL;
--> statement-breakpoint
CREATE INDEX feedback_time ON feedback (created);
