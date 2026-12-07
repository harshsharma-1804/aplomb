import { useEffect, useState } from "react";
import { AGENT_ADMIN, type AgentSettings, type LanguageSettings, type SpeechProvider, type VoiceListening, type VoiceSettings } from "../../../api/agents";
import { api } from "../../../api/client";
import { Btn, Card, ErrorBanner, Field, SectionHead, Spinner, inputStyle } from "../../../components";
import { usePageSave } from "../../../components/PageSave";
import { agentLanguages, editableVoice, emptyProfile, languageName } from "./agentVoice";
import { VoiceSpeech } from "./VoiceSpeech";

const sections = ["Speech", "Listening", "Call flow"] as const;
const channels = { browser: "Browser calls", phone: "Phone calls" } as const;
type Channel = keyof typeof channels;

export function VoiceTab({ agentId, readonly }: { agentId: string; readonly: boolean }) {
  const [voice, setVoice] = useState<VoiceSettings | null>();
  const [languages, setLanguages] = useState<LanguageSettings>();
  const [providers, setProviders] = useState<SpeechProvider[]>([]);
  const [section, setSection] = useState<typeof sections[number]>("Speech");
  const [channel, setChannel] = useState<Channel>("browser");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const path = `${AGENT_ADMIN}/${agentId}/settings`;
  const disabled = readonly || busy;
  usePageSave({ voice }, save, { enabled: !readonly, ready: voice !== undefined, disabled: busy });

  useEffect(() => {
    let current = true;
    setVoice(undefined);
    Promise.all([api.get<AgentSettings>(path), api.get<SpeechProvider[]>(`${AGENT_ADMIN}/speech-providers`)])
      .then(([settings, providers]) => {
        if (!current) return;
        const languages = agentLanguages(settings);
        setLanguages(languages);
        setCode(languages.default);
        setVoice(settings.voice ? editableVoice(settings) : null);
        setProviders(providers);
      })
      .catch(error => { if (current) setError(error.message); });
    return () => { current = false; };
  }, [path]);

  async function save() {
    setBusy(true);
    setError("");
    try {
      const spoken = (profiles: VoiceSettings["profiles"]) =>
        Object.fromEntries(Object.entries(profiles).filter(([key]) => languages?.options.includes(key)));
      const phone = voice?.phone && { ...voice.phone, profiles: spoken(voice.phone.profiles) };
      const cleaned = voice && {
        ...voice,
        profiles: spoken(voice.profiles),
        pronunciations: voice.pronunciations.filter(rule => rule.word.trim() || rule.sayAs.trim()),
        // Nothing of its own: phone calls use the browser settings.
        phone: phone && (Object.keys(phone.profiles).length || phone.listening) ? phone : undefined,
      };
      if (cleaned?.pronunciations.some(rule => !rule.word.trim() || !rule.sayAs.trim())) {
        throw new Error("Enter both the word and how to pronounce it, or remove the unfinished row.");
      }
      await api.put<AgentSettings>(path, { voice: cleaned });
    } catch (error) { setError(String(error)); throw error; }
    finally { setBusy(false); }
  }

  if (voice === undefined || !languages) return error ? <ErrorBanner message={error} /> : <Spinner />;

  return <div className="ui-stack">
    {error && <ErrorBanner message={error} />}
    <Card>
      <SectionHead title="Voice calls" />
      <div className="ui-card__body ui-stack">
        <label className="ui-row">
          <input type="checkbox" disabled={disabled} checked={Boolean(voice)}
            onChange={event => setVoice(event.target.checked ? editableVoice({ languages, voice: null }) : null)} />
          Enable voice calls
        </label>
        {voice && <div className="ui-row" role="group" aria-label="Voice settings" style={{ flexWrap: "wrap" }}>
          {sections.map(item => <Btn size="sm" variant={section === item ? "primary" : "secondary"} aria-pressed={section === item}
            key={item} onClick={() => setSection(item)}>{item}</Btn>)}
        </div>}
        {voice && section !== "Call flow" && <div className="ui-row" style={{ flexWrap: "wrap" }}>
          <span className="ui-label" style={{ margin: 0 }}>Settings for</span>
          <div className="ui-seg" role="group" aria-label="Settings for">
            {(Object.keys(channels) as Channel[]).map(item => <button type="button" key={item} aria-pressed={channel === item}
              className={`ui-seg__item ${channel === item ? "is-active" : ""}`} onClick={() => setChannel(item)}>{channels[item]}</button>)}
          </div>
        </div>}
        {voice && section !== "Call flow" && channel === "phone" && <p className="ui-hint" style={{ margin: 0 }}>
          Used when callers reach this agent on a phone number. Anything you don’t set here follows the browser settings.
        </p>}
        {voice && section === "Call flow" && <p className="ui-hint" style={{ margin: 0 }}>Browser and phone calls share the call flow.</p>}
      </div>
    </Card>
    {voice && section === "Speech" && <>
      <Card>
        <div className="ui-card__body ui-formgrid">
          <Field label="Configure a language" hint="Manage the available languages in Overview.">
            <select className="ui-select" value={code} onChange={event => setCode(event.target.value)}>
              {languages.options.map(option => <option key={option} value={option}>{languageName(option)}</option>)}
            </select>
          </Field>
          <Field label="Default voice language" hint="The widget offers languages with active STT and TTS providers and a voice.">
            <select className="ui-select" value={voice.default_language ?? ""} disabled={disabled}
              onChange={event => setVoice({ ...voice, default_language: event.target.value || null })}>
              <option value="">Use the agent default</option>
              {languages.options.map(option => <option key={option} value={option}>{languageName(option)}</option>)}
            </select>
          </Field>
        </div>
      </Card>
      {channel === "phone" && <PhoneFollows label={`Use the browser settings for phone calls in ${languageName(code)}`}
        follows={!voice.phone?.profiles[code]} disabled={disabled}
        summary={describeProfile(voice.profiles[code], providers)}
        follow={follows => setVoice(withPhone(voice, phone => {
          const profiles = { ...phone.profiles };
          if (follows) delete profiles[code];
          else profiles[code] = structuredClone(voice.profiles[code] ?? emptyProfile(code));
          return { ...phone, profiles };
        }))} />}
      {(channel === "browser" || voice.phone?.profiles[code]) && <VoiceSpeech key={`${channel}-${code}`} code={code} phone={channel === "phone"}
        profile={(channel === "phone" ? voice.phone?.profiles[code] : voice.profiles[code]) ?? emptyProfile(code)} providers={providers} disabled={disabled}
        setProfile={profile => setVoice(channel === "phone"
          ? withPhone(voice, phone => ({ ...phone, profiles: { ...phone.profiles, [code]: profile } }))
          : { ...voice, profiles: { ...voice.profiles, [code]: profile } })}
        pronunciations={voice.pronunciations} setPronunciations={pronunciations => setVoice({ ...voice, pronunciations })} />}
    </>}
    {voice && section === "Listening" && channel === "browser" && <Listening value={voice.listening} disabled={disabled}
      update={listening => setVoice({ ...voice, listening })} />}
    {voice && section === "Listening" && channel === "phone" && <>
      <PhoneFollows label="Use the browser listening settings for phone calls" follows={!voice.phone?.listening} disabled={disabled}
        follow={follows => setVoice(withPhone(voice, phone => follows
          ? { profiles: phone.profiles }
          : { ...phone, listening: { ...structuredClone(voice.listening), pushToTalk: "off" } }))} />
      {voice.phone?.listening && <Listening value={voice.phone.listening} disabled={disabled} phone
        update={listening => setVoice(withPhone(voice, phone => ({ ...phone, listening })))} />}
    </>}
    {voice && section === "Call flow" && <CallFlow voice={voice} update={setVoice} languages={languages} disabled={disabled} />}
  </div>;
}

function withPhone(voice: VoiceSettings, change: (phone: NonNullable<VoiceSettings["phone"]>) => NonNullable<VoiceSettings["phone"]>): VoiceSettings {
  return { ...voice, phone: change(voice.phone ?? { profiles: {} }) };
}

function describeProfile(profile: VoiceSettings["profiles"][string] | undefined, providers: SpeechProvider[]) {
  const name = (id: string | undefined) => providers.find(provider => provider.id === id)?.name;
  const tts = name(profile?.tts.provider_id), stt = name(profile?.stt.provider_id);
  if (!profile || !tts || !stt) return "Browser calls in this language aren’t set up yet.";
  return `Same as browser calls: ${stt} listens, ${tts} speaks${profile.tts.voice ? ` with voice ${profile.tts.voice}` : ""}.`;
}

/** On the phone settings: whether this part follows the browser settings or has its own. */
function PhoneFollows({ label, follows, follow, disabled, summary }: {
  label: string; follows: boolean; follow: (follows: boolean) => void; disabled: boolean; summary?: string;
}) {
  return <Card>
    <div className="ui-card__body ui-stack">
      <label className="ui-row"><input type="checkbox" checked={follows} disabled={disabled}
        onChange={event => follow(event.target.checked)} /> {label}</label>
      <p className="ui-hint" style={{ margin: 0 }}>{follows
        ? summary ?? "Phone calls use the browser settings."
        : "Phone calls use the settings below. Tick the box to go back to the browser settings."}</p>
    </div>
  </Card>;
}

function Listening({ value, disabled, update, phone = false }: {
  value: VoiceListening; disabled: boolean; update: (value: VoiceListening) => void; phone?: boolean;
}) {
  const detector = [
    { key: "minVolume", label: "Minimum volume", min: 0.3, max: 0.95, step: 0.01 },
    { key: "confidence", label: "Speech confidence", min: 0.3, max: 0.99, step: 0.01 },
    { key: "startSecs", label: "Speech duration (seconds)", min: 0.1, max: 1, step: 0.01 },
  ] as const;
  return <Card>
    <SectionHead title="Listening and interruptions" />
    <div className="ui-card__body ui-stack">
      <div className="ui-formgrid">
        <Field label="Microphone sensitivity" hint="Use Low in noisy environments.">
          <select className="ui-select" value={value.sensitivity} disabled={disabled}
            onChange={event => update({ ...value, sensitivity: event.target.value as typeof value.sensitivity })}>
            <option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option>
          </select>
        </Field>
        <Field label="Words needed to interrupt">
          <input style={inputStyle} type="number" min={1} max={10} value={value.interruptionMinWords} disabled={disabled}
            onChange={event => update({ ...value, interruptionMinWords: Number(event.target.value) })} />
        </Field>
        {!phone && <Field label="Push to talk">
          <select className="ui-select" value={value.pushToTalk} disabled={disabled}
            onChange={event => update({ ...value, pushToTalk: event.target.value as typeof value.pushToTalk })}>
            <option value="off">Off</option><option value="optional">Let the caller choose</option><option value="required">Required</option>
          </select>
        </Field>}
        {/* Sentences said with shorter pauses between them reach the agent as one message. */}
        <TimeField label="Wait after the caller pauses" min={0.3} max={5} value={value.pauseMs ?? DEFAULT_PAUSE_MS}
          disabled={disabled} onChange={pauseMs => update({ ...value, pauseMs })} />
      </div>
      <details>
        <summary>Advanced speech detector</summary>
        <p className="ui-hint">Leave a field blank to use the sensitivity preset.</p>
        <div className="ui-formgrid">
          {detector.map(({ key, label, min, max, step }) => <Field key={key} label={label} hint={`${min} to ${max}`}>
            <input style={inputStyle} type="number" min={min} max={max} step={step} value={value.vad[key] ?? ""} disabled={disabled}
              onChange={event => update({ ...value, vad: { ...value.vad, [key]: event.target.value === "" ? undefined : Number(event.target.value) } })} />
          </Field>)}
        </div>
      </details>
    </div>
  </Card>;
}

const DEFAULT_PAUSE_MS = 1200;  // the call runtime's default when an agent hasn't set one

function TimeField({ label, value, min, max, disabled, onChange }: {
  label: string; value: number; min: number; max: number; disabled: boolean; onChange: (value: number) => void;
}) {
  return <Field label={`${label} (seconds)`}>
    <input style={inputStyle} type="number" value={value / 1000} min={min} max={max} step={0.1} disabled={disabled}
      onChange={event => onChange(Math.round(Number(event.target.value) * 1000))} />
  </Field>;
}

function CallFlow({ voice, languages, disabled, update }: {
  voice: VoiceSettings; languages: LanguageSettings; disabled: boolean; update: (voice: VoiceSettings) => void;
}) {
  const [language, setLanguage] = useState(languages.default);
  const { waiting, idle } = voice;
  const setWaiting = (patch: Partial<VoiceSettings["waiting"]>) => update({ ...voice, waiting: { ...waiting, ...patch } });
  const setIdle = (patch: Partial<VoiceSettings["idle"]>) => update({ ...voice, idle: { ...idle, ...patch } });
  const phrases = [["first", "First holding message"], ["still", "Still working message"], ["apology", "Long wait message"]] as const;

  return <>
    <Card>
      <SectionHead title="While the agent is working" />
      <div className="ui-card__body ui-stack">
        <label className="ui-row"><input type="checkbox" checked={waiting.enabled} disabled={disabled}
          onChange={event => setWaiting({ enabled: event.target.checked })} /> Play holding messages</label>
        {waiting.enabled && <>
          <div className="ui-formgrid">
            <TimeField label="First message after" min={0.3} max={10} value={waiting.firstAfterMs} disabled={disabled} onChange={firstAfterMs => setWaiting({ firstAfterMs })} />
            <TimeField label="Second message after" min={2} max={60} value={waiting.stillAfterMs} disabled={disabled} onChange={stillAfterMs => setWaiting({ stillAfterMs })} />
            <TimeField label="Repeat long wait message every" min={5} max={120} value={waiting.apologyEveryMs} disabled={disabled} onChange={apologyEveryMs => setWaiting({ apologyEveryMs })} />
          </div>
          <Field label="Holding messages" hint={(waiting.style ?? "adaptive") === "adaptive"
            ? "A quick filler such as “Hang on a moment.”, then lines the agent writes about what the caller asked (“Still pulling up your claim.”), never the same line twice in a call. Only while it looks something up. The messages below play when its lines aren’t ready."
            : "Always the messages below, word for word."}>
            <select className="ui-select" value={waiting.style ?? "adaptive"} disabled={disabled}
              onChange={event => setWaiting({ style: event.target.value as "adaptive" | "fixed" })}>
              <option value="adaptive">Written by the agent to fit the question</option>
              <option value="fixed">Always use my messages</option>
            </select>
          </Field>
          <details>
            <summary>Customize holding messages</summary>
            <div className="ui-formgrid">
              <Field label="Holding message language">
                <select className="ui-select" value={language} onChange={event => setLanguage(event.target.value)}>
                  {languages.options.map(code => <option key={code} value={code}>{languageName(code)}</option>)}
                </select>
              </Field>
              {phrases.map(([key, label]) => <Field key={key} label={label}>
                <input style={inputStyle} value={waiting.phrases[key][language] ?? ""} placeholder="Use the built-in message" maxLength={280} disabled={disabled}
                  onChange={event => setWaiting({ phrases: { ...waiting.phrases, [key]: { ...waiting.phrases[key], [language]: event.target.value } } })} />
              </Field>)}
            </div>
          </details>
        </>}
      </div>
    </Card>
    <Card>
      <SectionHead title="When the caller goes quiet" />
      <div className="ui-card__body ui-stack">
        <label className="ui-row"><input type="checkbox" checked={idle.enabled} disabled={disabled}
          onChange={event => setIdle({ enabled: event.target.checked })} /> Check in after silence</label>
        {idle.enabled && <>
          <div className="ui-formgrid">
            <TimeField label="Wait after the agent finishes speaking" value={idle.afterMs} min={3} max={60} disabled={disabled} onChange={afterMs => setIdle({ afterMs })} />
            <Field label="Maximum check-ins">
              <input style={inputStyle} type="number" min={1} max={3} disabled={disabled} value={idle.checkIns}
                onChange={event => setIdle({ checkIns: Number(event.target.value) })} />
            </Field>
          </div>
          <label className="ui-row"><input type="checkbox" checked={idle.endCall} disabled={disabled}
            onChange={event => setIdle({ endCall: event.target.checked })} /> End the call if there is still no response</label>
        </>}
      </div>
    </Card>
  </>;
}
