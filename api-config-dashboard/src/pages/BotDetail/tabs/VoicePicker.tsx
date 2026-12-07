import { useEffect, useMemo, useRef, useState } from "react";
import { Check, LoaderCircle, Play, RefreshCw, Search, Square } from "lucide-react";
import { Btn, Modal, Spinner, inputStyle } from "../../../components";
import { languageName } from "./agentVoice";
import "./voice-picker.css";

/** A provider voice, in the one shape the Relay gives every provider's voices. */
export interface VoiceOption {
  id: string; name: string; tagline: string; description: string;
  gender: "" | "female" | "male" | "neutral"; languages: string[]; accents: string[]; tags: string[]; owned: boolean;
}

const genders = { female: "Female", male: "Male", neutral: "Neutral" } as const;
const sorts = { name: "Name", language: "Language", accent: "Accent", gender: "Gender" } as const;
type Sort = keyof typeof sorts;

/** Options for a filter: each value once, with how many voices have it, most common first. */
function counted(lists: string[][]) {
  const counts = new Map<string, number>();
  for (const list of lists) for (const value of new Set(list)) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

function FilterSelect({ label, any, value, options, name = (v: string) => v, onChange }: {
  label: string; any: string; value: string; options: [string, number][]; name?: (value: string) => string; onChange: (value: string) => void;
}) {
  if (!options.length) return null;
  return <select className="ui-select ui-select--sm" aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
    <option value="">{any}</option>
    {options.map(([option, count]) => <option key={option} value={option}>{name(option)} ({count})</option>)}
  </select>;
}

export function VoicePicker({ voices, loading, status, reload, selected, sample, setSample, speak, choose, close, phoneLine, setPhoneLine }: {
  voices: VoiceOption[]; loading: boolean; status: string; reload: () => void; selected: string;
  sample: string; setSample: (sample: string) => void;
  /** Samples play as a caller hears them on a phone line. */
  phoneLine: boolean; setPhoneLine: (phoneLine: boolean) => void;
  /** Audio (an object URL) of this voice saying the sample phrase. */
  speak: (voice: string, signal: AbortSignal) => Promise<string>;
  choose: (voice: VoiceOption) => void; close: () => void;
}) {
  const [query, setQuery] = useState("");
  const [mine, setMine] = useState(false);
  const [gender, setGender] = useState("");
  const [language, setLanguage] = useState("");
  const [accent, setAccent] = useState("");
  const [tag, setTag] = useState("");
  const [sort, setSort] = useState<Sort>("name");
  const [playing, setPlaying] = useState("");
  const [pending, setPending] = useState("");
  const [message, setMessage] = useState("");
  const audio = useRef<HTMLAudioElement | null>(null);
  const request = useRef<AbortController | null>(null);

  const owned = voices.filter(voice => voice.owned).length;
  const pool = mine ? voices.filter(voice => voice.owned) : voices;
  const options = useMemo(() => ({
    gender: counted(pool.map(voice => voice.gender ? [voice.gender] : [])),
    language: counted(pool.map(voice => voice.languages)),
    accent: counted(pool.map(voice => voice.accents)),
    tag: counted(pool.map(voice => voice.tags)),
  }), [pool]);

  const shown = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const first = (list: string[], name = (v: string) => v) => list.length ? name(list[0]!) : "￿";
    const key = (voice: VoiceOption) => sort === "language" ? first(voice.languages, languageName)
      : sort === "accent" ? first(voice.accents) : sort === "gender" ? voice.gender || "￿" : "";
    return pool.filter(voice => (!gender || voice.gender === gender) && (!language || voice.languages.includes(language))
      && (!accent || voice.accents.includes(accent)) && (!tag || voice.tags.includes(tag)) && words.every(word => [
        voice.name, voice.tagline, voice.description, voice.id, ...voice.accents, ...voice.tags, ...voice.languages.map(languageName),
      ].some(field => field.toLowerCase().includes(word))))
      .sort((a, b) => key(a).localeCompare(key(b)) || a.name.localeCompare(b.name));
  }, [pool, query, gender, language, accent, tag, sort]);
  const filtered = Boolean(query || gender || language || accent || tag);

  function stop() {
    request.current?.abort();
    audio.current?.pause();
    audio.current = null;
    setPlaying("");
    setPending("");
  }
  useEffect(() => stop, []);

  async function play(voice: VoiceOption) {
    const again = playing === voice.id;
    stop();
    if (again) return;
    const call = new AbortController();
    request.current = call;
    setPlaying(voice.id);
    setPending(voice.id);
    setMessage("");
    try {
      const clip = await speak(voice.id, call.signal);
      if (call.signal.aborted) return;
      const player = new Audio(clip);
      audio.current = player;
      player.onended = () => { if (audio.current === player) setPlaying(""); };
      setPending("");
      await player.play();
    } catch (error) {
      if (call.signal.aborted) return;
      setMessage(`${voice.name}: ${error instanceof Error ? error.message : String(error)}`);
      setPlaying("");
      setPending("");
    }
  }

  function clear() { setQuery(""); setGender(""); setLanguage(""); setAccent(""); setTag(""); }

  return <Modal title="Choose a voice" width={920} onClose={close}
    description={`Press play to hear any voice say the sample phrase, with this language’s speech model and speaking rate${phoneLine ? ", as a caller hears it on a phone line" : ""}.`}
    footer={<><span className="ui-muted voice-picker__count" role="status">
      {loading ? "Loading voices…" : `Showing ${shown.length} of ${pool.length} voice${pool.length === 1 ? "" : "s"}`}
    </span><Btn variant="secondary" onClick={close}>Close</Btn></>}>
    <div className="voice-picker">
      <div className="voice-picker__bar">
        <div className="ui-row voice-picker__row">
          <div className="ui-search ui-grow"><Search />
            <input className="ui-input" aria-label="Search voices" placeholder="Search by name, accent, description or ID"
              value={query} onChange={event => setQuery(event.target.value)} />
          </div>
          <button type="button" className="ui-iconbtn ui-iconbtn--bordered" aria-label="Reload voices" title="Reload voices"
            disabled={loading} onClick={reload}><RefreshCw /></button>
        </div>
        <div className="ui-row voice-picker__row">
          {owned > 0 && <div className="ui-seg">
            {([[false, "All voices", voices.length], [true, "My voices", owned]] as const).map(([value, label, count]) =>
              <button type="button" key={label} className={`ui-seg__item ${mine === value ? "is-active" : ""}`} aria-pressed={mine === value}
                onClick={() => setMine(value)}>{label}<span className="ui-count">{count}</span></button>)}
          </div>}
          <FilterSelect label="Gender" any="Any gender" value={gender} options={options.gender}
            name={value => genders[value as keyof typeof genders] ?? value} onChange={setGender} />
          <FilterSelect label="Language" any="Any language" value={language} options={options.language} name={languageName} onChange={setLanguage} />
          <FilterSelect label="Accent" any="Any accent" value={accent} options={options.accent} onChange={setAccent} />
          <FilterSelect label="Tag" any="Any tag" value={tag} options={options.tag} onChange={setTag} />
          <select className="ui-select ui-select--sm" aria-label="Sort voices" value={sort} onChange={event => setSort(event.target.value as Sort)}>
            {Object.entries(sorts).map(([value, label]) => <option key={value} value={value}>Sort by {label.toLowerCase()}</option>)}
          </select>
          {filtered && <Btn variant="ghost" size="sm" onClick={clear}>Clear filters</Btn>}
        </div>
        <div className="voice-picker__sample">
          <span className="ui-label" aria-hidden="true">Sample phrase</span>
          <input style={inputStyle} className="ui-grow" aria-label="Sample phrase" maxLength={500} value={sample} onChange={event => setSample(event.target.value)} />
          <PhoneLineToggle checked={phoneLine} onChange={value => { stop(); setPhoneLine(value); }} />
        </div>
        {message && <p className="ui-hint voice-picker__message" role="alert">{message}</p>}
      </div>

      {loading && !voices.length ? <Spinner />
        : !voices.length ? <div className="ui-empty"><strong>No voices to show</strong><span>{status || "This provider did not return a voice list."} You can still enter a voice ID.</span>
          <Btn variant="secondary" size="sm" onClick={reload}>Try again</Btn></div>
        : !shown.length ? <div className="ui-empty"><strong>No voices match</strong>
          {filtered && <Btn variant="secondary" size="sm" onClick={clear}>Clear filters</Btn>}</div>
        : <ul className="voice-picker__list" aria-label="Voices">
          {shown.map(voice => {
            const isPlaying = playing === voice.id;
            const isSelected = selected === voice.id;
            const [first, ...more] = voice.languages;
            return <li key={voice.id} className={`voice-picker__voice ${isSelected ? "is-selected" : ""}`}>
              <button type="button" className={`voice-picker__play ${isPlaying ? "is-playing" : ""}`} aria-pressed={isPlaying}
                aria-label={`${isPlaying ? "Stop" : "Play"} ${voice.name}`} disabled={!sample.trim()} onClick={() => void play(voice)}>
                {pending === voice.id ? <LoaderCircle className="voice-picker__spin" /> : isPlaying ? <Square /> : <Play />}
              </button>
              <div className="voice-picker__main">
                <div className="voice-picker__name"><strong>{voice.name}</strong>{voice.tagline && <span> – {voice.tagline}</span>}</div>
                {voice.description && <p className="voice-picker__description" title={voice.description}>{voice.description}</p>}
                <div className="voice-picker__meta">
                  {voice.gender && <span className="ui-badge">{genders[voice.gender]}</span>}
                  {first && <span className="ui-badge" title={voice.languages.map(languageName).join(", ")}>
                    {languageName(first)}{more.length > 0 && ` +${more.length}`}</span>}
                  {voice.accents.slice(0, 2).map(item => <span key={item} className="ui-badge">{item} accent</span>)}
                  {voice.tags.slice(0, 3).map(item => <span key={item} className="ui-badge voice-picker__tag">{item}</span>)}
                  {voice.owned && <span className="ui-badge ui-badge--accent">My voice</span>}
                </div>
              </div>
              {isSelected
                ? <span className="voice-picker__chosen"><Check size={14} /> Selected</span>
                : <Btn variant="secondary" size="sm" aria-label={`Use ${voice.name}`} onClick={() => choose(voice)}>Use voice</Btn>}
            </li>;
          })}
        </ul>}
    </div>
  </Modal>;
}

export function PhoneLineToggle({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return <label className="ui-row" style={{ gap: 6, whiteSpace: "nowrap" }}
    title="Plays samples the way a phone line carries them: narrower and less clear than in a browser.">
    <input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} /> Hear as a phone call
  </label>;
}
