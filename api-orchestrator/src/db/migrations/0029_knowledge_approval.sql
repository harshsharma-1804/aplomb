ALTER TABLE ai_knowledge_documents ADD COLUMN approved_for_agents INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
UPDATE ai_knowledge_documents SET approved_for_agents = 1;
--> statement-breakpoint
ALTER TABLE ai_knowledge_documents ADD COLUMN updated_at TEXT;
