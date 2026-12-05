import { Plus, Info, ArrowUp, ArrowDown, X } from "lucide-react";
import { usePageSave } from "../../../components/PageSave";
import { useEffect, useState } from "react";
import { AGENT_ADMIN, DEFAULT_ENDING, type AgentBehaviour, type AgentSettings, type ConversationEnding, type LanguageSettings } from "../../../api/agents";
import { agentLanguages, languageName } from "./agentVoice";
import { api } from "../../../api/client";
import type { AiBot } from "../../../api/types";
import { Card, SectionHead, Btn, Field, inputStyle, ErrorBanner, Spinner, C } from "../../../components";

interface Props { bot: AiBot; onUpdated: (b: AiBot) => void; readonly: boolean; }

export function BehaviourTab({ bot, onUpdated, readonly }: Props) {
  const [rules, setRules]     = useState<string[]>(bot.rules ?? []);
  const [persona, setPersona] = useState(bot.persona ?? "");
  const [newRule, setNewRule] = useState("");
  const [saving, setSaving]   = useState(false);
  const [error, setError]     = useState("");
  const [behaviour, setBehaviour] = useState<AgentBehaviour>();
  const [languages, setLanguages] = useState<LanguageSettings>();
  const [language, setLanguage] = useState("");
  const [phrasesText, setPhrasesText] = useState("");
  const path = `${AGENT_ADMIN}/${bot._id}`;

  usePageSave({ persona, rules, behaviour }, save, { enabled: !readonly, ready: Boolean(behaviour), disabled: saving });

  useEffect(() => {
    let current = true;
    Promise.all([api.get<AgentSettings>(`${path}/settings`), api.get<AgentBehaviour>(`${path}/behaviour`)])
      .then(([settings, result]) => {
        if (!current) return;
        const languages = agentLanguages(settings);
        const ending = result.ending ?? DEFAULT_ENDING;
        setBehaviour({ ...result, ending });
        setPhrasesText(ending.phrases.join("\n"));
        setLanguages(languages);
        setLanguage(languages.default);
      })
      .catch(error => { if (current) setError(error.message); });
    return () => { current = false; };
  }, [path]);

  function addRule() {
    const trimmed = newRule.trim();
    if (!trimmed || rules.length >= 20) return;
    setRules([...rules, trimmed]);
    setNewRule("");
  }

  function removeRule(i: number) {
    setRules(rules.filter((_, idx) => idx !== i));
  }

  function moveRule(i: number, dir: -1 | 1) {
    const next = [...rules];
    const j = i + dir;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j]!, next[i]!];
    setRules(next);
  }

  async function save() {
    setSaving(true); setError("");
    try {
      const result = await api.put<{ bot: AiBot }>(`${path}/behaviour`, { rules, persona, behaviour });
      onUpdated(result.bot);
    } catch (e) { setError(String(e)); throw e; }
    finally { setSaving(false); }
  }

  if (!behaviour || !languages) return error ? <ErrorBanner message={error} /> : <Spinner />;
  const disabled = readonly || saving;
  const ending = behaviour.ending ?? DEFAULT_ENDING;
  const setEnding = (change: Partial<ConversationEnding>) => setBehaviour({ ...behaviour, ending: { ...ending, ...change } });
  const phraseCount = ending.phrases.length;
  const openings = [
    ["greeting", "Greeting"],
    ["ai_disclosure", "AI disclosure"],
    ["recording_disclosure", "Recording disclosure (voice only)"],
  ] as const;

  return (
    <div className="app-behaviour-grid">
      {error && <ErrorBanner message={error} />}

      <Card>
        <SectionHead title="Persona and instructions" />
        <div className="ui-card__body ui-stack">
          <Field label="Identity" hint="Describe who the agent is and what it helps with.">
            <textarea style={{ ...inputStyle, resize: "vertical", minHeight: 80 }} maxLength={2000} value={persona}
              onChange={event => setPersona(event.target.value)}
              placeholder="You are the member support assistant for Acme Insurance." disabled={disabled} />
          </Field>
          <Field label="Speaking style" hint="Set the tone and level of detail for chat and voice.">
            <textarea style={{ ...inputStyle, resize: "vertical" }} value={behaviour.style} maxLength={500} disabled={disabled}
              onChange={event => setBehaviour({ ...behaviour, style: event.target.value })} placeholder="Use plain language and short sentences." />
          </Field>
          <Field label="Response instructions" hint="Describe how the agent should handle questions or carry out a task.">
            <textarea style={{ ...inputStyle, resize: "vertical", minHeight: 80 }} value={behaviour.instructions} maxLength={5000} disabled={disabled}
              onChange={event => setBehaviour({ ...behaviour, instructions: event.target.value })} />
          </Field>
        </div>
      </Card>

      <Card>
        <SectionHead title="Greeting and disclosures" />
        <div className="ui-card__body ui-stack">
          <p className="ui-hint">The agent opens with the AI disclosure, voice recording disclosure, and greeting you configure. Any field can be left blank.</p>
          <Field label="Opening language">
            <select className="ui-select" value={language} onChange={event => setLanguage(event.target.value)}>
              {languages.options.map(code => <option key={code} value={code}>{languageName(code)}</option>)}
            </select>
          </Field>
          {openings.map(([key, label]) => <Field key={key} label={label}
            hint={key === "recording_disclosure" ? "Use this to disclose recording configured for the channel." : undefined}>
            <textarea style={{ ...inputStyle, resize: "vertical" }} maxLength={280} value={behaviour[key][language] ?? ""} disabled={disabled}
              onChange={event => setBehaviour({ ...behaviour, [key]: { ...behaviour[key], [language]: event.target.value } })} />
          </Field>)}
        </div>
      </Card>

      <Card>
        <SectionHead title="Ending the conversation" />
        <div className="ui-card__body ui-stack">
          <p className="ui-hint">When the user says goodbye, the agent replies with the closing message and ends the session. This is checked before the model answers, so it doesn't depend on the model.</p>
          <label className="ui-row"><input type="checkbox" checked={ending.chat} disabled={disabled}
            onChange={event => setEnding({ chat: event.target.checked })} /> End chat conversations</label>
          <label className="ui-row"><input type="checkbox" checked={ending.voice} disabled={disabled}
            onChange={event => setEnding({ voice: event.target.checked })} /> Hang up voice calls after the closing message</label>
          {(ending.chat || ending.voice) && <>
            <Field label="Common goodbyes"
              hint="“Bye”, “that’s all”, “I’m done”, “end the call”, “hang up”, and “no thanks” right after the agent asks whether there’s anything else. English and Hindi.">
              <label className="ui-row"><input type="checkbox" checked={ending.common} disabled={disabled}
                onChange={event => setEnding({ common: event.target.checked })} /> Recognise common goodbyes</label>
            </Field>
            <Field label={`Your phrases (${phraseCount}/50)`}
              hint="One per line, in any language. A message that contains a phrase as whole words ends the conversation, so use specific phrases such as “talk to you later” rather than single words. Case and punctuation are ignored.">
              <textarea style={{ ...inputStyle, resize: "vertical", minHeight: 80 }} value={phrasesText} disabled={disabled}
                placeholder={"talk to you later\nI'm satisfied, thank you"}
                onChange={event => {
                  setPhrasesText(event.target.value);
                  setEnding({ phrases: [...new Set(event.target.value.split("\n").map(line => line.trim()).filter(Boolean))] });
                }} />
            </Field>
            {phraseCount > 50 || ending.phrases.some(phrase => phrase.length > 80)
              ? <p className="ui-hint" role="alert">Use up to 50 phrases of 80 characters or fewer.</p> : null}
            {!ending.common && !phraseCount && <p className="ui-hint" role="alert">Turn on common goodbyes or add a phrase, or conversations won't end.</p>}
            <Field label="Closing message language">
              <select className="ui-select" value={language} onChange={event => setLanguage(event.target.value)}>
                {languages.options.map(code => <option key={code} value={code}>{languageName(code)}</option>)}
              </select>
            </Field>
            <Field label="Closing message" hint="Leave blank to use the built-in message.">
              <textarea style={{ ...inputStyle, resize: "vertical" }} maxLength={280} value={ending.goodbye[language] ?? ""} disabled={disabled}
                placeholder="Thanks for getting in touch. Goodbye!"
                onChange={event => setEnding({ goodbye: { ...ending.goodbye, [language]: event.target.value } })} />
            </Field>
          </>}
        </div>
      </Card>

      {/* Rules */}
      <Card>
        <SectionHead
          title={`Guardrail Rules (${rules.length}/20)`}
        />
        <div className="ui-card__body"><div className="ui-callout ui-callout--neutral"><Info/><span><strong>These are soft instructions</strong>, injected as the highest-priority section of the system prompt. For hard enforcement use the Limits tab.</span></div></div>

        {/* Add rule */}
        {!readonly && (
          <div style={{ padding: "12px 16px", borderBottom: `1px solid ${C.border}`, display: "flex", gap: 8 }}>
            <input
              style={{ ...inputStyle, flex: 1 }}
              value={newRule}
              onChange={e => setNewRule(e.target.value)}
              onKeyDown={e => e.key === "Enter" && (e.preventDefault(), addRule())}
              placeholder="e.g. Only answer questions about insurance policies and claims"
              disabled={rules.length >= 20}
              maxLength={500}
            />
            <Btn variant="secondary" onClick={addRule} disabled={!newRule.trim() || rules.length >= 20}><Plus/>Add</Btn>
          </div>
        )}

        {/* Rules list */}
        <div style={{ padding: "8px 16px" }}>
          {rules.length === 0 && (
            <div style={{ padding: "16px 0", fontSize: 13, color: C.muted, textAlign: "center" }}>
              No rules yet. Add rules to constrain the bot's behaviour.
              <div style={{ marginTop: 6, fontSize: 12 }}>
                Examples: "Only answer questions about policies and claims" · "Never provide legal or medical advice" · "Always respond in English"
              </div>
            </div>
          )}
          {rules.map((r, i) => (
            <div key={i} className="ui-frow" style={{height:"auto",padding:"10px 6px 10px 12px",alignItems:"flex-start"}}>
              <span className="ui-count">{i+1}</span>
              <span style={{ flex: 1, fontSize: 13, wordBreak: "break-word" }}>{r}</span>
              {!readonly && (
                <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                  <RuleBtn onClick={() => moveRule(i, -1)} disabled={i === 0} title="Move up"><ArrowUp/></RuleBtn>
                  <RuleBtn onClick={() => moveRule(i, 1)} disabled={i === rules.length - 1} title="Move down"><ArrowDown/></RuleBtn>
                  <RuleBtn onClick={() => removeRule(i)} danger title="Remove"><X/></RuleBtn>
                </div>
              )}
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}

function RuleBtn({ onClick, disabled, danger, children, title }: { onClick: () => void; disabled?: boolean; danger?: boolean; children: React.ReactNode; title?: string }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      className={`ui-iconbtn ui-iconbtn--sm ${danger ? "is-danger" : ""}`}

    >{children}</button>
  );
}
