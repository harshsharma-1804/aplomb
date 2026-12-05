ALTER TABLE ai_knowledge_documents ADD COLUMN source_name TEXT;
--> statement-breakpoint
ALTER TABLE ai_knowledge_documents ADD COLUMN chunks TEXT;
--> statement-breakpoint
ALTER TABLE ai_speech_providers ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1;
