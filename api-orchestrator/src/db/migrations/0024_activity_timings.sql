ALTER TABLE activity_events ADD COLUMN started_at TEXT;
--> statement-breakpoint
ALTER TABLE activity_events ADD COLUMN timing TEXT NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE activity_events ADD COLUMN response_ms INTEGER;
--> statement-breakpoint
ALTER TABLE activity_events ADD COLUMN voice_session_id TEXT;
--> statement-breakpoint
ALTER TABLE activity_events ADD COLUMN voice_outcome TEXT;
--> statement-breakpoint
CREATE INDEX activity_events_voice_session ON activity_events(voice_session_id, created_at);
