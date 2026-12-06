import { useEffect, useMemo, useState } from "react";
import { BookmarkPlus, ExternalLink, Monitor, Smartphone } from "lucide-react";
import { AGENT_ADMIN, type AgentDeployment, type WidgetDesign } from "../../../api/agents";
import { api } from "../../../api/client";
import { CREATIVES, type Creative } from "../../../api/creatives";
import { useSession } from "../../../auth/SessionContext";
import { NewCreative } from "../../Creatives/CreativesPage";
import { Btn, Confirm, ErrorBanner, Field, Modal, Spinner, Tabs, Toggle } from "../../../components";
import { WidgetPreview, useWidgetTestPage } from "./WidgetPreview";
import "./deployment-editor.css";

type Source = "appearance" | "html" | "css";
type Appearance = Pick<AgentDeployment, "widget_title" | "widget_subtitle" | "widget_launcher_text" | "widget_theme" | "widget_expand"
  | "welcome" | "color" | "placement">;

const appearanceOf = ({ widget_title, widget_subtitle, widget_launcher_text, widget_theme, widget_expand, welcome, color, placement }: AgentDeployment): Appearance =>
  ({ widget_title, widget_subtitle, widget_launcher_text, widget_theme, widget_expand, welcome, color, placement });
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
// A design that sets its own color in its CSS, e.g. :root { --accent: #ff4b14; }. That wins over the deployment's
// widget color, so the color field edits it there instead.
const DESIGN_ACCENT = /(:root\s*\{[^}]*?--accent\s*:\s*)(#[0-9a-f]{3,8})\b/i;
const fullHex = (color: string) => /^#[0-9a-f]{3}$/i.test(color) ? "#" + [...color.slice(1)].map(c => c + c).join("") : color.slice(0, 7);
// Everything about how the website widget looks: its texts, color and position, and either the default layout or a
// custom HTML and CSS design. Saving updates the deployment's existing embed.
export function WidgetDesignEditor({ deployment, path, onClose, onPublished }: {
  deployment: AgentDeployment; path: string; onClose: () => void; onPublished: (deployment: AgentDeployment) => void;
}) {
  const { can } = useSession();
  const [starter, setStarter] = useState<WidgetDesign>();
  // Widget designs from Manage → Creatives, built-in and your own, to start this design from.
  const [templates, setTemplates] = useState<Creative[]>([]);
  const [replacing, setReplacing] = useState<WidgetDesign>();
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [savedTemplate, setSavedTemplate] = useState("");
  const [appearance, setAppearance] = useState(() => appearanceOf(deployment));
  const [custom, setCustom] = useState(Boolean(deployment.widget_design));
  // Choosing "Default widget" keeps the custom design on the deployment, so it comes back here when switching again.
  const [draft, setDraft] = useState(deployment.widget_design ?? deployment.saved_widget_design ?? undefined);
  const [validated, setValidated] = useState<{ source: WidgetDesign; design: WidgetDesign }>();
  const [source, setSource] = useState<Source>("appearance");
  const [mobile, setMobile] = useState(false);
  const [busy, setBusy] = useState(false);
  const [validationError, setValidationError] = useState("");
  const [error, setError] = useState("");
  const update = (patch: Partial<Appearance>) => setAppearance(value => ({ ...value, ...patch }));

  useEffect(() => {
    let current = true;
    api.get<WidgetDesign>(`${AGENT_ADMIN}/widget-template`).then(template => {
      if (!current) return;
      setStarter(template);
      setDraft(existing => existing ?? template);
    }).catch(error => { if (current) setError(error.message); });
    if (can("manage:creatives")) {
      api.get<Creative[]>(`${CREATIVES}?kind=widget`, { quiet: true }).then(list => { if (current) setTemplates(list); }).catch(() => undefined);
    }
    return () => { current = false; };
  }, [can]);

  useEffect(() => {
    if (!draft || !custom) return;
    const abort = new AbortController();
    setValidationError("");
    const timer = window.setTimeout(async () => {
      try {
        const design = await api.post<WidgetDesign>(`${AGENT_ADMIN}/widget-preview`, draft, { signal: abort.signal, quiet: true });
        if (!abort.signal.aborted) setValidated({ source: draft, design });
      } catch (error) {
        if (!abort.signal.aborted) setValidationError(error instanceof Error ? error.message : String(error));
      }
    }, 250);
    return () => { window.clearTimeout(timer); abort.abort(); };
  }, [draft, custom]);

  const design = custom ? validated?.design : null;
  const preview = useMemo(() => ({ ...deployment, ...appearance }), [deployment, appearance]);
  const openTestPage = useWidgetTestPage(preview, design);
  const designAccent = custom && draft ? draft.css.match(DESIGN_ACCENT)?.[2] : undefined;
  const shownColor = fullHex(designAccent ?? appearance.color);
  function setColor(color: string) {
    update({ color });
    if (designAccent && draft) setDraft({ ...draft, css: draft.css.replace(DESIGN_ACCENT, `$1${color}`) });
  }
  const designReady = !custom || Boolean(validated && validated.source === draft);

  async function save() {
    if (!designReady) return;
    setBusy(true);
    setError("");
    try {
      let row = deployment;
      if (!same(appearanceOf(deployment), appearance)) {
        row = await api.put<AgentDeployment>(`${path}/${deployment.id}`, { ...deployment, ...appearance }, { quiet: true });
      }
      const next = custom && validated ? validated.design : null;
      // The default widget: the custom design (as edited here, if it was) stays on the deployment for switching back.
      const keep = !next && validated && validated.source === draft ? validated.design : undefined;
      if (!same(deployment.widget_design, next) || (keep && !same(deployment.saved_widget_design, keep))) {
        row = await api.put<AgentDeployment>(`${path}/${deployment.id}/widget-design`, { design: next, ...(keep ? { keep } : {}) });
      }
      onPublished(row);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally { setBusy(false); }
  }

  // A template replaces the HTML and CSS here; ask first when they hold changes the template would lose.
  function applyTemplate(id: string) {
    const chosen = id === "starter" ? starter : templates.find(template => template.id === id)?.content as WidgetDesign | undefined;
    if (!chosen || !draft) return;
    const design = { html: chosen.html, css: chosen.css };
    const shape = (value?: WidgetDesign | null) => value && { html: value.html, css: value.css };
    const unchanged = [deployment.widget_design, deployment.saved_widget_design, starter, ...templates.map(template => template.content as WidgetDesign)]
      .some(known => same(shape(known), shape(draft)));
    if (unchanged) { setDraft(design); setSource("html"); } else setReplacing(design);
  }

  const sourceTabs = [{ key: "appearance", label: "Appearance" }, ...(custom ? [{ key: "html", label: "HTML" }, { key: "css", label: "CSS" }] : [])];
  return <Modal title="Customize widget" description="How this deployment’s website widget looks. Saving updates its existing embed."
    width={1080} onClose={() => { if (!busy) onClose(); }}>
    <div className="ui-stack">
      {error && <ErrorBanner message={error} />}
      {(!draft && !error) && <Spinner />}
      <div className="widget-editor-grid">
        <section className="widget-editor-pane">
          <Tabs tabs={sourceTabs} active={source} onChange={tab => setSource(tab as Source)} />
          {source === "appearance" && <div className="deployment-editor">
            <Field label="Layout">
              <select className="ui-select" value={custom ? "custom" : "default"} disabled={busy}
                onChange={event => { setCustom(event.target.value === "custom"); setValidationError(""); }}>
                <option value="default">Default widget</option>
                <option value="custom">Custom design (HTML and CSS)</option>
              </select>
            </Field>
            <div className="deployment-editor__pair">
              <Field label="Widget title">
                <input className="ui-input" maxLength={60} placeholder={deployment.name || "Assistant"} value={appearance.widget_title ?? ""}
                  onChange={event => update({ widget_title: event.target.value })} />
              </Field>
              <Field label="Subtitle">
                <input className="ui-input" maxLength={90} placeholder="AI assistant · Business name" value={appearance.widget_subtitle ?? "AI assistant"}
                  onChange={event => update({ widget_subtitle: event.target.value })} />
              </Field>
            </div>
            <div className="deployment-editor__pair">
              <Field label="Launcher text" hint={custom ? "Replaces the design’s own launcher label." : undefined}>
                <input className="ui-input" maxLength={40} placeholder={deployment.chat ? "Chat with us" : "Talk to us"}
                  value={appearance.widget_launcher_text ?? ""} onChange={event => update({ widget_launcher_text: event.target.value })} />
              </Field>
              <Field label="Widget position">
                <select className="ui-select" value={appearance.placement} onChange={event => update({ placement: event.target.value as Appearance["placement"] })}>
                  <option value="right">Right</option><option value="left">Left</option>
                </select>
              </Field>
            </div>
            <div className="deployment-editor__pair">
              <label className="ui-field">
                <span className="ui-label">Widget color</span>
                <span className="deployment-editor__color"><input type="color" aria-label="Widget color" value={shownColor}
                  onChange={event => setColor(event.target.value)} /><code>{shownColor.toUpperCase()}</code></span>
              </label>
              {!custom && <Field label="Widget theme">
                <select className="ui-select" value={appearance.widget_theme ?? "dark"}
                  onChange={event => update({ widget_theme: event.target.value as Appearance["widget_theme"] })}>
                  <option value="dark">Dark</option><option value="light">Light</option><option value="auto">Follow visitor’s system</option>
                </select>
              </Field>}
            </div>
            <p className="ui-hint">{designAccent
              ? "This design sets its own color in its CSS (--accent). Changing the color here changes it in the design."
              : custom
              ? "The color is var(--accent) in your CSS. Set --accent in the design, or in your website’s CSS, to use another color."
              : "Your website’s CSS can restyle the widget too, e.g. .orchestrator-agent-widget { --accent: #0a7f6f; }"}</p>
            <div className="deployment-editor__state">
              <div>
                <strong>Expand button</strong>
                <p className="ui-hint">Lets visitors open the widget as a centered window over the page.</p>
              </div>
              <Toggle label="Expand button" checked={appearance.widget_expand !== false} onChange={widget_expand => update({ widget_expand })} />
            </div>
            <Field label="Fallback greeting" hint="Used when Behaviour has no greeting for the selected language.">
              <textarea rows={3} className="ui-textarea deployment-editor__greeting" maxLength={280} value={appearance.welcome}
                onChange={event => update({ welcome: event.target.value })} />
            </Field>
          </div>}
          {source !== "appearance" && draft && <>
            <textarea className="widget-editor-code" aria-label={source === "html" ? "Widget HTML" : "Widget CSS"}
              spellCheck={false} autoCapitalize="off" autoCorrect="off" wrap="off"
              disabled={busy} value={draft[source]} maxLength={source === "html" ? 65_536 : 32_768}
              onChange={event => setDraft({ ...draft, [source]: event.target.value })} />
            <p className="ui-hint">{source === "html"
              ? "Place the data-widget slots in your layout. Add data-widget-label to change a button label or input prompt."
              : "Style the widget with any CSS layout. var(--accent) is the widget color; set --accent here to use another. [data-expanded] styles the expanded window. Images and fonts must be data: URLs."}</p>
          </>}
          {custom && validationError && <ErrorBanner message={validationError} />}
        </section>
        <section className="widget-editor-pane">
          <div className="widget-preview-head">
            <strong>Live preview</strong>
            <div className="ui-row">
              <Btn size="sm" variant="ghost" disabled={design === undefined} onClick={openTestPage}
                title="Open a sample website in a new tab with this widget on it"><ExternalLink />Test page</Btn>
            <div className="ui-row" role="group" aria-label="Preview width">
              <Btn size="sm" variant={mobile ? "secondary" : "primary"} aria-pressed={!mobile} onClick={() => setMobile(false)}><Monitor />Desktop</Btn>
              <Btn size="sm" variant={mobile ? "primary" : "secondary"} aria-pressed={mobile} onClick={() => setMobile(true)}><Smartphone />Mobile</Btn>
            </div>
            </div>
          </div>
          <div className="widget-preview-stage">
            <WidgetPreview key={custom ? "custom" : "default"} deployment={preview} design={design} mobile={mobile} />
          </div>
          <p className="ui-hint">Try the layout with sample messages before saving. Expand it, start a sample call from the voice button, or open the test page to see it on a sample website.</p>
        </section>
      </div>
      <div className="widget-editor-footer">
        <div className="ui-row">
          {custom && <select className="ui-select widget-template-picker" aria-label="Start from a template" value="" disabled={!draft || busy}
            onChange={event => applyTemplate(event.target.value)}>
            <option value="" disabled>Start from a template…</option>
            {templates.length ? templates.map(template => <option key={template.id} value={template.id}>{template.name}{template.builtin ? "" : " (yours)"}</option>)
              : <option value="starter">Starter</option>}
          </select>}
          {custom && can("manage:creatives") && <Btn variant="ghost" disabled={!draft || busy} onClick={() => setSavingTemplate(true)}><BookmarkPlus />Save as template</Btn>}
          {savedTemplate && <span className="ui-hint">Saved to Creatives as “{savedTemplate}”.</span>}
        </div>
        <div className="ui-row">
          <Btn variant="secondary" disabled={busy} onClick={onClose}>Cancel</Btn>
          <Btn disabled={busy || !designReady} onClick={() => void save()}>{busy ? "Saving…" : "Save widget"}</Btn>
        </div>
      </div>
    </div>
    {replacing && <Confirm message="Replace this design’s HTML and CSS with the template? Your changes here will be lost."
      onConfirm={() => { setDraft({ html: replacing.html, css: replacing.css }); setSource("html"); setReplacing(undefined); }}
      onCancel={() => setReplacing(undefined)} />}
    {savingTemplate && draft && <NewCreative kind="widget" templates={templates} content={{ html: draft.html, css: draft.css }}
      onClose={() => setSavingTemplate(false)}
      onCreated={created => { setSavingTemplate(false); setTemplates(list => [...list, created]); setSavedTemplate(created.name); }} />}
  </Modal>;
}
