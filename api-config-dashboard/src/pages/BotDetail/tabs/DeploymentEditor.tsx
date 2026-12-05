import { useEffect, useId, useState, type FormEvent } from "react";
import { ChevronDown, CircleAlert, MessageSquare, Mic } from "lucide-react";
import type { AgentDeployment, AgentSettings, AgentTool } from "../../../api/agents";
import type { App } from "../../../api/types";
import { Btn, Field, Modal, Tabs, Toggle } from "../../../components";
import { WidgetPreview } from "./WidgetPreview";
import "./deployment-editor.css";

export interface GatewaySettings {
  public_base_url: string | null;
  publish_chat: boolean;
  publish_voice: boolean;
  voice_runtime_ready: boolean;
}
const tabs = [{ key: "general", label: "General" }, { key: "access", label: "Access" }, { key: "appearance", label: "Appearance" }];

interface Props {
  initial: AgentDeployment;
  settings: AgentSettings | null;
  gateway: GatewaySettings | null;
  apps: App[];
  verificationTools: AgentTool[];
  onSave: (draft: AgentDeployment) => Promise<void>;
  onClose: () => void;
}

export function DeploymentEditor({ initial, settings, gateway, apps, verificationTools, onSave, onClose }: Props) {
  const formId = useId();
  const [draft, setDraft] = useState(initial);
  const [tab, setTab] = useState("general");
  const [origins, setOrigins] = useState(initial.origins.join("\n"));
  const [showAccount, setShowAccount] = useState(Boolean(initial.auth_app_id));
  const [showVerification, setShowVerification] = useState(Boolean(initial.verifier_endpoint_id));
  const [showPreview, setShowPreview] = useState(false);
  const [focusField, setFocusField] = useState<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const update = (patch: Partial<AgentDeployment>) => { setDraft(value => ({ ...value, ...patch })); setError(""); };
  const close = () => { if (!busy) onClose(); };

  useEffect(() => {
    if (!focusField) return;
    focusField.focus();
    setFocusField(undefined);
  }, [focusField]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const invalid = event.currentTarget.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("input:invalid,select:invalid,textarea:invalid");
    if (invalid) {
      setTab(invalid.closest<HTMLElement>("[data-section]")?.dataset.section ?? "general");
      if (invalid.closest("details")) setShowAccount(true);
      setFocusField(invalid);
      setError(invalid.dataset.validationMessage ?? invalid.validationMessage);
      return;
    }
    if (!draft.name.trim() || (!draft.chat && !draft.voice)) {
      setTab("general");
      setError(draft.name.trim() ? "Select Chat or Browser voice." : "Enter a deployment name.");
      return;
    }

    setBusy(true);
    setError("");
    try { await onSave({ ...draft, origins: origins.split(/[\s,]+/).filter(Boolean) }); }
    catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }

  const signInFields = <>
    <Field label="Sign-in app">
      <select className="ui-select" required={draft.access === "session"} data-validation-message="Choose a sign-in app." value={draft.auth_app_id ?? ""}
        onChange={event => update({ auth_app_id: event.target.value || null })}>
        <option value="">Select an app</option>
        {apps.filter(app => app.auth_required && (app.auth_mode === "session" || app.auth_mode === "both"))
          .map(app => <option key={app._id} value={app._id}>{app.name}</option>)}
      </select>
    </Field>
    {draft.auth_app_id && <Field label="Login page URL">
      <input type="url" className="ui-input" required data-validation-message="Enter a valid login page URL." value={draft.login_url ?? ""}
        onChange={event => update({ login_url: event.target.value || null })} />
    </Field>}
  </>;

  return <Modal title={draft.id ? "Edit deployment" : "New deployment"} width={680} onClose={close} footer={<>
    <Btn variant="secondary" disabled={busy} onClick={close}>Cancel</Btn>
    <Btn type="submit" form={formId} disabled={busy}>{busy ? "Saving…" : "Save deployment"}</Btn>
  </>}>
    <form id={formId} className="deployment-editor" onSubmit={submit} noValidate>
      <Tabs tabs={tabs} active={tab} onChange={setTab} />
      {error && <div className="ui-callout ui-callout--danger" role="alert"><CircleAlert aria-hidden="true" /><span>{error}</span></div>}
      <section role="tabpanel" aria-label="General settings" className="deployment-editor__section" data-section="general" hidden={tab !== "general"}>
        <Field label="Name">
          <input className="ui-input" required maxLength={100} value={draft.name} onChange={event => update({ name: event.target.value })} />
        </Field>
        <div className="deployment-editor__state">
          <div>
            <strong>Deployment status</strong>
            <p className="ui-hint">{draft.active ? "Active" : "Disabled"}</p>
          </div>
          <Toggle label="Deployment active" checked={draft.active} onChange={active => update({ active })} />
        </div>
        <fieldset className="deployment-editor__channels">
          <legend>Channels</legend>
          <div className="deployment-editor__pair">
            <label><MessageSquare size={16} aria-hidden="true" /> Chat
              <input type="checkbox" disabled={!settings?.chat} checked={Boolean(settings?.chat && draft.chat)}
                onChange={event => update({ chat: event.target.checked })} />
            </label>
            <label><Mic size={16} aria-hidden="true" /> Browser voice
              <input type="checkbox" disabled={!settings?.voice} checked={Boolean(settings?.voice && draft.voice)}
                onChange={event => update({ voice: event.target.checked })} />
            </label>
          </div>
        </fieldset>
        {draft.active && ((draft.chat && !gateway?.publish_chat) || (draft.voice && !gateway?.publish_voice))
          && <p className="ui-hint">Publishing the selected channels requires an active license. You can save a disabled deployment.</p>}
        {draft.voice && gateway && !gateway.voice_runtime_ready && <p className="ui-hint">Configure the Relay runtime before starting voice sessions.</p>}
      </section>

      <section role="tabpanel" aria-label="Access settings" className="deployment-editor__section" data-section="access" hidden={tab !== "access"}>
        <Field label="Visitor access">
          <select className="ui-select" value={draft.access} onChange={event => update({ access: event.target.value as AgentDeployment["access"] })}>
            <option value="public">Public</option><option value="session">Sign-in required</option>
          </select>
        </Field>
        <Field label="Allowed website origins" hint="Enter one origin per line. An empty list allows server-side access only.">
          <textarea className="ui-textarea ui-textarea--mono deployment-editor__origins" rows={3} placeholder="https://www.example.com"
            value={origins} onChange={event => { setOrigins(event.target.value); setError(""); }} />
        </Field>
        {draft.access === "session" ? <div className="deployment-editor__pair">{signInFields}</div> :
          <details className="deployment-editor__disclosure" open={showAccount} onToggle={event => setShowAccount(event.currentTarget.open)}>
            <summary>Sign-in app <span>{draft.auth_app_id ? "Configured" : "Optional"}</span><ChevronDown size={15} aria-hidden="true" /></summary>
            <div className="deployment-editor__disclosure-body">
              <p className="ui-hint">Connect an app for visitors who need signed-in tools.</p>
              <div className="deployment-editor__pair">{signInFields}</div>
            </div>
          </details>}
        <details className="deployment-editor__disclosure" open={showVerification} onToggle={event => setShowVerification(event.currentTarget.open)}>
          <summary>Record verification <span>{draft.verifier_endpoint_id ? "Configured" : "Optional"}</span><ChevronDown size={15} aria-hidden="true" /></summary>
          <div className="deployment-editor__disclosure-body">
            <Field label="Verify record endpoint" hint="Receives the reference and code. Returns verified and resource_id.">
              <select className="ui-select" value={draft.verifier_endpoint_id ?? ""}
                onChange={event => update({ verifier_endpoint_id: event.target.value || null, ...(event.target.value ? {} : { challenge_endpoint_id: null }) })}>
                <option value="">No record verification</option>
                {verificationTools.filter(tool => tool.arguments.includes("code")).map(tool => <option key={tool.id} value={tool.id}>{tool.name}</option>)}
              </select>
            </Field>
            {draft.verifier_endpoint_id && <Field label="Send verification code endpoint">
              <select className="ui-select" value={draft.challenge_endpoint_id ?? ""}
                onChange={event => update({ challenge_endpoint_id: event.target.value || null })}>
                <option value="">No send-code action</option>
                {verificationTools.filter(tool => tool.id !== draft.verifier_endpoint_id)
                  .map(tool => <option key={tool.id} value={tool.id}>{tool.name}</option>)}
              </select>
            </Field>}
          </div>
        </details>
      </section>

      <section role="tabpanel" aria-label="Appearance settings" className="deployment-editor__section" data-section="appearance" hidden={tab !== "appearance"}>
        <div className="deployment-editor__pair">
          <Field label="Widget title">
            <input className="ui-input" maxLength={60} placeholder={draft.name || "Assistant"} value={draft.widget_title ?? ""}
              onChange={event => update({ widget_title: event.target.value })} />
          </Field>
          <Field label="Subtitle">
            <input className="ui-input" maxLength={90} placeholder="AI assistant · Business name" value={draft.widget_subtitle ?? "AI assistant"}
              onChange={event => update({ widget_subtitle: event.target.value })} />
          </Field>
        </div>
        <div className="deployment-editor__pair">
          <Field label="Launcher text">
            <input className="ui-input" maxLength={40} placeholder={draft.chat ? "Chat with us" : "Talk to us"}
              value={draft.widget_launcher_text ?? ""} onChange={event => update({ widget_launcher_text: event.target.value })} />
          </Field>
          <Field label="Widget theme">
            <select className="ui-select" value={draft.widget_theme ?? "dark"}
              onChange={event => update({ widget_theme: event.target.value as AgentDeployment["widget_theme"] })}>
              <option value="dark">Dark</option><option value="light">Light</option><option value="auto">Follow visitor’s system</option>
            </select>
          </Field>
        </div>
        <Field label="Fallback greeting" hint="Used when Behaviour has no greeting for the selected language.">
          <textarea rows={3} className="ui-textarea deployment-editor__greeting" maxLength={280} value={draft.welcome}
            onChange={event => update({ welcome: event.target.value })} />
        </Field>
        <div className="deployment-editor__pair">
          <label className="ui-field">
            <span className="ui-label">Widget color</span>
            <span className="deployment-editor__color"><input type="color" aria-label="Widget color" value={draft.color}
              onChange={event => update({ color: event.target.value })} /><code>{draft.color.toUpperCase()}</code></span>
          </label>
          <Field label="Widget position">
            <select className="ui-select" value={draft.placement} onChange={event => update({ placement: event.target.value as AgentDeployment["placement"] })}>
              <option value="right">Right</option><option value="left">Left</option>
            </select>
          </Field>
        </div>
        <details className="deployment-editor__disclosure" open={showPreview} onToggle={event => setShowPreview(event.currentTarget.open)}>
          <summary>Preview default widget <ChevronDown size={15} aria-hidden="true" /></summary>
          {showPreview && <div className="deployment-editor__disclosure-body">
            <WidgetPreview deployment={draft} design={null} />
          </div>}
        </details>
      </section>
    </form>
  </Modal>;
}
