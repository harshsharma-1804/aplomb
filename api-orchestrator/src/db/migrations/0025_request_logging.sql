CREATE TABLE logging_policy (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  settings TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE gateway_logs (
  id TEXT PRIMARY KEY NOT NULL,
  request_id TEXT NOT NULL,
  category TEXT NOT NULL,
  direction TEXT NOT NULL,
  target TEXT NOT NULL,
  method TEXT,
  status INTEGER,
  outcome TEXT NOT NULL,
  started_at TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}'
);
--> statement-breakpoint
CREATE INDEX idx_gateway_logs_time ON gateway_logs (started_at, id);
--> statement-breakpoint
CREATE INDEX idx_gateway_logs_request ON gateway_logs (request_id, started_at);
--> statement-breakpoint
CREATE INDEX idx_gateway_logs_category ON gateway_logs (category, started_at);
