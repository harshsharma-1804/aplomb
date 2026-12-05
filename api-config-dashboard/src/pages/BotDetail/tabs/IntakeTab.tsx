import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { api } from "../../../api/client";
import { AGENT_ADMIN, type AgentIntake, type AgentSettings, type IntakeQuestion, type IntakeVerificationSource, type LanguageSettings } from "../../../api/agents";
import { Btn, Card, ErrorBanner, Field, SectionHead, Spinner, Toggle } from "../../../components";
import { usePageSave } from "../../../components/PageSave";
import { agentLanguages, languageName } from "./agentVoice";

const kinds = [
  { value: "text", label: "Text" }, { value: "reference", label: "Policy or record number" },
  { value: "phone", label: "Phone number" }, { value: "code", label: "Verification code" },
  { value: "email", label: "Email address" }, { value: "number", label: "Number" },
  { value: "boolean", label: "Yes or no" }, { value: "date", label: "Date (YYYY-MM-DD)" },
] as const;

export function IntakeTab({ agentId, readonly }: { agentId: string; readonly: boolean }) {
  const path = `${AGENT_ADMIN}/${agentId}`;
  const [draft, setDraft] = useState<AgentIntake>();
  const [languages, setLanguages] = useState<LanguageSettings>();
  const [sources, setSources] = useState<IntakeVerificationSource[]>([]);
  const [language, setLanguage] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  usePageSave({ intake: draft }, save, { enabled: !readonly, ready: Boolean(draft), disabled: saving });

  useEffect(() => {
    let active = true;
    Promise.all([
      api.get<AgentIntake>(`${path}/intake`), api.get<AgentSettings>(`${path}/settings`), api.get<IntakeVerificationSource[]>(`${path}/intake-sources`),
    ]).then(([intake, settings, options]) => {
      if (!active) return;
      const configured = agentLanguages(settings);
      setDraft(intake);
      setLanguages(configured);
      setSources(options);
      setLanguage(configured.default);
    }).catch(error => { if (active) setError(String(error)); });
    return () => { active = false; };
  }, [path]);

  async function save() {
    if (!draft) return;
    setSaving(true);
    setError("");
    try { setDraft(await api.put<AgentIntake>(`${path}/intake`, draft, { quiet: true })); }
    catch (error) { setError(error instanceof Error ? error.message : String(error)); throw error; }
    finally { setSaving(false); }
  }

  if (!draft || !languages) return error ? <ErrorBanner message={error} /> : <Spinner />;
  const intake = draft;
  const verification = intake.verification;
  const source = sources.find(item => item.id === verification?.endpoint_id);
  const disabled = readonly || saving;
  function update(patch: Partial<AgentIntake>) {
    setError("");
    setDraft({ ...intake, ...patch });
  }
  function editQuestion(id: string, patch: Partial<IntakeQuestion>) {
    update({ questions: intake.questions.map(question => question.id === id ? { ...question, ...patch } : question) });
  }
  function moveQuestion(index: number, offset: number) {
    const questions = [...intake.questions];
    const selected = questions.splice(index, 1)[0];
    if (!selected) return;
    questions.splice(index + offset, 0, selected);
    update({ questions });
  }
  function removeQuestion(id: string) {
    update({
      questions: intake.questions.filter(item => item.id !== id),
      verification: verification && { ...verification, inputs: verification.inputs.filter(item => item.question_id !== id) },
    });
  }
  function selectSource(id: string) {
    const option = sources.find(item => item.id === id);
    const outputs = option?.outputs.filter(field => field.type === "boolean") ?? [];
    update({ verification: option ? {
      endpoint_id: id, inputs: [], verified_field: outputs.find(field => field.path === "verified")?.path ?? outputs[0]?.path ?? "",
      resource_field: option.outputs.find(field => field.path === "resource_id" && field.type !== "boolean")?.path ?? null,
    } : undefined });
  }

  return <div className="ui-stack">
    {error && <ErrorBanner message={error} />}
    <Card>
      <SectionHead title="Conversation intake" action={<Toggle label="Enable intake" checked={intake.enabled} disabled={disabled}
        onChange={enabled => update({ enabled })} />} />
      <div className="ui-card__body ui-stack">
        <p className="ui-hint">The agent asks these questions after its greeting, in both Chat and Talk. Set the greeting in Behaviour.</p>
        {languages.options.length > 1 && <Field label="Editing language">
          <select className="ui-select" value={language} onChange={event => setLanguage(event.target.value)}>
            {languages.options.map(code => <option key={code} value={code}>{languageName(code)}</option>)}
          </select>
        </Field>}
        <div className="ui-formgrid">
          <Field label="Introduction">
            <textarea rows={2} className="ui-textarea" disabled={disabled} maxLength={280} value={intake.intro[language] ?? ""}
              placeholder="I’ll ask a few questions before we get started."
              onChange={event => update({ intro: { ...intake.intro, [language]: event.target.value } })} />
          </Field>
          <Field label="After intake">
            <textarea rows={2} className="ui-textarea" disabled={disabled} maxLength={280} value={intake.handoff[language] ?? ""}
              placeholder="How can I help you today?"
              onChange={event => update({ handoff: { ...intake.handoff, [language]: event.target.value } })} />
          </Field>
        </div>
      </div>
    </Card>
    <Card>
      <SectionHead title="Questions" action={<Btn variant="secondary" size="sm" disabled={disabled || intake.questions.length >= 8}
        onClick={() => update({ questions: [...intake.questions, { id: crypto.randomUUID(), kind: "text", prompt: {} }] })}><Plus />Add question</Btn>} />
      <div className="ui-card__body ui-stack">
        {intake.questions.length === 0 && <p className="ui-hint">Add questions in the order the agent should ask them.</p>}
        {intake.questions.map((question, index) => <fieldset className="ui-stack" key={question.id} style={{ margin: 0, padding: 12, border: "1px solid var(--border)", borderRadius: 10, minWidth: 0 }}>
          <legend>Question {index + 1}</legend>
          <div className="ui-formgrid">
            <Field label="Field name">
              <input className="ui-input" disabled={disabled} maxLength={80} value={question.label ?? ""} placeholder="e.g. Account email"
                onChange={event => editQuestion(question.id, { label: event.target.value })} />
            </Field>
            <Field label="Answer type">
              <select className="ui-select" disabled={disabled} value={question.kind}
                onChange={event => editQuestion(question.id, { kind: event.target.value as IntakeQuestion["kind"] })}>
                {kinds.map(kind => <option key={kind.value} value={kind.value}>{kind.label}</option>)}
              </select>
            </Field>
          </div>
          <Field label="Prompt">
            <textarea rows={2} className="ui-textarea" disabled={disabled} maxLength={280} value={question.prompt[language] ?? ""}
              onChange={event => editQuestion(question.id, { prompt: { ...question.prompt, [language]: event.target.value } })} />
          </Field>
          {!readonly && <div className="ui-row">
            <button type="button" aria-label={`Move question ${index + 1} up`} className="ui-iconbtn" disabled={disabled || index === 0} onClick={() => moveQuestion(index, -1)}><ArrowUp /></button>
            <button type="button" aria-label={`Move question ${index + 1} down`} className="ui-iconbtn" disabled={disabled || index === intake.questions.length - 1} onClick={() => moveQuestion(index, 1)}><ArrowDown /></button>
            <button type="button" aria-label={`Remove question ${index + 1}`} className="ui-iconbtn ui-iconbtn--danger" disabled={disabled}
              onClick={() => removeQuestion(question.id)}><X /></button>
          </div>}
        </fieldset>)}
      </div>
    </Card>
    <Card>
      <SectionHead title="Record verification" action={<Toggle label="Require record verification" checked={intake.verify_record}
        disabled={disabled} onChange={verify_record => update({ verify_record })} />} />
      <div className="ui-card__body ui-stack">
        {intake.verify_record && <>
          <div className="ui-formgrid">
            <Field label="Verification source" hint="Choose a published POST endpoint from an AI-enabled app.">
              <select className="ui-select" value={verification?.endpoint_id ?? ""} disabled={disabled} onChange={event => selectSource(event.target.value)}>
                <option value="">Choose an endpoint</option>
                {verification && !source && <option value={verification.endpoint_id}>Unavailable endpoint</option>}
                {sources.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
              </select>
            </Field>
            <Field label="Maximum attempts">
              <select className="ui-select" value={intake.max_attempts} disabled={disabled} onChange={event => update({ max_attempts: Number(event.target.value) })}>
                {[1, 2, 3, 4, 5].map(attempt => <option key={attempt} value={attempt}>{attempt}</option>)}
              </select>
            </Field>
          </div>
          {!sources.length && <p className="ui-hint">Add a POST endpoint with typed request fields and a boolean response field in App Registry.</p>}
          {source && verification && <>
            <strong>Request inputs</strong>
            <div className="ui-formgrid">
              {source.inputs.map(field => {
                const questionId = verification.inputs.find(input => input.argument === field.name)?.question_id ?? "";
                const candidates = intake.questions.map((question, index) => ({ question, index })).filter(({ question }) =>
                  (question.kind === "number" || question.kind === "boolean" ? question.kind : "string") === field.type);
                return <Field key={field.name} label={field.name + (field.required ? " (required)" : "")}>
                  <select className="ui-select" value={questionId} disabled={disabled} onChange={event => {
                    const question_id = event.target.value;
                    const inputs = verification.inputs.filter(input => input.argument !== field.name);
                    if (question_id) inputs.push({ argument: field.name, question_id });
                    update({ verification: { ...verification, inputs } });
                  }}>
                    <option value="">{field.required ? "Choose an intake field" : "Leave unmapped"}</option>
                    {candidates.map(({ question, index }) => <option key={question.id} value={question.id}>
                      {question.label || question.prompt[languages.default] || `Question ${index + 1}`}
                    </option>)}
                  </select>
                </Field>;
              })}
            </div>
            <strong>Response</strong>
            <div className="ui-formgrid">
              <Field label="Verification result" hint="The response field must be true for intake to complete.">
                <select className="ui-select" disabled={disabled} value={verification.verified_field}
                  onChange={event => update({ verification: { ...verification, verified_field: event.target.value } })}>
                  {source.outputs.filter(output => output.type === "boolean").map(output => <option key={output.path}>{output.path}</option>)}
                </select>
              </Field>
              <Field label="Verified record ID" hint="Optional. Gives verified-record tools an ID to use.">
                <select className="ui-select" disabled={disabled} value={verification.resource_field ?? ""}
                  onChange={event => update({ verification: { ...verification, resource_field: event.target.value || null } })}>
                  <option value="">No record ID</option>
                  {source.outputs.filter(output => output.type !== "boolean").map(output => <option key={output.path}>{output.path}</option>)}
                </select>
              </Field>
            </div>
          </>}
          <div className="ui-formgrid">
            <Field label="Retry message">
              <textarea rows={2} className="ui-textarea" disabled={disabled} maxLength={280} value={intake.retry?.[language] ?? ""}
                placeholder="Those details didn’t match. Let’s try again."
                onChange={event => update({ retry: { ...intake.retry, [language]: event.target.value } })} />
            </Field>
            <Field label="Final failure message">
              <textarea rows={2} className="ui-textarea" disabled={disabled} maxLength={280} value={intake.failure?.[language] ?? ""}
                placeholder="I couldn’t verify your details. Please contact support."
                onChange={event => update({ failure: { ...intake.failure, [language]: event.target.value } })} />
            </Field>
          </div>
        </>}
      </div>
    </Card>
  </div>;
}
