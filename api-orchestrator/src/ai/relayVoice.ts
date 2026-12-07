import { configuredLanguages, normalizeVoice, voiceForChannel, type VoiceChannel, type VoiceProfile } from "./agentVoiceSettings.js";
import { loggedFetch } from "../logging/capture.js";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, gt, lte } from "drizzle-orm";
import { config } from "../config/appConfig.js";
import { isHostAllowedForOrg } from "../cache/allowlistCache.js";
import { getDb } from "../db/client.js";
import { ai_deployment_grants, ai_voice_sessions } from "../db/schema.js";
import { agentRegistryRepo, type AgentSettings } from "../db/repos/agentRegistryRepo.js";
import { resolveSecret } from "../secrets/resolver.js";
import { meterUsage, usagePeriod } from "../licensing/entitlements.js";

export const SPEECH_DRIVERS = {
  stt: ["openai_stt", "deepgram", "whisper"],
  tts: ["openai_tts", "cartesia", "elevenlabs", "deepgram_tts", "kokoro"],
} as const;
export const LOCAL_SPEECH_DRIVERS = new Set<string>(["whisper", "kokoro"]);

export function relayConfigured() {
  if (config.relay.token.length < 32) return false;
  try {
    const address = new URL(config.relay.url);
    return ["http:", "https:"].includes(address.protocol) && !address.username && !address.password;
  } catch { return false; }
}

export function authenticRelay(authorization: string | undefined) {
  if (config.relay.token.length < 32) return false;
  const expected = Buffer.from(`Bearer ${config.relay.token}`);
  const input = Buffer.from(authorization ?? "");
  return input.length === expected.length && timingSafeEqual(expected, input);
}

export function browserIceServers(): unknown[] {
  try {
    const servers: unknown = JSON.parse(config.relay.iceServers);
    return Array.isArray(servers) ? servers : [];
  } catch { return []; }
}

export async function relayRequest(path: string, method: "POST" | "DELETE", body?: object, timeoutMs = 15_000) {
  if (!relayConfigured()) throw new Error("Relay voice is unavailable.");
  return loggedFetch("relay", config.relay.url.replace(/\/+$/, "") + path, {
    method,
    headers: { Authorization: `Bearer ${config.relay.token}`, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
}

type SpeechConfig = Pick<NonNullable<ReturnType<typeof agentRegistryRepo.speechProvider>>, "name" | "kind" | "driver" | "model" | "base_url" | "secret_id">;

export function relaySpeechChoice(provider: SpeechConfig) {
  const driver = provider.driver || (provider.kind === "stt" ? "openai_stt" : "openai_tts");
  if (!(SPEECH_DRIVERS[provider.kind] as readonly string[]).includes(driver)) throw new Error("Speech provider is unavailable.");
  const custom = driver === "openai_stt" || driver === "openai_tts";
  if (custom && !isHostAllowedForOrg(provider.base_url, "")) throw new Error("Add the speech provider's hostname to Host Allowlist.");
  return {
    kind: driver, model: provider.model, label: provider.name,
    base_url: custom ? provider.base_url : null,
    api_key: provider.secret_id ? resolveSecret(provider.secret_id) : null,
  };
}

function providerForVoice(profile: VoiceProfile, providers: NonNullable<ReturnType<typeof agentRegistryRepo.speechProvider>>[]) {
  const stt = providers.find(provider => provider.id === profile.stt.provider_id && provider.kind === "stt" && provider.is_active);
  const tts = providers.find(provider => provider.id === profile.tts.provider_id && provider.kind === "tts" && provider.is_active);
  if (!stt || !tts || !profile.tts.voice) return;
  const auraLanguage = tts.driver === "deepgram_tts" ? /-(en|es)$/.exec(profile.tts.voice)?.[1] : undefined;
  if (auraLanguage && auraLanguage !== profile.stt.locale.split("-")[0]) return;
  if ([stt, tts].some(provider => provider.base_url && !isHostAllowedForOrg(provider.base_url, ""))) return;
  return { stt, tts };
}

/** The languages a call can be spoken in, with each one's providers and voice; phone calls use the phone version. */
export function voiceRoutes(settings: AgentSettings, channel: VoiceChannel = "browser") {
  const languages = configuredLanguages(settings);
  if (!settings.voice) return { languages, voice: null, options: [], default: null };
  const voice = voiceForChannel(normalizeVoice(settings.voice, languages), channel);
  const providers = agentRegistryRepo.speechProviders(getDb());
  const options = languages.options.flatMap(code => {
    const profile = voice.profiles[code];
    const available = profile && providerForVoice(profile, providers);
    return available ? [{ code, profile, ...available }] : [];
  });
  const primary = voice.default_language ?? languages.default;
  return { languages, voice, options, default: options.find(option => option.code === primary)?.code ?? null };
}

export function relaySpeechSettings(routes: ReturnType<typeof voiceRoutes>, route: ReturnType<typeof voiceRoutes>["options"][number]) {
  const voice = routes.voice!;
  const { profile } = route;
  return {
    stt: relaySpeechChoice({ ...route.stt, model: profile.stt.model || route.stt.model }),
    tts: relaySpeechChoice({ ...route.tts, model: profile.tts.model || route.tts.model }),
    voice: profile.tts.voice, language: route.code, recognition_locale: profile.stt.locale,
    keywords: profile.stt.keywords, rate: profile.tts.rate,
    listening: voice.listening,
    waiting: {
      ...voice.waiting,
      style: undefined,  // the orchestrator applies it (see holdingLine); the relay's settings don't have it
      phrases: Object.fromEntries(Object.entries(voice.waiting.phrases).map(([stage, translations]) => [
        stage, Object.fromEntries(Object.entries(translations).map(([language, phrase]) => [language, [phrase]])),
      ])),
    },
    idle: voice.idle, pronunciations: voice.pronunciations,
  };
}

const sessionLifetime = 20 * 60_000;
export type VoiceSession = typeof ai_voice_sessions.$inferSelect;
type VoiceSessionInput = Pick<VoiceSession, "deployment_id" | "origin" | "app_session_id" | "verification_hash"> & { language?: string };

export function createVoiceSession(input: VoiceSessionInput) {
  const now = Date.now();
  const db = getDb();
  db.delete(ai_voice_sessions).where(lte(ai_voice_sessions.expires_at, now)).run();
  return db.insert(ai_voice_sessions)
    .values({ ...input, id: randomBytes(24).toString("base64url"), expires_at: now + sessionLifetime })
    .returning().get();
}

export function findVoiceSession(id: string) {
  if (!/^[\w-]{32}$/.test(id)) return undefined;
  return getDb().select().from(ai_voice_sessions).where(and(
    eq(ai_voice_sessions.id, id), gt(ai_voice_sessions.expires_at, Date.now()),
  )).get();
}

/** The language the caller chose when the agent asked (see languageChoice.ts): later turns are in it. */
export function setVoiceSessionLanguage(id: string, language: string) {
  getDb().update(ai_voice_sessions).set({ language }).where(eq(ai_voice_sessions.id, id)).run();
}

export function endVoiceSession(id: string) {
  getDb().delete(ai_voice_sessions).where(eq(ai_voice_sessions.id, id)).run();
}

export function verifiedVoiceResource(session: VoiceSession) {
  if (!session.verification_hash) return undefined;
  return getDb().select({ subject: ai_deployment_grants.subject }).from(ai_deployment_grants).where(and(
    eq(ai_deployment_grants.token_hash, session.verification_hash),
    eq(ai_deployment_grants.deployment_id, session.deployment_id),
    eq(ai_deployment_grants.origin, session.origin),
    eq(ai_deployment_grants.kind, "verification"),
    gt(ai_deployment_grants.expires_at, Date.now()),
  )).get()?.subject;
}

export function chargeVoiceSession(id: string) {
  return getDb().transaction(tx => {
    const session = tx.select().from(ai_voice_sessions).where(eq(ai_voice_sessions.id, id)).get();
    const now = Date.now();
    if (!session || session.expires_at <= now) return false;
    const period = usagePeriod(now);
    const start = session.started_at ?? now;
    const startOfMonth = Date.parse(`${period}-01T00:00:00Z`);
    const minutes = Math.floor((now - Math.max(start, startOfMonth)) / 60_000) + 1;
    const alreadyCharged = session.usage_period === period ? session.charged_minutes : 0;
    if (minutes <= alreadyCharged) return true;
    if (!meterUsage(tx, "browser_voice_minutes", minutes - alreadyCharged, period)) return false;
    tx.update(ai_voice_sessions).set({ started_at: start, usage_period: period, charged_minutes: minutes })
      .where(eq(ai_voice_sessions.id, id)).run();
    return true;
  });
}
