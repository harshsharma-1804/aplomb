import { parseWidgetDesign, starterWidgetDesign } from "../../ai/widgetDesign.js";
import { Router, type Request, type Response } from "express";
import { requirePermission } from "../../auth/rbac.js";
import { configuredLanguages, defaultBehaviour, languageCode, parseBehaviour, parseLanguages, parseVoice } from "../../ai/agentVoiceSettings.js";
import { defaultEnding } from "../../ai/conversationEnding.js";
import { defaultIntake, parseIntake } from "../../ai/agentIntake.js";
import { intakeVerificationSources, intakeVerificationTool } from "../../ai/intakeVerification.js";
import { discoverModels } from "../../ai/modelDiscovery.js";
import { buildTools, toolAllowedByApp, type ToolDef } from "../../ai/toolRegistry.js";
import { allowsAgents, allowsFeature } from "../../licensing/entitlements.js";
import { LOCAL_SPEECH_DRIVERS, relayConfigured, relayRequest, relaySpeechChoice, SPEECH_DRIVERS, voiceRoutes } from "../../ai/relayVoice.js";
import { config } from "../../config/appConfig.js";
import { maxKnowledgeCharacters } from "../../knowledge/chunks.js";
import { extractKnowledgeFile, KnowledgeFileError } from "../../knowledge/extract.js";
import { getDb } from "../../db/client.js";
import { agentRegistryRepo, type DeploymentSettings, type ToolBinding } from "../../db/repos/agentRegistryRepo.js";
import { aiBotRepo } from "../../db/repos/aiBotRepo.js";
import { appRepo } from "../../db/repos/appRepo.js";
import { secretRepo } from "../../db/repos/secretRepo.js";

const router = Router();
router.use(requirePermission("manage:providers"));

const text = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";
const id = (value: unknown) => text(value, 100) || null;
const bad = (error: string) => ({ error, code: "VALIDATION_ERROR" });
const missing = { error: "Not found", code: "NOT_FOUND" };

function validUrl(input: unknown, originOnly = false): string | null {
  if (typeof input !== "string" || input.length > 2048) return null;
  try {
    const url = new URL(input.trim());
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
    if (originOnly && (url.pathname !== "/" || url.search || url.hash)) return null;
    return originOnly ? url.origin : url.href;
  } catch { return null; }
}

router.get("/gateway", (_req, res) => {
  res.json({
    public_base_url: config.orchestrator.publicBaseUrl || null,
    publish_chat: allowsFeature("agent_chat", "publish"),
    publish_voice: allowsFeature("browser_voice", "publish"),
    voice_runtime_ready: relayConfigured(),
  });
});

router.get("/businesses", (_req, res) => { res.json(agentRegistryRepo.businesses(getDb())); });
router.post("/businesses", (req, res) => {
  const name = text(req.body?.name, 100);
  if (!name) return void res.status(400).json(bad("Enter a business name."));
  const db = getDb();
  if (agentRegistryRepo.businesses(db).some(row => row.name === name)) {
    return void res.status(409).json(bad("A business with that name already exists."));
  }
  res.status(201).json(agentRegistryRepo.createBusiness(db, name));
});

router.get("/knowledge", (req, res) => {
  const businessId = id(req.query.business_id);
  res.set("Cache-Control", "no-store").json(agentRegistryRepo.documents(getDb(), businessId, req.query.summary === "1"));
});
router.get("/knowledge/:id", (req, res) => {
  const result = agentRegistryRepo.document(getDb(), req.params.id);
  if (!result) return void res.status(404).json(missing);
  res.set("Cache-Control", "no-store").json(result);
});
router.post("/knowledge", saveDocument);
router.put("/knowledge/:id", saveDocument);
router.put("/knowledge/:id/approval", (req, res) => {
  const approved = req.body?.approved_for_agents;
  if (typeof approved !== "boolean") return void res.status(400).json(bad("Specify whether the document is approved for agents."));
  const result = agentRegistryRepo.setDocumentApproval(getDb(), req.params.id, approved);
  if (!result) return void res.status(404).json(missing);
  res.set("Cache-Control", "no-store").json(result);
});
async function saveDocument(req: Request, res: Response) {
  const db = getDb();
  const documentId = id(req.params["id"]);
  const existing = documentId ? agentRegistryRepo.document(db, documentId) : undefined;
  if (documentId && !existing) return void res.status(404).json(missing);
  const business_id = req.body?.business_id === undefined ? existing?.business_id ?? null : id(req.body.business_id);
  const visibility = req.body?.visibility;
  let title = text(req.body?.title, 160);
  let content = text(req.body?.content, maxKnowledgeCharacters + 1);
  let source_name = existing?.source_name ?? null;
  if (visibility !== "public" && visibility !== "authenticated") {
    return void res.status(400).json(bad("Choose who can use this document."));
  }
  if (business_id && !agentRegistryRepo.business(db, business_id)) return void res.status(404).json(missing);
  if (req.body?.file !== undefined) {
    try {
      const extracted = await extractKnowledgeFile(req.body.file);
      ({ content, source_name } = extracted);
      title ||= extracted.source_name.replace(/\.[^.]*$/, "").slice(0, 160) || extracted.source_name.slice(0, 160);
    } catch (error) {
      if (error instanceof KnowledgeFileError) return void res.status(error.status).json(bad(error.message));
      throw error;
    }
  }
  if (!title || !content || content.length > maxKnowledgeCharacters) {
    return void res.status(400).json(bad("Enter a title and up to 500,000 characters, or upload a file."));
  }
  const row = agentRegistryRepo.saveDocument(db, { business_id, title, content, visibility, source_name }, documentId ?? undefined);
  if (!row) return void res.status(404).json(missing);
  res.set("Cache-Control", "no-store").status(documentId ? 200 : 201).json(row);
}
router.delete("/knowledge/:id", (req, res) => {
  if (!agentRegistryRepo.deleteDocument(getDb(), String(req.params["id"]))) return void res.status(404).json(missing);
  res.sendStatus(204);
});

router.get("/speech-providers", (_req, res) => { res.json(agentRegistryRepo.speechProviders(getDb())); });
router.post("/speech-providers", saveSpeechProvider);
router.put("/speech-providers/:id", saveSpeechProvider);

type SpeechFields = Pick<NonNullable<ReturnType<typeof agentRegistryRepo.speechProvider>>, "kind" | "name" | "driver" | "model" | "base_url" | "secret_id">;

function speechFields(body: Record<string, unknown>, db: ReturnType<typeof getDb>): SpeechFields | undefined {
  const name = text(body.name, 100);
  const kind = body.kind;
  if (kind !== "stt" && kind !== "tts") return;
  const driver = text(body.driver, 40) || (kind === "stt" ? "openai_stt" : "openai_tts");
  const custom = driver === "openai_stt" || driver === "openai_tts";
  const base_url = custom ? validUrl(body.base_url) : "";
  const model = text(body.model, 120);
  const secret_id = id(body.secret_id);
  if (!name || !model || !(SPEECH_DRIVERS[kind] as readonly string[]).includes(driver)
    || (custom && (!base_url || new URL(base_url).search || new URL(base_url).hash))
    || (!custom && !LOCAL_SPEECH_DRIVERS.has(driver) && !secret_id)
    || (secret_id && !secretRepo.findById(db, secret_id))) return;
  return { name, kind, driver, base_url: base_url ?? "", model, secret_id };
}

const invalidSpeech = bad("Enter a model and driver, plus a base URL for custom providers or a vault secret for hosted providers.");

function saveSpeechProvider(req: Request, res: Response) {
  const db = getDb();
  const providerId = id(req.params["id"]);
  const existing = providerId ? agentRegistryRepo.speechProvider(db, providerId) : undefined;
  if (providerId && !existing) return void res.status(404).json(missing);
  const body = req.body ?? {};
  if (existing && typeof body.is_active === "boolean" && Object.keys(body).length === 1) {
    return void res.json(agentRegistryRepo.setSpeechProviderStatus(db, existing.id, body.is_active));
  }
  const fields = speechFields(body, db);
  if (!fields || (existing && existing.kind !== fields.kind)) return void res.status(400).json(invalidSpeech);
  const row = agentRegistryRepo.saveSpeechProvider(db, fields, providerId ?? undefined);
  res.status(providerId ? 200 : 201).json(row);
}

router.post("/speech-providers/models", async (req, res) => {
  const kind = req.body?.kind;
  if (kind !== "stt" && kind !== "tts") return void res.status(400).json(bad("Select speech to text or text to speech."));
  res.set("Cache-Control", "no-store").json(await discoverModels(kind, req.body));
});

router.post(["/speech-providers/test", "/speech-providers/:id/test"], async (req, res) => {
  const db = getDb();
  const providerId = id(req.params["id"]);
  const existing = providerId ? agentRegistryRepo.speechProvider(db, providerId) : undefined;
  if (providerId && !existing) return void res.status(404).json(missing);
  const provider = speechFields({ ...existing, ...req.body }, db);
  if (!provider || (existing && existing.kind !== provider.kind)) return void res.status(400).json(invalidSpeech);
  if (!relayConfigured()) return void res.status(503).json(bad("The Relay voice runtime is unavailable."));
  let speech;
  try { speech = relaySpeechChoice(provider); }
  catch (error) { return void res.status(400).json(bad(error instanceof Error ? error.message : "Could not resolve the provider configuration.")); }
  const started = performance.now();
  try {
    const result = await relayRequest("/orchestrator/speech/test", "POST", {
      service: provider.kind, provider: speech, voice: text(req.body?.voice, 150) || null,
    }, 35_000);
    if (!result.ok) throw new Error("Relay did not complete the test.");
    const check = await result.json() as { ok?: unknown; message?: unknown };
    if (typeof check.ok !== "boolean" || typeof check.message !== "string") throw new Error("Relay returned an invalid result.");
    res.json({ ok: check.ok, latency_ms: Math.round(performance.now() - started), message: check.message.slice(0, 240) });
  } catch {
    res.json({ ok: false, latency_ms: Math.round(performance.now() - started), message: "The Relay speech test did not complete." });
  }
});

const voiceGenders = new Set(["female", "male", "neutral"]);
const words = (value: unknown, count: number, length: number) =>
  Array.isArray(value) ? value.slice(0, count).map(item => text(item, length)).filter(Boolean) : [];

/** A voice as the console's voice picker shows it; the Relay gives every provider's voices this shape. */
function voiceDetails(entry: Record<string, unknown>, id: string) {
  const gender = text(entry.gender, 20);
  return {
    id, name: text(entry.name, 150) || id, tagline: text(entry.tagline, 150), description: text(entry.description, 400),
    gender: voiceGenders.has(gender) ? gender : "", languages: words(entry.languages, 40, 20),
    accents: words(entry.accents, 10, 60), tags: words(entry.tags, 12, 40), owned: entry.owned === true,
  };
}

router.post("/speech-providers/:id/voices", async (req, res) => {
  const provider = agentRegistryRepo.speechProvider(getDb(), req.params.id);
  if (provider?.kind !== "tts" || !provider.is_active) return void res.status(404).json(missing);
  try {
    const result = await relayRequest("/orchestrator/speech/voices", "POST", relaySpeechChoice(provider), 25_000);
    if (!result.ok) throw new Error("Voice catalog unavailable.");
    const output = await result.json() as { voices?: Record<string, unknown>[] };
    const voices = Array.isArray(output.voices) ? output.voices.slice(0, 1000).flatMap(entry => {
      const voiceId = text(entry?.id, 150);
      return voiceId ? [voiceDetails(entry, voiceId)] : [];
    }) : [];
    res.set("Cache-Control", "no-store").json({ voices });
  } catch { res.status(502).json(bad("Could not load voices. Enter the voice ID manually.")); }
});

router.post("/speech-providers/:id/preview", async (req, res) => {
  const provider = agentRegistryRepo.speechProvider(getDb(), req.params.id);
  if (provider?.kind !== "tts" || !provider.is_active) return void res.status(404).json(missing);
  const sample = text(req.body?.text, 500);
  const voice = text(req.body?.voice, 150);
  const model = text(req.body?.model, 120) || provider.model;
  const locale = languageCode(req.body?.language);
  const rate: unknown = req.body?.rate;
  const rules = req.body?.pronunciations;
  if (!sample || !voice || !locale || typeof rate !== "number" || !Number.isFinite(rate) || rate < 0.5 || rate > 2
    || !Array.isArray(rules) || rules.length > 100) return void res.status(400).json(bad("Set a voice and enter a sample phrase to preview."));
  const pronunciations = rules.map(rule => ({ word: text(rule?.word, 80), sayAs: text(rule?.sayAs, 120) }))
    .filter(rule => rule.word && rule.sayAs);
  try {
    const result = await relayRequest("/orchestrator/speech/preview", "POST", {
      provider: relaySpeechChoice({ ...provider, model }), text: sample, voice, language: locale, rate, pronunciations,
    }, 25_000);
    const type = result.headers.get("content-type");
    if (!result.ok || !type?.startsWith("audio/")) throw new Error("Audio unavailable.");
    const audio = Buffer.from(await result.arrayBuffer());
    if (!audio.length || audio.length > 8_000_000) throw new Error("Audio unavailable.");
    res.set("Cache-Control", "no-store").type(type).send(audio);
  } catch { res.status(502).json(bad("Could not play the sample. Check the provider, model, and voice.")); }
});

function serializeTool(tool: ToolDef) {
  return {
    id: tool._exec.endpoint_id, app_id: tool._exec.app_id, app_path: tool._exec.app_base_path,
    name: tool.name, description: tool.description, method: tool._exec.method,
    arguments: Object.keys(tool.parameters.properties), identity_args: tool.identity_args,
  };
}

router.get("/verification-tools", (_req, res) => {
  res.json(buildTools().filter(tool => tool._exec.method === "POST"
    && Object.hasOwn(tool.parameters.properties, "reference")).map(serializeTool));
});

router.get("/widget-template", (_req, res) => { res.json(starterWidgetDesign); });
router.post("/widget-preview", (req, res) => {
  res.set("Cache-Control", "no-store");
  try { res.json(parseWidgetDesign(req.body)); }
  catch (error) { res.status(400).json(bad(error instanceof Error ? error.message : "Invalid widget design.")); }
});

router.use("/:agentId", (req, res, next) => {
  if (!aiBotRepo.findById(getDb(), req.params.agentId)) return void res.status(404).json(missing);
  next();
});

router.get("/:agentId/tools", (req, res) => {
  const db = getDb();
  const bot = aiBotRepo.findById(db, req.params.agentId)!;
  const reserved = agentRegistryRepo.workflowEndpoints(db);
  res.json(buildTools().filter(tool => !reserved.has(tool._exec.endpoint_id)
    && toolAllowedByApp(tool, bot.app_permissions)).map(serializeTool));
});

router.get("/:agentId/settings", (req, res) => { res.json(agentRegistryRepo.settings(getDb(), req.params.agentId)); });
router.put("/:agentId/settings", (req, res) => {
  const db = getDb();
  const current = agentRegistryRepo.settings(db, req.params.agentId);
  const body = { ...current, ...req.body };
  const enabledDeployments = agentRegistryRepo.deployments(db, req.params.agentId).filter(row => row.active);
  if (enabledDeployments.some(row => (row.chat && body.chat && !allowsFeature("agent_chat", "publish"))
    || (row.voice && body.voice && !allowsFeature("browser_voice", "publish")))) {
    return void res.status(403).json({ error: "Renew the license to publish changes to active agents.", code: "LICENSE_REQUIRED" });
  }
  const business_id = id(body.business_id);
  if (business_id && !agentRegistryRepo.business(db, business_id)) return void res.status(400).json(bad("Select an existing business."));
  const added = body.additional_knowledge as unknown;
  if (typeof body.all_business_knowledge !== "boolean" || !Array.isArray(added) || added.length > 100
    || added.some(item => !item || typeof item.business_id !== "string" || !item.business_id
      || typeof item.include_authenticated !== "boolean")) {
    return void res.status(400).json(bad("Select up to 100 valid business knowledge collections."));
  }
  const knownBusinesses = new Set(agentRegistryRepo.businesses(db).map(business => business.id));
  const additional_knowledge = [...new Map(added
    .filter(item => item.business_id !== business_id)
    .map(item => [item.business_id, { business_id: item.business_id as string, include_authenticated: item.include_authenticated as boolean }])).values()];
  if (additional_knowledge.some(item => !knownBusinesses.has(item.business_id))) {
    return void res.status(400).json(bad("Select an existing business knowledge collection."));
  }
  let voice = current.voice, languages = current.languages;
  try {
    if (req.body?.voice !== undefined) voice = parseVoice(body.voice, providerId => agentRegistryRepo.speechProvider(db, providerId)?.kind);
    if (req.body?.languages !== undefined) languages = parseLanguages(body.languages);
  } catch (error) {
    return void res.status(400).json(bad(error instanceof Error ? error.message : "Invalid voice settings."));
  }
  if (!Array.isArray(body.tools) || body.tools.length > 100) {
    return void res.status(400).json(bad("Select up to 100 tools."));
  }
  const bot = aiBotRepo.findById(db, req.params.agentId)!;
  const catalog = new Map(buildTools().filter(tool => toolAllowedByApp(tool, bot.app_permissions))
    .map(tool => [tool._exec.endpoint_id, tool]));
  const tools: ToolBinding[] = [];
  const seen = new Set<string>();
  const reserved = agentRegistryRepo.workflowEndpoints(db);
  for (const binding of req.body?.tools === undefined ? [] : body.tools) {
    const endpointId = id(binding?.endpoint_id);
    const tool = endpointId ? catalog.get(endpointId) : undefined;
    if (!endpointId || !tool || seen.has(tool.name) || reserved.has(endpointId)) {
      return void res.status(400).json(bad("Select an eligible endpoint from an AI-enabled app with matching agent permissions."));
    }
    seen.add(tool.name);
    if (binding.access === "verified") {
      const resourceArg = text(binding.resource_arg, 120);
      if (!Object.hasOwn(tool.parameters.properties, resourceArg) || tool.identity_args.includes(resourceArg) || /^(member|user)[_-]?id$/i.test(resourceArg)) {
        return void res.status(400).json(bad("Select the endpoint argument that identifies the verified resource."));
      }
      tools.push({ endpoint_id: endpointId, access: "verified", resource_arg: resourceArg });
    } else if (binding.access === "public" || binding.access === "session") {
      tools.push({ endpoint_id: endpointId, access: binding.access });
    } else return void res.status(400).json(bad("Choose an access level for every tool."));
  }
  res.json(agentRegistryRepo.saveSettings(db, req.params.agentId, {
    ...current,
    business_id, shared_knowledge: body.shared_knowledge === true, chat: true,
    all_business_knowledge: body.all_business_knowledge, additional_knowledge,
    languages, voice, behaviour: current.behaviour, tools: req.body?.tools === undefined ? current.tools : tools,
  }));
});

router.get("/:agentId/voice-languages", (req, res) => {
  const routes = voiceRoutes(agentRegistryRepo.settings(getDb(), req.params.agentId));
  res.json({ options: routes.options.map(option => option.code), default: routes.default });
});

router.get("/:agentId/intake", (req, res) => {
  res.json(agentRegistryRepo.settings(getDb(), req.params.agentId).intake ?? defaultIntake);
});
router.get("/:agentId/intake-sources", (req, res) => {
  const settings = agentRegistryRepo.settings(getDb(), req.params.agentId);
  res.json(intakeVerificationSources(buildTools().filter(tool =>
    !settings.tools.some(binding => binding.endpoint_id === tool._exec.endpoint_id),
  )));
});
router.put("/:agentId/intake", (req, res) => {
  const db = getDb();
  const agentId = req.params.agentId;
  const settings = agentRegistryRepo.settings(db, agentId);
  try {
    const intake = parseIntake(req.body, configuredLanguages(settings).default);
    const deployments = agentRegistryRepo.deployments(db, agentId).filter(deployment => deployment.active);
    if (intake.enabled && intake.verify_record) {
      if (intake.verification) {
        const tool = intakeVerificationTool(intake, null, buildTools());
        if (!tool || settings.tools.some(binding => binding.endpoint_id === tool._exec.endpoint_id)) {
          return void res.status(400).json(bad("Select a verification source, map its required inputs, and choose valid response fields."));
        }
      } else if (!settings.intake?.verify_record || settings.intake.verification || deployments.some(deployment => !deployment.verifier_endpoint_id)) {
        return void res.status(400).json(bad("Select a verification source and map its inputs to the intake questions."));
      }
    }
    agentRegistryRepo.saveSettings(db, agentId, { ...settings, intake }, false);
    res.json(intake);
  } catch (error) {
    res.status(400).json(bad(error instanceof Error ? error.message : "Invalid intake settings."));
  }
});

router.get("/:agentId/behaviour", (req, res) => {
  const behaviour = agentRegistryRepo.settings(getDb(), req.params.agentId).behaviour ?? defaultBehaviour;
  res.json({ ...behaviour, ending: behaviour.ending ?? defaultEnding });
});
router.put("/:agentId/behaviour", (req, res) => {
  const db = getDb();
  const agentId = req.params.agentId;
  try {
    const behaviour = parseBehaviour(req.body?.behaviour);
    const { persona, rules } = req.body;
    if (typeof persona !== "string" || persona.length > 2000 || !Array.isArray(rules)
      || rules.length > 20 || rules.some(rule => typeof rule !== "string" || rule.length > 500)) {
      return void res.status(400).json(bad("Enter an identity and up to 20 instructions."));
    }
    const updated = db.transaction(tx => {
      const bot = aiBotRepo.updateRules(tx, agentId, rules, persona);
      if (!bot) return null;
      const settings = agentRegistryRepo.settings(tx, agentId);
      // A client that doesn't send the ending setting keeps the saved one.
      const ending = behaviour.ending ?? settings.behaviour?.ending;
      agentRegistryRepo.saveSettings(tx, agentId, { ...settings, behaviour: { ...behaviour, ...(ending ? { ending } : {}) } }, false);
      return bot;
    });
    if (!updated) return void res.status(404).json(missing);
    res.json({ bot: updated, behaviour });
  } catch (error) {
    res.status(400).json(bad(error instanceof Error ? error.message : "Invalid behaviour settings."));
  }
});

router.get("/:agentId/deployments", (req, res) => { res.json(agentRegistryRepo.deployments(getDb(), req.params.agentId)); });
router.put("/:agentId/deployments/:id/widget-design", (req, res) => {
  try {
    const design = req.body?.design === null ? null : parseWidgetDesign(req.body?.design);
    // Choosing the default widget can send the custom design being edited, to keep for switching back.
    const keep = design === null && req.body?.keep ? parseWidgetDesign(req.body.keep) : undefined;
    const row = agentRegistryRepo.saveWidgetDesign(getDb(), req.params.agentId, req.params.id, design, keep);
    if (!row) return void res.status(404).json(missing);
    res.json(row);
  } catch (error) {
    res.status(400).json(bad(error instanceof Error ? error.message : "Could not publish the widget design."));
  }
});
router.post("/:agentId/deployments", saveDeployment);
router.put("/:agentId/deployments/:id", saveDeployment);
function saveDeployment(req: import("express").Request, res: import("express").Response) {
  const db = getDb();
  const agentId = String(req.params["agentId"]);
  const body = req.body ?? {};
  const name = text(body.name, 100);
  const access = body.access;
  const origins = Array.isArray(body.origins) && body.origins.length <= 30
    ? body.origins.map((value: unknown) => validUrl(value, true)) as (string | null)[] : null;
  const auth_app_id = id(body.auth_app_id);
  const app = auth_app_id ? appRepo.findById(db, auth_app_id) : null;
  const login_url = auth_app_id ? validUrl(body.login_url) : null;
  const color = text(body.color, 7);
  const theme = body.widget_theme;
  if (body.active === true && (!allowsAgents("publish")
    || (body.chat && !allowsFeature("agent_chat", "publish"))
    || (body.voice && !allowsFeature("browser_voice", "publish")))) {
    return void res.status(403).json({ error: "The license does not permit publishing these channels.", code: "LICENSE_REQUIRED" });
  }
  const settings = agentRegistryRepo.settings(db, agentId);
  const verifier_endpoint_id = id(body.verifier_endpoint_id);
  const challenge_endpoint_id = id(body.challenge_endpoint_id);
  if (body.active === true && settings.intake?.enabled && settings.intake.verify_record
    && !intakeVerificationTool(settings.intake, verifier_endpoint_id, buildTools())) {
    return void res.status(400).json(bad("Configure a valid source for this agent’s intake verification."));
  }
  if (!name || (access !== "public" && access !== "session") || !origins || origins.includes(null)
    || !/^#[\da-f]{6}$/i.test(color) || !["left", "right"].includes(body.placement)) {
    return void res.status(400).json(bad("Enter a name, valid website origins, a color, and widget placement."));
  }
  if (theme !== undefined && theme !== "dark" && theme !== "light" && theme !== "auto") {
    return void res.status(400).json(bad("Choose a supported widget theme."));
  }
  if (body.widget_expand !== undefined && typeof body.widget_expand !== "boolean") {
    return void res.status(400).json(bad("Turn the expand button on or off."));
  }
  if ((access === "session" && !auth_app_id) || (auth_app_id && (
    !app || !app.auth_required || !["session", "both"].includes(app.auth_mode) || !login_url
  ))) return void res.status(400).json(bad("Choose a session-enabled app and enter its login page URL."));
  if (typeof body.chat !== "boolean" || typeof body.voice !== "boolean"
    || (!body.chat && !body.voice) || (body.voice && !settings.voice)) {
    return void res.status(400).json(bad("Select at least one channel enabled for this agent."));
  }
  if (verifier_endpoint_id || challenge_endpoint_id) {
    const catalog = buildTools();
    const validVerificationTool = (endpointId: string | null, confirm: boolean) => {
      const tool = catalog.find(item => item._exec.endpoint_id === endpointId && item._exec.method === "POST");
      const app = tool && appRepo.findById(db, tool._exec.app_id);
      return tool && app && !(app.auth_required && ["session", "both"].includes(app.auth_mode))
        && Object.hasOwn(tool.parameters.properties, "reference")
        && (!confirm || Object.hasOwn(tool.parameters.properties, "code"))
        && !settings.tools.some(binding => binding.endpoint_id === endpointId);
    };
    if (!validVerificationTool(verifier_endpoint_id, true) || (challenge_endpoint_id && (
      challenge_endpoint_id === verifier_endpoint_id || !validVerificationTool(challenge_endpoint_id, false)
    ))) return void res.status(400).json(bad("Select separate POST endpoints for verification. Keep them outside the agent's callable tools."));
  }
  const input: DeploymentSettings = {
    name, origins: [...new Set(origins as string[])], access, auth_app_id, login_url,
    active: body.active === true, chat: body.chat, voice: body.voice,
    welcome: text(body.welcome, 280), color, placement: body.placement,
    ...(body.widget_title !== undefined ? { widget_title: text(body.widget_title, 60) } : {}),
    ...(body.widget_subtitle !== undefined ? { widget_subtitle: text(body.widget_subtitle, 90) } : {}),
    ...(body.widget_launcher_text !== undefined ? { widget_launcher_text: text(body.widget_launcher_text, 40) } : {}),
    ...(theme !== undefined ? { widget_theme: theme } : {}),
    ...(body.widget_expand !== undefined ? { widget_expand: body.widget_expand } : {}),
    verifier_endpoint_id, challenge_endpoint_id,
  };
  const row = agentRegistryRepo.saveDeployment(db, agentId, input, id(req.params["id"]) ?? undefined);
  if (!row) return void res.status(404).json(missing);
  res.status(req.method === "POST" ? 201 : 200).json(row);
}
router.delete("/:agentId/deployments/:id", (req, res) => {
  if (!agentRegistryRepo.deleteDeployment(getDb(), req.params.agentId, req.params.id)) return void res.status(404).json(missing);
  res.sendStatus(204);
});

export default router;
