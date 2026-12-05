import { ActivityTrace } from "../activity/timing.js";
import { allowsFeature, meterUsage } from "../licensing/entitlements.js";
import { Router, type Request, type Response, type NextFunction } from "express";
import { agentRegistryRepo } from "../db/repos/agentRegistryRepo.js";
import { retrieveAgentKnowledge } from "../ai/agentKnowledge.js";
import { getDb } from "../db/client.js";
import { aiBotRepo } from "../db/repos/aiBotRepo.js";
import { validateBotPayload } from "../ai/chatAgent.js";
import { observeRejectedTurn, runObservedAgentTurn } from "../ai/observedAgent.js";
import { handleMcpRequest } from "../ai/mcpServer.js";
import { config } from "../config/appConfig.js";
import { appSessionRepo, resolveSessionConfig } from "../db/repos/appSessionRepo.js";
import { sessionCookieName } from "../auth/appSessionAuth.js";
import { getAllApps } from "../cache/appCache.js";

/**
 * AI zone — feature-flagged by AI_ENABLED (404 when off).
 *
 * POST /__ai/chat   — chatbot conversations
 * POST /mcp         — MCP JSON-RPC 2.0 endpoint for external AI clients
 *
 * Authentication (in precedence order):
 *   1. X-Bot-Key header — registered bot key (dashboard Admin → AI Bots)
 *   2. orc_sid session cookie — app-scoped session minted by POST {base_path}/login
 *      or {base_path}/session/verify. The bot is resolved from the session's
 *      bot_snapshot (bots bound to that app at login) and its current bindings.
 *      User identity comes from the session.
 *
 * Exported as two routers because they mount at different prefixes:
 *   aiChatRouter → root.use("/__ai", aiChatRouter)
 *   aiMcpRouter  → root.use(aiMcpRouter)
 */

// ── Feature gate ──────────────────────────────────────────────────────────────

function aiGate(req: Request, res: Response, next: NextFunction) {
  if (!config.ai.enabled) {
    res.status(404).json({ error: "Not found", code: "NOT_FOUND" });
    return;
  }
  next();
}

// ── Bot-key middleware ────────────────────────────────────────────────────────

async function requireBotKey(req: Request, res: Response, next: NextFunction) {
  const key = req.headers["x-bot-key"] as string | undefined;
  if (!key) {
    res.status(401).json({ error: "X-Bot-Key header is required", code: "MISSING_BOT_KEY" });
    return;
  }
  const bot = await aiBotRepo.verifyKey(getDb(), key);
  if (!bot) {
    res.status(401).json({ error: "Invalid or disabled bot key", code: "INVALID_BOT_KEY" });
    return;
  }
  (req as any).aiBot = bot;
  next();
}

// ── Session-based auth (alternative to bot key) ───────────────────────────────

export interface SessionAuthContext {
  bot: ReturnType<typeof aiBotRepo.findById> & object;
  appId: string;
  sub: string;
  email: string | null;
  sessionId: string;
}

interface SessionAuthError {
  status: number;
  error: string;
  code: string;
}

function resolveSessionAuth(req: Request, requestedBotId?: string): SessionAuthContext | SessionAuthError {
  const db = getDb();
  let hasSession = false;
  for (const app of getAllApps()) {
    if (app.auth_mode !== "session" && app.auth_mode !== "both") continue;
    const cookieName = sessionCookieName(app);
    const cookieValue = req.cookies?.[cookieName] as string | undefined;
    if (!cookieValue) continue;
    const principal = appSessionRepo.findValid(db, cookieValue, app.id);
    if (!principal) continue;
    hasSession = true;

    if (requestedBotId === undefined && !principal.botSnapshot.length) {
      return { status: 403, error: "No bot is bound to this app", code: "NO_BOT_BOUND" };
    }
    const candidates = principal.botSnapshot
      .filter(id => requestedBotId === undefined || id === requestedBotId)
      .map(id => aiBotRepo.findById(db, id))
      .filter(bot => bot?.is_active && bot.allowed_app_ids.includes(app.id));
    const eligible = requestedBotId === undefined && candidates.length > 1
      ? candidates.filter(bot => bot && agentRegistryRepo.settings(db, bot.id).chat)
      : candidates;
    if (eligible.length > 1) {
      return { status: 400, error: "This app session can use multiple agents. Send bot_id to choose one.", code: "AGENT_SELECTION_REQUIRED" };
    }
    const bot = eligible[0];
    if (!bot) {
      if (requestedBotId !== undefined) continue;
      break;
    }

    const ip = req.get("X-Forwarded-For")?.split(",")[0]?.trim() ?? null;
    appSessionRepo.touch(db, principal.sessionId, resolveSessionConfig(app), ip);
    return { bot, appId: app.id, sub: principal.sub, email: principal.email, sessionId: principal.sessionId };
  }
  if (hasSession) {
    return { status: 403, error: "The agent is unavailable for this app session", code: "BOT_UNAVAILABLE" };
  }
  return { status: 401, error: "A valid session cookie or X-Bot-Key is required", code: "MISSING_BOT_KEY" };
}

// ── Rate limiting (sliding 60s window, in-memory) ─────────────────────────────
// Bucket key: bot-key callers → per bot. Session callers → per bot+user, so
// one user's volume can never exhaust another user's budget on a shared bot.

const rateBuckets = new Map<string, number[]>();

function checkRateLimit(bucketKey: string, limitPerMin: number): boolean {
  const nowMs = Date.now();
  const bucket = (rateBuckets.get(bucketKey) ?? []).filter(ts => nowMs - ts < 60_000);
  if (bucket.length >= limitPerMin) {
    rateBuckets.set(bucketKey, bucket);
    return false;
  }
  bucket.push(nowMs);
  rateBuckets.set(bucketKey, bucket);
  return true;
}

function applyRateLimit(req: Request, res: Response): boolean {
  const bot = (req as any).aiBot;
  const sessionCtx = (req as any).sessionCtx as { sub: string } | undefined;
  const limit = bot?.limits?.rate_limit_per_min;
  if (!limit || Number(limit) <= 0) return true;
  const bucketKey = sessionCtx ? `${bot.id}:${sessionCtx.sub}` : bot.id;
  if (!checkRateLimit(bucketKey, Number(limit))) {
    res.status(429).json({
      error: `Rate limit exceeded — max ${limit} requests per minute${sessionCtx ? " for your account" : " for this bot"}`,
      code: "RATE_LIMITED",
    });
    return false;
  }
  return true;
}

// ── Chat router (mounted at /__ai) ────────────────────────────────────────────

export const aiChatRouter = Router();
aiChatRouter.use(aiGate);

aiChatRouter.post("/chat", async (req, res) => {
  const trace = new ActivityTrace();
  const source = req.get("Origin") || req.get("Sec-Fetch-Mode") ? "browser" : "client";
  observeRejectedTurn(res, trace, { channel: "chat", source });
  const endAuth = trace.start("authentication");
  const key = req.headers["x-bot-key"] as string | undefined;

  if (key) {
    const bot = await aiBotRepo.verifyKey(getDb(), key);
    if (!bot) {
      endAuth("error");
      res.status(401).json({ error: "Invalid or disabled bot key", code: "INVALID_BOT_KEY" });
      return;
    }
    (req as any).aiBot = bot;
  } else {
    // Session-cookie path — identity from the verified session, not the client
    const requestedBotId: unknown = req.body?.bot_id;
    if (requestedBotId !== undefined && (typeof requestedBotId !== "string" || !requestedBotId.trim())) {
      endAuth("error");
      res.status(400).json({ error: "bot_id must be a non-empty string", code: "VALIDATION_ERROR" });
      return;
    }
    const sess = resolveSessionAuth(req, requestedBotId);
    if ("error" in sess) {
      endAuth("error");
      res.status(sess.status).json({ error: sess.error, code: sess.code });
      return;
    }
    (req as any).aiBot = sess.bot;
    (req as any).sessionCtx = { appId: sess.appId, sub: sess.sub, email: sess.email, sessionId: sess.sessionId };
  }

  endAuth();
  if (!applyRateLimit(req, res)) return;

  let payload;
  try {
    payload = trace.measure("validation", () => validateBotPayload(req.body), "Conversation messages");
  } catch (e: any) {
    res.status(400).json({ error: e.message, code: e.code ?? "VALIDATION_ERROR" });
    return;
  }

  const bot = (req as any).aiBot;
  const sessionCtx = (req as any).sessionCtx as { appId: string; sub: string; email?: string | null } | undefined;
  // Identity precedence: verified session wins; bot-key callers must supply
  // user.id themselves. A session-mode caller may omit `user` entirely.
  let userId: string;
  if (sessionCtx) {
    userId = sessionCtx.sub;
  } else if (payload.user?.id) {
    userId = payload.user.id;
  } else {
    res.status(400).json({ error: "user.id is required when authenticating with X-Bot-Key (session callers can omit it)", code: "USER_CONTEXT_REQUIRED" });
    return;
  }
  const permissions = bot.app_permissions ?? {};
  const effectivePermissions = !sessionCtx ? permissions
    : permissions[sessionCtx.appId] ? { [sessionCtx.appId]: permissions[sessionCtx.appId] } : {};
  if (!bot.legacy_access && !allowsFeature("agent_chat")) {
    return void res.status(403).json({ error: "An Agent Chat license is required.", code: "LICENSE_REQUIRED" });
  }
  const allowedProviderIds = bot.allowed_provider_ids;
  const agentSettings = agentRegistryRepo.settings(getDb(), bot.id);
  if (agentSettings.intake?.enabled) {
    res.status(409).json({ error: "Use the agent’s deployment chat endpoint to complete intake.", code: "INTAKE_REQUIRED" });
    return;
  }
  if (!agentSettings.chat) {
    res.status(404).json({ error: "Chat is disabled for this agent", code: "NOT_FOUND" });
    return;
  }

  if (!trace.measure("entitlement", () => meterUsage(getDb(), "agent_turns"))) {
    return void res.status(429).json({ error: "Monthly agent turn limit reached.", code: "MONTHLY_LIMIT_REACHED" });
  }
  try {
    const result = await runObservedAgentTurn(payload.messages, userId, { id: bot.id, name: bot.name, allowedProviderIds, appPermissions: effectivePermissions, rules: bot.rules ?? [], persona: bot.persona ?? '', behaviour: agentSettings.behaviour, language: agentSettings.languages?.default, limits: bot.limits ?? {}, knowledge: retrieveAgentKnowledge(getDb(), agentSettings, payload.messages.at(-1)!.message, Boolean(sessionCtx), trace), session: sessionCtx ? { appId: sessionCtx.appId, sub: sessionCtx.sub, email: sessionCtx.email } : undefined }, { channel: "chat", source, trace, appId: sessionCtx?.appId, appName: getAllApps().find(app => app.id === sessionCtx?.appId)?.name });
    res.json(result);
  } catch (e: any) {
    if (e.code === "AI_NOT_CONFIGURED") {
      res.status(503).json({ error: e.message, code: e.code });
      return;
    }
    if (e.code === "AI_PROVIDER_ERROR") {
      res.status(502).json({ error: e.message, code: e.code });
      return;
    }
    console.error("[ai/chat]", e);
    res.status(500).json({ error: e.message ?? "Agent failed", code: "AI_AGENT_ERROR" });
  }
});

// ── MCP router (mounted at /) ─────────────────────────────────────────────────

export const aiMcpRouter = Router();
// NOTE: aiGate must be attached per-route, NOT router-wide — this router is
// mounted at root ("/"), so a router-wide gate would 404 every runtime
// request (login, signup, app endpoints…) when AI_ENABLED=false.
aiMcpRouter.post("/mcp", aiGate, requireBotKey, async (req, res) => {
  const body = req.body as any;
  if (!body || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    res.status(400).json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request — expected JSON-RPC 2.0" } });
    return;
  }

  if (!applyRateLimit(req, res)) return;

  const bot = (req as any).aiBot;
  if (!bot.legacy_access && !allowsFeature("agent_chat")) {
    return void res.status(403).json({ error: "An Agent Chat license is required.", code: "LICENSE_REQUIRED" });
  }
  try {
    const response = await handleMcpRequest(body, { id: bot.id, name: bot.name, allowedProviderIds: bot.allowed_provider_ids, appPermissions: bot.app_permissions ?? {}, scopeGuard: bot.limits?.scope_guard });
    // Notifications (no id) get 202 with no body per MCP streamable HTTP
    if (body.id === undefined || body.id === null) {
      res.status(202).end();
      return;
    }
    res.json(response);
  } catch (e: any) {
    console.error("[ai/mcp]", e);
    res.status(500).json({ jsonrpc: "2.0", id: body.id ?? null, error: { code: -32603, message: e.message ?? "Internal error" } });
  }
});
