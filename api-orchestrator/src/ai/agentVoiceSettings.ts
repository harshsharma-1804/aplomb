import { parseEndingPhrases, type ConversationEnding } from "./conversationEnding.js";
import { autoTranslation } from "./autoTranslate.js";

export type LanguageSettings = { options: string[]; default: string };
export type LocalizedText = Record<string, string>;
export type AgentBehaviour = {
  style: string;
  instructions: string;
  greeting: LocalizedText;
  ai_disclosure: LocalizedText;
  recording_disclosure: LocalizedText;
  ending?: ConversationEnding;
};
export type VoiceProfile = {
  stt: { provider_id: string; model: string; locale: string; keywords: string[] };
  tts: { provider_id: string; model: string; voice: string; rate: number };
};
export type VoiceTuning = {
  sensitivity: "low" | "normal" | "high";
  interruptionMinWords: number;
  pushToTalk: "off" | "optional" | "required";
  /** How long the caller may pause before their turn ends; unset uses the call runtime's default (1.2 s). */
  pauseMs?: number;
  vad: { minVolume?: number; confidence?: number; startSecs?: number };
};
export type CallFlow = {
  waiting: {
    enabled: boolean; firstAfterMs: number; stillAfterMs: number; apologyEveryMs: number;
    /** adaptive (the default): a quick varied filler first, then lines the agent writes about what the caller asked,
     * these phrases standing in when those aren't ready. fixed: always these phrases. */
    style?: "adaptive" | "fixed";
    phrases: { first: LocalizedText; still: LocalizedText; apology: LocalizedText };
  };
  idle: { enabled: boolean; afterMs: number; checkIns: number; endCall: boolean };
};
export type Pronunciation = { word: string; sayAs: string };
export type VoiceSettings = {
  profiles: Record<string, VoiceProfile>;
  default_language: string | null;
  listening: VoiceTuning;
  waiting: CallFlow["waiting"];
  idle: CallFlow["idle"];
  pronunciations: Pronunciation[];
  /** Phone calls: a language listed here has its own providers and voice, otherwise it uses the browser's; listening
   * likewise. Pronunciations and the call flow are shared. */
  phone?: PhoneVoice;
};
export type PhoneVoice = { profiles: Record<string, VoiceProfile>; listening?: VoiceTuning };
export type VoiceChannel = "browser" | "phone";
export type LegacyVoice = { stt_id: string; tts_id: string; voice: string; language?: string };

export const defaultListening: VoiceTuning = { sensitivity: "normal", interruptionMinWords: 2, pushToTalk: "off", vad: {} };
// Existing deployments opt into the new call prompts from the editor.
export const defaultWaiting: CallFlow["waiting"] = {
  enabled: false, firstAfterMs: 1200, stillAfterMs: 8000, apologyEveryMs: 15000, phrases: { first: {}, still: {}, apology: {} },
};
export const defaultIdle: CallFlow["idle"] = { enabled: false, afterMs: 8000, checkIns: 2, endCall: true };
export const defaultBehaviour: AgentBehaviour = { style: "", instructions: "", greeting: {}, ai_disclosure: {}, recording_disclosure: {} };

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Enter valid agent settings.");
  return value as Record<string, unknown>;
}
function trimmed(value: unknown, max: number) {
  if (typeof value !== "string" || value.length > max || value.includes("\0")) throw new Error("One of the settings contains invalid text.");
  return value.trim();
}
function number(value: unknown, min: number, max: number, integer = false) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new Error("One of the settings is outside its supported range.");
  }
  return value;
}
function oneOf<T extends string>(value: unknown, options: readonly T[]): T {
  const match = options.find(option => value === option);
  if (!match) throw new Error("Select a supported setting.");
  return match;
}
function boolean(value: unknown) {
  if (typeof value !== "boolean") throw new Error("Select whether this setting is enabled.");
  return value;
}
export function languageCode(value: unknown) {
  if (typeof value !== "string" || !/^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,2}$/i.test(value)) return;
  try { return Intl.getCanonicalLocales(value)[0]; } catch { /* Reject an invalid locale. */ }
}
function requireLanguage(value: unknown) {
  const code = languageCode(value);
  if (!code) throw new Error("Select a valid language code.");
  return code;
}

export function parseLanguages(input: unknown): LanguageSettings {
  const { options, default: primary } = record(input);
  if (!Array.isArray(options) || !options.length || options.length > 15) throw new Error("Select between 1 and 15 languages.");
  const codes = [...new Set(options.map(requireLanguage))];
  const selected = requireLanguage(primary);
  if (!codes.includes(selected)) throw new Error("Select a default language from the agent’s languages.");
  return { options: codes, default: selected };
}

function localized(input: unknown, max: number): LocalizedText {
  const entries = Object.entries(record(input));
  if (entries.length > 15) throw new Error("Use at most 15 language variants.");
  return Object.fromEntries(entries.map(([code, value]) => [requireLanguage(code), trimmed(value, max)] as const).filter(([, value]) => value));
}
export function parseBehaviour(input: unknown): AgentBehaviour {
  const v = record(input);
  return {
    style: trimmed(v.style, 500), instructions: trimmed(v.instructions, 5000),
    greeting: localized(v.greeting, 280), ai_disclosure: localized(v.ai_disclosure, 280),
    recording_disclosure: localized(v.recording_disclosure, 280),
    ...(v.ending === undefined ? {} : { ending: parseEnding(v.ending) }),
  };
}

function parseEnding(input: unknown): ConversationEnding {
  const v = record(input);
  return {
    chat: boolean(v.chat), voice: boolean(v.voice), common: boolean(v.common),
    phrases: parseEndingPhrases(v.phrases), goodbye: localized(v.goodbye, 280),
  };
}

/** A text in `language`: its own translation, else the automatic one (autoTranslate.ts), else the `fallback` language's. */
export function localizedText(phrases: LocalizedText | undefined, language: string, fallback?: string) {
  const own = phrases?.[language] || phrases?.[language.split("-")[0]!];
  if (own) return own;
  const source = fallback ? phrases?.[fallback] : undefined;
  return (source && autoTranslation(source, language)) || source || "";
}

export function configuredLanguages(settings: { languages?: LanguageSettings; voice: VoiceSettings | LegacyVoice | null }): LanguageSettings {
  if (settings.languages) return settings.languages;
  const legacy = settings.voice && "language" in settings.voice ? languageCode(settings.voice.language) : undefined;
  const language = legacy || "en";
  return { options: [language], default: language };
}

export function normalizeVoice(input: VoiceSettings | LegacyVoice, languages: LanguageSettings): VoiceSettings {
  if ("profiles" in input) return input;
  const language = languageCode(input.language) ?? languages.default;
  const profile: VoiceProfile = {
    stt: { provider_id: input.stt_id, locale: language, model: "", keywords: [] },
    tts: { provider_id: input.tts_id, model: "", voice: input.voice, rate: 1 },
  };
  return {
    profiles: { [language]: profile }, default_language: null,
    listening: { ...defaultListening, vad: {} },
    waiting: { ...defaultWaiting, phrases: { first: {}, still: {}, apology: {} } },
    idle: { ...defaultIdle }, pronunciations: [],
  };
}

export function parseVoice(input: unknown, providerKind: (id: string) => string | undefined): VoiceSettings | LegacyVoice | null {
  if (input === null) return null;
  const v = record(input);
  function provider(value: unknown, kind: string) {
    const id = trimmed(value, 100);
    if (id && providerKind(id) !== kind) throw new Error("Select an existing speech provider of the right type.");
    return id;
  }
  if (v.profiles === undefined) {
    const stt_id = provider(v.stt_id, "stt"), tts_id = provider(v.tts_id, "tts"), voice = trimmed(v.voice, 150);
    if (!stt_id || !tts_id || !voice) throw new Error("Select STT and TTS providers and enter a voice.");
    return { stt_id, tts_id, voice, language: requireLanguage(v.language || "en") };
  }
  const settings = parseProfiles(v.profiles, provider);
  const waiting = record(v.waiting), phrases = record(waiting.phrases), idle = record(v.idle);
  const first = number(waiting.firstAfterMs, 300, 10000, true), still = number(waiting.stillAfterMs, 2000, 60000, true);
  if (waiting.enabled && still <= first) throw new Error("The second holding message must play after the first one.");
  return {
    profiles: settings, default_language: v.default_language === null ? null : requireLanguage(v.default_language),
    listening: parseListening(v.listening),
    waiting: {
      enabled: boolean(waiting.enabled), firstAfterMs: first, stillAfterMs: still,
      apologyEveryMs: number(waiting.apologyEveryMs, 5000, 120000, true),
      style: oneOf(waiting.style ?? "adaptive", ["adaptive", "fixed"] as const),
      phrases: { first: localized(phrases.first, 280), still: localized(phrases.still, 280), apology: localized(phrases.apology, 280) },
    },
    idle: { enabled: boolean(idle.enabled), afterMs: number(idle.afterMs, 3000, 60000, true),
      checkIns: number(idle.checkIns, 1, 3, true), endCall: boolean(idle.endCall) },
    pronunciations: parsePronunciations(v.pronunciations),
    ...(v.phone === undefined || v.phone === null ? {} : { phone: parsePhone(v.phone, provider) }),
  };
}

function parseProfiles(input: unknown, provider: (value: unknown, kind: string) => string) {
  const profiles = Object.entries(record(input));
  if (profiles.length > 15) throw new Error("Configure at most 15 voice languages.");
  const settings: Record<string, VoiceProfile> = {};
  for (const [language, value] of profiles) {
    const code = requireLanguage(language);
    const { stt: rawStt, tts: rawTts } = record(value);
    const stt = record(rawStt);
    const tts = record(rawTts);
    if (!Array.isArray(stt.keywords) || stt.keywords.length > 100) throw new Error("Enter up to 100 recognition keywords.");
    const locale = requireLanguage(stt.locale);
    if (code.split("-")[0] !== locale.split("-")[0]) throw new Error("The recognition locale must match the profile language.");
    settings[code] = {
      stt: { provider_id: provider(stt.provider_id, "stt"), model: trimmed(stt.model, 120),
        locale, keywords: [...new Set(stt.keywords.map(item => trimmed(item, 100)).filter(Boolean))] },
      tts: { provider_id: provider(tts.provider_id, "tts"), model: trimmed(tts.model, 120),
        voice: trimmed(tts.voice, 150), rate: number(tts.rate, 0.5, 2) },
    };
  }
  return settings;
}

function parseListening(input: unknown): VoiceTuning {
  const listening = record(input), vad = record(listening.vad);
  return {
    sensitivity: oneOf(listening.sensitivity, ["low", "normal", "high"]),
    interruptionMinWords: number(listening.interruptionMinWords, 1, 10, true),
    pushToTalk: oneOf(listening.pushToTalk, ["off", "optional", "required"]),
    ...(listening.pauseMs === undefined ? {} : { pauseMs: number(listening.pauseMs, 300, 5000, true) }),
    vad: {
      ...(vad.minVolume === undefined ? {} : { minVolume: number(vad.minVolume, 0.3, 0.95) }),
      ...(vad.confidence === undefined ? {} : { confidence: number(vad.confidence, 0.3, 0.99) }),
      ...(vad.startSecs === undefined ? {} : { startSecs: number(vad.startSecs, 0.1, 1) }),
    },
  };
}

function parsePhone(input: unknown, provider: (value: unknown, kind: string) => string): PhoneVoice {
  const phone = record(input);
  const listening = phone.listening === undefined || phone.listening === null ? undefined : parseListening(phone.listening);
  return {
    profiles: parseProfiles(phone.profiles ?? {}, provider),
    // A phone has no push-to-talk button.
    ...(listening ? { listening: { ...listening, pushToTalk: "off" as const } } : {}),
  };
}

/** The settings a call on this channel uses: phone calls take the phone version where one is set. */
export function voiceForChannel(voice: VoiceSettings, channel: VoiceChannel): VoiceSettings {
  if (channel === "browser") return voice;
  return {
    ...voice,
    profiles: { ...voice.profiles, ...voice.phone?.profiles },
    listening: { ...(voice.phone?.listening ?? voice.listening), pushToTalk: "off" },  // a phone has no button to hold
  };
}

export function parsePronunciations(value: unknown): Pronunciation[] {
  if (!Array.isArray(value) || value.length > 100) throw new Error("Add up to 100 pronunciations.");
  return value.map(entry => {
    const { word, sayAs } = record(entry);
    return { word: trimmed(word, 80), sayAs: trimmed(sayAs, 120) };
  }).filter(entry => entry.word && entry.sayAs);
}
