CREATE TABLE installation_license (
  id TEXT PRIMARY KEY NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  token TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE monthly_usage (
  period TEXT NOT NULL,
  meter TEXT NOT NULL,
  units INTEGER NOT NULL CHECK (units >= 0),
  PRIMARY KEY (period, meter)
);
--> statement-breakpoint
ALTER TABLE ai_bots ADD COLUMN legacy_access INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
UPDATE ai_bots SET legacy_access = 1;
--> statement-breakpoint
ALTER TABLE ai_speech_providers ADD COLUMN driver TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
CREATE TABLE ai_voice_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  deployment_id TEXT NOT NULL REFERENCES ai_agent_deployments(id) ON DELETE CASCADE,
  origin TEXT NOT NULL,
  app_session_id TEXT REFERENCES app_sessions(id) ON DELETE CASCADE,
  verification_hash TEXT REFERENCES ai_deployment_grants(token_hash) ON DELETE SET NULL,
  expires_at INTEGER NOT NULL,
  started_at INTEGER,
  usage_period TEXT,
  charged_minutes INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE INDEX ai_voice_expiry ON ai_voice_sessions(expires_at);
