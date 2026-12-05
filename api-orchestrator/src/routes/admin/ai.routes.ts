import { performance } from "node:perf_hooks";
import { Router } from "express";
import { allowsAgents } from "../../licensing/entitlements.js";
import { getDb } from "../../db/client.js";
import { appRepo } from "../../db/repos/appRepo.js";
import { discoverModels } from "../../ai/modelDiscovery.js";
import { chatCompletion } from "../../ai/llmClient.js";
import { secretRepo } from "../../db/repos/secretRepo.js";
import { aiProviderRepo } from "../../db/repos/aiProviderRepo.js";
import { aiBotRepo } from "../../db/repos/aiBotRepo.js";
import { aiToolCallRepo } from "../../db/repos/aiToolCallRepo.js";
import { refreshToolRegistry } from "../../ai/toolRegistry.js";
import { buildBotBundle, importProviders, importBotBundle } from "../../ai/botTransfer.js";
import { requirePermission } from "../../auth/rbac.js";

const router = Router();

// ── AI Providers ──────────────────────────────────────────────────────────────

const manageProviders = requirePermission("manage:providers");

function providerFields(input: unknown, existing?: ReturnType<typeof aiProviderRepo.getFullRow>) {
  const update = (input ?? {}) as Record<string, unknown>;
  const name = update.name === undefined ? existing?.name : update.name;
  const model = update.model === undefined ? existing?.model : update.model;
  const base = update.base_url === undefined ? existing?.base_url : update.base_url;
  const is_active = update.is_active === undefined ? existing?.is_active ?? true : update.is_active;
  // A chosen vault key always wins: `no_auth` only means "no key" when no key is sent (a client may echo the
  // `no_auth: true` it read for a keyless provider while the user picks a key).
  const secret_id = typeof update.secret_id === "string" && update.secret_id ? update.secret_id
    : update.no_auth === true ? null : update.secret_id === undefined ? existing?.secret_id : update.secret_id;
  if (typeof name !== "string" || !name.trim() || name.length > 160 || typeof model !== "string" || !model.trim()
    || model.length > 240 || typeof base !== "string" || base.length > 2048 || typeof is_active !== "boolean"
    || !(secret_id === null || (typeof secret_id === "string" && secretRepo.findById(getDb(), secret_id)))) return;
  try {
    const url = new URL(base.trim());
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return;
    return { name: name.trim(), model: model.trim(), base_url: base.trim(), secret_id, is_active };
  } catch { return; }
}

const invalidProvider = { error: "Enter a provider name, HTTP(S) base URL, model, and vault secret or select no authentication.", code: "VALIDATION_ERROR" };
const missingProvider = { error: "Provider not found.", code: "NOT_FOUND" };

router.get("/providers", manageProviders, (_req, res) => {
  const results = aiProviderRepo.listSafe(getDb());
  res.json({ count: results.length, results });
});

router.post("/providers", manageProviders, (req, res) => {
  const fields = providerFields(req.body);
  if (!fields) return void res.status(400).json(invalidProvider);
  const provider = aiProviderRepo.create(getDb(), { ...fields, created_by: req.dashboardUser?.id });
  refreshToolRegistry();
  res.status(201).json(provider);
});

router.put("/providers/:id", manageProviders, (req, res) => {
  const db = getDb();
  const existing = aiProviderRepo.getFullRow(db, String(req.params.id));
  if (!existing) return void res.status(404).json(missingProvider);
  // A status-only update leaves the stored connection configuration intact.
  if (typeof req.body?.is_active === "boolean" && Object.keys(req.body).length === 1) {
    const updated = aiProviderRepo.update(db, existing.id, { is_active: req.body.is_active });
    refreshToolRegistry();
    return void res.json(updated);
  }
  const fields = providerFields(req.body, existing);
  if (!fields) return void res.status(400).json(invalidProvider);
  const updated = aiProviderRepo.update(db, existing.id, fields);
  refreshToolRegistry();
  res.json(updated);
});

router.post("/providers/models", manageProviders, async (req, res) => {
  res.set("Cache-Control", "no-store").json(await discoverModels("llm", req.body));
});

router.post(["/providers/test", "/providers/:id/test"], manageProviders, async (req, res) => {
  const existing = req.params.id ? aiProviderRepo.getFullRow(getDb(), String(req.params.id)) : undefined;
  if (req.params.id && !existing) return void res.status(404).json(missingProvider);
  const fields = providerFields(req.body, existing);
  if (!fields) return void res.status(400).json(invalidProvider);
  const started = performance.now();
  try {
    const reply = await chatCompletion({ ...fields, id: existing?.id ?? "test" },
      [{ role: "user", content: "Reply with OK." }], undefined, 10_000, { purpose: "connection_test" });
    if (!reply.content?.trim()) throw new Error("The model returned no text.");
    res.json({ ok: true, latency_ms: Math.round(performance.now() - started),
      model: reply.model ?? fields.model, message: "The configured model returned a response." });
  } catch (error) {
    res.json({ ok: false, latency_ms: Math.round(performance.now() - started),
      message: error instanceof Error ? error.message : "The model test failed." });
  }
});

router.delete("/providers/:id", requirePermission("manage:providers"), (req, res) => {
  aiProviderRepo.delete(getDb(), String(req.params["id"]));
  refreshToolRegistry();
  res.json({ success: true });
});

// ── AI Bots ───────────────────────────────────────────────────────────────────

router.get("/bots", requirePermission("manage:providers"), (req, res) => {
  const bots = aiBotRepo.listSafe(getDb());
  res.json({ count: bots.length, results: bots });
});

router.get("/bots/:id", requirePermission("manage:providers"), (req, res) => {
  const bot = aiBotRepo.findById(getDb(), String(req.params["id"]));
  if (!bot) { res.status(404).json({ error: "Not found", code: "NOT_FOUND" }); return; }
  res.json(bot);
});

router.post("/bots", requirePermission("manage:providers"), async (req, res) => {
  if (!allowsAgents("publish")) return void res.status(403).json({ error: "An Agents or Browser Voice license is required to create an agent.", code: "LICENSE_REQUIRED" });
  const { name } = req.body ?? {};
  if (!name?.trim()) { res.status(400).json({ error: "name is required", code: "VALIDATION_ERROR" }); return; }
  try {
    const { bot, api_key } = await aiBotRepo.create(getDb(), { name, created_by: (req as any).dashboardUser?.id });
    res.status(201).json({ ...bot, api_key });
  } catch (e: any) {
    res.status(500).json({ error: e.message ?? "Internal server error", code: "INTERNAL_ERROR" });
  }
});

router.put("/bots/:id", requirePermission("manage:providers"), (req, res) => {
  const id = String(req.params["id"]);
  const { is_active, allowed_provider_ids, app_permissions, rules, persona, limits } = req.body ?? {};

  // ── active toggle ────────────────────────────────────────────────────────────
  if (is_active !== undefined) {
    if (typeof is_active !== "boolean") { res.status(400).json({ error: "is_active must be a boolean", code: "VALIDATION_ERROR" }); return; }
    const updated = aiBotRepo.setActive(getDb(), id, is_active);
    if (!updated) { res.status(404).json({ error: "Not found", code: "NOT_FOUND" }); return; }
    res.json(updated); return;
  }

  // ── bindings ─────────────────────────────────────────────────────────────────
  if (app_permissions !== undefined) {
    if (typeof app_permissions !== "object" || Array.isArray(app_permissions)) {
      res.status(400).json({ error: "app_permissions must be an object", code: "VALIDATION_ERROR" }); return;
    }
    try {
      const updated = aiBotRepo.updateAppPermissions(getDb(), id, app_permissions);
      if (!updated) { res.status(404).json({ error: "Not found", code: "NOT_FOUND" }); return; }
      res.json(updated);
    } catch (e: any) {
      res.status(500).json({ error: e.message ?? "Internal server error", code: "INTERNAL_ERROR" });
    }
    return;
  }

  if (allowed_provider_ids !== undefined) {
    if (!Array.isArray(allowed_provider_ids) || !allowed_provider_ids.every(v => typeof v === "string")) {
      res.status(400).json({ error: "allowed_provider_ids must be an array of strings", code: "VALIDATION_ERROR" }); return;
    }
    try {
      const updated = aiBotRepo.updateBindings(getDb(), id, { allowed_provider_ids });
      if (!updated) { res.status(404).json({ error: "Not found", code: "NOT_FOUND" }); return; }
      res.json(updated);
    } catch (e: any) {
      res.status(500).json({ error: e.message ?? "Internal server error", code: "INTERNAL_ERROR" });
    }
    return;
  }

  // ── rules + persona ───────────────────────────────────────────────────────────
  if (rules !== undefined || persona !== undefined) {
    if (rules !== undefined && (!Array.isArray(rules) || !rules.every(r => typeof r === "string"))) {
      res.status(400).json({ error: "rules must be an array of strings", code: "VALIDATION_ERROR" }); return;
    }
    try {
      const updated = aiBotRepo.updateRules(getDb(), id, rules ?? [], persona ?? "");
      if (!updated) { res.status(404).json({ error: "Not found", code: "NOT_FOUND" }); return; }
      res.json(updated);
    } catch (e: any) { res.status(400).json({ error: e.message, code: "VALIDATION_ERROR" }); }
    return;
  }

  // ── limits ────────────────────────────────────────────────────────────────────
  if (limits !== undefined) {
    if (typeof limits !== "object" || Array.isArray(limits)) {
      res.status(400).json({ error: "limits must be an object", code: "VALIDATION_ERROR" }); return;
    }
    const updated = aiBotRepo.updateLimits(getDb(), id, limits);
    if (!updated) { res.status(404).json({ error: "Not found", code: "NOT_FOUND" }); return; }
    res.json(updated); return;
  }

  res.status(400).json({ error: "Nothing to update — send is_active, app_permissions, allowed_provider_ids, rules, persona or limits", code: "VALIDATION_ERROR" });
});

router.put("/bots/:id/apps/:appId/permissions", requirePermission("manage:providers"), (req, res) => {
  const { read, write } = req.body ?? {};
  if (typeof read !== "boolean" || typeof write !== "boolean") {
    res.status(400).json({ error: "read and write (boolean) are required", code: "VALIDATION_ERROR" }); return;
  }
  try {
    const updated = aiBotRepo.updateOneAppPermission(getDb(), String(req.params["id"]), String(req.params["appId"]), { read, write });
    if (!updated) { res.status(404).json({ error: "Not found", code: "NOT_FOUND" }); return; }
    res.json(updated);
  } catch (e: any) {
    res.status(500).json({ error: e.message ?? "Internal server error", code: "INTERNAL_ERROR" });
  }
});

router.delete("/bots/:id", requirePermission("manage:providers"), (req, res) => {
  aiBotRepo.delete(getDb(), String(req.params["id"]));
  res.json({ success: true });
});

// ── Bot export / import (standalone, independent of the app bundle) ───────────
// Same transfer format as the app bundle's bots section: references travel by
// NAME / base_path, key material never travels — every import generates a
// fresh bot key, returned once.

router.get("/bots/:id/export", requirePermission("manage:providers"), (req, res) => {
  const db = getDb();
  const bot = aiBotRepo.findById(db, String(req.params["id"]));
  if (!bot) { res.status(404).json({ error: "Not found", code: "NOT_FOUND" }); return; }

  const bundle = buildBotBundle(db, [bot]);
  const payload = {
    export_version: "1",
    kind:           "bot",
    exported_at:    new Date().toISOString(),
    exported_from:  "orchestrator v1.0.0",
    ...bundle,
  };

  const filename = `${bot.name.replace(/[^a-zA-Z0-9-_]/g, "-")}-bot-export-${new Date().toISOString().slice(0, 10)}.json`;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.json(payload);
});

router.post("/bots/import", requirePermission("manage:providers"), async (req, res) => {
  if (!allowsAgents("publish")) return void res.status(403).json({ error: "An Agents or Browser Voice license is required to create an agent.", code: "LICENSE_REQUIRED" });
  const { payload } = req.body ?? {};
  if (!payload || payload.export_version !== "1") {
    res.status(400).json({ error: "Unsupported or missing export_version — only version 1 is supported", code: "UNSUPPORTED_EXPORT_VERSION" });
    return;
  }
  if (payload.kind && payload.kind !== "bot") {
    res.status(400).json({ error: `This is a '${payload.kind}' bundle, not a bot bundle — use the app import instead`, code: "WRONG_BUNDLE_KIND" });
    return;
  }
  if (!Array.isArray(payload.bots) || payload.bots.length === 0) {
    res.status(400).json({ error: "Bundle contains no bots", code: "NO_BOTS_IN_BUNDLE" });
    return;
  }

  const warnings: string[] = [];
  const db = getDb();
  const providerNameToId = importProviders(db, payload.ai_providers, warnings, (req as any).dashboardUser?.id);

  // App bindings resolve against apps that already exist on this instance
  const appByBasePath = new Map<string, string>();
  for (const a of appRepo.list(db)) appByBasePath.set(a.base_path, a.id);

  const { created } = await importBotBundle(
    db,
    payload.bots,
    providerNameToId,
    (bp: string) => appByBasePath.get(bp) ?? null,
    warnings,
    (req as any).dashboardUser?.id
  );

  res.status(201).json({
    bots_created: created.length,
    bot_keys:     created,
    warnings,
  });
});

// ── Tool call audit ───────────────────────────────────────────────────────────

router.get("/tool-calls", requirePermission("manage:providers"), (req, res) => {
  const limit = Math.min(parseInt(String(req.query["limit"] ?? "100"), 10) || 100, 500);
  const botId = req.query["bot_id"] ? String(req.query["bot_id"]) : undefined;
  const calls = aiToolCallRepo.recent(getDb(), limit, botId);
  res.json({ count: calls.length, results: calls });
});

export default router;
