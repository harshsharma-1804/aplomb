import { useEffect, useState, type FormEvent } from "react";
import { Plus } from "lucide-react";
import { AGENT_ADMIN, type SpeechProvider } from "../../../api/agents";
import { api } from "../../../api/client";
import { ProviderModelField, providerOrigin } from "./ProviderModelField";
import type { ProviderTest } from "./ProviderTestFeedback";
import { NO_PROVIDER_AUTH, ProviderEditor } from "./ProviderEditor";
import { Badge, Btn, Card, ErrorBanner, Field, SectionHead, Spinner, inputStyle } from "../../../components";

const DRIVERS = {
  stt: [["openai_stt", "Custom OpenAI-compatible"], ["deepgram", "Deepgram"], ["whisper", "Whisper (Relay runtime)"]],
  tts: [["openai_tts", "Custom OpenAI-compatible"], ["cartesia", "Cartesia"], ["elevenlabs", "ElevenLabs"],
    ["deepgram_tts", "Deepgram Aura"], ["kokoro", "Kokoro (Relay runtime)"]],
};
const SPEECH_PRESETS = {
  stt: [
    { label: "OpenAI transcription", name: "OpenAI transcription", baseUrl: "https://api.openai.com/v1", model: "", local: false },
    { label: "Groq Whisper", name: "Groq Whisper", baseUrl: "https://api.groq.com/openai/v1", model: "", local: false },
    { label: "Speaches (local server)", name: "Speaches", baseUrl: "http://localhost:8000/v1", model: "Systran/faster-whisper-small", local: true },
  ],
  tts: [
    { label: "OpenAI voices", name: "OpenAI voices", baseUrl: "https://api.openai.com/v1", model: "", local: false },
    { label: "Kokoro-FastAPI (external server)", name: "Kokoro-FastAPI", baseUrl: "http://localhost:8880/v1", model: "kokoro", local: true },
  ],
};
const SERVICE_HINTS: Record<string, string> = {
  deepgram: "Hosted streaming transcription.",
  whisper: "Transcription runs on your Relay runtime.",
  cartesia: "Hosted speech synthesis.",
  elevenlabs: "Hosted speech synthesis.",
  deepgram_tts: "Hosted Aura voices.",
  kokoro: "Speech synthesis runs on your Relay runtime.",
};
interface VaultSecret { _id: string; name: string }

export function SpeechProvidersTab({ kind }: { kind: SpeechProvider["kind"] }) {
  const service = kind === "stt" ? "speech-to-text" : "text-to-speech";
  const [providers, setProviders] = useState<SpeechProvider[] | null>(null);
  const [secrets, setSecrets] = useState<VaultSecret[]>([]);
  const [draft, setDraft] = useState<SpeechProvider | null>(null);
  const [committedBase, setCommittedBase] = useState("");
  const [selectedService, setSelectedService] = useState("");
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [toggling, setToggling] = useState("");
  const [testVoice, setTestVoice] = useState("");
  const [testResult, setTestResult] = useState<ProviderTest>();
  const [draftError, setDraftError] = useState("");
  const [error, setError] = useState("");
  const path = `${AGENT_ADMIN}/speech-providers`;
  const driver = draft?.driver || (draft?.kind === "tts" ? "openai_tts" : "openai_stt");
  const custom = driver === "openai_stt" || driver === "openai_tts";
  const hosted = !custom && !["whisper", "kokoro"].includes(driver);
  useEffect(() => {
    Promise.all([api.get<SpeechProvider[]>(path), api.get<{ results: VaultSecret[] }>("/__config/admin/secrets")])
      .then(([providers, vault]) => { setProviders(providers.filter(provider => provider.kind === kind)); setSecrets(vault.results); })
      .catch(error => setError(String(error)));
  }, [kind, path]);

  function open(provider: SpeechProvider) {
    setDraftError("");
    setTestResult(undefined);
    setTestVoice("");
    const customDriver = kind === "stt" ? "openai_stt" : "openai_tts";
    const preset = (!provider.driver || provider.driver === customDriver)
      ? SPEECH_PRESETS[kind].find(item => item.baseUrl === provider.base_url.trim().replace(/\/$/, "")) : undefined;
    setSelectedService(preset?.label ?? (provider.driver || customDriver));
    setCommittedBase(provider.base_url.trim());
    setDraft(provider);
  }

  function updated(provider: SpeechProvider) {
    setProviders(previous => [...(previous ?? []).filter(item => item.id !== provider.id), provider].sort((a, b) => a.name.localeCompare(b.name)));
  }

  async function toggle(provider: SpeechProvider) {
    setToggling(provider.id);
    try { updated(await api.put<SpeechProvider>(`${path}/${provider.id}`, { is_active: !provider.is_active })); }
    catch { /* The shared client displays the error. */ }
    finally { setToggling(""); }
  }

  async function test() {
    if (!draft) return;
    setTesting(true);
    setDraftError("");
    setTestResult(undefined);
    try { setTestResult(await api.post<ProviderTest>(`${draft.id ? `${path}/${draft.id}` : path}/test`, { ...draft, voice: testVoice })); }
    catch (error) { setDraftError(String(error)); }
    finally { setTesting(false); }
  }

  function change(provider: SpeechProvider) {
    setTestResult(undefined);
    setDraftError("");
    setDraft(provider);
  }

  function commitBase() {
    if (!draft) return;
    const next = providerOrigin(draft.base_url);
    const previous = providerOrigin(committedBase);
    if (!next) return;
    if (previous && previous !== next && draft.secret_id) change({ ...draft, secret_id: "" });
    setCommittedBase(draft.base_url.trim());
  }

  function chooseService(next: string) {
    if (!draft) return;
    setSelectedService(next);
    const preset = SPEECH_PRESETS[kind].find(item => item.label === next);
    if (preset) {
      const previous = SPEECH_PRESETS[kind].find(item => item.label === selectedService);
      const sameOrigin = custom && providerOrigin(committedBase) === providerOrigin(preset.baseUrl);
      change({
        ...draft, driver: kind === "stt" ? "openai_stt" : "openai_tts",
        name: !draft.name.trim() || draft.name === previous?.name ? preset.name : draft.name,
        base_url: preset.baseUrl, model: sameOrigin ? draft.model || preset.model : preset.model,
        secret_id: sameOrigin && draft.secret_id ? draft.secret_id : preset.local ? null : "",
      });
      setCommittedBase(preset.baseUrl);
      return;
    }
    if (next === driver) return;
    const name = DRIVERS[kind].find(([value]) => value === next)?.[1] ?? "";
    change({ ...draft, driver: next, name: draft.name || name, model: "",
      secret_id: next === "whisper" || next === "kokoro" ? null : "", base_url: "" });
    setCommittedBase("");
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    setBusy(true);
    setDraftError("");
    try {
      const row = draft.id ? await api.put<SpeechProvider>(`${path}/${draft.id}`, draft) : await api.post<SpeechProvider>(path, draft);
      updated(row);
      setDraft(null);
    } catch (error) { setDraftError(String(error)); }
    finally { setBusy(false); }
  }

  return <Card>
    <SectionHead title="Providers" action={<Btn onClick={() => open({
      id: "", name: "", kind, driver: DRIVERS[kind][0][0], base_url: "", model: "", secret_id: "", is_active: true,
    })}><Plus />Add provider</Btn>} />
    <div className="ui-card__body ui-stack">
      {error && <ErrorBanner message={error} />}
      {!providers && !error && <Spinner />}
      {providers?.length === 0 && <p className="ui-muted">Add a {service} provider to make it available to voice agents.</p>}
      {providers?.map(provider => <div className="ui-row" key={provider.id}>
        <div className="ui-grow"><strong>{provider.name}</strong><div className="ui-muted">{provider.kind.toUpperCase()} · {provider.model}</div></div>
        <Badge text={provider.is_active ? "Active" : "Inactive"} />
        <Btn size="sm" variant="secondary" onClick={() => open(provider)}>Edit</Btn>
        <Btn size="sm" variant="ghost" disabled={toggling !== ""} onClick={() => void toggle(provider)}>
          {provider.is_active ? "Deactivate" : "Activate"}
        </Btn>
      </div>)}
    </div>
    {draft && <ProviderEditor title={`${draft.id ? "Edit" : "Add"} ${service} provider`}
      description={kind === "stt" ? "Choose a transcription service or connect an OpenAI-compatible endpoint."
        : "Choose a voice service or connect an OpenAI-compatible endpoint."}
      editing={Boolean(draft.id)} pending={busy ? "save" : testing ? "test" : undefined} error={draftError} result={testResult}
      onCancel={() => setDraft(null)} onSave={save} onTest={() => void test()}>
      <Field label="Service" hint={SERVICE_HINTS[driver]}>
        <select className="ui-select" disabled={busy || testing} value={selectedService} onChange={event => chooseService(event.target.value)}>
          {SPEECH_PRESETS[kind].map(({ label }) => <option key={label} value={label}>{label}</option>)}
          {DRIVERS[kind].map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </Field>
      <Field label="Name"><input style={inputStyle} disabled={busy || testing} required maxLength={100} value={draft.name}
        onChange={event => change({ ...draft, name: event.target.value })} /></Field>
      {custom && <div className="provider-editor__wide">
        <Field label="Base URL" hint="Use a URL reachable from Relay. Include /v1 when required and add its hostname to Host Allowlist.">
          <input style={inputStyle} disabled={busy || testing} required type="url" value={draft.base_url}
            onChange={event => change({ ...draft, base_url: event.target.value })} onBlur={commitBase} />
        </Field>
      </div>}
      {(custom || hosted) && <Field label="API key" hint="Choose a key from Tenant Settings → Secrets.">
        <select className="ui-select" disabled={busy || testing} required value={draft.secret_id ?? (custom ? NO_PROVIDER_AUTH : "")}
          onChange={event => change({ ...draft, secret_id: event.target.value === NO_PROVIDER_AUTH ? null : event.target.value })}>
          <option value="">Choose a vault secret</option>
          {secrets.map(secret => <option key={secret._id} value={secret._id}>{secret.name}</option>)}
          {custom && <option value={NO_PROVIDER_AUTH}>No authentication</option>}
        </select>
      </Field>}
      <ProviderModelField path={`${path}/models`} value={draft.model} disabled={busy || testing} maxLength={120}
        discovery={(custom && providerOrigin(committedBase) && draft.base_url.trim() === committedBase && draft.secret_id !== "") || (hosted && draft.secret_id)
          ? { base_url: custom ? committedBase : undefined, kind, driver, secret_id: draft.secret_id } : undefined}
        onChange={model => change({ ...draft, model })} />
      {kind === "tts" && <Field label="Test voice" hint="Enter a voice ID for Cartesia or ElevenLabs. Other services can use their default.">
        <input style={inputStyle} disabled={busy || testing} value={testVoice} maxLength={150}
          onChange={event => { setTestVoice(event.target.value); setTestResult(undefined); setDraftError(""); }} />
      </Field>}
    </ProviderEditor>}
  </Card>;
}
