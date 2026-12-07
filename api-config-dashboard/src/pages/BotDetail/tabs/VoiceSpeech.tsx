import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { LayoutList, Play, Plus, Trash2 } from "lucide-react";
import { AGENT_ADMIN, type SpeechProvider, type VoiceProfile, type VoiceSettings } from "../../../api/agents";
import { api } from "../../../api/client";
import { Btn, Card, Field, SectionHead, inputStyle } from "../../../components";
import { PhoneLineToggle, VoicePicker, type VoiceOption } from "./VoicePicker";
import { phoneSound } from "./phoneSound";

const samples: Record<string, string> = {
  en: "Hello! How can I help you today?",
  fr: "Bonjour ! Comment puis-je vous aider aujourd'hui ?",
  hi: "नमस्ते! आज मैं आपकी कैसे मदद कर सकता हूँ?",
  es: "¡Hola! ¿En qué puedo ayudarte hoy?",
};

function ProviderField({ kind, value, providers, disabled, onChange }: {
  kind: SpeechProvider["kind"]; value: string; providers: SpeechProvider[]; disabled: boolean; onChange: (value: string) => void;
}) {
  const options = providers.filter(provider => provider.kind === kind && (provider.is_active || provider.id === value));
  return <Field label={kind === "stt" ? "Speech-to-text provider" : "Text-to-speech provider"}>
    <select className="ui-select" value={value} onChange={event => onChange(event.target.value)} disabled={disabled}>
      <option value="">Select provider</option>
      {value && !options.some(provider => provider.id === value) && <option value={value}>Unavailable provider</option>}
      {options.map(provider => <option key={provider.id} value={provider.id}>{provider.name}{!provider.is_active && " (inactive)"}</option>)}
    </select>
  </Field>;
}

export function VoiceSpeech({ code, profile, providers, disabled, setProfile, pronunciations, setPronunciations, phone = false }: {
  code: string; profile: VoiceProfile; providers: SpeechProvider[]; disabled: boolean;
  /** Editing the phone version: samples play as a caller would hear them, and pronunciations are edited under browser. */
  phone?: boolean;
  setProfile: (profile: VoiceProfile) => void;
  pronunciations: VoiceSettings["pronunciations"];
  setPronunciations: (value: VoiceSettings["pronunciations"]) => void;
}) {
  const { stt, tts } = profile;
  const [keywords, setKeywords] = useState(stt.keywords.join(", "));
  const recognition = providers.find(provider => provider.id === stt.provider_id);
  const synthesis = providers.find(provider => provider.id === tts.provider_id);
  const setStt = (patch: Partial<VoiceProfile["stt"]>) => setProfile({ ...profile, stt: { ...stt, ...patch } });
  const setTts = (patch: Partial<VoiceProfile["tts"]>) => setProfile({ ...profile, tts: { ...tts, ...patch } });

  return <>
    <Card>
      <SectionHead title="Speech to text" action={<Link to="/settings/ai/stt">Manage STT providers</Link>} />
      <div className="ui-card__body ui-formgrid">
        <ProviderField kind="stt" value={stt.provider_id} providers={providers} disabled={disabled}
          onChange={provider_id => setStt({ provider_id, model: "" })} />
        <Field label="Recognition model" hint="Leave blank to use the provider model.">
          <input style={inputStyle} maxLength={120} value={stt.model} placeholder={recognition?.model} disabled={disabled}
            onChange={event => setStt({ model: event.target.value })} />
        </Field>
        <Field label="Recognition locale" hint="Use a locale for the selected language, such as fr-CA for French.">
          <input style={inputStyle} required value={stt.locale} disabled={disabled} onChange={event => setStt({ locale: event.target.value })} />
        </Field>
        <Field label="Recognition keywords" hint="Separate names or terms with commas. Support depends on the model.">
          <input style={inputStyle} value={keywords} disabled={disabled} onChange={event => {
            const value = event.target.value;
            setKeywords(value);
            setStt({ keywords: value.split(",").map(term => term.trim()).filter(Boolean) });
          }} />
        </Field>
      </div>
    </Card>
    <Card>
      <SectionHead title="Text to speech" action={<Link to="/settings/ai/tts">Manage TTS providers</Link>} />
      <div className="ui-card__body ui-stack">
        <div className="ui-formgrid">
          <ProviderField kind="tts" value={tts.provider_id} providers={providers} disabled={disabled}
            onChange={provider_id => setTts({ provider_id, model: "", voice: "" })} />
          <Field label="Speech model" hint={synthesis?.driver === "deepgram_tts" ? "Aura uses the model ID as its voice ID." : "Leave blank to use the provider model."}>
            <input style={inputStyle} maxLength={120} value={tts.model} placeholder={synthesis?.model} disabled={disabled}
              onChange={event => setTts({ model: event.target.value })} />
          </Field>
        </div>
        <VoiceAudition key={tts.provider_id} code={code} profile={tts} setTts={setTts} phone={phone}
          available={Boolean(synthesis?.is_active)} disabled={disabled} pronunciations={pronunciations} />
      </div>
    </Card>
    {!phone && <Card>
      <SectionHead title="Pronunciations" action={!disabled && <Btn variant="secondary" size="sm" disabled={pronunciations.length >= 100}
        onClick={() => setPronunciations([...pronunciations, { word: "", sayAs: "" }])}><Plus /> Add pronunciation</Btn>} />
      <div className="ui-card__body ui-stack">
        <p className="ui-hint">Change how a word or name is spoken across this agent’s voice languages.</p>
        {pronunciations.map((rule, index) => <div key={index} className="ui-row" style={{ alignItems: "end" }}>
          <div className="ui-formgrid ui-grow">
            <Field label="Word or phrase">
              <input style={inputStyle} value={rule.word} maxLength={80} disabled={disabled}
                onChange={event => setPronunciations(pronunciations.map((item, position) => position === index ? { ...item, word: event.target.value } : item))} />
            </Field>
            <Field label="Say as">
              <input style={inputStyle} value={rule.sayAs} maxLength={120} disabled={disabled}
                onChange={event => setPronunciations(pronunciations.map((item, position) => position === index ? { ...item, sayAs: event.target.value } : item))} />
            </Field>
          </div>
          {!disabled && <button type="button" className="ui-iconbtn" aria-label={`Remove pronunciation ${index + 1}`} onClick={() => setPronunciations(pronunciations.filter((_, position) => position !== index))}><Trash2 size={16} /></button>}
        </div>)}
      </div>
    </Card>}
  </>;
}

function VoiceAudition({ code, profile, setTts, available, disabled, pronunciations, phone }: {
  code: string; profile: VoiceProfile["tts"]; setTts: (patch: Partial<VoiceProfile["tts"]>) => void;
  available: boolean; disabled: boolean; pronunciations: VoiceSettings["pronunciations"]; phone: boolean;
}) {
  const [phoneLine, setPhoneLine] = useState(phone);
  const [sample, setSample] = useState(samples[code.split("-")[0]!] ?? "");
  const [voices, setVoices] = useState<VoiceOption[]>([]);
  const [catalogStatus, setCatalogStatus] = useState("");
  const [previewStatus, setPreviewStatus] = useState("");
  const [loading, setLoading] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [clip, setClip] = useState("");
  const controller = useRef<AbortController | null>(null);
  const clips = useRef(new Map<string, string>());  // sample audio by voice and settings, kept while this tab is open
  const path = `${AGENT_ADMIN}/speech-providers/${encodeURIComponent(profile.provider_id)}`;
  const chosen = voices.find(voice => voice.id === profile.voice);
  useEffect(() => () => {
    controller.current?.abort();
    for (const url of clips.current.values()) URL.revokeObjectURL(url);
  }, []);

  async function loadVoices() {
    setLoading(true);
    setCatalogStatus("");
    try {
      const result = await api.post<{ voices: VoiceOption[] }>(`${path}/voices`, {}, { quiet: true });
      setVoices(result.voices);
      if (!result.voices.length) setCatalogStatus("This provider did not return a voice list. Enter a voice ID.");
    } catch (error) { setCatalogStatus(error instanceof Error ? error.message : String(error)); }
    finally { setLoading(false); }
  }

  function browse() {
    setBrowsing(true);
    if (!voices.length && !loading) void loadVoices();
  }

  /** This voice saying the sample with the draft model, rate and pronunciations; the same request plays from memory. */
  async function speak(voice: string, signal?: AbortSignal) {
    const body = JSON.stringify({ text: sample, voice, model: profile.model, language: code, rate: profile.rate, pronunciations });
    const key = `${phoneLine ? "phone" : "full"}:${body}`;
    const saved = clips.current.get(key);
    if (saved) return saved;
    const response = await fetch(`${path}/preview`, {
      method: "POST", credentials: "include", signal, headers: { "Content-Type": "application/json" }, body,
    });
    if (response.status === 401) window.dispatchEvent(new CustomEvent("dashboard:unauthenticated"));
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      throw new Error(payload?.error || "Could not play the sample.");
    }
    const audio = await response.blob();
    const url = URL.createObjectURL(phoneLine ? await phoneSound(audio) : audio);
    clips.current.set(key, url);
    return url;
  }

  async function preview() {
    setPlaying(true);
    setClip("");
    setPreviewStatus("");
    const request = new AbortController();
    controller.current = request;
    try {
      const url = await speak(profile.voice.trim(), request.signal);
      if (!request.signal.aborted) setClip(url);
    } catch (error) {
      if (!request.signal.aborted) setPreviewStatus(error instanceof Error ? error.message : String(error));
    } finally {
      if (!request.signal.aborted) setPlaying(false);
    }
  }

  const voiceHint = catalogStatus || (chosen ? [chosen.name, chosen.tagline].filter(Boolean).join(" – ") : "Browse the provider’s voices, or enter a voice ID.");
  return <>
    <div className="ui-formgrid">
      <Field label="Voice name or ID" hint={voiceHint}>
        <div className="ui-row">
          <input style={inputStyle} className="ui-grow" aria-label="Voice name or ID" maxLength={150} value={profile.voice}
            disabled={disabled} onChange={event => setTts({ voice: event.target.value })} />
          <Btn variant="secondary" disabled={!available || disabled} onClick={browse}><LayoutList /> Browse voices</Btn>
        </div>
      </Field>
      <Field label="Speaking rate" hint="1 is the provider’s normal rate.">
        <input style={inputStyle} type="number" min={0.5} max={2} step={0.05} value={profile.rate} disabled={disabled}
          onChange={event => setTts({ rate: Number(event.target.value) })} />
      </Field>
    </div>
    <Field label="Voice sample" hint="Preview your draft voice settings before saving.">
      <div className="ui-row" style={{ flexWrap: "wrap" }}>
        <input className="ui-grow" style={inputStyle} aria-label="Voice sample" maxLength={500} value={sample} onChange={event => setSample(event.target.value)} />
        <PhoneLineToggle checked={phoneLine} onChange={setPhoneLine} />
        <Btn variant="secondary" onClick={preview} disabled={disabled || !available || !profile.voice.trim() || !sample.trim() || playing}>
          <Play /> {playing ? "Generating…" : "Preview voice"}
        </Btn>
      </div>
    </Field>
    {previewStatus && <p role="status" className="ui-hint">{previewStatus}</p>}
    {clip && <audio controls autoPlay src={clip} aria-label="Voice preview" />}
    {browsing && <VoicePicker voices={voices} loading={loading} status={catalogStatus} reload={() => void loadVoices()}
      selected={profile.voice} sample={sample} setSample={setSample} speak={speak}
      phoneLine={phoneLine} setPhoneLine={setPhoneLine}
      choose={voice => { setTts({ voice: voice.id }); setBrowsing(false); }} close={() => setBrowsing(false)} />}
  </>;
}
