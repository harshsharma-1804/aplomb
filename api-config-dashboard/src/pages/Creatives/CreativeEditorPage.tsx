import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Copy, ExternalLink, Monitor, Save, Smartphone, Trash2 } from "lucide-react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import type { WidgetDesign } from "../../api/agents";
import { api } from "../../api/client";
import { CREATIVES, KIND_LABEL, isEmail, placeholdersOf, type Creative, type CreativeContent, type EmailContent } from "../../api/creatives";
import { Badge, Btn, Confirm, ErrorBanner, Field, Spinner, Tabs } from "../../components";
import { useBreadcrumb } from "../../components/BreadcrumbContext";
import { WidgetPreview, useWidgetTestPage } from "../BotDetail/tabs/WidgetPreview";
import { NewCreative } from "./CreativesPage";
import { sampleDeployment } from "./starters";
import "../BotDetail/tabs/deployment-editor.css";
import "./creatives.css";

type Meta = Pick<Creative, "name" | "slug" | "description">;
type Source = "html" | "css" | "subject";
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// One Creatives template: its HTML and CSS beside a live preview. Built-in templates open read-only.
export function CreativeEditorPage() {
  const { id = "" } = useParams();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [template, setTemplate] = useState<Creative>();
  const [meta, setMeta] = useState<Meta>({ name: "", slug: "", description: "" });
  const [content, setContent] = useState<CreativeContent>();
  const [source, setSource] = useState<Source>("html");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [duplicating, setDuplicating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  useBreadcrumb(pathname, [{ label: "Creatives", to: "/creatives" }, { label: template?.name ?? "Template" }]);

  useEffect(() => {
    let current = true;
    setTemplate(undefined); setError("");
    api.get<Creative>(`${CREATIVES}/${encodeURIComponent(id)}`, { quiet: true }).then(found => {
      if (!current) return;
      setTemplate(found);
      setMeta({ name: found.name, slug: found.slug, description: found.description });
      setContent(found.content);
      setSource("html");
    }).catch(error => { if (current) setError(error instanceof Error ? error.message : String(error)); });
    return () => { current = false; };
  }, [id]);

  const readOnly = Boolean(template?.builtin);
  const dirty = Boolean(template && content && (!same(content, template.content)
    || !same(meta, { name: template.name, slug: template.slug, description: template.description })));

  async function save() {
    if (!template || !content) return;
    setBusy(true); setError("");
    try {
      const saved = await api.put<Creative>(`${CREATIVES}/${encodeURIComponent(template.id)}`, { ...meta, content }, { quiet: true });
      setTemplate(saved); setContent(saved.content);
      setMeta({ name: saved.name, slug: saved.slug, description: saved.description });
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }

  async function remove() {
    if (!template) return;
    setDeleting(false);
    try { await api.del(`${CREATIVES}/${encodeURIComponent(template.id)}`); navigate("/creatives"); }
    catch { /* The API client displays the error. */ }
  }

  if (!template || !content) return <div className="ui-page"><div className="ui-page__body ui-stack">
    {error ? <><ErrorBanner message={error} /><div><Btn variant="secondary" onClick={() => navigate("/creatives")}><ArrowLeft />All templates</Btn></div></> : <Spinner />}
  </div></div>;

  const email = isEmail(content) ? content : undefined;
  const sources = email
    ? [{ key: "html", label: "HTML" }, { key: "css", label: "CSS" }, { key: "subject", label: "Subject and text" }]
    : [{ key: "html", label: "HTML" }, { key: "css", label: "CSS" }];
  const edit = (patch: Partial<EmailContent & WidgetDesign>) => setContent({ ...content, ...patch } as CreativeContent);

  return <div className="ui-page">
    <div className="ui-pagehead ui-row" style={{ justifyContent: "space-between" }}>
      <div>
        <h1 className="ui-row">{template.name}<Badge text={KIND_LABEL[template.kind]} />{readOnly && <Badge text="Built-in" />}</h1>
        <p className="ui-muted">{email
          ? "An email template. Endpoint scripts fill in its {{placeholders}} and send it with any email service."
          : "A chat and voice widget design. Pick it in an agent’s Customize widget to start a deployment’s design from it."}</p>
      </div>
      <div className="ui-row">
        <Btn variant="secondary" onClick={() => setDuplicating(true)}><Copy />Duplicate</Btn>
        {!readOnly && <Btn variant="ghost" onClick={() => setDeleting(true)}><Trash2 />Delete</Btn>}
        {!readOnly && <Btn disabled={busy || !dirty} onClick={() => void save()}><Save />{busy ? "Saving…" : "Save"}</Btn>}
      </div>
    </div>
    <div className="ui-page__body ui-stack">
      {error && <ErrorBanner message={error} />}
      {readOnly && <div className="creative-readonly">
        <span>Built-in templates can’t be changed. Duplicate it to make your own version.</span>
        <Btn size="sm" onClick={() => setDuplicating(true)}><Copy />Duplicate to edit</Btn>
      </div>}
      <div className="creative-meta">
        <Field label="Name"><input className="ui-input" maxLength={100} disabled={readOnly} value={meta.name}
          onChange={event => setMeta({ ...meta, name: event.target.value })} /></Field>
        <Field label="Code name"><input className="ui-input" maxLength={60} disabled={readOnly} value={meta.slug}
          onChange={event => setMeta({ ...meta, slug: event.target.value.toLowerCase() })} /></Field>
        <Field label="Description"><input className="ui-input" maxLength={300} disabled={readOnly} value={meta.description}
          placeholder="What it's for" onChange={event => setMeta({ ...meta, description: event.target.value })} /></Field>
      </div>
      <div className="widget-editor-grid">
        <section className="widget-editor-pane">
          <Tabs tabs={sources} active={source} onChange={key => setSource(key as Source)} />
          {source === "subject" && email ? <div className="ui-stack">
            <Field label="Subject" hint="Placeholders work here too, e.g. Your {{ app_name }} code.">
              <input className="ui-input" maxLength={200} readOnly={readOnly} value={email.subject}
                onChange={event => edit({ subject: event.target.value })} />
            </Field>
            <Field label="Plain-text version" hint="For inboxes that don’t show HTML. Leave it empty to make one from the HTML.">
              <textarea className="widget-editor-code" rows={12} spellCheck={false} readOnly={readOnly} value={email.text}
                maxLength={20_000} onChange={event => edit({ text: event.target.value })} />
            </Field>
          </div> : <>
            <textarea className="widget-editor-code" aria-label={source === "html" ? "Template HTML" : "Template CSS"}
              spellCheck={false} autoCapitalize="off" autoCorrect="off" wrap="off" readOnly={readOnly}
              value={(content as WidgetDesign)[source as "html" | "css"]}
              maxLength={email ? (source === "html" ? 200_000 : 64_000) : (source === "html" ? 65_536 : 32_768)}
              onChange={event => edit({ [source]: event.target.value })} />
            <p className="ui-hint">{email
              ? (source === "html"
                ? "{{ name }} puts in a value (HTML-escaped); {{{ name }}} puts in trusted HTML as it is. Scripts, forms and frames are unavailable in emails."
                : "Added to the email’s <head> as a <style> block. Many email apps ignore some CSS, so keep layouts simple.")
              : (source === "html"
                ? "Place the data-widget slots in your layout. Add data-widget-label to change a button label or input prompt."
                : "var(--accent) is the deployment’s widget color. [data-expanded] styles the expanded window. Images and fonts must be data: URLs.")}</p>
          </>}
        </section>
        <section className="widget-editor-pane">
          {email ? <EmailPreview content={email} /> : <WidgetDesignPreview design={content as WidgetDesign} />}
        </section>
      </div>
      {email && <UseInCode slug={meta.slug} names={placeholdersOf(email)} />}
    </div>
    {duplicating && <NewCreative kind={template.kind} from={template} templates={[template]} content={content}
      onClose={() => setDuplicating(false)} onCreated={created => { setDuplicating(false); navigate(`/creatives/${encodeURIComponent(created.id)}`); }} />}
    {deleting && <Confirm danger message={`Delete “${template.name}”? Scripts that render “${template.slug}” will stop working.`}
      onConfirm={() => void remove()} onCancel={() => setDeleting(false)} />}
  </div>;
}

function WidgetDesignPreview({ design }: { design: WidgetDesign }) {
  const [checked, setChecked] = useState<{ source: WidgetDesign; design: WidgetDesign }>();
  const [problem, setProblem] = useState("");
  const [mobile, setMobile] = useState(false);
  const openTestPage = useWidgetTestPage(sampleDeployment, checked?.design);

  useEffect(() => {
    const abort = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const result = await api.post<WidgetDesign>(`${CREATIVES}/check-widget`, design, { signal: abort.signal, quiet: true });
        if (!abort.signal.aborted) { setChecked({ source: design, design: result }); setProblem(""); }
      } catch (error) { if (!abort.signal.aborted) setProblem(error instanceof Error ? error.message : String(error)); }
    }, 250);
    return () => { window.clearTimeout(timer); abort.abort(); };
  }, [design]);

  return <>
    <div className="widget-preview-head">
      <strong>Live preview</strong>
      <div className="ui-row">
        <Btn size="sm" variant="ghost" disabled={!checked} onClick={openTestPage}
          title="Open a sample website in a new tab with this design on it"><ExternalLink />Test page</Btn>
        <div className="ui-row" role="group" aria-label="Preview width">
          <Btn size="sm" variant={mobile ? "secondary" : "primary"} aria-pressed={!mobile} onClick={() => setMobile(false)}><Monitor />Desktop</Btn>
          <Btn size="sm" variant={mobile ? "primary" : "secondary"} aria-pressed={mobile} onClick={() => setMobile(true)}><Smartphone />Mobile</Btn>
        </div>
      </div>
    </div>
    {problem && <ErrorBanner message={problem} />}
    <div className="widget-preview-stage">
      {checked ? <WidgetPreview deployment={sampleDeployment} design={checked.design} mobile={mobile} /> : <Spinner />}
    </div>
    <p className="ui-hint">Shown with sample texts and color. Each deployment uses its own title, launcher text and color.</p>
  </>;
}

function EmailPreview({ content }: { content: EmailContent }) {
  const names = useMemo(() => placeholdersOf(content), [content]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [rendered, setRendered] = useState<{ subject: string; html: string; text: string }>();
  const [problem, setProblem] = useState("");
  const [view, setView] = useState<"html" | "text">("html");

  useEffect(() => {
    const abort = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const sample = Object.fromEntries(names.map(name => [name, values[name] ?? sampleValue(name)]));
        const result = await api.post<typeof rendered>(`${CREATIVES}/render`, { content, values: nest(sample) }, { signal: abort.signal, quiet: true });
        if (!abort.signal.aborted) { setRendered(result); setProblem(""); }
      } catch (error) { if (!abort.signal.aborted) setProblem(error instanceof Error ? error.message : String(error)); }
    }, 300);
    return () => { window.clearTimeout(timer); abort.abort(); };
  }, [content, values, names]);

  return <>
    <div className="widget-preview-head">
      <strong>Preview</strong>
      <div className="ui-row" role="group" aria-label="Preview format">
        <Btn size="sm" variant={view === "html" ? "primary" : "secondary"} aria-pressed={view === "html"} onClick={() => setView("html")}>HTML</Btn>
        <Btn size="sm" variant={view === "text" ? "primary" : "secondary"} aria-pressed={view === "text"} onClick={() => setView("text")}>Plain text</Btn>
      </div>
    </div>
    {names.length > 0 && <div className="creative-samples">
      {names.map(name => <Field key={name} label={name}>
        <input className="ui-input" value={values[name] ?? sampleValue(name)} onChange={event => setValues({ ...values, [name]: event.target.value })} />
      </Field>)}
    </div>}
    {problem && <ErrorBanner message={problem} />}
    {rendered ? <>
      <div className="creative-email-subject"><span className="ui-muted">Subject: </span>{rendered.subject}</div>
      {view === "html"
        ? <iframe className="creative-email-frame" title="Email preview" sandbox="" srcDoc={rendered.html} />
        : <pre className="creative-code" style={{ minHeight: 300 }}>{rendered.text}</pre>}
    </> : !problem && <Spinner />}
    <p className="ui-hint">Sample values only show how it looks; they aren’t saved.</p>
  </>;
}

function UseInCode({ slug, names }: { slug: string; names: string[] }) {
  const values = names.length ? `{\n${names.map(name => `  ${JSON.stringify(name)}: ${JSON.stringify(sampleValue(name))},`).join("\n")}\n}` : "{}";
  const code = `// In an endpoint script:\nconst email = ctx.templates.render(${JSON.stringify(slug)}, ${values});\n// email.subject, email.html (a complete HTML document) and email.text: send them with your email service.`;
  return <section className="ui-stack">
    <div className="ui-row" style={{ justifyContent: "space-between" }}>
      <strong>Use in code</strong>
      <Btn size="sm" variant="ghost" onClick={() => void navigator.clipboard?.writeText(code)}><Copy />Copy</Btn>
    </div>
    <pre className="creative-code">{code}</pre>
  </section>;
}

// Plausible sample values for common placeholder names, so the preview looks real before anything is typed.
function sampleValue(name: string) {
  const key = name.split(".").pop()!.toLowerCase();
  if (key.includes("url")) return "https://example.com";
  if (key === "code") return "482913";
  if (key.includes("minutes")) return "10";
  if (key.includes("hours")) return "24";
  if (key.includes("app")) return "Aplomb";
  if (key.includes("name")) return "Asha";
  if (key.includes("title")) return "Your request is ready";
  if (key.includes("button") || key.includes("action_text")) return "Open it";
  if (key.includes("message")) return "Here is an update about your account.";
  return name;
}

// "user.first_name" sample values become { user: { first_name } }, the shape scripts pass.
function nest(flat: Record<string, string>) {
  const result: Record<string, unknown> = {};
  for (const [path, value] of Object.entries(flat)) {
    const keys = path.split(".");
    let target = result;
    keys.slice(0, -1).forEach(key => { target = (target[key] ??= {}) as Record<string, unknown>; });
    target[keys[keys.length - 1]!] = value;
  }
  return result;
}
