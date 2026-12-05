import { useEffect, useState } from "react";
import { Plus, X } from "lucide-react";
import { AGENT_ADMIN, type AgentSettings, type LanguageSettings } from "../../../api/agents";
import { api } from "../../../api/client";
import { Btn, Card, ErrorBanner, Field, SectionHead, Spinner } from "../../../components";
import { usePageSave } from "../../../components/PageSave";
import { agentLanguages, languageChoices, languageName } from "./agentVoice";

export function AgentLanguagesCard({ agentId, readonly }: { agentId: string; readonly: boolean }) {
  const path = `${AGENT_ADMIN}/${agentId}`;
  const [draft, setDraft] = useState<LanguageSettings>();
  const [configured, setConfigured] = useState<string[]>([]);
  const [toAdd, setToAdd] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  usePageSave({ languages: draft }, save, { enabled: !readonly, ready: !!draft, disabled: busy });

  useEffect(() => {
    let current = true;
    Promise.all([api.get<AgentSettings>(`${path}/settings`), api.get<{ options: string[] }>(`${path}/voice-languages`)])
      .then(([settings, voice]) => {
        if (current) {
          setDraft(agentLanguages(settings));
          setConfigured(voice.options);
        }
      })
      .catch(error => { if (current) setError(error.message); });
    return () => { current = false; };
  }, [path]);

  async function save() {
    setBusy(true);
    setError("");
    try { await api.put(`${path}/settings`, { languages: draft }); }
    catch (error) { setError(String(error)); throw error; }
    finally { setBusy(false); }
  }

  function remove(code: string) {
    if (!draft || draft.options.length === 1) return;
    const options = draft.options.filter(item => item !== code);
    setDraft({ options, default: draft.default === code ? options[0]! : draft.default });
  }

  return <Card style={{ marginTop: 18 }}>
    <SectionHead title="Agent languages" />
    <div className="ui-card__body ui-stack">
      {error && <ErrorBanner message={error} />}
      {!draft && !error && <Spinner />}
      {draft && <>
        <p className="ui-hint">Choose the languages users can select. To make a language available for calls, configure its speech providers in Voice.</p>
        <div className="ui-row" style={{ flexWrap: "wrap" }}>
          {draft.options.map(code => <span key={code} className="ui-row" style={{ padding: "4px 8px", border: "1px solid var(--border)", borderRadius: 8 }}>
            <span>{languageName(code)}{configured.includes(code) ? " · Voice ready" : ""}</span>
            {!readonly && <button type="button" className="ui-iconbtn ui-iconbtn--sm" disabled={busy || draft.options.length === 1} aria-label={`Remove ${languageName(code)}`} onClick={() => remove(code)}><X size={13} /></button>}
          </span>)}
        </div>
        <div className="ui-formgrid">
          <Field label="Default language">
            <select className="ui-select" value={draft.default} disabled={readonly || busy}
              onChange={event => setDraft({ ...draft, default: event.target.value })}>
              {draft.options.map(code => <option key={code} value={code}>{languageName(code)}</option>)}
            </select>
          </Field>
          {!readonly && <Field label="Add a language">
            <div className="ui-row">
              <select className="ui-select" aria-label="Add a language" value={toAdd} disabled={busy || draft.options.length >= 15} onChange={event => setToAdd(event.target.value)}>
                <option value="">Select a language</option>
                {languageChoices.filter(code => !draft.options.includes(code)).map(code => <option key={code} value={code}>{languageName(code)}</option>)}
              </select>
              <Btn variant="secondary" disabled={!toAdd || busy || draft.options.length >= 15} onClick={() => {
                setDraft({ ...draft, options: [...draft.options, toAdd] });
                setToAdd("");
              }}><Plus /> Add</Btn>
            </div>
          </Field>}
        </div>
      </>}
    </div>
  </Card>;
}
