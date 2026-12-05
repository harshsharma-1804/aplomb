import { desc, eq } from "drizzle-orm";
import { randomUUID } from "crypto";
import { ai_tool_calls } from "../schema.js";
import type { DrizzleDb } from "./types.js";

const now = () => new Date().toISOString();

export type ToolCallOutcome = "ok" | "tool_error" | "scope_violation" | "denied";

export type ToolCallRecord = {
  bot_id?: string | null;
  bot_name?: string;
  user_id?: string;
  tool_name: string;
  tool_args?: unknown;
  outcome: ToolCallOutcome;
  detail?: string;
  latency_ms?: number;
  turn_id?: string;
  app_id?: string;
  endpoint_id?: string;
  source?: "agent" | "mcp" | "verification";
};

export const aiToolCallRepo = {
  record(db: DrizzleDb, entry: ToolCallRecord) {
    db.insert(ai_tool_calls).values({
      id:         randomUUID(),
      bot_id:     entry.bot_id ?? null,
      bot_name:   entry.bot_name ?? "",
      user_id:    entry.user_id ?? "",
      tool_name:  entry.tool_name,
      tool_args:  JSON.stringify(entry.tool_args ?? {}),
      outcome:    entry.outcome,
      detail:     entry.detail ?? "",
      latency_ms: entry.latency_ms ?? 0,
      turn_id:    entry.turn_id ?? null,
      app_id:     entry.app_id ?? null,
      endpoint_id: entry.endpoint_id ?? null,
      source:     entry.source ?? "historical",
      created_at: now(),
    }).run();
  },

  recent(db: DrizzleDb, limit = 100, botId?: string) {
    const q = db.select().from(ai_tool_calls);
    const rows = botId
      ? q.where(eq(ai_tool_calls.bot_id, botId)).orderBy(desc(ai_tool_calls.created_at)).limit(limit).all()
      : q.orderBy(desc(ai_tool_calls.created_at)).limit(limit).all();
    return rows.map(r => ({
      ...r,
      _id: r.id,
      tool_args: JSON.parse(r.tool_args ?? "{}"),
    }));
  },
};
