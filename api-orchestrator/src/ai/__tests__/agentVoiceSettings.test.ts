import { describe, expect, it } from "vitest";
import { parseVoice, voiceForChannel, type VoiceSettings } from "../agentVoiceSettings.js";

const kinds: Record<string, string> = { deepgram: "stt", cartesia: "tts", deepgram_aura: "tts" };
const providerKind = (id: string) => kinds[id];
const profile = (tts: string, voice: string, sttModel = "", locale = "en-IN") => ({
  stt: { provider_id: "deepgram", model: sttModel, locale, keywords: [] },
  tts: { provider_id: tts, model: "", voice, rate: 1 },
});
const listening = { sensitivity: "normal", interruptionMinWords: 2, pushToTalk: "optional", vad: {} };
const voice = (phone?: unknown) => ({
  profiles: { en: profile("cartesia", "isha"), hi: profile("cartesia", "arjun", "", "hi-IN") }, default_language: null, listening,
  waiting: { enabled: false, firstAfterMs: 1200, stillAfterMs: 8000, apologyEveryMs: 15000, phrases: { first: {}, still: {}, apology: {} } },
  idle: { enabled: false, afterMs: 8000, checkIns: 2, endCall: true }, pronunciations: [],
  ...(phone === undefined ? {} : { phone }),
});

describe("phone voice settings", () => {
  it("are optional: without them phone calls use the browser settings", () => {
    const parsed = parseVoice(voice(), providerKind) as VoiceSettings;
    expect(parsed.phone).toBeUndefined();
    expect(voiceForChannel(parsed, "phone").profiles).toEqual(parsed.profiles);
    expect(voiceForChannel(parsed, "phone").listening.pushToTalk).toBe("off");  // a phone has no button to hold
  });

  it("replace a language's providers and voice only on phone calls", () => {
    const parsed = parseVoice(voice({ profiles: { en: profile("deepgram_aura", "aura-2-thalia-en", "nova-3") } }), providerKind) as VoiceSettings;
    const phone = voiceForChannel(parsed, "phone");
    expect(phone.profiles.en!.tts.voice).toBe("aura-2-thalia-en");
    expect(phone.profiles.en!.stt.model).toBe("nova-3");
    expect(phone.profiles.hi!.tts.voice).toBe("arjun");  // no phone version: the browser's
    expect(voiceForChannel(parsed, "browser").profiles.en!.tts.voice).toBe("isha");
  });

  it("can have their own listening settings, never with push-to-talk", () => {
    const parsed = parseVoice(voice({ profiles: {}, listening: { ...listening, sensitivity: "low", pushToTalk: "required" } }), providerKind) as VoiceSettings;
    expect(parsed.phone!.listening).toMatchObject({ sensitivity: "low", pushToTalk: "off" });
    expect(voiceForChannel(parsed, "phone").listening.sensitivity).toBe("low");
    expect(voiceForChannel(parsed, "browser").listening.sensitivity).toBe("normal");
  });

  it("are checked like the browser settings", () => {
    expect(() => parseVoice(voice({ profiles: { en: profile("deepgram", "x") } }), providerKind)).toThrow(/right type/);
    expect(() => parseVoice(voice({ profiles: { en: { ...profile("cartesia", "x"), stt: { ...profile("cartesia", "x").stt, locale: "hi-IN" } } } }), providerKind))
      .toThrow(/locale must match/);
  });
});
