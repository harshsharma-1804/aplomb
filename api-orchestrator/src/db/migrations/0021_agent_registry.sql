CREATE TABLE ai_businesses (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL UNIQUE
);
--> statement-breakpoint
CREATE TABLE ai_agent_settings (
  agent_id TEXT PRIMARY KEY NOT NULL REFERENCES ai_bots(id) ON DELETE CASCADE,
  business_id TEXT REFERENCES ai_businesses(id) ON DELETE RESTRICT,
  settings TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE ai_knowledge_documents (
  id TEXT PRIMARY KEY NOT NULL,
  business_id TEXT REFERENCES ai_businesses(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('public', 'authenticated'))
);
--> statement-breakpoint
CREATE INDEX ai_knowledge_business ON ai_knowledge_documents(business_id, visibility);
--> statement-breakpoint
CREATE TABLE ai_speech_providers (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('stt', 'tts')),
  base_url TEXT NOT NULL,
  model TEXT NOT NULL,
  secret_id TEXT REFERENCES secrets(id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE TABLE ai_agent_deployments (
  id TEXT PRIMARY KEY NOT NULL,
  agent_id TEXT NOT NULL REFERENCES ai_bots(id) ON DELETE CASCADE,
  settings TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX ai_deployments_agent ON ai_agent_deployments(agent_id);
--> statement-breakpoint
CREATE TABLE ai_deployment_grants (
  token_hash TEXT PRIMARY KEY NOT NULL,
  deployment_id TEXT NOT NULL REFERENCES ai_agent_deployments(id) ON DELETE CASCADE,
  origin TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('session', 'verification')),
  subject TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX ai_grants_expiry ON ai_deployment_grants(expires_at);
