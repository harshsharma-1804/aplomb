import { generateKeyPairSync } from "node:crypto";
import { writeFileSync, unlinkSync } from "node:fs";
import { SignJWT } from "jose";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import express from "express";
import { eq } from "drizzle-orm";
import { activity_events, apps } from "../../db/schema.js";
import cookieParser from "cookie-parser";

const mocks = vi.hoisted(() => {
  process.env.DB_PATH = ":memory:";
  process.env.AI_ENABLED = "true";
  process.env.SECRETS_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef";
  process.env.UPSTREAM_HOST_ALLOWLIST = "localhost";
  process.env.ORCH_LICENSE_PUBLIC_KEY_FILE = `/tmp/aplomb-test-license-${process.pid}.pem`;
  process.env.ORCH_RELAY_URL = "http://relay.test";
  process.env.ORCH_RELAY_TOKEN = "local-integration-stub-token-32-characters";
  return { chat: vi.fn(), upstream: vi.fn() };
});
vi.mock("../../ai/llmClient.js", () => ({ chatCompletion: mocks.chat }));
vi.mock("../../runtime/upstream.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../runtime/upstream.js")>(), callUpstream: mocks.upstream,
}));

import router from "../agentDeployments.routes.js";
import { aiChatRouter } from "../ai.routes.js";
import aiAdminRouter from "../admin/ai.routes.js";
import appsRouter from "../apps/apps.routes.js";
import { importBotBundle } from "../../ai/botTransfer.js";
import { normalizeVoice } from "../../ai/agentVoiceSettings.js";
import { clearTranslations } from "../../ai/autoTranslate.js";
import { retrieveAgentKnowledge } from "../../ai/agentKnowledge.js";
import registryRouter from "../admin/agentRegistry.routes.js";
import creativesRouter from "../admin/creatives.routes.js";
import { logGatewayRequest, loggedFetch } from "../../logging/capture.js";
import loggingRouter from "../admin/logging.routes.js";
import activityRouter from "../admin/activity.routes.js";
import overviewRouter from "../overview.routes.js";
import { ActivityTrace } from "../../activity/timing.js";
import { recordActivity } from "../../db/repos/activityRepo.js";
import licenseRouter from "../admin/license.routes.js";
import { runtimeRouter } from "../../runtime/router.js";
import { initDb, getDb, closeDb } from "../../db/client.js";
import { agentRegistryRepo, type DeploymentSettings } from "../../db/repos/agentRegistryRepo.js";
import { appRepo } from "../../db/repos/appRepo.js";
import { endpointRepo } from "../../db/repos/endpointRepo.js";
import { aiToolCallRepo } from "../../db/repos/aiToolCallRepo.js";
import { aiBotRepo } from "../../db/repos/aiBotRepo.js";
import { secretRepo } from "../../db/repos/secretRepo.js";
import { encryptSecret } from "../../secrets/resolver.js";
import { aiProviderRepo } from "../../db/repos/aiProviderRepo.js";
import { appSessionRepo, resolveSessionConfig } from "../../db/repos/appSessionRepo.js";
import { mintSessionCookie, sessionCookieName } from "../../auth/appSessionAuth.js";
import { refreshToolRegistry } from "../../ai/toolRegistry.js";
import { getAppByPath, refreshApp } from "../../cache/appCache.js";
import { organizationRepo } from "../../db/repos/organizationRepo.js";
import { importInstallationLicense, licenseStatus } from "../../licensing/entitlements.js";
import type { chatCompletion, LlmMessage, LlmToolDef } from "../../ai/llmClient.js";

const origin = "https://restaurant.example";
const partner = "https://clinic.example";
const userAgent = "Agent Registry integration test";
const message = { messages: [{ from: "user", to: "bot", message: "booking claims policy" }] };
let server: Server;
let restaurantId: string;
let restaurantBotId: string;
let bookingsAppId: string;
let cancelEndpointId: string;
let ineligibleEndpointId: string;
let memberId: string;
let sessionId: string;
let cookie: string;
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
let installationId: string;
let reserveCall: { name: string; args: Record<string, string> } | undefined;

function reply(status: number, body: unknown) {
  return { status, body: JSON.stringify(body), headers: {} };
}

function request(path: string, options: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  return new Promise<{ status: number; headers: Record<string, unknown>; text: string; json: () => any }>((resolve, reject) => {
    const body = options.body === undefined ? undefined : JSON.stringify(options.body);
    const req = httpRequest({
      hostname: "127.0.0.1", port: (server.address() as AddressInfo).port, path: path.startsWith("/") ? path : "/__ai/agents/" + path,
      method: options.method ?? (body ? "POST" : "GET"),
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...options.headers },
    }, res => {
      res.setEncoding("utf8");
      let text = "";
      res.on("data", chunk => { text += chunk; });
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, text, json: () => JSON.parse(text) }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

function modelTools(): LlmToolDef[] {
  return mocks.chat.mock.calls[0]?.[2] ?? [];
}

function modelHistory(): LlmMessage[] {
  return mocks.chat.mock.calls[0]?.[1] ?? [];
}

function clearCalls() {
  mocks.chat.mockClear();
  mocks.upstream.mockClear();
  reserveCall = undefined;
}

function issueLicense(features = ["agent_chat", "browser_voice"], limits = { agent_turns: 100, browser_voice_minutes: 10 }, subject = installationId) {
  return new SignJWT({ plan: "Integration", features, limits })
    .setProtectedHeader({ alg: "RS256" }).setIssuer("aplomb-licensing").setAudience("aplomb-self-hosted")
    .setSubject(subject).setJti("integration").setExpirationTime("1h").sign(keys.privateKey);
}

beforeAll(async () => {
  await initDb();
  const db = getDb();
  installationId = organizationRepo.upsert(db, { name: "Integration", slug: "integration" }).id;
  writeFileSync(process.env.ORCH_LICENSE_PUBLIC_KEY_FILE!, keys.publicKey.export({ type: "spki", format: "pem" }));
  await importInstallationLicense(await issueLicense());
  const restaurant = agentRegistryRepo.createBusiness(db, "Restaurant");
  const clinic = agentRegistryRepo.createBusiness(db, "Clinic");
  const app = (name: string, path: string, signIn: boolean) => {
    const record = appRepo.create(db, { name, base_path: path, auth_required: signIn, status: "active", ai_expose: true });
    if (signIn) db.update(apps).set({ auth_mode: "session" }).where(eq(apps.id, record.id)).run();
    refreshApp(record.id);
    return appRepo.findById(db, record.id)!;
  };
  const bookings = app("Bookings", "/bookings", false);
  bookingsAppId = bookings.id;
  const login = app("Portal", "/portal", true);
  const claims = app("Claims", "/claims", true);
  const field = (field_path: string, type = "string") => ({
    id: field_path, field_path, type, nullable: false, description: "", sort_order: 0,
  });
  const endpoint = (appId: string, name: string, method: string, fields: string[], identityArgs: string[] = []) =>
    endpointRepo.create(db, {
      app_id: appId, name, method, path: `/${name}`, identity_args: identityArgs,
      upstream: { url: `http://localhost/${name}`, body_passthrough: true },
      ...(name === "verify" ? { output_schema: [field("verified", "boolean"), field("resource_id")] } : {}),
      ...(method === "GET" ? { query_params: fields.map(name => ({ frontend_param: name, upstream_param: name })) }
        : { request: { input_schema: fields.map(name => field(name)) } }),
    });
  const availability = endpoint(bookings.id, "availability", "GET", []);
  const cancel = endpoint(bookings.id, "cancel", "POST", ["booking_id"]);
  cancelEndpointId = cancel.id;
  const verify = endpoint(bookings.id, "verify", "POST", ["reference", "code"]);
  endpoint(bookings.id, "unbound", "GET", []);
  const memberClaims = endpoint(claims.id, "member_claims", "GET", ["policyholder"], ["policyholder"]);
  ineligibleEndpointId = memberClaims.id;

  for (const doc of [
    { business_id: restaurant.id, title: "Public booking policy", content: "booking policy: open at 7", visibility: "public" },
    { business_id: restaurant.id, title: "Internal booking policy", content: "booking policy: internal plans", visibility: "authenticated" },
    { business_id: clinic.id, title: "Claims policy", content: "claims policy: contact the clinic", visibility: "authenticated" },
    { business_id: null, title: "Shared public policy", content: "public policy: common terms", visibility: "public" },
  ] as const) {
    const saved = agentRegistryRepo.saveDocument(db, doc)!;
    agentRegistryRepo.setDocumentApproval(db, saved.id, true);
  }

  const provider = aiProviderRepo.create(db, { name: "Fake", base_url: "https://model.example", model: "test" });
  const speech = (kind: "stt" | "tts") => agentRegistryRepo.saveSpeechProvider(db, {
    name: kind, kind, base_url: "http://localhost/v1", model: "test", secret_id: null,
  })!;
  const stt = speech("stt");
  const tts = speech("tts");
  const createAgent = async (name: string) => {
    const { bot } = await aiBotRepo.create(db, { name });
    aiBotRepo.updateBindings(db, bot.id, { allowed_provider_ids: [provider.id] });
    return bot;
  };
  const restaurantAgent = await createAgent("Restaurant");
  const memberAgent = await createAgent("Member");
  restaurantBotId = restaurantAgent.id;
  aiBotRepo.updateAppPermissions(db, restaurantAgent.id, { [bookings.id]: { read: true, write: true } });
  aiBotRepo.updateAppPermissions(db, memberAgent.id, { [claims.id]: { read: true, write: false } });
  agentRegistryRepo.saveSettings(db, restaurantAgent.id, {
    business_id: restaurant.id, shared_knowledge: true, chat: true, voice: { stt_id: stt.id, tts_id: tts.id, voice: "test-voice" },
    tools: [{ endpoint_id: availability.id, access: "public" }, { endpoint_id: cancel.id, access: "verified", resource_arg: "booking_id" }],
  });
  agentRegistryRepo.saveSettings(db, memberAgent.id, {
    business_id: clinic.id, shared_knowledge: false, chat: true, voice: null,
    tools: [{ endpoint_id: memberClaims.id, access: "session" }],
  });
  const options: DeploymentSettings = {
    name: "Restaurant website", active: true, origins: [origin], access: "public", auth_app_id: null, login_url: null,
    chat: true, voice: true, welcome: "Hello", color: "#254bb5", placement: "right",
    verifier_endpoint_id: verify.id, challenge_endpoint_id: null,
  };
  restaurantId = agentRegistryRepo.saveDeployment(db, restaurantAgent.id, options)!.id;
  memberId = agentRegistryRepo.saveDeployment(db, memberAgent.id, {
    ...options, name: "Portal widget", origins: [partner, origin], access: "session", auth_app_id: login.id, voice: false,
    login_url: "https://clinic.example/login", verifier_endpoint_id: null,
  })!.id;
  const session = appSessionRepo.mint(db, {
    app_id: login.id, sub: "verified-member", email: null, issuer: "portal", user_agent: userAgent, ip: null,
  }, resolveSessionConfig(login));
  sessionId = session.sessionId;
  cookie = `${sessionCookieName(login)}=${sessionId}`;

  refreshToolRegistry();
  mocks.chat.mockImplementation(async (provider: Parameters<typeof chatCompletion>[0], messages: LlmMessage[], _tools, _timeout,
    observation: Parameters<typeof chatCompletion>[4]) => {
    observation?.trace?.start("llm")("ok", { provider_id: provider.id, provider: provider.name,
      requested: provider.model, purpose: observation.purpose });

    if (reserveCall && messages.at(-1)?.role !== "tool") {
      return { content: null, tool_calls: [{ id: "call", ...reserveCall }] };
    }
    return { content: "Agent reply", tool_calls: [] };
  });
  mocks.upstream.mockImplementation(async (_endpoint, url: string, _method, _headers, body: string | null) => {
    if (url.endsWith("/verify")) {
      const fields = JSON.parse(body!);
      const verified = (fields.reference === "ABC" && fields.code === "654321")
        || (fields.reference === "NH-204518" && fields.code === "9810000000");
      return reply(200, { verified, resource_id: "confirmed-booking" });
    }
    if (url.endsWith("/verify-intake-mapped")) {
      const fields = JSON.parse(body!);
      const match = fields.customer_email === "sample@example.test" && fields.party_size === 4 && fields.confirmed === false;
      return reply(200, { match, booking_key: "confirmed-booking" });
    }
    return reply(200, { ok: true });
  });

  const appServer = express();
  appServer.use(logGatewayRequest);
  appServer.use(express.json(), cookieParser());
  appServer.use((req, _res, next) => {
    const role = req.get("X-Test-Role");
    if (role === "admin" || role === "viewer") req.dashboardUser = { role, id: "test", username: "test", email: "test@example.com" };
    next();
  });
  appServer.use("/__ai/agents", router);
  appServer.use("/__ai", aiChatRouter);
  appServer.use("/__config/admin/agents", registryRouter);
  appServer.use("/__config/admin/creatives", creativesRouter);
  appServer.use("/__config/admin/ai", aiAdminRouter);
  appServer.use("/__config/apps", appsRouter);
  appServer.use("/__config/admin/activity", activityRouter);
  appServer.use("/__config/overview", overviewRouter);
  appServer.use("/__config/admin/logging", loggingRouter);
  appServer.post("/__test/claims-session", (req, res) => {
    const app = getAppByPath("/claims")!;
    mintSessionCookie(req, res, app, { sub: "claims-member", email: null, issuer: "integration" });
    res.sendStatus(204);
  });
  appServer.post("/__test/chat/completions", (req, res) => res.json({
    model: req.body.model === "alias-a" ? "model-a-2026" : "model-b-2026",
    choices: [{ message: { content: "Model response" } }],
  }));
  appServer.post("/__test/loggable", async (req, res) => {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/__test/chat/completions?key=url-key`;
    const upstream = await loggedFetch("upstream", url, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer fetch-secret" },
      body: JSON.stringify({ model: "alias-a", apiKey: "outbound-secret", message: req.body.message }),
    });
    res.json({ ...(await upstream.json() as Record<string, unknown>), password: "response-secret" });
  });
  appServer.use("/__config/admin/license", licenseRouter);
  appServer.use(runtimeRouter);
  server = createServer(appServer);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
});

afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  closeDb();
  if (installationId) unlinkSync(process.env.ORCH_LICENSE_PUBLIC_KEY_FILE!);
  vi.unstubAllGlobals();
});

describe("Agent deployments", () => {
  it("filters public knowledge and tools, and checks website origins", async () => {
    clearCalls();
    expect((await request(`${restaurantId}/chat`, { body: message, headers: { Origin: partner } })).status).toBe(403);
    expect((await request(`${restaurantId}/chat`, { method: "OPTIONS", headers: { Origin: origin } })).status).toBe(204);
    const result = await request(`${restaurantId}/chat`, { body: message, headers: { Origin: origin } });
    expect(result.status).toBe(200);
    expect(result.headers["access-control-allow-origin"]).toBe(origin);
    expect(modelTools().map(tool => tool.function.name)).toEqual(["bookings_availability"]);
    expect(JSON.stringify(modelHistory())).toContain("Public booking policy");
    expect(JSON.stringify(modelHistory())).toContain("Shared public policy");
    expect(JSON.stringify(modelHistory())).not.toMatch(/Internal booking policy|Claims policy/);
  });

  it("uses the verified booking resource and withholds the verification workflow from the model", async () => {
    clearCalls();
    reserveCall = { name: "bookings_cancel", args: { booking_id: "other-booking", extra: "ignore" } };
    const guest = await request(`${restaurantId}/chat`, { body: message, headers: { Origin: origin } });
    expect(guest.status).toBe(200);
    expect(mocks.upstream).not.toHaveBeenCalled();
    const invalid = await request(`${restaurantId}/verification/confirm`, { body: { reference: "ABC", code: "wrong" }, headers: { Origin: origin } });
    expect(invalid.status).toBe(403);
    const verified = await request(`${restaurantId}/verification/confirm`, { body: { reference: "ABC", code: "654321" }, headers: { Origin: origin } });
    expect(verified.status).toBe(200);
    const token = verified.json().token;
    clearCalls();
    reserveCall = { name: "bookings_cancel", args: { booking_id: "other-booking", extra: "ignore" } };
    expect((await request(`${restaurantId}/chat`, { body: message, headers: { "X-Agent-Verification": token } })).status).toBe(401);
    expect((await request(`${restaurantId}/chat`, { body: message, headers: { Origin: origin, "X-Agent-Verification": token } })).status).toBe(200);
    expect(modelTools().find(tool => tool.function.name === "bookings_cancel")?.function.parameters.properties).toEqual({});
    expect(modelTools().map(tool => tool.function.name)).not.toContain("bookings_verify");
    expect(JSON.parse(mocks.upstream.mock.calls[0]?.[4])).toEqual({ booking_id: "confirmed-booking" });
  });

  it("requires sign-in, binds grants to their origin, and pins cross-app identity", async () => {
    clearCalls();
    reserveCall = { name: "claims_member_claims", args: { policyholder: "another-member" } };
    expect((await request(`${memberId}/chat`, { body: message, headers: { Origin: partner } })).status).toBe(401);
    const state = "a".repeat(32);
    const authorization = await request(`${memberId}/authorize?origin=${encodeURIComponent(partner)}&state=${state}`, { headers: { Cookie: cookie, "User-Agent": userAgent } });
    expect(authorization.status).toBe(200);
    const token = /"token":"([\w-]+)"/.exec(authorization.text)?.[1];
    expect(token).toBeTruthy();
    const headers = { Origin: partner, Authorization: `Bearer ${token}`, "User-Agent": userAgent };
    expect((await request(`${memberId}/chat`, { body: message, headers: { ...headers, Origin: origin } })).status).toBe(401);
    expect((await request(`${memberId}/chat`, { body: message, headers })).status).toBe(200);
    expect(modelTools()[0]?.function.parameters.properties).toEqual({});
    expect(JSON.stringify(modelHistory())).toContain("Claims policy");
    expect(mocks.upstream.mock.calls[0]?.[1]).toBe("http://localhost/member_claims?policyholder=verified-member");
    appSessionRepo.revoke(getDb(), sessionId);
    expect((await request(`${memberId}/chat`, { body: message, headers })).status).toBe(401);
  });

  it("authorizes Relay speech server-side and meters the same live call only once per minute", async () => {
    clearCalls();
    const relay = vi.fn().mockResolvedValueOnce(Response.json({ sdp: "v=0", type: "answer" }));
    vi.stubGlobal("fetch", relay);
    try {
      const result = await request(`${restaurantId}/voice`, {
        body: { type: "offer", sdp: "v=0\r\nvalid-offer", widget_events: true }, headers: { Origin: origin },
      });
      expect(result.status).toBe(200);
      const session = result.json();
      expect(relay.mock.calls[0]?.[0]).toBe("http://relay.test/orchestrator/offer");
      expect(JSON.parse(relay.mock.calls[0]?.[1].body)).toMatchObject({
        widget_events: true,
        speech: { stt: { kind: "openai_stt" }, tts: { kind: "openai_tts" }, voice: "test-voice" },
      });
      const heartbeat = `internal/voice/${session.session_id}/heartbeat`;
      const turn = `internal/voice/${session.session_id}/turn`;
      const headers = { Authorization: `Bearer ${process.env.ORCH_RELAY_TOKEN}` };
      expect((await request(heartbeat, { method: "POST" })).status).toBe(401);
      expect((await request(heartbeat, { method: "POST", headers })).status).toBe(204);
      expect((await request(heartbeat, { method: "POST", headers })).status).toBe(204);
      const reply = await request(turn, { body: { ...message, media: { elapsed_ms: 180, spans: [
        { stage: "speech", start_ms: 0, duration_ms: 100 },
        { stage: "stt", start_ms: 100, duration_ms: 50 },
        { stage: "turn_detection", start_ms: 150, duration_ms: 30 },
      ] } }, headers });
      expect(reply.json().message).toBe("Agent reply");
      const suffix = `/timing/${reply.json().turn_id}`;
      const completion = { elapsed_ms: 510, response_ms: 280, outcome: "completed", spans: [
        { stage: "relay_round_trip", start_ms: 180, duration_ms: 100 },
        { stage: "tts", start_ms: 280, duration_ms: 100 },
        { stage: "audio_output", start_ms: 380, duration_ms: 130 },
      ] };
      expect((await request(`internal/voice/${"x".repeat(32)}${suffix}`, { body: completion, headers })).status).toBe(404);
      expect((await request(`internal/voice/${session.session_id}${suffix}`, { body: completion })).status).toBe(401);
      expect((await request(`internal/voice/${session.session_id}${suffix}`, { body: completion, headers })).status).toBe(204);
      expect((await request(`internal/voice/${session.session_id}${suffix}`, { body: completion, headers })).status).toBe(204);
      const detail = await request(`/__config/admin/activity/${reply.json().turn_id}`, { headers: { "X-Test-Role": "admin" } });
      expect(detail.json()).toMatchObject({ response_ms: 280, duration_ms: 510, voice_outcome: "completed" });
      expect(detail.json().timing.filter((row: { stage: string }) => row.stage === "tts")).toHaveLength(1);
      const summary = await request("/__config/admin/activity/summary?hours=1&channel=voice", { headers: { "X-Test-Role": "admin" } });
      expect(summary.json().response).toEqual({ count: 1, p50: 280, p95: 280 });
      expect(summary.json().stages).toContainEqual({ stage: "stt", p50: 50, p95: 50, count: 1 });
      expect(modelTools().map(tool => tool.function.name)).toEqual(["bookings_availability"]);
      expect(licenseStatus().usage.find(row => row.meter === "browser_voice_minutes")?.units).toBe(1);
    } finally { vi.unstubAllGlobals(); }
  });

  it("lets a caller's next voice turn replace the one still being answered instead of turning it away", async () => {
    clearCalls();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ sdp: "v=0", type: "answer" })));
    try {
      const session = (await request(`${restaurantId}/voice`, {
        body: { type: "offer", sdp: "v=0\r\nvalid-offer" }, headers: { Origin: origin },
      })).json();
      const turn = `internal/voice/${session.session_id}/turn`;
      const headers = { Authorization: `Bearer ${process.env.ORCH_RELAY_TOKEN}` };
      const said = { from: "user", to: "bot", message: "My policy number is" };
      // The first answer is still waiting on the model when the caller goes on talking.
      let firstSignal: AbortSignal | undefined;
      let started!: () => void;
      const waiting = new Promise<void>(resolve => { started = resolve; });
      mocks.chat.mockImplementationOnce((_provider, _messages, _tools, _timeout, observation) => new Promise((_resolve, reject) => {
        firstSignal = observation?.signal;
        observation?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        started();
      }));
      const first = request(turn, { body: { messages: [said] }, headers });
      await waiting;
      const second = await request(turn, { body: { messages: [said, { from: "user", to: "bot", message: "NH-204518" }] }, headers });
      expect(second.status).toBe(200);
      expect(second.json().message).toBe("Agent reply");
      expect(JSON.stringify(mocks.chat.mock.calls.at(-1)?.[1])).toContain("NH-204518");
      expect(firstSignal?.aborted).toBe(true);
      const replaced = await first;
      expect(replaced.status).toBe(409);
      expect(replaced.json()).toMatchObject({ code: "TURN_SUPERSEDED" });
    } finally { vi.unstubAllGlobals(); }
  });

  it("fills a slow call answer only for a lookup, with lines the agent writes, and retries a stalled model", async () => {
    clearCalls();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ sdp: "v=0", type: "answer" })));
    try {
      const session = (await request(`${restaurantId}/voice`, {
        body: { type: "offer", sdp: "v=0\r\nvalid-offer" }, headers: { Origin: origin },
      })).json();
      const path = `internal/voice/${session.session_id}`;
      const headers = { Authorization: `Bearer ${process.env.ORCH_RELAY_TOKEN}` };
      const holding = async (stage: string) => (await request(`${path}/holding`, { body: { stage }, headers })).json();
      const said = (message: string) => ({ messages: [{ from: "user", to: "bot", message }] });
      expect(await holding("first")).toEqual({ say: false, adaptive: false, message: null });

      // A lookup: the call fills the wait; the agent's model writes the later lines about the question meanwhile.
      let started!: () => void;
      let waiting = new Promise<void>(resolve => { started = resolve; });
      let release!: () => void;
      const released = new Promise<void>(resolve => { release = resolve; });
      mocks.chat.mockImplementationOnce(async () => {
        started();
        await new Promise(resolve => setTimeout(resolve, 30));
        return { content: null, tool_calls: [{ id: "call", name: "bookings_availability", args: {} }] };
      }).mockImplementationOnce(async (_provider, messages, _tools, _timeout, observation) => {
        expect(observation?.purpose).toBe("holding_lines");
        expect(messages.at(-1)?.content).toContain("Caller: Is the terrace free on Friday?");
        return { content: '{"still": "Still on it, looking at Friday for the terrace.", "long": "Sorry for the wait, nearly there."}', tool_calls: [] };
      }).mockImplementationOnce(async () => {
        await released;  // the answer is still being written while the call asks for its lines
        return { content: "Agent reply", tool_calls: [] };
      });
      let turn = request(`${path}/turn`, { body: said("Is the terrace free on Friday?"), headers });
      await waiting;
      expect(await holding("first")).toEqual({ say: true, adaptive: true, message: null });
      expect(await holding("still")).toEqual({ message: "Still on it, looking at Friday for the terrace." });
      expect(await holding("long")).toEqual({ message: "Sorry for the wait, nearly there." });
      release();
      expect((await turn).json().message).toBe("Agent reply");

      // The next lookup's lines are asked not to repeat what was already said on the call.
      waiting = new Promise<void>(resolve => { started = resolve; });
      mocks.chat.mockImplementationOnce(async () => {
        started();
        await new Promise(resolve => setTimeout(resolve, 30));
        return { content: null, tool_calls: [{ id: "call", name: "bookings_availability", args: {} }] };
      }).mockImplementationOnce(async (_provider, messages) => {
        expect(messages.at(-1)?.content).toContain("Still on it, looking at Friday for the terrace.");
        return { content: "not JSON", tool_calls: [] };
      });
      turn = request(`${path}/turn`, { body: said("And Saturday?"), headers });
      await waiting;
      expect(await holding("first")).toMatchObject({ say: true, adaptive: true });
      await turn;

      // A direct answer ("give me a second"): no holding line.
      waiting = new Promise<void>(resolve => { started = resolve; });
      mocks.chat.mockImplementationOnce(async () => {
        started();
        await new Promise(resolve => setTimeout(resolve, 30));
        return { content: "Take your time.", tool_calls: [] };
      });
      turn = request(`${path}/turn`, { body: said("Give me a second"), headers });
      await waiting;
      expect(await holding("first")).toEqual({ say: false, adaptive: true, message: null });
      expect((await turn).json().message).toBe("Take your time.");

      // A stalled model step is cut short and asked again once.
      const calls = mocks.chat.mock.calls.length;
      mocks.chat.mockRejectedValueOnce(Object.assign(new Error("LLM request timed out"), { code: "AI_PROVIDER_ERROR", timedOut: true }));
      const retried = await request(`${path}/turn`, { body: said("Opening hours?"), headers });
      expect(retried.json().message).toBe("Agent reply");
      expect(mocks.chat.mock.calls.length - calls).toBe(2);
      expect(mocks.chat.mock.calls.at(-1)?.[3]).toBeLessThanOrEqual(18_000);
    } finally { vi.unstubAllGlobals(); }
  });

  it("saves localized openings and routes voice recognition and synthesis independently", async () => {
    const db = getDb();
    const settings = agentRegistryRepo.settings(db, restaurantBotId);
    const bot = aiBotRepo.findById(db, restaurantBotId)!;
    const endpoint = `/__config/admin/agents/${restaurantBotId}`;
    const admin = { "X-Test-Role": "admin" };
    const headers = { Origin: origin };
    const locale = "fr-CA";
    const voice = normalizeVoice(settings.voice!, { options: ["en"], default: "en" });
    const stt = agentRegistryRepo.saveSpeechProvider(db, {
      name: "French recognition", kind: "stt", base_url: "http://localhost/v1", model: "tenant-stt", secret_id: null,
    })!;
    const tts = agentRegistryRepo.saveSpeechProvider(db, {
      name: "French speech", kind: "tts", base_url: "http://localhost/v1", model: "tenant-tts", secret_id: null,
    })!;
    voice.profiles[locale] = {
      stt: { provider_id: stt.id, locale, model: "french-stt", keywords: ["Montréal"] },
      tts: { provider_id: tts.id, model: "", voice: "french-voice", rate: 1.15 },
    };
    voice.default_language = locale;
    voice.listening.pushToTalk = "optional";
    voice.listening.pauseMs = 1500;
    voice.waiting.phrases.first[locale] = "Je vérifie.";
    const behaviour = {
      style: "Speak plainly", instructions: "Ask one question at a time.",
      greeting: { [locale]: "Bonjour" },
      ai_disclosure: { [locale]: "Je suis une IA." },
      recording_disclosure: { [locale]: "Cet appel est enregistré." },
    };
    const relay = vi.fn().mockResolvedValueOnce(Response.json({ sdp: "v=0", type: "answer" }));
    try {
      const saved = await request(`${endpoint}/settings`, {
        method: "PUT", headers: admin, body: { voice, languages: { options: ["en", locale, "hi"], default: "en" } },
      });
      expect(saved.status).toBe(200);
      const tooShort = { ...voice, listening: { ...voice.listening, pauseMs: 100 } };
      expect((await request(`${endpoint}/settings`, { method: "PUT", headers: admin, body: { voice: tooShort } })).status).toBe(400);
      const editor = { persona: "Restaurant host", rules: ["Help with reservations."], behaviour };
      const result = await request(`${endpoint}/behaviour`, { method: "PUT", headers: admin, body: editor });
      expect(result.status).toBe(200);
      expect(result.json()).toMatchObject({ bot: { _id: restaurantBotId, persona: editor.persona, rules: editor.rules }, behaviour });
      expect((await request(`${endpoint}/behaviour`, { headers: admin })).json()).toEqual({
        ...behaviour, ending: { chat: true, voice: true, common: true, phrases: [], goodbye: {} },
      });
      const config = (await request(`${restaurantId}/config`, { headers })).json();
      expect(config).toMatchObject({
        languages: ["en", locale, "hi"], ask_language: true, voice_languages: ["en", locale], push_to_talk: "optional",
      });
      expect(config.opening).toHaveLength(1);  // no picker, and nothing before the language question
      expect(config.opening[0]).toMatch(/^Which language would you like to continue in: English, Français canadien or हिन्दी\? Dans quelle langue .+ आप किस भाषा में /);
      clearCalls();
      const turn = await request(`${restaurantId}/chat`, { body: { ...message, language: locale }, headers });
      expect(turn.status).toBe(200);
      expect(modelHistory().filter(item => item.role === "system").map(item => item.content).join(" ")).toMatch(/Restaurant host.*Speak plainly.*Ask one question at a time.*fr-CA/s);

      vi.stubGlobal("fetch", relay);
      const offer = { type: "offer", sdp: "v=0\r\nvalid-offer" };
      const unavailable = await request(`${restaurantId}/voice`, { body: { ...offer, language: "hi" }, headers });
      expect(unavailable.json().code).toBe("VOICE_LANGUAGE_REQUIRED");
      expect(relay).not.toHaveBeenCalled();
      const call = await request(`${restaurantId}/voice`, { body: offer, headers });
      expect(call.status).toBe(200);
      const sent = JSON.parse(relay.mock.calls[0]?.[1].body);
      // Two voice languages and none chosen: the call starts in the default voice language and asks.
      expect(sent.welcome).toBe("Dans quelle langue souhaitez-vous continuer : anglais ou français canadien ?");
      expect(sent.ask_language).toBe(true);
      expect(Object.keys(sent.languages)).toEqual(["en", locale]);
      expect(sent.languages[locale]).toEqual(sent.speech);
      const relayAuth = { Authorization: `Bearer ${process.env.ORCH_RELAY_TOKEN}` };
      const chose = await request(`internal/voice/${call.json().session_id}/language`, { body: { answer: "English please" }, headers: relayAuth });
      expect(chose.json()).toEqual({ language: "en", message: "Great, let’s continue in English. Hello", answer: false });
      const other = await request(`internal/voice/${call.json().session_id}/language`, { body: { answer: "When do you open?" }, headers: relayAuth });
      expect(other.json()).toEqual({ language: "en", message: "Hello", answer: true });  // a question: answered after the opening
      await request(`${restaurantId}/voice/${call.json().session_id}`, { method: "DELETE", headers });
      expect(sent).toMatchObject({
        speech: {
          language: locale, recognition_locale: locale, keywords: ["Montréal"], rate: 1.15, voice: "french-voice",
          stt: { label: stt.name, model: "french-stt" }, tts: { label: tts.name, model: "tenant-tts" },
          waiting: { phrases: { first: { [locale]: ["Je vérifie."] } } },
          listening: { pushToTalk: "optional", pauseMs: 1500 },
        },
      });
    } finally {
      vi.unstubAllGlobals();
      aiBotRepo.updateRules(db, restaurantBotId, bot.rules, bot.persona);
      agentRegistryRepo.saveSettings(db, restaurantBotId, settings, false);
    }
  });

  it("asks the language before anything else, then says the opening translated into the visitor's choice", async () => {
    const db = getDb();
    const previous = agentRegistryRepo.settings(db, restaurantBotId);
    const headers = { Origin: origin };
    const say = (text: string, language?: string) => request(`${restaurantId}/chat`, { headers,
      body: { messages: [{ from: "user", to: "bot", message: text }], ...(language ? { language } : {}) } });
    const reply = mocks.chat.getMockImplementation()!;
    // The agent's model translates what has no Bengali version of its own.
    mocks.chat.mockImplementation(async (provider, messages: LlmMessage[], tools, timeout, observation) => observation?.purpose === "translation"
      ? { content: JSON.stringify((JSON.parse(String(messages.at(-1)!.content)) as string[]).map(text => `[bn] ${text}`)), tool_calls: [] }
      : reply(provider, messages, tools, timeout, observation));
    const translations = () => mocks.chat.mock.calls.filter(call => call[4]?.purpose === "translation").length;
    clearTranslations();
    try {
      const behaviour = { ...(previous.behaviour ?? { style: "", instructions: "", greeting: {}, ai_disclosure: {}, recording_disclosure: {} }),
        ai_disclosure: { en: "This is an AI assistant." }, greeting: { en: "Hello, I'm Ria." }, recording_disclosure: {} };
      agentRegistryRepo.saveSettings(db, restaurantBotId, { ...previous, behaviour, languages: { options: ["en", "bn"], default: "en" } }, false);
      const cfg = (await request(`${restaurantId}/config`, { headers })).json();
      expect(cfg.opening).toEqual(["Which language would you like to continue in: English or বাংলা? আপনি কোন ভাষায় কথা বলতে চান: English অথবা বাংলা?"]);
      clearCalls();
      expect((await say("Bengali please")).json()).toEqual({ language: "bn", messages: [
        { from: "user", to: "bot", message: "Bengali please" },
        { from: "bot", to: "user", message: "ঠিক আছে, আমরা বাংলায় কথা বলব। [bn] This is an AI assistant. [bn] Hello, I'm Ria." },
      ] });
      // The choice is recognised in code; the model only translates (started when the widget loaded its config).
      expect(mocks.chat.mock.calls.every(call => call[4]?.purpose === "translation")).toBe(true);
      const made = translations();
      expect((await say("the second one")).json().messages.at(-1).message).toContain("[bn] Hello, I'm Ria.");
      expect(translations()).toBe(made);  // kept for later conversations
      // A question instead of a choice: the opening in the language it is written in, then the answer.
      const asked = (await say("আপনারা কখন খোলেন?")).json();
      expect(asked.language).toBe("bn");
      expect(asked.messages.slice(1).map((message: { message: string }) => message.message))
        .toEqual(["[bn] This is an AI assistant. [bn] Hello, I'm Ria.", "Agent reply"]);
      expect((await say("booking claims policy", "bn")).json().language).toBeUndefined();  // chosen: no longer asked

      const intake = { enabled: true, intro: { en: "I’ll confirm your details.", bn: "আপনার তথ্য যাচাই করব।" }, handoff: { en: "How can I help?" },
        verify_record: false, max_attempts: 2, questions: [
          { id: "policy", kind: "reference", prompt: { en: "What is your policy number?", bn: "আপনার পলিসি নম্বর কী?" } },
          { id: "phone", kind: "phone", prompt: { en: "What is your registered phone number?" } },
        ] };
      agentRegistryRepo.saveSettings(db, restaurantBotId, { ...agentRegistryRepo.settings(db, restaurantBotId),
        intake: intake as NonNullable<typeof previous.intake> }, false);
      expect((await request(`${restaurantId}/config`, { headers })).json().opening).toHaveLength(1);
      const first = (await request(`${restaurantId}/intake`, { headers, body: { answer: "বাংলা" } })).json();
      expect(first).toMatchObject({ status: "pending", language: "bn", message:
        "ঠিক আছে, আমরা বাংলায় কথা বলব। [bn] This is an AI assistant. [bn] Hello, I'm Ria. আপনার তথ্য যাচাই করব। আপনার পলিসি নম্বর কী?" });
      const next = (await request(`${restaurantId}/intake`, { headers, body: { session_id: first.session_id, answer: "NH-204518", language: "bn" } })).json();
      expect(next).toMatchObject({ status: "pending", message: "[bn] What is your registered phone number?" });
    } finally {
      mocks.chat.mockImplementation(reply);
      clearTranslations();
      agentRegistryRepo.saveSettings(db, restaurantBotId, previous, false);
    }
  });

  it("requires the app binding and matching method permissions in the catalog, save API, and live runtime", async () => {
    const admin = { "X-Test-Role": "admin" };
    const catalog = `/__config/admin/agents/${restaurantBotId}/tools`;
    const settings = `/__config/admin/agents/${restaurantBotId}/settings`;
    expect((await request(catalog, { headers: admin })).json().map((tool: { name: string }) => tool.name).sort())
      .toEqual(["bookings_availability", "bookings_cancel", "bookings_unbound"]);
    expect((await request(settings, { method: "PUT", headers: admin, body: {
      tools: [{ endpoint_id: ineligibleEndpointId, access: "public" }],
    } })).status).toBe(400);
    const db = getDb();
    aiBotRepo.updateAppPermissions(db, restaurantBotId, { [bookingsAppId]: { read: true, write: false } });
    try {
      expect((await request(catalog, { headers: admin })).json().map((tool: { name: string }) => tool.name))
        .not.toContain("bookings_cancel");
      expect((await request(settings, { method: "PUT", headers: admin, body: {
        tools: [{ endpoint_id: cancelEndpointId, access: "public" }],
      } })).status).toBe(400);
      appRepo.update(db, bookingsAppId, { ai_expose: false });
      expect((await request(catalog, { headers: admin })).json()).toEqual([]);
      clearCalls();
      reserveCall = { name: "bookings_availability", args: {} };
      expect((await request(`${restaurantId}/chat`, { body: message })).status).toBe(200);
      expect(modelTools()).toEqual([]);
      expect(mocks.upstream).not.toHaveBeenCalled();
    } finally {
      appRepo.update(db, bookingsAppId, { ai_expose: true });
      aiBotRepo.updateAppPermissions(db, restaurantBotId, { [bookingsAppId]: { read: true, write: true } });
    }
  });

  it("shares applications with independent tool permissions and round-trips all bound agents", async () => {
    const db = getDb();
    const admin = { "X-Test-Role": "admin" };
    const { bot } = await aiBotRepo.create(db, { name: "Read-only bookings" });
    const agentPath = `/__config/admin/ai/bots/${bot.id}`;
    const importedIds: string[] = [];
    try {
      const readOnly = { read: true, write: false };
      const saved = await request(agentPath, { method: "PUT", headers: admin, body: {
        app_permissions: { [bookingsAppId]: readOnly },
      } });
      expect(saved.status).toBe(200);
      expect(saved.json().app_permissions).toEqual({ [bookingsAppId]: readOnly });

      const toolsFor = async (id: string) => (await request(`/__config/admin/agents/${id}/tools`, { headers: admin }))
        .json().map((tool: { name: string }) => tool.name).sort();
      expect(await toolsFor(bot.id)).toEqual(["bookings_availability", "bookings_unbound"]);
      expect(await toolsFor(restaurantBotId)).toContain("bookings_cancel");

      const exported = await request(`/__config/apps/${bookingsAppId}/export?include=bots`, { headers: admin });
      expect(exported.status).toBe(200);
      expect(exported.json().bots).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: "Restaurant", apps: [
          expect.objectContaining({ base_path: "/bookings", permission: { read: true, write: true } }),
        ] }),
        expect.objectContaining({ name: bot.name, apps: [
          expect.objectContaining({ base_path: "/bookings", permission: readOnly }),
        ] }),
      ]));
      const warnings: string[] = [];
      const imported = await importBotBundle(db, exported.json().bots.map((item: { name: string }) => ({
        ...item, name: `${item.name} copy`,
      })), new Map([["fake", aiBotRepo.findById(db, restaurantBotId)!.allowed_provider_ids[0]!]]),
        path => path === "/bookings" ? bookingsAppId : null, warnings);
      importedIds.push(...imported.botIds);
      const importedPerms = importedIds.map(id => aiBotRepo.findById(db, id)!.app_permissions[bookingsAppId]);
      expect(importedPerms).toHaveLength(2);
      expect(importedPerms).toEqual(expect.arrayContaining([readOnly, { read: true, write: true }]));

      const removed = await request(`${agentPath}/apps/${bookingsAppId}/permissions`, {
        method: "PUT", headers: admin, body: { read: false, write: false },
      });
      expect(removed.status).toBe(200);
      expect(await toolsFor(bot.id)).toEqual([]);
      expect(await toolsFor(restaurantBotId)).toContain("bookings_cancel");
    } finally {
      for (const id of [bot.id, ...importedIds]) aiBotRepo.delete(db, id);
    }
  });

  it("selects shared agents explicitly in an app session and rechecks their current access", async () => {
    const db = getDb();
    const claimsApp = getAppByPath("/claims")!;
    const member = aiBotRepo.listBotsForApp(db, claimsApp.id)[0]!;
    const { bot } = await aiBotRepo.create(db, { name: "Write-only claims" });
    const headers = { "X-Test-Role": "admin" };
    const binding = `/__config/admin/ai/bots/${bot.id}/apps/${claimsApp.id}/permissions`;
    const signIn = async () => {
      const result = await request("/__test/claims-session", { method: "POST" });
      expect(result.status).toBe(204);
      return (result.headers["set-cookie"] as string[])[0]!.split(";")[0]!;
    };
    const chat = (session: string, botId?: string) => request("/__ai/chat", {
      headers: { Cookie: session }, body: { ...message, bot_id: botId },
    });
    try {
      const originalSession = await signIn();
      aiBotRepo.updateBindings(db, bot.id, { allowed_provider_ids: member.allowed_provider_ids });
      expect((await request(binding, { method: "PUT", headers, body: { read: false, write: true } })).status).toBe(200);
      const sharedSession = await signIn();

      expect((await chat(originalSession)).status).toBe(200);
      expect((await chat(originalSession, bot.id)).status).toBe(403);
      clearCalls();
      const ambiguous = await chat(sharedSession);
      expect(ambiguous.status).toBe(400);
      expect(ambiguous.json().code).toBe("AGENT_SELECTION_REQUIRED");
      expect((await chat(sharedSession, restaurantBotId)).status).toBe(403);
      expect(mocks.chat).not.toHaveBeenCalled();

      expect((await chat(sharedSession, member.id)).status).toBe(200);
      expect(modelTools().map(tool => tool.function.name)).toContain("claims_member_claims");
      clearCalls();
      expect((await chat(sharedSession, bot.id)).status).toBe(200);
      expect(modelTools()).toEqual([]);

      expect((await request(binding, { method: "PUT", headers, body: { read: false, write: false } })).status).toBe(200);
      expect((await chat(sharedSession, bot.id)).status).toBe(403);
      expect((await chat(sharedSession)).status).toBe(200);
    } finally {
      aiBotRepo.delete(db, bot.id);
    }
  });

  it("shows API requests and redacted agent turns with tool details to admins only", async () => {
    clearCalls();
    expect((await request("/bookings/availability", { headers: { "Sec-Fetch-Mode": "cors" } })).status).toBe(200);
    reserveCall = { name: "bookings_availability", args: {} };
    expect((await request(`${restaurantId}/chat`, { body: { messages: [
      { from: "user", to: "bot", message: "booking policy Bearer example-secret-token" },
    ] }, headers: { Origin: origin } })).status).toBe(200);
    const activity = "/__config/admin/activity";
    expect((await request(activity, { headers: { "X-Test-Role": "viewer" } })).status).toBe(403);
    const headers = { "X-Test-Role": "admin" };
    const api = await request(activity+"?kind=api&q=bookings", { headers });
    expect(api.json().rows[0]).toMatchObject({ source: "browser", status: 200, target: "GET /bookings/availability" });
    const direct = await request(activity+"/"+api.json().rows[0].id, { headers });
    const timings = direct.json().timing;
    expect(timings).toEqual(expect.arrayContaining([expect.objectContaining({ stage:"routing" }),
      expect.objectContaining({ stage:"authentication", outcome:"skipped" }),
      expect.objectContaining({ stage:"upstream", detail:"HTTP" }), expect.objectContaining({ stage:"transform" })]));
    expect(direct.json().started_at).toEqual(expect.any(String));
    const rows = await request(activity+"?kind=agent&q=restaurant", { headers });
    expect(rows.json().rows[0].question).toBeUndefined();
    const detail = await request(activity+"/"+rows.json().rows[0].id, { headers });
    expect(detail.headers["cache-control"]).toBe("no-store");
    expect(detail.json()).toMatchObject({ question: "booking policy Bearer [redacted]", answer: "Agent reply",
      tools: [{ kind: "tool", source: "agent", target: "bookings_availability", outcome: "ok" }] });
    expect(detail.json().timing.map((row: { stage: string }) => row.stage)).toEqual(expect.arrayContaining([
      "authentication", "validation", "knowledge_search", "knowledge_scoring", "llm", "tool", "tool_authorization", "tool_upstream",
    ]));
    const summary = await request(activity+"/summary?hours=24&kind=agent&q=restaurant", { headers });
    expect(summary.status).toBe(200);
    expect(summary.json().totals.count).toBeGreaterThan(0);
    expect(summary.json().stages).toEqual(expect.arrayContaining([expect.objectContaining({ stage: "llm", p95: expect.any(Number) })]));
  });

  it("combines activity source and outcome filters for both the feed and charts", async () => {
    const db = getDb();
    const path = "/__config/admin/activity";
    const headers = { "X-Test-Role": "admin" };
    const events = [
      { kind: "api", source: "browser", outcome: "ok", status: 200 },
      { kind: "api", source: "client", outcome: "error", status: 503 },
      { kind: "api", source: "browser", outcome: "error", status: 401 },
      { kind: "agent", source: "client", outcome: "blocked" },
      { kind: "agent", source: "client", outcome: "out_of_scope" },
      { kind: "agent", source: "client", outcome: "ok" },
    ] as const;
    for (const row of events) recordActivity(db, { ...row, target: "filter-probe", duration_ms: 40 });
    aiToolCallRepo.record(db, { source: "mcp", outcome: "tool_error", tool_name: "filter-probe-mcp" });
    aiToolCallRepo.record(db, { source: "verification", outcome: "ok", tool_name: "filter-probe-verification" });

    async function check(filters: string, count: number, failed: number) {
      const query = `?q=filter-probe&${filters}`;
      const list = await request(path + query, { headers });
      const summary = await request(path + "/summary" + query, { headers });
      expect(list.status).toBe(200);
      expect(summary.status).toBe(200);
      expect(list.json().rows).toHaveLength(count);
      expect(summary.json().totals).toMatchObject({ count, failed });
      expect(summary.json().trend.reduce((total: number, point: { count: number }) => total + point.count, 0)).toBe(count);
      return list.json().rows;
    }

    expect(await check("kind=api&source=client&outcome=unsuccessful", 1, 1))
      .toMatchObject([{ source: "client", status: 503 }]);
    expect(await check("kind=api&source=browser&outcome=successful", 1, 0))
      .toMatchObject([{ source: "browser", status: 200 }]);
    expect(await check("kind=agent&source=client&outcome=blocked", 2, 0))
      .toEqual(expect.arrayContaining([expect.objectContaining({ outcome: "blocked" }), expect.objectContaining({ outcome: "out_of_scope" })]));
    await check("kind=agent&source=client&outcome=unsuccessful", 0, 0);
    await check("kind=tool&source=mcp&outcome=unsuccessful", 1, 1);
    await check("kind=tool&source=verification&outcome=successful", 1, 0);

    expect((await request(path + "?outcome=unknown", { headers })).status).toBe(400);
    expect((await request(path + "/summary?source=browser&source=client", { headers })).status).toBe(400);
  });

  it("shares an exact custom time window across activity totals, the feed, and finer chart buckets", async () => {
    const db = getDb();
    const anchor = Math.floor((Date.now() - 72 * 60_000) / 3_600_000) * 3_600_000;
    const at = (offset: number) => new Date(anchor + offset).toISOString();
    const path = "/__config/admin/activity";
    const headers = { "X-Test-Role": "admin" };
    const target = "custom-window-probe";
    for (const [index, offset] of [-1, 0, 45_000, 95_000, 180_000].entries()) {
      db.insert(activity_events).values({ id: `${target}-${index}`, kind: "api", source: "browser", target, outcome: "ok",
        duration_ms: 20 * (index + 1), created_at: at(offset) }).run();
    }
    const filter = (from: string, to: string) => "?" + new URLSearchParams({ q: target, from, to, source: "browser" });
    try {
      const query = filter(at(0), at(180_000));
      expect((await request(path + query, { headers })).json().rows.map((row: { duration_ms: number }) => row.duration_ms))
        .toEqual([80, 60, 40]);
      const full = (await request(path + "/summary" + query, { headers })).json();
      expect(full).toMatchObject({ from: at(0), to: at(180_000), totals: { count: 3, p50: 60, p95: 80 } });
      const zoom = (await request(path + "/trend" + filter(at(20_000), at(60_000)), { headers })).json();
      expect(zoom.bucket_seconds).toBeLessThan(full.bucket_seconds);
      expect(zoom.trend.filter((point: { count: number }) => point.count)).toEqual([
        { start: at(45_000), count: 1, p50: 60, p95: 60, failed: 0 },
      ]);
      expect(zoom.trend).toEqual(expect.arrayContaining([expect.objectContaining({ count: 0, p50: null, p95: null })]));
      expect((await request(path + "/trend" + filter(at(2000), at(1000)), { headers })).status).toBe(400);
      expect((await request(path + "/summary" + query + "&hours=1", { headers })).status).toBe(400);
      expect((await request(path + "?from=2026-02-31T01:00:00Z&to=2026-03-05T01:00:00Z", { headers })).status).toBe(400);
    } finally {
      for (let index = 0; index < 5; index++) db.delete(activity_events).where(eq(activity_events.id, `${target}-${index}`)).run();
    }
  });

  it("filters turns by agent and records individual models reported by a routing provider", async () => {
    const { chatCompletion: actualCompletion } = await vi.importActual<typeof import("../../ai/llmClient.js")>("../../ai/llmClient.js");
    const base_url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/__test`;
    mocks.chat.mockImplementationOnce(async (provider, messages, _tools, _timeout, observation) => {
      await actualCompletion({ ...provider, base_url, model: "alias-a" }, messages, undefined, undefined,
        { ...observation, purpose: "routing" });
      return actualCompletion({ ...provider, base_url, model: "alias-b" }, messages, undefined, undefined, observation);
    });
    expect((await request(`${restaurantId}/chat`, { body: message })).status).toBe(200);
    const base = "/__config/admin/activity";
    const headers = { "X-Test-Role": "admin" };
    expect((await request(base + "/agents", { headers })).json()).toEqual(
      expect.arrayContaining([expect.objectContaining({ agent_id: restaurantBotId })]));
    const rows = (await request(base + `?kind=agent&agent=${restaurantBotId}&order=agent`, { headers })).json().rows;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row: { agent_id: string }) => row.agent_id === restaurantBotId)).toBe(true);
    const summary = (await request(base + `/summary?agent=${restaurantBotId}&kind=agent`, { headers })).json();
    expect(summary.agents).toEqual([expect.objectContaining({ agent_id: restaurantBotId, p95: expect.any(Number) })]);
    expect(summary.models).toEqual(expect.arrayContaining([
      expect.objectContaining({ model: "model-a-2026", count: 1, p50: expect.any(Number) }),
      expect.objectContaining({ model: "model-b-2026", count: 1, p50: expect.any(Number) }),
    ]));
    const recent = (await request(base + `?kind=agent&agent=${restaurantBotId}`, { headers })).json().rows[0];
    const detail = (await request(base + "/" + recent.id, { headers })).json();
    expect(detail.timing).toEqual(expect.arrayContaining([
      expect.objectContaining({ stage: "llm", model: expect.objectContaining({ requested: "alias-a", reported: "model-a-2026", purpose: "routing" }) }),
      expect.objectContaining({ stage: "llm", model: expect.objectContaining({ requested: "alias-b", reported: "model-b-2026", purpose: "response" }) }),
    ]));
  });

  it("filters and correlates gateway logs while keeping credential traffic out of stored bodies", async () => {
    const base = "/__config/admin/logging";
    const headers = { "X-Test-Role": "admin" };
    expect((await request(base, { headers: { "X-Test-Role": "viewer" } })).status).toBe(403);
    const defaults = (await request(base + "/settings", { headers })).json();
    expect(defaults.enabled).toBe(false);
    const settings = (body: unknown) => request(base + "/settings", { method: "PUT", headers, body });
    const { rules: [defaultRule], ...previousShape } = defaults;
    const initial = await settings({ ...previousShape, enabled: true, directions: defaultRule.directions, categories: {
      ...defaultRule.categories, api: "full", upstream: "request", agent: "off", authentication: "full",
    } });
    expect(initial.status).toBe(200);
    expect(initial.json().rules[0]).toMatchObject({ id: "default", name: "Default capture", categories: { authentication: "metadata" } });
    try {
      expect((await request("/__test/loggable?access_token=query-secret", { body: { message: "hello", password: "request-secret" } })).status).toBe(200);
      expect((await request(`${restaurantId}/chat`, { body: message })).status).toBe(200);
      await request(`${restaurantId}/verification/confirm`, { body: { reference: "ABC", code: "654321" } });
      const result = await request(base + "?category=api&direction=inbound&q=loggable", { headers });
      const inbound = result.json().rows[0];
      expect(inbound.target).toBe("/__test/loggable");
      expect(inbound).toMatchObject({ has_request_body: 1, has_response_body: 1 });
      expect(inbound.detail).toBeUndefined();
      const detail = await request(base + "/" + inbound.id, { headers });
      expect(detail.headers["cache-control"]).toBe("no-store");
      expect(detail.json().detail).toMatchObject({ capture: { mode: "full", protected: false }, request: { value: { message: "hello", password: "[redacted]" } },
        response: { value: { password: "[redacted]" } } });
      const related = (await request(base + "?request_id=" + inbound.request_id, { headers })).json().rows;
      const outbound = related.find((row: { category: string }) => row.category === "upstream");
      expect(outbound).toMatchObject({ direction: "outbound", status: 200, request_id: inbound.request_id });
      expect(outbound).toMatchObject({ has_request_body: 1, has_response_body: 0 });
      const downstream = (await request(base + "/" + outbound.id, { headers })).json();
      expect(downstream.target).not.toContain("url-key");
      expect(downstream.detail.capture).toEqual({ mode: "request", protected: false });
      expect(downstream.detail.request.value.apiKey).toBe("[redacted]");
      expect(downstream.detail.response).toBeUndefined();
      expect(downstream.detail.request_headers.authorization).toBeUndefined();
      expect((await request(base + "?category=agent", { headers })).json().rows).toHaveLength(0);
      const auth = (await request(base + "?category=authentication&direction=inbound", { headers })).json().rows[0];
      const authDetail = (await request(base + "/" + auth.id, { headers })).json().detail;
      expect(authDetail.capture).toEqual({ mode: "metadata", protected: true });
      expect(authDetail.request).toBeUndefined();
      expect(authDetail.response).toBeUndefined();
      expect((await request(base + "?with_body=true&request_id=" + inbound.request_id, { headers })).json().rows)
        .toEqual(expect.arrayContaining([expect.objectContaining({ id: inbound.id }), expect.objectContaining({ id: outbound.id })]));
      expect((await request(base + "?with_body=true&category=authentication", { headers })).json().rows).toEqual([]);
    } finally { await settings(defaults); }
  });

  it("applies the first enabled matching logging rule and records which rule captured the event", async () => {
    const base = "/__config/admin/logging";
    const headers = { "X-Test-Role": "admin" };
    const defaults = (await request(base + "/settings", { headers })).json();
    const settings = (body: unknown) => request(base + "/settings", { method: "PUT", headers, body });
    const rule = { id: "targeted-test", name: "Targeted requests", enabled: true, target_prefix: "/__test/loggable",
      directions: ["inbound"], categories: { api: "full" } };
    const fallback = { id: "fallback-test", name: "Fallback metadata", enabled: true, target_prefix: "",
      directions: ["inbound", "outbound"], categories: { api: "metadata", upstream: "metadata" } };
    const saveRules = (rules: unknown[]) => settings({ ...defaults, enabled: true, rules });
    const sendRequest = () => request("/__test/loggable", { body: { message: "rule-test" } });
    const events = async (id: string) => (await request(base + "?rule_id=" + id, { headers })).json().rows;
    try {
      expect((await saveRules([rule, { ...fallback, id: rule.id }])).status).toBe(400);
      expect((await saveRules([rule, fallback])).status).toBe(200);
      expect((await sendRequest()).status).toBe(200);
      const row = (await events(rule.id))[0];
      expect(row).toMatchObject({ direction: "inbound", rule_id: rule.id, rule_name: rule.name });
      const captured = (await request(base + "/" + row.id, { headers })).json();
      expect(captured.detail.request.value).toEqual({ message: "rule-test" });
      expect((await events(fallback.id)).filter((row: { target: string }) => row.target === rule.target_prefix)).toHaveLength(0);

      expect((await saveRules([fallback, rule])).status).toBe(200);
      expect((await sendRequest()).status).toBe(200);
      const fallbackRows = (await events(fallback.id)).filter((row: { target: string }) => row.target === rule.target_prefix);
      expect(fallbackRows).toHaveLength(1);
      expect((await request(base + "/" + fallbackRows[0].id, { headers })).json().detail.request).toBeUndefined();

      expect((await saveRules([{ ...rule, categories: { api: "off" } }, fallback])).status).toBe(200);
      expect((await sendRequest()).status).toBe(200);
      expect((await events(fallback.id)).filter((row: { target: string }) => row.target === rule.target_prefix)).toHaveLength(1);

      expect((await saveRules([{ ...rule, enabled: false }, fallback])).status).toBe(200);
      expect((await sendRequest()).status).toBe(200);
      expect((await events(fallback.id)).filter((row: { target: string }) => row.target === rule.target_prefix)).toHaveLength(2);
      expect(await events(rule.id)).toHaveLength(1);
    } finally { await settings(defaults); }
  });

  it("imports and previews chunks, then applies approval and visibility to retrieval", async () => {
    const base = "/__config/admin/agents";
    const headers = { "X-Test-Role": "admin" };
    const db = getDb();
    const business = agentRegistryRepo.createBusiness(db, "Knowledge integration test");
    const previous = agentRegistryRepo.settings(db, restaurantBotId);
    const document = async (visibility: string, marker: string) => request(base + "/knowledge", { headers, body: {
      business_id: business.id, visibility,
      file: { name: marker + ".md", data: Buffer.from("# Distinct section\n\n" + marker + " marker.").toString("base64") },
    } });
    const publicDoc = await document("public", "publicbrochure");
    const privateDoc = await document("authenticated", "privatehandbook");
    expect(publicDoc.status).toBe(201);
    expect(privateDoc.status).toBe(201);
    const { id } = publicDoc.json();
    const privateId = privateDoc.json().id;
    const approve = (documentId: string, approved: boolean, role = "admin") => request(
      base + "/knowledge/" + documentId + "/approval",
      { method: "PUT", headers: { "X-Test-Role": role }, body: { approved_for_agents: approved } },
    );
    expect((await request(base + "/knowledge/" + id, { headers: { "X-Test-Role": "viewer" } })).status).toBe(403);
    const preview = await request(base + "/knowledge/" + id, { headers });
    expect(preview.headers["cache-control"]).toBe("no-store");
    expect(preview.json()).toMatchObject({ source_name: "publicbrochure.md", approved_for_agents: false, chunks: [
      { heading: "Distinct section", text: expect.stringContaining("publicbrochure") },
    ] });
    const list = await request(base + "/knowledge?summary=1&business_id=" + business.id, { headers });
    expect(list.json().every((row: { content?: string }) => row.content === undefined)).toBe(true);

    const settings = (body: unknown) => request(base + "/" + restaurantBotId + "/settings", { method: "PUT", headers, body });
    const search = (signedIn: boolean) => retrieveAgentKnowledge(db, agentRegistryRepo.settings(db, restaurantBotId),
      "publicbrochure privatehandbook", signedIn).map(match => match.title);
    try {
      expect(search(true)).toEqual([]);
      expect((await settings({ all_business_knowledge: true })).status).toBe(200);
      expect(search(false)).toEqual([]);
      expect(search(true)).toEqual([]);
      expect((await approve(id, true, "viewer")).status).toBe(403);
      expect((await approve(id, true)).json()).toEqual({ approved_for_agents: true });
      expect((await approve(privateId, true)).status).toBe(200);
      expect(search(false)).toContain("publicbrochure");
      expect(search(true)).not.toContain("privatehandbook");
      expect((await settings({ all_business_knowledge: false,
        additional_knowledge: [{ business_id: business.id, include_authenticated: true }] })).status).toBe(200);
      expect(search(false)).not.toContain("privatehandbook");
      expect(search(true)).toEqual(expect.arrayContaining(["privatehandbook", "publicbrochure"]));
      expect((await approve(id, false)).status).toBe(200);
      expect(search(true)).toEqual(["privatehandbook"]);
      const updated = await request(base + "/knowledge/" + id, { headers, method: "PUT", body: {
        title: "Updated", visibility: "public", content: "Reindexed paragraph.", approved_for_agents: true,
      } });
      expect(updated.status).toBe(200);
      expect(updated.json()).toMatchObject({
        approved_for_agents: false,
        updated_at: expect.any(String),
        chunks: [{ heading: null, text: "Reindexed paragraph." }],
      });
      expect((await request(base + "/knowledge/" + id, { headers })).json().chunks).toEqual(updated.json().chunks);
      expect((await request(base + "/knowledge", { headers, body: {
        visibility: "public", file: { name: "invalid.pdf", data: Buffer.from("Not a PDF").toString("base64") },
      } })).status).toBe(422);
    } finally {
      agentRegistryRepo.saveSettings(db, restaurantBotId, previous);
      agentRegistryRepo.deleteDocument(db, id);
      agentRegistryRepo.deleteDocument(db, privateId);
    }
  });

  it("tests draft provider settings without persisting them and can disable providers in place", async () => {
    const ai = "/__config/admin/ai/providers";
    const speech = "/__config/admin/agents/speech-providers";
    const headers = { "X-Test-Role": "admin" };
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/__test`;
    const input = { name: "Provider lifecycle", base_url: baseUrl, model: "alias-a", no_auth: true };
    const created = await request(ai, { headers, body: input });
    expect(created.status).toBe(201);
    const id = created.json().id;
    const { chatCompletion: actual } = await vi.importActual<typeof import("../../ai/llmClient.js")>("../../ai/llmClient.js");
    mocks.chat.mockImplementationOnce(actual);
    expect((await request(`${ai}/${id}/test`, { headers, body: { model: "alias-b" } })).json())
      .toMatchObject({ ok: true, model: "model-b-2026", latency_ms: expect.any(Number) });
    expect(aiProviderRepo.getFullRow(getDb(), id)?.model).toBe("alias-a");
    expect((await request(ai + "/" + id, { headers, method: "PUT", body: { model: "alias-b", secret_id: null } })).json())
      .toMatchObject({ id, model: "alias-b", secret_id: null });
    // Editing a keyless provider: the client may echo no_auth: true from the list while sending the chosen key.
    const key = secretRepo.create(getDb(), { name: "Provider lifecycle key", ...encryptSecret("lifecycle-test-credential") });
    try {
      expect((await request(ai + "/" + id, { headers, method: "PUT", body: { no_auth: true, secret_id: key.id } })).json())
        .toMatchObject({ id, secret_id: key.id });
      expect((await request(ai + "/" + id, { headers, method: "PUT", body: { no_auth: true } })).json())
        .toMatchObject({ id, secret_id: null });
    } finally { secretRepo.delete(getDb(), key.id); }
    expect((await request(ai + "/" + id, { headers, method: "PUT", body: { is_active: false } })).json())
      .toMatchObject({ id, is_active: false });

    const added = await request(speech, { headers, body: { name: "Speech lifecycle", kind: "tts", driver: "kokoro", model: "first" } });
    expect(added.status).toBe(201);
    const speechId = added.json().id;
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, message: "Sample spoken." })));
    try {
      const check = await request(`${speech}/${speechId}/test`, { headers, body: { model: "draft" } });
      expect(check.json()).toMatchObject({ ok: true, message: "Sample spoken." });
      expect(spy.mock.calls[0][0]).toEqual("http://relay.test/orchestrator/speech/test");
      expect(JSON.parse(String(spy.mock.calls[0][1]?.body)).provider.model).toBe("draft");
    } finally { spy.mockRestore(); }
    expect(agentRegistryRepo.speechProvider(getDb(), speechId)?.model).toBe("first");
    expect((await request(`${speech}/${speechId}`, { headers, method: "PUT", body: { is_active: false } })).json())
      .toMatchObject({ id: speechId, is_active: false });
    expect((await request(`${speech}/${speechId}`, { headers, method: "PUT", body: {
      name: "Speech lifecycle", kind: "tts", driver: "kokoro", model: "saved",
    } })).json()).toMatchObject({ id: speechId, model: "saved", is_active: false });
  });

  it("discovers provider models with the selected vault key and separates speech modes", async () => {
    const ai = "/__config/admin/ai/providers/models";
    const speech = "/__config/admin/agents/speech-providers/models";
    const headers = { "X-Test-Role": "admin" };
    const db = getDb();
    const key = "catalog-test-credential";
    const nextKey = "other-catalog-test-credential";
    const secret = secretRepo.create(db, { name: "Catalog test key", ...encryptSecret(key) });
    const next = secretRepo.create(db, { name: "Other catalog test key", ...encryptSecret(nextKey) });
    const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, options) => {
      const url = String(input);
      const outgoing = new Headers(options?.headers);
      switch (url) {
        case "http://localhost:3131/v1/models":
          expect(options?.redirect).toBe("error");
          return Response.json({ data: outgoing.get("Authorization") === `Bearer ${nextKey}`
            ? [{ id: "next-model", type: "llm" }]
            : [{ id: "chat-model", type: "chat" }, { id: "whisper-1" }, { id: "tts-1" }, { id: key }] });
        case "http://localhost:3131/missing/models":
          return new Response("", { status: 404 });
        case "https://api.elevenlabs.io/v1/models":
          expect(outgoing.get("xi-api-key")).toBe(key);
          return Response.json([{ model_id: "voice-model", can_do_text_to_speech: true }, { model_id: "other-model" }]);
        case "https://api.cartesia.ai/models?capability=tts":
          expect(outgoing.get("X-API-Key")).toBe(key);
          return Response.json({ models: [{ id: "sonic-test", capability: "tts" }, { id: "ink-test", capability: "stt" }] });
        case "https://api.deepgram.com/v1/projects":
          expect(outgoing.get("Authorization")).toBe(`Token ${key}`);
          return Response.json({ projects: [{ project_id: "project-1" }] });
        case "https://api.deepgram.com/v1/projects/project-1/models":
          expect(outgoing.get("Authorization")).toBe(`Token ${key}`);
          return Response.json({ stt: [
            { canonical_name: "live", streaming: true }, { canonical_name: "recording-only", streaming: false },
          ], tts: [{ canonical_name: "aura-test" }] });
        default:
          throw new Error("Unexpected catalog target");
      }
    });
    const fields = { base_url: "http://localhost:3131/v1", secret_id: secret.id };
    const models = async (path: string, body: unknown) => (await request(path, { headers, body })).json();
    try {
      expect((await request(ai, { headers: { "X-Test-Role": "viewer" }, body: fields })).status).toBe(403);
      expect((await models(ai, fields)).models).toEqual([{ id: "chat-model", label: "chat-model" }]);
      expect((await models(ai, { ...fields, secret_id: next.id })).models).toEqual([{ id: "next-model", label: "next-model" }]);
      expect((await models(ai, { ...fields, base_url: "http://localhost:3131/missing" })).message).toContain("does not publish");
      expect((await models(ai, { ...fields, base_url: "http://different.test/v1" })).message).toContain("Host Allowlist");
      expect((await models(speech, { ...fields, kind: "stt", driver: "openai_stt" })).models[0].id).toBe("whisper-1");
      expect((await models(speech, { ...fields, kind: "tts", driver: "openai_tts" })).models[0].id).toBe("tts-1");
      expect((await models(speech, { ...fields, kind: "stt", driver: "deepgram" })).models).toEqual([{ id: "live", label: "live" }]);
      expect((await models(speech, { ...fields, kind: "tts", driver: "deepgram_tts" })).models[0].id).toBe("aura-test");
      expect((await models(speech, { ...fields, kind: "tts", driver: "elevenlabs" })).models[0].id).toBe("voice-model");
      expect((await models(speech, { ...fields, kind: "tts", driver: "cartesia" })).models[0].id).toBe("sonic-test");
      expect(upstream).toHaveBeenCalledTimes(11);
    } finally {
      upstream.mockRestore();
      secretRepo.delete(db, secret.id);
      secretRepo.delete(db, next.id);
    }
  });

  it("asks ordered intake questions before chat and voice, then uses the verified resource and keeps answers out of model messages", async () => {
    const db = getDb();
    const previous = agentRegistryRepo.settings(db, restaurantBotId);
    const admin = { "X-Test-Role": "admin" };
    const headers = { Origin: origin };
    const path = `/__config/admin/agents/${restaurantBotId}/intake`;
    const draft = { enabled: true, intro: { en: "I’ll confirm your details." }, handoff: { en: "How can I help?" },
      verify_record: true, max_attempts: 2, questions: [
        { id: "policy", kind: "reference", prompt: { en: "What is your policy number?" } },
        { id: "phone", kind: "phone", prompt: { en: "What is your registered phone number?" } },
      ],
    };
    const send = (endpoint: string, body: object) => request(`${restaurantId}/${endpoint}`, { body, headers });
    const relayAuth = { Authorization: `Bearer ${process.env.ORCH_RELAY_TOKEN}` };
    let voiceId: string | undefined;
    try {
      agentRegistryRepo.saveSettings(db, restaurantBotId, { ...previous, intake: draft as NonNullable<typeof previous.intake> }, false);
      expect((await request(path, { method: "PUT", headers: admin, body: draft })).status).toBe(200);
      const cfg = (await request(`${restaurantId}/config`, { headers })).json();
      expect(cfg.opening).toEqual(["Hello", "I’ll confirm your details.", "What is your policy number?"]);
      expect(cfg.ask_language).toBe(false);
      expect((await send("chat", message)).json()).toMatchObject({ code: "INTAKE_REQUIRED" });
      clearCalls();
      const first = (await send("intake", { answer: "NH-204518" })).json();
      expect(first).toMatchObject({ status: "pending", message: "What is your registered phone number?" });
      expect((await send("chat", { ...message, intake_session: first.session_id })).status).toBe(409);
      const wrong = (await send("intake", { session_id: first.session_id, answer: "9810000001" })).json();
      expect(wrong.message).toContain("What is your policy number?");
      await send("intake", { session_id: first.session_id, answer: "NH-204518" });
      const complete = (await send("intake", { session_id: first.session_id, answer: "nine eight one zero zero zero zero zero zero zero" })).json();
      expect(complete).toMatchObject({ status: "complete", message: "Thank you. You’re verified. How can I help?" });
      expect(mocks.chat).not.toHaveBeenCalled();
      expect((await request(`${restaurantId}/chat`, { body: { ...message, intake_session: complete.session_id } })).status).toBe(409);
      expect((await send("chat", { ...message, intake_session: complete.session_id })).status).toBe(200);
      expect(modelTools().map(tool => tool.function.name)).toContain("bookings_cancel");
      expect(JSON.stringify(modelHistory())).not.toContain("NH-204518");
      expect(JSON.stringify(modelHistory())).not.toContain("9810000000");

      const relay = vi.fn().mockResolvedValue(Response.json({ sdp: "v=0", type: "answer" }));
      vi.stubGlobal("fetch", relay);
      clearCalls();
      const voice = await send("voice", { sdp: "v=0\r\nvalid-offer", type: "offer" });
      expect(voice.status).toBe(200);
      voiceId = voice.json().session_id as string;
      expect(JSON.parse(relay.mock.calls[0]?.[1].body)).toMatchObject({
        welcome: "Hello I’ll confirm your details. What is your policy number?", intake: true,
      });
      const internal = (action: string, body: object) => request(`internal/voice/${voiceId}/${action}`, { body, headers: relayAuth });
      expect((await internal("turn", message)).status).toBe(409);
      expect((await internal("intake", { answer: "N H - 204518." })).json().message).toBe("What is your registered phone number?");
      expect((await internal("intake", { answer: "98100 00000" })).json().status).toBe("complete");
      expect(mocks.chat).not.toHaveBeenCalled();
      expect((await internal("turn", message)).status).toBe(200);
      expect(modelTools().map(tool => tool.function.name)).toContain("bookings_cancel");
    } finally {
      if (voiceId) await request(`${restaurantId}/voice/${voiceId}`, { method: "DELETE", headers });
      vi.unstubAllGlobals();
      agentRegistryRepo.saveSettings(db, restaurantBotId, previous, false);
    }
  });

  it("ends chat and voice conversations on the goodbye phrases set in Behaviour, before the model", async () => {
    const db = getDb();
    const previous = agentRegistryRepo.settings(db, restaurantBotId);
    const bot = aiBotRepo.findById(db, restaurantBotId)!;
    const admin = { "X-Test-Role": "admin" };
    const headers = { Origin: origin };
    const endpoint = `/__config/admin/agents/${restaurantBotId}/behaviour`;
    const relayAuth = { Authorization: `Bearer ${process.env.ORCH_RELAY_TOKEN}` };
    const say = (text: string, before?: string) => ({ messages: [
      ...(before ? [{ from: "bot", to: "user", message: before }] : []), { from: "user", to: "bot", message: text }] });
    const chat = async (text: string, before?: string) => (await request(`${restaurantId}/chat`, { body: say(text, before), headers })).json();
    let voiceId: string | undefined;
    try {
      // Agents saved before the setting end on common goodbyes in both channels.
      expect((await request(endpoint, { headers: admin })).json().ending).toEqual({ chat: true, voice: true, common: true, phrases: [], goodbye: {} });
      clearCalls();
      const ended = await chat("Okay, I'm satisfied, let's end the chat.");
      expect(ended.ended).toBe(true);
      expect(ended.messages.at(-1)).toMatchObject({ from: "bot", message: "Thanks for getting in touch. Goodbye!" });
      expect((await chat("Thank you. Bye!")).ended).toBe(true);
      expect((await chat("No thanks", "Is there anything else I can help with?")).ended).toBe(true);
      expect(mocks.chat).not.toHaveBeenCalled();
      expect((await chat("No thanks")).ended).toBeUndefined();
      expect((await chat("Bye the way, are you open on Sunday?")).ended).toBeUndefined();
      expect(mocks.chat).toHaveBeenCalledTimes(2);

      // Custom phrases and closing message; chat off leaves chat to the model, voice still hangs up.
      const behaviour = { ...(previous.behaviour ?? { style: "", instructions: "", greeting: {}, ai_disclosure: {}, recording_disclosure: {} }),
        ending: { chat: false, voice: true, common: false, phrases: ["talk to you later", " "], goodbye: { en: "Bye from the restaurant." } } };
      const saved = await request(endpoint, { method: "PUT", headers: admin, body: { persona: bot.persona ?? "", rules: bot.rules ?? [], behaviour } });
      expect(saved.status).toBe(200);
      expect((await request(endpoint, { headers: admin })).json().ending).toEqual({
        chat: false, voice: true, common: false, phrases: ["talk to you later"], goodbye: { en: "Bye from the restaurant." },
      });
      // Older clients that don't send the setting keep it.
      const { ending: _omit, ...older } = behaviour;
      expect((await request(endpoint, { method: "PUT", headers: admin, body: { persona: bot.persona ?? "", rules: bot.rules ?? [], behaviour: older } })).status).toBe(200);
      expect((await request(endpoint, { headers: admin })).json().ending.phrases).toEqual(["talk to you later"]);
      expect((await request(endpoint, { method: "PUT", headers: admin,
        body: { persona: "", rules: [], behaviour: { ...behaviour, ending: { ...behaviour.ending, phrases: Array(51).fill("x").map((x, i) => x + i) } } } })).status).toBe(400);
      clearCalls();
      expect((await chat("Thanks, talk to you later")).ended).toBeUndefined();
      expect(mocks.chat).toHaveBeenCalledTimes(1);

      const relay = vi.fn().mockResolvedValue(Response.json({ sdp: "v=0", type: "answer" }));
      vi.stubGlobal("fetch", relay);
      voiceId = (await request(`${restaurantId}/voice`, { body: { sdp: "v=0\r\nvalid-offer", type: "offer" }, headers })).json().session_id as string;
      const turn = (text: string) => request(`internal/voice/${voiceId}/turn`, { body: say(text), headers: relayAuth });
      clearCalls();
      expect((await turn("Goodbye")).json().ended).toBeUndefined();
      expect((await turn("Okay. Talk to you later!")).json()).toEqual({ message: "Bye from the restaurant.", ended: true });
      expect(mocks.chat).toHaveBeenCalledTimes(1);
    } finally {
      if (voiceId) await request(`${restaurantId}/voice/${voiceId}`, { method: "DELETE", headers });
      vi.unstubAllGlobals();
      agentRegistryRepo.saveSettings(db, restaurantBotId, previous, false);
    }
  });

  it("ends intake on a goodbye in chat and voice", async () => {
    const db = getDb();
    const previous = agentRegistryRepo.settings(db, restaurantBotId);
    const headers = { Origin: origin };
    const relayAuth = { Authorization: `Bearer ${process.env.ORCH_RELAY_TOKEN}` };
    const intake = { enabled: true, intro: { en: "First, a question." }, handoff: { en: "How can I help?" }, verify_record: false, max_attempts: 2,
      questions: [{ id: "name", kind: "text", prompt: { en: "What is your name?" } }] };
    let voiceId: string | undefined;
    try {
      agentRegistryRepo.saveSettings(db, restaurantBotId, { ...previous, intake: intake as NonNullable<typeof previous.intake> }, false);
      const first = (await request(`${restaurantId}/intake`, { body: {}, headers })).json();
      const ended = (await request(`${restaurantId}/intake`, { body: { session_id: first.session_id, answer: "End the chat please" }, headers })).json();
      expect(ended).toMatchObject({ status: "ended", ended: true, message: "Thanks for getting in touch. Goodbye!" });
      expect((await request(`${restaurantId}/chat`, { body: { ...message, intake_session: first.session_id }, headers })).status).toBe(409);

      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ sdp: "v=0", type: "answer" })));
      voiceId = (await request(`${restaurantId}/voice`, { body: { sdp: "v=0\r\nvalid-offer", type: "offer" }, headers })).json().session_id as string;
      const answer = (await request(`internal/voice/${voiceId}/intake`, { body: { answer: "bye" }, headers: relayAuth })).json();
      expect(answer).toMatchObject({ status: "ended", ended: true });
    } finally {
      if (voiceId) await request(`${restaurantId}/voice/${voiceId}`, { method: "DELETE", headers });
      vi.unstubAllGlobals();
      agentRegistryRepo.saveSettings(db, restaurantBotId, previous, false);
    }
  });

  it("maps arbitrary typed intake fields to an agent verification source and reserves the source from model tool calling", async () => {
    const db = getDb();
    const previous = agentRegistryRepo.settings(db, restaurantBotId);
    const admin = { "X-Test-Role": "admin" };
    const path = `/__config/admin/agents/${restaurantBotId}`;
    const fields = (entries: Record<string, string>) => Object.entries(entries).map(([field_path, type]) => ({
      id: field_path, field_path, type, nullable: false, description: "", sort_order: 0,
    }));
    const source = endpointRepo.create(db, {
      app_id: bookingsAppId, name: "Verify booking inputs", method: "POST", path: "/verify-intake-mapped",
      request: { input_schema: fields({ customer_email: "string", party_size: "number", confirmed: "boolean" }) },
      output_schema: fields({ match: "boolean", booking_key: "string" }),
      upstream: { url: "http://localhost/verify-intake-mapped", body_passthrough: true },
    });
    refreshToolRegistry();
    const originalDeployment = agentRegistryRepo.deployment(db, restaurantId)!;
    const deployment = agentRegistryRepo.saveDeployment(db, restaurantBotId, {
      ...originalDeployment, verifier_endpoint_id: null,
    })!;
    const headers = { Origin: origin };
    const send = (endpoint: string, body: object) => request(`${deployment.id}/${endpoint}`, { body, headers });
    const draft = { enabled: true, intro: {}, handoff: {}, verify_record: true, max_attempts: 2, questions: [
      { id: "address", label: "Customer email", kind: "email", prompt: { en: "What is your email address?" } },
      { id: "size", label: "Guests", kind: "number", prompt: { en: "How many guests are on the reservation?" } },
      { id: "confirmation", label: "Confirmed", kind: "boolean", prompt: { en: "Did you confirm the reservation?" } },
    ], verification: {
      endpoint_id: source.id, verified_field: "match", resource_field: "booking_key",
      inputs: [
        { argument: "customer_email", question_id: "address" },
        { argument: "party_size", question_id: "size" },
        { argument: "confirmed", question_id: "confirmation" },
      ],
    } };
    try {
      expect((await request(`${path}/intake-sources`, { headers: admin })).json()).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: source.id, inputs: expect.arrayContaining([
          { name: "party_size", type: "number", required: true },
        ]) }),
      ]));
      expect((await request(`${path}/intake`, { headers: admin, method: "PUT",
        body: { ...draft, verification: { ...draft.verification, inputs: draft.verification.inputs.slice(1) } } })).status).toBe(400);
      expect((await request(`${path}/intake`, { headers: admin, method: "PUT", body: draft })).status).toBe(200);
      expect((await request(`${path}/tools`, { headers: admin })).json().map((tool: { id: string }) => tool.id)).not.toContain(source.id);
      expect((await request(`${deployment.id}/config`, { headers })).json()).toMatchObject({ intake_ready: true });
      clearCalls();
      const first = (await send("intake", { answer: "sample@example.test" })).json();
      expect(first.message).toBe("How many guests are on the reservation?");
      const second = (await send("intake", { answer: "four", session_id: first.session_id })).json();
      expect(second.message).toBe("Did you confirm the reservation?");
      expect((await send("intake", { answer: "No.", session_id: first.session_id })).json().status).toBe("complete");
      expect(JSON.parse(mocks.upstream.mock.calls[0]?.[4])).toEqual({ customer_email: "sample@example.test", party_size: 4, confirmed: false });
      expect(mocks.chat).not.toHaveBeenCalled();
      expect((await send("chat", { ...message, intake_session: first.session_id })).status).toBe(200);
      expect(modelTools().map(tool => tool.function.name)).toContain("bookings_cancel");
      expect(JSON.stringify(modelHistory())).not.toContain("sample@example.test");
    } finally {
      agentRegistryRepo.saveSettings(db, restaurantBotId, previous, false);
      agentRegistryRepo.deleteDeployment(db, restaurantBotId, deployment.id);
      endpointRepo.delete(db, source.id);
      refreshToolRegistry();
    }
  });

  it("publishes default widget appearance settings and preserves them on updates from older clients", async () => {
    const db = getDb();
    const admin = { "X-Test-Role": "admin" };
    const base = `/__config/admin/agents/${restaurantBotId}/deployments`;
    const initial = { ...agentRegistryRepo.deployment(db, restaurantId)!, name: "Widget appearance test" };
    const appearance = {
      widget_title: "Isha", widget_subtitle: "AI assistant · Health Insurance",
      widget_launcher_text: "Talk to Isha", widget_theme: "light",
    };
    const create = await request(base, { headers: admin, body: { ...initial, ...appearance } });
    expect(create.status).toBe(201);
    const id = create.json().id;
    const endpoint = `${base}/${id}`;
    const getConfig = () => request(`${id}/config`, { headers: { Origin: origin } });
    try {
      expect((await getConfig()).json()).toMatchObject({ ...appearance, widget_design: null, chat: true, voice: true });
      expect((await request(endpoint, { method: "PUT", headers: admin, body: initial })).status).toBe(200);
      expect((await getConfig()).json()).toMatchObject(appearance);
      const invalid = await request(endpoint, { method: "PUT", headers: admin, body: { ...initial, widget_theme: "custom" } });
      expect(invalid.status).toBe(400);
      const cleared = await request(endpoint, { method: "PUT", headers: admin, body: { ...initial, widget_title: "", widget_subtitle: "" } });
      expect(cleared.status).toBe(200);
      expect((await getConfig()).json()).toMatchObject({ ...appearance, widget_title: initial.name, widget_subtitle: "" });
      // The expand button: on by default, and turning it off is kept on later updates.
      expect((await getConfig()).json()).toMatchObject({ widget_expand: true });
      const expand = { widget_expand: false };
      expect((await request(endpoint, { method: "PUT", headers: admin, body: { ...initial, ...expand } })).status).toBe(200);
      expect((await request(endpoint, { method: "PUT", headers: admin, body: initial })).status).toBe(200);
      expect((await getConfig()).json()).toMatchObject(expand);
      expect((await request(endpoint, { method: "PUT", headers: admin, body: { ...initial, widget_expand: "yes" } })).status).toBe(400);
    } finally { agentRegistryRepo.deleteDeployment(db, restaurantBotId, id); }
  });

  it("previews and publishes a validated widget design without changing the embed or clearing access grants", async () => {
    const admin = { "X-Test-Role": "admin" };
    const registry = "/__config/admin/agents";
    const endpoint = `${registry}/${restaurantBotId}/deployments/${restaurantId}`;
    const getConfig = () => request(`${restaurantId}/config`, { headers: { Origin: origin } });
    const starter = await request(`${registry}/widget-template`, { headers: admin });
    const design = starter.json();
    design.html = design.html.replace('<header class="widget-header">', '<header class="widget-header"><span>Custom layout</span>');
    design.css += "\n.widget-header{border-radius:4px}";
    expect((await request(`${registry}/widget-preview`, { body: design, headers: admin })).json()).toEqual(design);
    // Live captions: an optional container slot, inside the panel only.
    const captioned = { ...design, html: design.html.replace('<div data-widget="messages"></div>',
      '<div data-widget="messages"></div><div data-widget="captions"></div>') };
    expect((await request(`${registry}/widget-preview`, { body: captioned, headers: admin })).json()).toEqual(captioned);
    for (const html of [design.html + '<div data-widget="captions"></div>',
      design.html.replace('<div data-widget="messages"></div>', '<div data-widget="messages"></div><img data-widget="captions">')]) {
      expect((await request(`${registry}/widget-preview`, { body: { ...design, html }, headers: admin })).status).toBe(400);
    }
    expect((await getConfig()).json().widget_design).toBeNull();
    expect((await request(`${endpoint}/widget-design`, {
      method: "PUT", body: { design }, headers: { "X-Test-Role": "viewer" },
    })).status).toBe(403);
    const { token } = agentRegistryRepo.mintGrant(getDb(), restaurantId, origin, "verification", "custom-widget-record");
    for (const markup of [
      '<script>alert(1)</script>', '<img src="https://example.com/image.png">', '<span onclick="alert(1)">label</span>',
      '<div data-widget="messages"></div>', '<iframe srcdoc="<p>external</p>"></iframe>', '<a href="https://example.com/">link</a>',
    ]) {
      const invalid = { ...design, html: design.html + markup };
      expect((await request(`${endpoint}/widget-design`, { method: "PUT", body: { design: invalid }, headers: admin })).status).toBe(400);
    }
    const saved = await request(`${endpoint}/widget-design`, { method: "PUT", body: { design }, headers: admin });
    expect(saved.status).toBe(200);
    expect(saved.json()).toMatchObject({ id: restaurantId, widget_design: design });
    expect((await getConfig()).json().widget_design).toEqual(design);
    expect(agentRegistryRepo.grant(getDb(), restaurantId, origin, "verification", token)).toMatchObject({ subject: "custom-widget-record" });
    expect((await request(restaurantId + "/config", { headers: { Origin: partner } })).status).toBe(403);
    const update = await request(endpoint, { method: "PUT", body: saved.json(), headers: admin });
    expect(update.status).toBe(200);
    expect((await getConfig()).json().widget_design).toEqual(design);
    const reset = await request(`${endpoint}/widget-design`, { method: "PUT", body: { design: null }, headers: admin });
    expect(reset.status).toBe(200);
    expect((await getConfig()).json().widget_design).toBeNull();
    // The default widget keeps the custom design for switching back, and visitors never get it.
    expect(reset.json()).toMatchObject({ widget_design: null, saved_widget_design: design });
    expect((await getConfig()).json()).not.toHaveProperty("saved_widget_design");
    const resaved = await request(endpoint, { method: "PUT", body: reset.json(), headers: admin });
    expect(resaved.json()).toMatchObject({ widget_design: null, saved_widget_design: design });
    // Saving the default widget with a design being edited keeps that one instead.
    const edited = { ...design, css: design.css + "\n.extra{color:red}" };
    const kept = await request(`${endpoint}/widget-design`, { method: "PUT", body: { design: null, keep: edited }, headers: admin });
    expect(kept.json().saved_widget_design.css).toContain(".extra");
    expect((await getConfig()).json().widget_design).toBeNull();
  });

  it("keeps Creatives templates: built-in and your own, rendered for scripts by code name", async () => {
    const path = "/__config/admin/creatives";
    const admin = { "X-Test-Role": "admin" };
    expect((await request(path)).status).toBe(401);
    expect((await request(path, { headers: { "X-Test-Role": "viewer" } })).status).toBe(403);
    const list = (await request(path, { headers: admin })).json();
    expect(list.map((t: { slug: string }) => t.slug)).toEqual(expect.arrayContaining(["pulse", "concierge", "starter", "sign-in-code", "welcome"]));
    expect((await request(`${path}?kind=widget`, { headers: admin })).json().every((t: { kind: string }) => t.kind === "widget")).toBe(true);
    const welcome = (await request(`${path}/builtin:welcome`, { headers: admin })).json();
    expect(welcome).toMatchObject({ builtin: true, kind: "email", placeholders: expect.arrayContaining(["name", "action_url"]) });
    expect((await request(`${path}/builtin:welcome`, { method: "PUT", body: welcome, headers: admin })).status).toBe(403);
    expect((await request(path, { method: "POST", body: { ...welcome, slug: "welcome" }, headers: admin })).status).toBe(400);

    const content = { subject: "Order {{order}} shipped", html: "<p>Hi {{name}}, order {{order}} is on its way.</p>", css: "", text: "" };
    const created = await request(path, { method: "POST", body: { kind: "email", name: "Shipped", slug: "order-shipped", content }, headers: admin });
    expect(created.status).toBe(201);
    expect(created.json()).toMatchObject({ builtin: false, slug: "order-shipped", placeholders: ["order", "name"] });
    expect((await request(path, { method: "POST", body: { kind: "email", name: "Again", slug: "order-shipped", content }, headers: admin })).status).toBe(409);
    expect((await request(path, { method: "POST", body: { kind: "email", name: "Bad", slug: "bad", content: { ...content, html: "<script>x</script>" } },
      headers: admin })).status).toBe(400);
    const id = created.json().id;
    const updated = await request(`${path}/${id}`, { method: "PUT", body: { name: "Order shipped", slug: "order-shipped", content: { ...content, css: "p{margin:0}" } }, headers: admin });
    expect(updated.json()).toMatchObject({ name: "Order shipped", content: { css: "p{margin:0}" } });

    // Endpoint scripts render it by its code name.
    const { scriptTemplates } = await import("../../creatives/templates.js");
    const email = scriptTemplates().render("order-shipped", { name: "Asha", order: "A-17" });
    expect(email).toMatchObject({ subject: "Order A-17 shipped", text: "Hi Asha, order A-17 is on its way." });
    expect(email.html).toContain("<style>p{margin:0}</style>");
    expect(scriptTemplates().render("pulse")).toHaveProperty("css");
    expect(() => scriptTemplates().render("nope")).toThrow("No template");

    const preview = await request(`${path}/render`, { method: "POST", body: { content, values: { name: "<b>", order: 1 } }, headers: admin });
    expect(preview.json().html).toContain("Hi &#60;b&#62;");
    expect((await request(`${path}/${id}`, { method: "DELETE", headers: admin })).status).toBe(204);
    expect((await request(`${path}/${id}`, { headers: admin })).status).toBe(404);
  });

  it("summarizes workspace traffic and actionable alerts within existing dashboard permissions", async () => {
    const path = "/__config/overview";
    const headers = { "X-Test-Role": "admin" };
    expect((await request(path)).status).toBe(401);
    const before = await request(path, { headers });
    expect(before.status).toBe(200);
    expect(before.headers["cache-control"]).toBe("no-store");
    const baseline = before.json();
    expect(baseline.snapshot).toMatchObject({ active_apps: expect.any(Number), active_agents: 2, active_deployments: 2 });
    expect(baseline.can_create_agent).toBe(true);

    const db = getDb();
    const settings = agentRegistryRepo.settings(db, restaurantBotId);
    agentRegistryRepo.saveSettings(db, restaurantBotId, { ...settings, voice: null }, false);
    try {
      for (let index = 0; index < 3; index++) {
        const trace = new ActivityTrace();
        trace.start("upstream")("error");
        recordActivity(db, {
          kind: "api", status: 502, target: "GET /availability", outcome: "error", duration_ms: 30,
          source: "client", app_id: bookingsAppId,
        }, trace);
      }
      recordActivity(db, { kind: "api", status: 401, target: "GET /availability", outcome: "error", duration_ms: 20, source: "client" });
      recordActivity(db, { kind: "api", status: 200, target: "POST WebRTC offer", outcome: "ok", duration_ms: 45, source: "browser" });
      recordActivity(db, { kind: "agent", target: "chat", outcome: "ok", duration_ms: 25, source: "browser", question: "Private test transcript" });
      recordActivity(db, { kind: "agent", target: "voice", outcome: "error", duration_ms: 35, source: "relay" });

      const result = (await request(path, { headers })).json();
      const { totals } = result.activity;
      expect(totals.api_requests - baseline.activity.totals.api_requests).toBe(4);
      expect(totals.chat_turns - baseline.activity.totals.chat_turns).toBe(1);
      expect(totals.voice_sessions - baseline.activity.totals.voice_sessions).toBe(1);
      expect(totals.failed - baseline.activity.totals.failed).toBe(4);
      expect(result.activity.trend.reduce((sum: number, row: { failed: number }) => sum + row.failed, 0)).toBe(totals.failed);
      expect(result.attention).toEqual(expect.arrayContaining([
        expect.objectContaining({ title: "License expires soon", href: "/settings/license" }),
        expect.objectContaining({ title: "Restaurant needs voice setup", href: `/bots/${restaurantBotId}?tab=voice` }),
        expect.objectContaining({ title: "Bookings has repeated upstream failures", href: "/activity?kind=api&q=Bookings" }),
      ]));
      expect(JSON.stringify(result)).not.toContain("Private test transcript");

      const viewer = await request(path, { headers: { "X-Test-Role": "viewer" } });
      expect(viewer.status).toBe(200);
      expect(viewer.json()).toEqual({
        snapshot: { active_apps: baseline.snapshot.active_apps }, activity: null, attention: null, can_create_agent: false,
      });
    } finally { agentRegistryRepo.saveSettings(db, restaurantBotId, settings, false); }
  });

  it("verifies signed JSON files and applies their service entitlements", async () => {
    const path = "/__config/admin/license";
    const headers = { "X-Test-Role": "admin" };
    const upload = (file: unknown) => request(path, { method: "PUT", headers, body: { file } });
    expect((await upload("invalid JSON")).status).toBe(400);
    const token = await new SignJWT({ plan: "Voice only", features: ["browser_voice"], limits: {}, gateway_enabled: false })
      .setProtectedHeader({ alg: "RS256" }).setIssuer("aplomb-licensing").setAudience("aplomb-self-hosted")
      .setSubject(installationId).setJti("voice-only").setExpirationTime("1h").sign(keys.privateKey);
    expect((await upload(JSON.stringify({ format: "unknown", token }))).status).toBe(400);
    try {
      const installed = await upload(JSON.stringify({ format: "aplomb-license/v1", token }));
      expect(installed.json()).toMatchObject({ gateway_enabled: false, features: ["browser_voice"] });
      expect((await request("/bookings/availability")).json().code).toBe("LICENSE_REQUIRED");
      expect((await request(`${restaurantId}/config`)).json()).toMatchObject({ chat: false, voice: true });
    } finally { await importInstallationLicense(await issueLicense()); }
  });

  it("rejects licenses for other installations and enforces disabled features and monthly quotas", async () => {
    await expect(importInstallationLicense(await issueLicense(["agent_chat"], { agent_turns: 1, browser_voice_minutes: 0 }, "wrong-install")))
      .rejects.toThrow(/different installation/);
    await importInstallationLicense(await issueLicense(["agent_chat"], { agent_turns: 0, browser_voice_minutes: 0 }));
    expect((await request(`${restaurantId}/chat`, { body: message })).json().code).toBe("MONTHLY_LIMIT_REACHED");
    expect((await request(`${restaurantId}/voice`, { body: { type: "offer", sdp: "v=0" } })).status).toBe(404);
    expect((await request(`${restaurantId}/config`)).json()).toMatchObject({ chat: true, voice: false });
  });
});
