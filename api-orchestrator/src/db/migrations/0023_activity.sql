CREATE TABLE activity_events (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('api', 'agent')),
  source TEXT NOT NULL,
  app_id TEXT,
  app_name TEXT,
  agent_id TEXT,
  agent_name TEXT,
  deployment_id TEXT,
  target TEXT NOT NULL,
  outcome TEXT NOT NULL,
  status INTEGER,
  duration_ms INTEGER NOT NULL,
  question TEXT,
  answer TEXT,
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX activity_events_created ON activity_events(created_at, id);
--> statement-breakpoint
ALTER TABLE ai_tool_calls ADD COLUMN turn_id TEXT;
--> statement-breakpoint
ALTER TABLE ai_tool_calls ADD COLUMN source TEXT NOT NULL DEFAULT 'historical';
--> statement-breakpoint
ALTER TABLE ai_tool_calls ADD COLUMN app_id TEXT;
--> statement-breakpoint
ALTER TABLE ai_tool_calls ADD COLUMN endpoint_id TEXT;
--> statement-breakpoint
CREATE INDEX ai_tool_calls_turn ON ai_tool_calls(turn_id, created_at);
