import { useEffect, useState } from "react";
import { Code2, Monitor, Smartphone } from "lucide-react";
import { AGENT_ADMIN, type AgentDeployment, type WidgetDesign } from "../../../api/agents";
import { api } from "../../../api/client";
import { Btn, ErrorBanner, Modal, Spinner, Tabs } from "../../../components";
import { WidgetPreview } from "./WidgetPreview";

type Source = "html" | "css";
const sourceTabs = [{ key: "html", label: "HTML" }, { key: "css", label: "CSS" }];

export function WidgetDesignEditor({ deployment, path, onClose, onPublished }: {
  deployment: AgentDeployment; path: string; onClose: () => void; onPublished: (deployment: AgentDeployment) => void;
}) {
  const [starter, setStarter] = useState<WidgetDesign>();
  const [draft, setDraft] = useState(deployment.widget_design ?? undefined);
  const [validated, setValidated] = useState<{ source: WidgetDesign; design: WidgetDesign }>();
  const [source, setSource] = useState<Source>("html");
  const [mobile, setMobile] = useState(false);
  const [busy, setBusy] = useState(false);
  const [validationError, setValidationError] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    api.get<WidgetDesign>(`${AGENT_ADMIN}/widget-template`).then(template => {
      if (!current) return;
      setStarter(template);
      setDraft(existing => existing ?? template);
    }).catch(error => { if (current) setError(error.message); });
    return () => { current = false; };
  }, []);

  useEffect(() => {
    if (!draft) return;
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
  }, [draft]);

  async function publish(design: WidgetDesign | null) {
    setBusy(true);
    setError("");
    try {
      onPublished(await api.put<AgentDeployment>(`${path}/${deployment.id}/widget-design`, { design }));
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally { setBusy(false); }
  }

  return <Modal title="Customize widget" description="Edit the layout and styles, then publish to update this deployment’s existing embed."
    width={1080} onClose={() => { if (!busy) onClose(); }}>
    <div className="ui-stack">
      {error && <ErrorBanner message={error} />}
      {(!draft && !error) && <Spinner />}
      <div className="widget-editor-grid">
        <section className="widget-editor-pane">
          <Tabs tabs={sourceTabs} active={source} onChange={tab => setSource(tab as Source)} />
          {draft && <textarea className="widget-editor-code" aria-label={source === "html" ? "Widget HTML" : "Widget CSS"}
            spellCheck={false} autoCapitalize="off" autoCorrect="off" wrap="off"
            disabled={busy} value={draft[source]} maxLength={source === "html" ? 65_536 : 32_768}
            onChange={event => setDraft({ ...draft, [source]: event.target.value })} />}
          <p className="ui-hint">{source === "html"
            ? "Place the data-widget slots in your layout. Add data-widget-label to change a button label or input prompt."
            : "Style the widget with any CSS layout. Use var(--accent) for the deployment’s widget color."}</p>
          {validationError && <ErrorBanner message={validationError} />}
        </section>
        <section className="widget-editor-pane">
          <div className="widget-preview-head">
            <strong>Live preview</strong>
            <div className="ui-row" role="group" aria-label="Preview width">
              <Btn size="sm" variant={mobile ? "secondary" : "primary"} aria-pressed={!mobile} onClick={() => setMobile(false)}><Monitor />Desktop</Btn>
              <Btn size="sm" variant={mobile ? "primary" : "secondary"} aria-pressed={mobile} onClick={() => setMobile(true)}><Smartphone />Mobile</Btn>
            </div>
          </div>
          <div className="widget-preview-stage">
            <WidgetPreview deployment={deployment} design={validated?.design} mobile={mobile} />
          </div>
          <p className="ui-hint">Try the layout with sample messages before publishing.</p>
        </section>
      </div>
      <div className="widget-editor-footer">
        <div className="ui-row">
          <Btn variant="ghost" disabled={!starter || busy} onClick={() => setDraft(starter)}><Code2 />Insert starter template</Btn>
          {deployment.widget_design && <Btn variant="ghost" disabled={busy} onClick={() => void publish(null)}>Use default widget</Btn>}
        </div>
        <div className="ui-row">
          <Btn variant="secondary" disabled={busy} onClick={onClose}>Cancel</Btn>
          <Btn disabled={busy || !validated || validated.source !== draft} onClick={() => { if (validated) void publish(validated.design); }}>
            {busy ? "Publishing…" : "Publish design"}
          </Btn>
        </div>
      </div>
    </div>
  </Modal>;
}
