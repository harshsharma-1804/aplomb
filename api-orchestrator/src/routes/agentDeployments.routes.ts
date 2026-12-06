import { configuredLanguages, languageCode, localizedText } from "../ai/agentVoiceSettings.js";
import { ActivityTrace, readVoiceStart, readVoiceCompletion } from "../activity/timing.js";
import { activityRepo, recordActivity } from "../db/repos/activityRepo.js";
import { randomBytes } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { retrieveAgentKnowledge } from "../ai/agentKnowledge.js";
import {
  authenticRelay, browserIceServers, chargeVoiceSession, createVoiceSession, endVoiceSession, findVoiceSession,
  voiceRoutes, relayConfigured, relayRequest, relaySpeechSettings, setVoiceSessionLanguage, verifiedVoiceResource,
} from "../ai/relayVoice.js";
import { chooseLanguage, confirmationTexts, languageConfirmation, languageQuestion } from "../ai/languageChoice.js";
import { rememberHoldingLine, spokenHoldingLines, writeHoldingLines, type HoldingLines } from "../ai/holdingLines.js";
import { autoTranslation, prepareTranslations } from "../ai/autoTranslate.js";
import { goodbyeTexts } from "../ai/conversationEnding.js";
import { allowsAgents, allowsFeature, meterUsage } from "../licensing/entitlements.js";
import { type BotChatMessage, type ChatAgentOptions } from "../ai/chatAgent.js";
import { observeRejectedTurn, runObservedAgentTurn } from "../ai/observedAgent.js";
import { getTools, getToolsForBot, type ToolDef } from "../ai/toolRegistry.js";
import { executeTool, type ToolPolicy } from "../ai/toolExecutor.js";
import { resolveSessionForRequest } from "../auth/appSessionAuth.js";
import { getAllApps } from "../cache/appCache.js";
import { config } from "../config/appConfig.js";
import { getDb } from "../db/client.js";
import { agentRegistryRepo, type AgentSettings } from "../db/repos/agentRegistryRepo.js";
import { endingFor, goodbyeMessage, offersMore, wantsToEnd } from "../ai/conversationEnding.js";
import { aiBotRepo } from "../db/repos/aiBotRepo.js";
import { appRepo } from "../db/repos/appRepo.js";
import { appSessionRepo, hashUa, resolveSessionConfig, type SessionPrincipal } from "../db/repos/appSessionRepo.js";
import { agentWidget } from "../ai/agentWidget.js";
import { WIDGET_TEST_PAGE } from "../ai/widgetTestPage.js";
import { answerIntake, beginIntake, finishIntake, intakeOpening, intakeSession, intakeTexts, type AgentIntake } from "../ai/agentIntake.js";
import { intakeVerificationArgs, intakeVerificationTool, mappedVerificationResult } from "../ai/intakeVerification.js";

type Deployment = NonNullable<ReturnType<typeof agentRegistryRepo.deployment>>;
type Bot = NonNullable<ReturnType<typeof aiBotRepo.findById>>;
// The turn each live call is answering. A caller who pauses and goes on talking sends a new turn that
// already holds what they said before: it replaces the running one instead of being turned away.
type VoiceTurn = {
  controller: AbortController; settled: Promise<void>;
  lookup: Promise<boolean>; looked?: boolean;  // whether the agent's first step looks something up
  adaptive: boolean; lines?: Promise<HoldingLines | null>; write: () => Promise<HoldingLines | null>;
};
const voiceTurns = new Map<string, VoiceTurn>();

// Holding lines on a call follow what the agent is doing (see holdingLines.ts). When an answer is slow, the call asks
// (`holding`, stage "first") whether to fill the wait: only when the agent is looking something up; a turn answered
// without a lookup (or a caller saying "give me a second") gets no holding line. With the agent writing its holding
// lines, that request also starts writing them, so only slow answers pay for it; the call fetches each ("still",
// "long") when it is due. With "Always use my messages" the call says the set messages, as always.
const LOOKUP_WAIT_MS = 4000;  // how long the call waits for the agent's first step before filling the wait anyway
const LINES_WAIT_MS = 2000;  // how long a "still" or "long" line may still take before the set message is said
const VOICE_STEP_MS = 18_000;  // a model step on a call (usually 2–5 s); twice this stays under the relay's 75 s wait
type HoldingStage = "first" | "still" | "long";

const wait = <T>(ms: number, value: T, timers: ReturnType<typeof setTimeout>[]) =>
  new Promise<T>(resolve => { timers.push(setTimeout(() => resolve(value), ms)); });

async function holdingLine(sessionId: string, stage: HoldingStage) {
  const turn = voiceTurns.get(sessionId);
  const timers: ReturnType<typeof setTimeout>[] = [];
  try {
    if (stage === "first") {
      if (!turn) return { say: false, adaptive: false, message: null };
      if (!turn.adaptive) return { say: true, adaptive: false, message: null };
      turn.lines ??= turn.write();
      const lookup = await Promise.race([turn.lookup, wait(LOOKUP_WAIT_MS, null, timers)]);
      return { say: lookup !== false, adaptive: true, message: null };
    }
    if (!turn?.lines || turn.looked === false) return { message: null };
    const line = (await Promise.race([turn.lines, wait(LINES_WAIT_MS, null, timers)]))?.[stage] ?? null;
    if (line) rememberHoldingLine(sessionId, line);
    return { message: line };
  } finally { timers.forEach(clearTimeout); }
}
const superseded = { error: "A newer turn from the caller replaced this one.", code: "TURN_SUPERSEDED" };
const router = Router();
const windows = new Map<string, { until: number; count: number }>();
const unavailable = { error: "Agent deployment unavailable.", code: "NOT_FOUND" };
const intakeRequired = { error: "Complete the agent’s intake before continuing.", code: "INTAKE_REQUIRED" };

/** The closing message when the user's latest message ends the conversation on this channel (Behaviour → Ending the conversation). */
function closingMessage(settings: AgentSettings, channel: "chat" | "voice", language: string | undefined, text: string, previous?: { from: string; message: string }) {
  const ending = endingFor(settings.behaviour, channel);
  if (!ending || !wantsToEnd(text, ending, previous?.from === "bot" && offersMore(previous.message))) return;
  const fallback = configuredLanguages(settings).default;
  return goodbyeMessage(ending, language ?? fallback, fallback);
}

function intakeScope(deployment: Deployment, intake: AgentIntake, origin: string, principal: SessionPrincipal | null, channel: "chat" | "voice") {
  return { deployment: deployment.id, origin, subject: principal?.sessionId ?? "",
    verifier: intake.verification?.endpoint_id ?? deployment.verifier_endpoint_id, channel };
}

function rateLimit(key: string, limit: number, windowMs = 60_000) {
  const now = Date.now();
  for (const [id, bucket] of windows) if (bucket.until <= now) windows.delete(id);
  const bucket = windows.get(key);
  if (bucket) return ++bucket.count <= limit;
  if (windows.size >= 10_000) return false;
  windows.set(key, { until: now + windowMs, count: 1 });
  return true;
}

function subject(req: Request, deployment: Deployment) {
  if (!deployment.auth_app_id) return null;
  const app = getAllApps().find(row => row.id === deployment.auth_app_id && row.status === "active");
  if (!app || !app.auth_required || !["session", "both"].includes(app.auth_mode)) return null;
  const db = getDb();
  const authorization = req.get("Authorization");
  if (authorization) {
    const token = /^Bearer (\S+)$/i.exec(authorization)?.[1];
    const grant = token && agentRegistryRepo.grant(db, deployment.id, req.get("Origin") ?? "", "session", token);
    const principal = grant && appSessionRepo.findValid(db, grant.subject, app.id);
    if (!principal) return null;
    const sessionConfig = resolveSessionConfig(app);
    if (sessionConfig.ua_enforce === "enforce" && hashUa(req.get("User-Agent") ?? "") !== principal.uaHash) return null;
    appSessionRepo.touch(db, principal.sessionId, sessionConfig, null);
    return principal;
  }
  const result = resolveSessionForRequest(req, app);
  return result.ok ? result.principal : null;
}

function selectTools(deployment: Deployment, bot: Bot, signedIn: boolean, resourceId?: string) {
  const db = getDb();
  const settings = agentRegistryRepo.settings(db, deployment.agent_id);
  const bindings = new Map(settings.tools.map(binding => [binding.endpoint_id, binding]));
  const appPermissions = bot.app_permissions;
  const endpoints = new Set<string>();
  const guestEndpoints = new Set<string>();
  const resources = new Map<string, { argument: string; subject: string }>();
  const unavailableAccess = new Set<string>();
  for (const tool of getToolsForBot(appPermissions)) {
    const { app_id: appId, endpoint_id: endpointId } = tool._exec;
    const binding = bindings.get(endpointId);
    if (!binding) continue;
    const app = appRepo.findById(db, appId);
    if (!app?.ai_expose || app.status !== "active") continue;
    const appRequiresSession = app.auth_required && ["session", "both"].includes(app.auth_mode);
    if (!signedIn && (appRequiresSession || binding.access === "session")) {
      unavailableAccess.add("session");
      continue;
    }
    if (binding.access !== "session" && !appRequiresSession) {
      guestEndpoints.add(endpointId);
    } else if (appId !== deployment.auth_app_id && !tool.identity_args.length) {
      continue;
    }
    if (binding.access === "verified") {
      if (!resourceId) { unavailableAccess.add("verification"); continue; }
      if (!Object.hasOwn(tool.parameters.properties, binding.resource_arg)) continue;
      resources.set(endpointId, { argument: binding.resource_arg, subject: resourceId });
    }
    endpoints.add(endpointId);
  }
  const instructions = [];
  if (unavailableAccess.has("session") && deployment.auth_app_id) {
    instructions.push("If the user requests an action that requires a signed-in account, direct them to the sign-in control in the interface.");
  }
  if (unavailableAccess.has("verification") && deployment.verifier_endpoint_id) {
    instructions.push("If the user needs to access or change an existing booking or other protected record, direct them to the verification control. Collect no verification codes in chat or voice.");
  }
  const policy: ToolPolicy = { endpoints, resources, guestEndpoints };
  return { settings, appPermissions, policy, accessInstruction: instructions.join(" ") };
}

router.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  if (!config.ai.enabled) return void res.status(404).json(unavailable);
  next();
});

router.get("/widget.js", (_req, res) => {
  // Browsers check for a new version on every page load (a 304 when unchanged), so a deploy reaches sites at once.
  res.type("application/javascript").setHeader("Cache-Control", "no-cache");
  res.send(agentWidget);
});

router.get("/widget-preview.html", (_req, res) => {
  res.type("html").set({
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
    "X-Frame-Options": "SAMEORIGIN",
  }).send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Widget preview</title><style>body{margin:14px;color-scheme:light}</style></head>
<body><div id="preview"></div><script defer src="./widget.js" data-container="preview" data-widget-preview></script></body></html>`);
});

// Customize widget's "Test page": a sample website with the widget floating on it, as it will look once embedded.
// The console tab that opens it sends the design being edited (saved or not); conversations on it are samples.
router.get("/widget-test.html", (_req, res) => {
  res.type("html").set({
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    "X-Frame-Options": "DENY",
  }).send(WIDGET_TEST_PAGE);
});

// Relay is the media runtime. Each turn comes back through the gateway, where
// the live session, entitlement, knowledge, and endpoint policies are checked.
router.post("/internal/voice/:sessionId/timing/:turnId", (req, res) => {
  if (!authenticRelay(req.get("Authorization"))) return void res.status(401).json({ error: "Relay authentication required." });
  const media = readVoiceCompletion(req.body);
  if (!media) return void res.status(400).json({ error: "Invalid voice timings." });
  if (!activityRepo.completeVoice(getDb(), req.params.sessionId, req.params.turnId, media)) {
    return void res.status(404).json(unavailable);
  }
  res.sendStatus(204);
});

router.post("/internal/voice/:sessionId/:action", async (req, res) => {
  const trace = new ActivityTrace(req.params.action === "turn" ? readVoiceStart(req.body?.media) : undefined);
  const endRelayAuth = trace.start("authentication", "Relay service");
  if (!authenticRelay(req.get("Authorization"))) {
    endRelayAuth("error");
    return void res.status(401).json({ error: "Relay authentication required." });
  }
  endRelayAuth();
  const endRoute = trace.start("routing", "Voice deployment");
  const session = findVoiceSession(req.params.sessionId);
  const deployment = session && agentRegistryRepo.deployment(getDb(), session.deployment_id);
  const bot = deployment && aiBotRepo.findById(getDb(), deployment.agent_id);
  if (!session || !deployment?.active || !deployment.voice || !bot?.is_active
    || !agentRegistryRepo.settings(getDb(), bot.id).voice || !allowsFeature("browser_voice")
    || (session.origin && !deployment.origins.includes(session.origin))) {
    return void res.status(404).json(unavailable);
  }
  endRoute();
  if (req.params.action === "turn") {
    observeRejectedTurn(res, trace, { channel: "voice", source: "relay",
      deploymentId: deployment.id, voiceSessionId: session.id, agentId: bot.id, agentName: bot.name });
  }
  const endAuth = trace.start("authentication", "App session");
  const app = deployment.auth_app_id && getAllApps().find(row =>
    row.id === deployment.auth_app_id && row.status === "active" && row.auth_required
    && ["session", "both"].includes(row.auth_mode));
  const principal = session.app_session_id && app ? appSessionRepo.findValid(getDb(), session.app_session_id, app.id) : null;
  if (!principal && (deployment.access === "session" || session.app_session_id)) {
    endAuth("error");
    return void res.status(401).json({ error: "The app session ended.", code: "AUTH_REQUIRED" });
  }
  endAuth(session.app_session_id ? "ok" : "skipped");
  if (!["heartbeat", "turn", "intake", "language", "holding"].includes(req.params.action)) return void res.status(404).json(unavailable);
  if (req.params.action === "holding") {
    const stage: HoldingStage = ["still", "long"].includes(req.body?.stage) ? req.body.stage : "first";
    return void res.json(await holdingLine(session.id, stage));
  }
  const billed = trace.measure("entitlement", () => chargeVoiceSession(session.id));
  if (!billed) {
    return void res.status(429).json({ error: "Monthly browser voice limit reached.", code: "MONTHLY_LIMIT_REACHED" });
  }
  if (principal && app) appSessionRepo.touch(getDb(), principal.sessionId, resolveSessionConfig(app), null);
  if (req.params.action === "heartbeat") return void res.sendStatus(204);

  const settings = agentRegistryRepo.settings(getDb(), bot.id);
  const intake = settings.intake;
  const state = intake?.enabled ? intakeSession(session.id, intakeScope(deployment, intake, session.origin, principal, "voice"), intake) : undefined;
  if (req.params.action === "language") {
    // The caller's answer to the language question in the opening. The gateway switches the call's voice and
    // speech recognition to the language returned, then says `message` (or answers them, when it is null).
    const answer = req.body?.answer;
    if (typeof answer !== "string" || !answer.trim() || answer.length > 5000) return void res.status(400).json({ error: "Send the caller's answer." });
    const routes = voiceRoutes(settings);
    const choice = chooseLanguage(answer, routes.options.map(option => option.code), session.language ?? routes.languages.default);
    setVoiceSessionLanguage(session.id, choice.language);
    const message = await openingAfterChoice(settings, deployment, bot, choice, true);
    // A question instead of a choice is answered after the opening (intake comes first when it is on).
    return void res.json({ language: choice.language, message: message || null, answer: !choice.asked && state?.status !== "pending" });
  }
  if (req.params.action === "intake") {
    if (!intake?.enabled || !state) return void res.status(409).json(intakeRequired);
    await submitIntake(req, res, deployment, bot, intake, state, session.language ?? configuredLanguages(settings).default, "voice");
    return;
  }
  const input = req.body?.messages;
  const endValidation = trace.start("validation", "Conversation messages");
  if (!validMessages(input)) {
    endValidation("error");
    return void res.status(400).json({ error: "Invalid conversation messages." });
  }
  endValidation();
  // Goodbye ends the call whatever else is going on, even when the caller's check has to be done again.
  const closing = closingMessage(settings, "voice", session.language ?? undefined, input.at(-1)!.message, input.at(-2));
  if (closing) {
    if (state) state.status = "ended";
    return void res.json({ message: closing, ended: true });
  }
  if (intake?.enabled && (state?.status !== "complete" || (intake.verify_record && !intakeVerificationTool(intake, deployment.verifier_endpoint_id)))) {
    return void res.status(409).json(intakeRequired);
  }
  const previous = voiceTurns.get(session.id);
  const controller = new AbortController();
  let settle!: () => void;
  let looked!: (lookup: boolean) => void;
  const writing = new AbortController();
  const current: VoiceTurn = { controller, settled: new Promise<void>(resolve => { settle = resolve; }),
    lookup: new Promise<boolean>(resolve => { looked = resolve; }),
    adaptive: !(settings.voice && "waiting" in settings.voice && settings.voice.waiting.style === "fixed"),
    write: () => writeHoldingLines(aiBotRepo.getActiveProviderFull(getDb(), bot.allowed_provider_ids), input,
      session.language ?? configuredLanguages(settings).default, spokenHoldingLines(session.id), AbortSignal.any([controller.signal, writing.signal])) };
  voiceTurns.set(session.id, current);
  previous?.controller.abort();
  try {
    await previous?.settled;  // its model call stops at once; a tool already running finishes first
    controller.signal.throwIfAborted();  // an even newer turn arrived meanwhile
    const resource = intake?.enabled && intake.verify_record ? state?.resource : verifiedVoiceResource(session);
    const result = await runDeploymentTurn(deployment, bot, input, principal, resource, "relay", trace, session.id,
      session.language ?? undefined, controller.signal, step => {
        current.looked ??= step.tools.length > 0;
        looked(current.looked);
      });
    controller.signal.throwIfAborted();
    if (!findVoiceSession(session.id) || (principal && !appSessionRepo.findValid(getDb(), principal.sessionId, principal.appId))) {
      return void res.status(401).json({ error: "The app session ended.", code: "AUTH_REQUIRED" });
    }
    res.json({ message: result.messages.at(-1)?.message ?? "", turn_id: trace.id });
  } catch (error) {
    if (controller.signal.aborted) res.status(409).json(superseded);
    else providerError(res, error);
  } finally {
    settle();
    looked(false);
    writing.abort();  // answered: lines nobody will hear
    if (voiceTurns.get(session.id) === current) voiceTurns.delete(session.id);
  }
});

router.use("/:deploymentId", (req, res, next) => {
  const deployment = agentRegistryRepo.deployment(getDb(), req.params.deploymentId);
  const bot = deployment && aiBotRepo.findById(getDb(), deployment.agent_id);
  if (!deployment?.active || !bot?.is_active) return void res.status(404).json(unavailable);
  const origin = req.get("Origin");
  res.vary("Origin");
  if (origin) {
    if (!deployment.origins.includes(origin)) return void res.status(403).json({ error: "This website is not allowed to use the deployment." });
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Agent-Verification");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  }
  if (req.method === "OPTIONS") return void res.sendStatus(204);
  if (!allowsAgents()) return void res.status(403).json({ error: "An Agents or Browser Voice license is required.", code: "LICENSE_REQUIRED" });
  res.locals.deployment = deployment;
  res.locals.bot = bot;
  next();
});

function deploymentFrom(res: Response): Deployment {
  return res.locals.deployment;
}

function limited(req: Request, res: Response, deployment: Deployment, action: string, limit = 30) {
  const key = `${action}:${deployment.id}`;
  if (rateLimit(`${key}:${req.ip ?? "unknown"}`, limit) && rateLimit(key, limit * 10)) return false;
  res.status(429).json({ error: "Too many requests. Try again in a minute.", code: "RATE_LIMITED" });
  return true;
}

type Settings = ReturnType<typeof agentRegistryRepo.settings>;

// The opening. When the agent offers several languages (`ask` lists them) it is only the language question: nothing
// else is said before the visitor has chosen. Otherwise, and once they have chosen: the disclosures and greeting, in
// their language, then the first intake question.
function openingLines(settings: Settings, deployment: Deployment, locale: string, voice: boolean, ask: string[] = []) {
  if (ask.length > 1) return [languageQuestion(ask, locale, voice ? "voice" : "chat")];
  const behaviour = settings.behaviour;
  const primary = configuredLanguages(settings).default;
  const opening = [
    localizedText(behaviour?.ai_disclosure, locale, primary),
    voice ? localizedText(behaviour?.recording_disclosure, locale, primary) : "",
    localizedText(behaviour?.greeting, locale, primary) || autoTranslation(deployment.welcome, locale) || deployment.welcome,
  ].filter(Boolean);
  if (settings.intake?.enabled && (!settings.intake.verify_record || intakeVerificationTool(settings.intake, deployment.verifier_endpoint_id))) {
    opening.push(...intakeOpening(settings.intake, locale, primary));
  }
  return opening;
}

/** Translate what the agent will say from its settings into the visitor's language, where it has no translation
 * of its own (autoTranslate.ts), by the agent's model; later conversations reuse it. Waits for the opening (said
 * next); the rest (later intake questions, goodbyes) carries on in the background. */
async function translateFor(settings: Settings, deployment: Deployment, bot: Bot, language: string) {
  const primary = configuredLanguages(settings).default;
  const behaviour = settings.behaviour;
  const intake = settings.intake?.enabled ? settings.intake : undefined;
  const opening = [
    behaviour?.ai_disclosure?.[primary], behaviour?.recording_disclosure?.[primary], behaviour?.greeting?.[primary] || deployment.welcome,
    intake?.intro?.[primary], intake?.questions[0]?.prompt[primary], ...confirmationTexts(language),
  ].filter((text): text is string => Boolean(text));
  const later = [...(intake ? intakeTexts(intake, primary) : []), ...goodbyeTexts(behaviour?.ending, primary)];
  const provider = aiBotRepo.getActiveProviderFull(getDb(), bot.allowed_provider_ids);
  void prepareTranslations(later, primary, language, provider);
  await prepareTranslations(opening, primary, language, provider);
}

/** What the agent says once the visitor has answered the language question: "Great, let's continue in Bengali."
 * (when they chose one), then the opening in that language. */
async function openingAfterChoice(settings: Settings, deployment: Deployment, bot: Bot, choice: { language: string; asked: boolean },
  voice: boolean) {
  await translateFor(settings, deployment, bot, choice.language);
  const opening = openingLines(settings, deployment, choice.language, voice).join(" ");
  return (choice.asked ? languageConfirmation(choice.language, opening) : undefined) ?? opening;
}

router.get("/:deploymentId/config", (req, res) => {
  const deployment = deploymentFrom(res);
  const settings = agentRegistryRepo.settings(getDb(), deployment.agent_id);
  const routes = voiceRoutes(settings);
  const opening = openingLines(settings, deployment, routes.languages.default, false, routes.languages.options);
  // Translations into the offered languages start now, so they are ready when the visitor answers the question.
  if (opening.length && routes.languages.options.length > 1) {
    for (const code of routes.languages.options) void translateFor(settings, deployment, res.locals.bot as Bot, code);
  }
  res.json({
    name: deployment.name, welcome: opening.join(" "), opening,
    color: deployment.color, placement: deployment.placement, widget_design: deployment.widget_design ?? null,
    widget_title: deployment.widget_title || deployment.name,
    widget_subtitle: deployment.widget_subtitle ?? "AI assistant",
    widget_launcher_text: deployment.widget_launcher_text || "",
    widget_theme: deployment.widget_theme ?? "dark",
    widget_expand: deployment.widget_expand !== false,
    // No language picker: with several languages the agent asks which one, and the widget sends the answer back.
    languages: routes.languages.options, default_language: routes.languages.default,
    ask_language: routes.languages.options.length > 1,
    voice_languages: routes.options.map(option => option.code),
    push_to_talk: routes.voice?.listening.pushToTalk ?? "off",
    chat: deployment.chat && settings.chat && allowsFeature("agent_chat"),
    voice: deployment.voice && routes.options.length > 0 && allowsFeature("browser_voice") && relayConfigured(),
    ice_servers: deployment.voice && allowsFeature("browser_voice") ? browserIceServers() : [],
    access: deployment.access, login_url: deployment.login_url, sign_in: Boolean(deployment.auth_app_id),
    authenticated: Boolean(subject(req, deployment)),
    verification: Boolean(deployment.verifier_endpoint_id), can_send_code: Boolean(deployment.challenge_endpoint_id),
    intake: Boolean(settings.intake?.enabled),
    intake_ready: !settings.intake?.enabled || !settings.intake.verify_record || Boolean(intakeVerificationTool(settings.intake, deployment.verifier_endpoint_id)),
    intake_verifies_record: Boolean(settings.intake?.enabled && settings.intake.verify_record),
  });
});

// Top-level popup exchanges a valid first-party app cookie for a short-lived,
// origin-bound grant. Third-party cookie access is unnecessary after the exchange.
router.get("/:deploymentId/authorize", (req, res) => {
  const deployment = deploymentFrom(res);
  const { origin, state } = req.query;
  if (typeof origin !== "string" || !deployment.origins.includes(origin)
    || typeof state !== "string" || !/^[a-f0-9]{32}$/.test(state) || !deployment.auth_app_id) {
    return void res.status(400).json({ error: "Invalid authorization request." });
  }
  if (limited(req, res, deployment, "authorize", 15)) return;
  const principal = subject(req, deployment);
  const grant = principal ? agentRegistryRepo.mintGrant(getDb(), deployment.id, origin, "session", principal.sessionId) : null;
  const nonce = randomBytes(18).toString("base64");
  const payload = JSON.stringify({ type: "orchestrator-agent-auth", state, ...grant }).replace(/</g, "\\u003c");
  res.setHeader("Cross-Origin-Opener-Policy", "unsafe-none");
  res.setHeader("Content-Security-Policy", `default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors 'none'`);
  res.type("html").send(`<!doctype html><meta charset="utf-8"><title>Connect agent</title><p>You can close this window.</p><script nonce="${nonce}">window.opener?.postMessage(${payload},${JSON.stringify(origin)});window.close();</script>`);
});

async function runVerification(tool: ToolDef, bot: Bot, args: Record<string, unknown>) {
  return executeTool(tool.name, args, {
    botId: bot.id, botName: bot.name, userId: "",
    appPermissions: { [tool._exec.app_id]: { read: false, write: true } },
    policy: { endpoints: new Set([tool._exec.endpoint_id]), resources: new Map() }, workflow: true,
  });
}

function verifiedResource(result: Awaited<ReturnType<typeof runVerification>>) {
  const value = result.result as { verified?: unknown; resource_id?: unknown } | undefined;
  return result.ok && value?.verified === true && typeof value.resource_id === "string"
    && value.resource_id.length > 0 && value.resource_id.length <= 200 ? value.resource_id : undefined;
}

router.post("/:deploymentId/verification/:step", async (req, res) => {
  const deployment = deploymentFrom(res);
  const step = req.params.step;
  const endpointId = step === "start" ? deployment.challenge_endpoint_id : step === "confirm" ? deployment.verifier_endpoint_id : null;
  const tool = endpointId && getTools().find(candidate => candidate._exec.endpoint_id === endpointId);
  if (!tool) return void res.status(404).json(unavailable);
  if (limited(req, res, deployment, "verify", 10)) return;
  if ((deployment.access === "session" || req.get("Authorization")) && !subject(req, deployment)) {
    return void res.status(401).json({ error: "Sign in to continue.", code: "AUTH_REQUIRED" });
  }
  const reference = typeof req.body?.reference === "string" ? req.body.reference.trim() : "";
  const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
  if (!reference || reference.length > 160 || (step === "confirm" && (!code || code.length > 64))) {
    return void res.status(400).json({ error: "Enter the reference and, when prompted, the verification code." });
  }
  const bot = res.locals.bot as NonNullable<ReturnType<typeof aiBotRepo.findById>>;
  const result = await runVerification(tool, bot, { reference, ...(step === "confirm" ? { code } : {}) });
  if (step === "start") return void res.json({ accepted: true });
  const resource = verifiedResource(result);
  if (!resource) {
    return void res.status(403).json({ error: "Verification failed. Check the reference and code." });
  }
  // Ignore a success response from an endpoint that was replaced during the request.
  const current = agentRegistryRepo.deployment(getDb(), deployment.id);
  if (!current?.active || current.verifier_endpoint_id !== endpointId) return void res.status(404).json(unavailable);
  res.json(agentRegistryRepo.mintGrant(getDb(), deployment.id, req.get("Origin") ?? "", "verification", resource));
});

function validMessages(input: unknown): input is BotChatMessage[] {
  return Array.isArray(input) && input.length > 0 && input.length <= 30
    && input.every(message => message && (message.from === "user" || message.from === "bot")
      && typeof message.message === "string" && message.message.trim().length > 0 && message.message.length <= 5000)
    && input.at(-1)?.from === "user";
}

function runDeploymentTurn(
  deployment: Deployment, bot: Bot, input: BotChatMessage[], principal: SessionPrincipal | null,
  resourceId: string | undefined, source: "browser" | "client" | "relay", trace: ActivityTrace, voiceSessionId?: string, language?: string,
  signal?: AbortSignal, onStep?: ChatAgentOptions["onStep"],
) {
  const history = input.map(({ from, message }) => ({ from, to: from === "user" ? "bot" : "user", message }));
  const { settings, appPermissions, policy, accessInstruction } = trace.measure(
    "tool_selection", () => selectTools(deployment, bot, Boolean(principal), resourceId),
  );
  const voice = source === "relay";
  return runObservedAgentTurn(history, principal?.sub ?? "", {
    id: bot.id, name: bot.name, allowedProviderIds: bot.allowed_provider_ids, appPermissions,
    rules: bot.rules, persona: bot.persona, toolPolicy: policy,
    // A caller can't wait a minute for a stalled model: each step gets VOICE_STEP_MS, then one more try.
    limits: voice ? { ...bot.limits, timeout_ms: Math.min(bot.limits.timeout_ms ?? VOICE_STEP_MS, VOICE_STEP_MS) } : bot.limits,
    retryStalled: voice, behaviour: settings.behaviour, language, signal, onStep,
    accessInstruction: voice ? accessInstruction + " Respond in short, plain-text sentences for a live voice call." : accessInstruction,
    knowledge: retrieveAgentKnowledge(getDb(), settings, history.at(-1)!.message, Boolean(principal), trace),
    session: principal ? { appId: principal.appId, sub: principal.sub, email: principal.email } : undefined,
  }, { channel: voice ? "voice" : "chat", source, deploymentId: deployment.id, trace, voiceSessionId,
    appId: principal?.appId, appName: principal ? appRepo.findById(getDb(), principal.appId)?.name : undefined });
}

function providerError(res: Response, error: unknown) {
  const unconfigured = (error as { code?: string }).code === "AI_NOT_CONFIGURED";
  res.status(unconfigured ? 503 : 502).json({
    error: unconfigured ? "The agent has no active language model." : "The agent could not complete this request.",
    code: unconfigured ? "AI_NOT_CONFIGURED" : "AGENT_PROVIDER_ERROR",
  });
}

function requestAccess(req: Request, res: Response, deployment: Deployment, trace: ActivityTrace) {
  const endAuth = trace.start("authentication", "App session");
  const principal = subject(req, deployment);
  if (!principal && (deployment.access === "session" || req.get("Authorization"))) {
    endAuth("error");
    res.status(401).json({ error: "Sign in to continue.", code: "AUTH_REQUIRED" });
    return null;
  }
  endAuth(deployment.auth_app_id ? "ok" : "skipped");
  const token = req.get("X-Agent-Verification");
  const endVerification = token ? trace.start("verification", "Record grant") : undefined;
  const grant = token && deployment.verifier_endpoint_id
    ? agentRegistryRepo.grant(getDb(), deployment.id, req.get("Origin") ?? "", "verification", token) : null;
  endVerification?.(grant ? "ok" : "error");
  if (token && !grant) {
    res.status(401).json({ error: "Verify the booking or record again.", code: "VERIFICATION_REQUIRED" });
    return null;
  }
  return { principal, grant: grant || null };
}

async function submitIntake(req: Request, res: Response, deployment: Deployment, bot: Bot, intake: AgentIntake,
  state: NonNullable<ReturnType<typeof intakeSession>>, language: string, channel: "chat" | "voice") {
  const tool = intake.verify_record ? intakeVerificationTool(intake, deployment.verifier_endpoint_id) : undefined;
  if (intake.verify_record && !tool) return void res.status(503).json({ error: "Record verification is currently unavailable." });
  const answer = req.body?.answer;
  if (typeof answer !== "string" || !answer.trim() || answer.length > 5000) {
    return void res.status(400).json({ error: "Enter an answer to the current question." });
  }
  const closing = state.status === "pending" ? closingMessage(agentRegistryRepo.settings(getDb(), bot.id), channel, language, answer) : undefined;
  if (closing) {
    state.status = "ended";
    return void res.json({ session_id: state.id, status: state.status, message: closing, ended: true });
  }
  if (state.busy) return void res.status(409).json({ error: "The previous answer is still processing." });
  state.busy = true;
  const fallback = configuredLanguages(agentRegistryRepo.settings(getDb(), bot.id)).default;
  try {
    const reply = await answerIntake(state, intake, answer, language, fallback, async answers => {
      if (!tool) return;
      try {
        const result = await runVerification(tool, bot, intakeVerificationArgs(intake, answers));
        const current = agentRegistryRepo.deployment(getDb(), deployment.id);
        const currentIntake = agentRegistryRepo.settings(getDb(), bot.id).intake;
        if (!current?.active || !result.ok || !currentIntake
          || JSON.stringify(currentIntake) !== JSON.stringify(intake)
          || (currentIntake.verification?.endpoint_id ?? current.verifier_endpoint_id) !== tool._exec.endpoint_id) return;
        if (intake.verification) return mappedVerificationResult(result.result, intake.verification);
        const resource = verifiedResource(result);
        return resource ? { resource } : undefined;
      } catch { return undefined; }
    }, channel === "voice");
    res.json(reply);
  } finally { state.busy = false; }
}

router.post("/:deploymentId/intake", async (req, res) => {
  const deployment = deploymentFrom(res);
  const bot = res.locals.bot as Bot;
  const settings = agentRegistryRepo.settings(getDb(), bot.id);
  const intake = settings.intake;
  if (!deployment.chat || !settings.chat || !intake?.enabled || !allowsFeature("agent_chat")) return void res.status(404).json(unavailable);
  if (limited(req, res, deployment, "intake", 15)) return;
  const access = requestAccess(req, res, deployment, new ActivityTrace());
  if (!access) return;
  const languages = configuredLanguages(settings);
  const language = req.body?.language === undefined ? languages.default : languageCode(req.body.language);
  if (!language || !languages.options.includes(language)) return void res.status(400).json({ error: "Choose a language configured for this agent." });
  if (intake.verify_record && !intakeVerificationTool(intake, deployment.verifier_endpoint_id)) return void res.status(503).json({ error: "Record verification is currently unavailable." });
  const scope = intakeScope(deployment, intake, req.get("Origin") ?? "", access.principal, "chat");
  const token = req.body?.session_id;
  const state = token === undefined ? beginIntake(scope, intake) : intakeSession(token, scope, intake);
  if (!state) return void res.status(token === undefined ? 503 : 409).json({ error: "Start a new conversation to continue.", code: "INTAKE_EXPIRED" });
  if (req.body?.answer === undefined && token === undefined) {
    return void res.json({ session_id: state.id, status: state.status, message: intakeOpening(intake, language, languages.default).join(" ") });
  }
  if (languages.options.length > 1 && req.body?.language === undefined && token === undefined && typeof req.body?.answer === "string") {
    // The first message answers the language question in the opening; the intake questions follow, in that language.
    const choice = chooseLanguage(req.body.answer.slice(0, 5000), languages.options, languages.default);
    const message = await openingAfterChoice(settings, deployment, bot, choice, false);
    return void res.json({ session_id: state.id, status: state.status, message, language: choice.language });
  }
  await submitIntake(req, res, deployment, bot, intake, state, language, "chat");
});

router.post("/:deploymentId/chat", async (req, res) => {
  const trace = new ActivityTrace();
  const deployment = deploymentFrom(res);
  const bot = res.locals.bot as Bot;
  const source = req.get("Origin") || req.get("Sec-Fetch-Mode") ? "browser" : "client";
  observeRejectedTurn(res, trace, { channel: "chat", source,
    deploymentId: deployment.id, agentId: bot.id, agentName: bot.name });
  const settings = agentRegistryRepo.settings(getDb(), deployment.agent_id);
  if (!deployment.chat || !settings.chat || !allowsFeature("agent_chat")) return void res.status(404).json(unavailable);
  if (limited(req, res, deployment, "chat")) return;
  const access = requestAccess(req, res, deployment, trace);
  if (!access) return;
  const intake = settings.intake;
  const state = intake?.enabled ? intakeSession(req.body?.intake_session,
    intakeScope(deployment, intake, req.get("Origin") ?? "", access.principal, "chat"), intake) : undefined;
  if (intake?.enabled && (state?.status !== "complete" || (intake.verify_record && !intakeVerificationTool(intake, deployment.verifier_endpoint_id)))) {
    return void res.status(409).json(intakeRequired);
  }
  const input = req.body?.messages;
  const endValidation = trace.start("validation", "Conversation messages");
  if (!validMessages(input)) {
    endValidation("error");
    return void res.status(400).json({ error: "Send up to 30 user or agent messages, ending with a user message." });
  }
  const languages = configuredLanguages(settings);
  let language = req.body?.language === undefined ? settings.languages?.default : languageCode(req.body.language);
  if (req.body?.language !== undefined && (!language || !languages.options.includes(language))) {
    endValidation("error");
    return void res.status(400).json({ error: "Choose a language configured for this agent." });
  }
  endValidation();
  // With several languages and none chosen yet, the visitor's first message answers the opening's language question
  // (or, when it is a question of their own, is answered in the language it is written in).
  const choosing = languages.options.length > 1 && req.body?.language === undefined;
  let opening: string | undefined;  // said before the answer when the first message was a question, not a choice
  if (choosing) {
    const first = input.filter(message => message.from === "user").length === 1;
    const choice = chooseLanguage(input.at(-1)!.message, languages.options, languages.default);
    language = first || !choice.asked ? choice.language : languages.default;
    if (first) {
      opening = await openingAfterChoice(settings, deployment, bot, choice, false);
      if (choice.asked) return void res.json({ messages: [...input, { from: "bot", to: "user", message: opening }], language });
    }
  }
  const closing = closingMessage(settings, "chat", language, input.at(-1)!.message, input.at(-2));
  if (closing) {
    if (state) state.status = "ended";
    return void res.json({ messages: [...input, { from: "bot", to: "user", message: closing }], ended: true });
  }
  if (!trace.measure("entitlement", () => meterUsage(getDb(), "agent_turns"))) {
    return void res.status(429).json({ error: "Monthly agent turn limit reached.", code: "MONTHLY_LIMIT_REACHED" });
  }
  // A visitor who sends another message before the reply arrives drops this request: stop the turn rather than
  // finish a reply nobody will read.
  const controller = new AbortController();
  res.once("close", () => { if (!res.writableFinished) controller.abort(); });
  try {
    const resource = intake?.enabled && intake.verify_record ? state?.resource : access.grant?.subject;
    const result = await runDeploymentTurn(deployment, bot, input, access.principal, resource, source, trace, undefined, language,
      controller.signal);
    controller.signal.throwIfAborted();
    const messages = opening ? [...result.messages.slice(0, -1), { from: "bot", to: "user", message: opening }, ...result.messages.slice(-1)]
      : result.messages;
    res.json({ messages, ...(choosing ? { language } : {}) });
  } catch (error) {
    if (!controller.signal.aborted) providerError(res, error);
  }
});

router.post("/:deploymentId/voice", async (req, res) => {
  const trace = new ActivityTrace();
  const deployment = deploymentFrom(res);
  const bot = res.locals.bot as Bot;
  const source = req.get("Origin") || req.get("Sec-Fetch-Mode") ? "browser" : "client";
  res.once("finish", () => recordActivity(getDb(), {
    kind: "api", source, target: "POST WebRTC offer", agent_id: bot.id, agent_name: bot.name,
    deployment_id: deployment.id, status: res.statusCode, duration_ms: trace.elapsed(),
    outcome: res.statusCode < 400 ? "ok" : "error",
  }, trace));
  const settings = agentRegistryRepo.settings(getDb(), deployment.agent_id);
  if (!deployment.voice || !settings.voice || !allowsFeature("browser_voice")) return void res.status(404).json(unavailable);
  if (!relayConfigured()) return void res.status(503).json({ error: "The Relay voice runtime is unavailable." });
  const routes = voiceRoutes(settings);
  if (!routes.options.length) return void res.status(503).json({ error: "No voice languages have active speech providers." });
  if (limited(req, res, deployment, "voice", 15)) return;
  const access = requestAccess(req, res, deployment, trace);
  if (!access) return;
  const { type, sdp } = req.body ?? {};
  const endValidation = trace.start("validation", "WebRTC offer");
  if (type !== "offer" || typeof sdp !== "string" || !sdp.startsWith("v=0") || sdp.length > 75000) {
    endValidation("error");
    return void res.status(400).json({ error: "Send a WebRTC SDP offer." });
  }
  // Without a language from the widget (one chosen earlier in the chat), the call starts in the default voice
  // language and, when there are several, the agent asks which one to continue in.
  const ask = req.body?.language === undefined && routes.options.length > 1;
  const language = req.body?.language === undefined
    ? routes.default ?? routes.options.find(option => option.code === routes.languages.default)?.code ?? routes.options[0]!.code
    : languageCode(req.body.language);
  const route = routes.options.find(option => option.code === language);
  if (!route) {
    endValidation("error");
    return void res.status(400).json({ error: "Choose an available voice language.", code: "VOICE_LANGUAGE_REQUIRED" });
  }
  endValidation();
  const voiceSession = createVoiceSession({
    deployment_id: deployment.id, origin: req.get("Origin") ?? "", language: route.code,
    app_session_id: access.principal?.sessionId ?? null, verification_hash: access.grant?.token_hash ?? null,
  });
  const intake = settings.intake;
  if (intake?.enabled && ((intake.verify_record && !intakeVerificationTool(intake, deployment.verifier_endpoint_id)) || !beginIntake(
    intakeScope(deployment, intake, voiceSession.origin, access.principal, "voice"), intake, voiceSession.id,
  ))) {
    endVoiceSession(voiceSession.id);
    return void res.status(503).json({ error: "Call intake is currently unavailable." });
  }
  try {
    const response = await trace.measureAsync("upstream", () => relayRequest("/orchestrator/offer", "POST", {
      session_id: voiceSession.id, sdp, type, name: deployment.name,
      welcome: openingLines(settings, deployment, route.code, true, ask ? routes.options.map(option => option.code) : []).join(" "),
      ask_language: ask,
      ...(ask ? { languages: Object.fromEntries(routes.options.map(option => [option.code, relaySpeechSettings(routes, option)])) } : {}),
      widget_events: req.body?.widget_events === true,
      intake: Boolean(intake?.enabled),
      speech: relaySpeechSettings(routes, route),
    }), "Relay signaling");
    const answer = await response.json() as { type?: string; sdp?: string };
    if (!response.ok || answer.type !== "answer" || typeof answer.sdp !== "string") throw new Error("Invalid voice runtime answer");
    res.json({ type: answer.type, sdp: answer.sdp, session_id: voiceSession.id });
  } catch {
    finishIntake(voiceSession.id);
    endVoiceSession(voiceSession.id);
    res.status(502).json({ error: "The Relay voice runtime could not start the call." });
  }
});

router.delete("/:deploymentId/voice/:sessionId", async (req, res) => {
  const deployment = deploymentFrom(res);
  const session = findVoiceSession(req.params.sessionId);
  if (!session || session.deployment_id !== deployment.id || session.origin !== (req.get("Origin") ?? "")
    || (session.app_session_id && subject(req, deployment)?.sessionId !== session.app_session_id)) {
    return void res.status(404).json(unavailable);
  }
  endVoiceSession(session.id);
  finishIntake(session.id);
  try { await relayRequest(`/orchestrator/session/${session.id}`, "DELETE"); } catch { /* Relay also checks session liveness. */ }
  res.sendStatus(204);
});

export default router;
