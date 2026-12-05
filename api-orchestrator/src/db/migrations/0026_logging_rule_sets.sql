ALTER TABLE gateway_logs ADD COLUMN rule_id TEXT;
--> statement-breakpoint
ALTER TABLE gateway_logs ADD COLUMN rule_name TEXT;
--> statement-breakpoint
CREATE INDEX idx_gateway_logs_rule ON gateway_logs (rule_id, started_at, id);
