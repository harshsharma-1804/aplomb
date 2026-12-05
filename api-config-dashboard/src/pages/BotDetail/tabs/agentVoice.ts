import type { AgentSettings, VoiceProfile, VoiceSettings } from "../../../api/agents";

export const languageChoices = [
  "en", "en-AU", "en-GB", "en-IN", "en-US", "ar", "bn", "de", "es", "es-MX", "fr", "fr-CA",
  "gu", "hi", "id", "it", "ja", "kn", "ko", "ml", "mr", "nl", "pa", "pl", "pt", "pt-BR",
  "ru", "sv", "ta", "te", "th", "tr", "uk", "ur", "vi", "yue", "zh", "zh-Hant",
];

const names = new Intl.DisplayNames(["en"], { type: "language" });
export function languageName(code: string) {
  try { return names.of(code) ?? code; } catch { return code; }
}

export function agentLanguages(settings: Pick<AgentSettings, "languages" | "voice">) {
  if (settings.languages) return settings.languages;
  const voice = settings.voice;
  const code = voice && "stt_id" in voice && voice.language ? voice.language : "en";
  return { options: [code], default: code };
}

export function emptyProfile(code: string): VoiceProfile {
  return {
    stt: { provider_id: "", model: "", locale: code, keywords: [] },
    tts: { provider_id: "", model: "", voice: "", rate: 1 },
  };
}

export function editableVoice(settings: Pick<AgentSettings, "languages" | "voice">): VoiceSettings {
  const voice = settings.voice;
  if (voice && "profiles" in voice) return voice;

  const code = voice?.language ?? agentLanguages(settings).default;
  const profiles: VoiceSettings["profiles"] = {};
  if (voice) {
    const profile = emptyProfile(code);
    profiles[code] = {
      stt: { ...profile.stt, provider_id: voice.stt_id },
      tts: { ...profile.tts, provider_id: voice.tts_id, voice: voice.voice },
    };
  }
  return {
    profiles,
    default_language: null,
    listening: { sensitivity: "normal", interruptionMinWords: 2, pushToTalk: "off", vad: {} },
    waiting: { enabled: false, firstAfterMs: 1200, stillAfterMs: 8000, apologyEveryMs: 15000, phrases: { first: {}, still: {}, apology: {} } },
    idle: { enabled: false, afterMs: 8000, checkIns: 2, endCall: true },
    pronunciations: [],
  };
}
