import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Copy, LayoutTemplate, Mail, Plus, Trash2 } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { api } from "../../api/client";
import { CREATIVES, KIND_LABEL, slugify, type Creative, type CreativeKind } from "../../api/creatives";
import { starterEmail } from "./starters";
import { Badge, Btn, Confirm, ErrorBanner, Field, Modal, Spinner, Tabs, inputStyle } from "../../components";
import { useBreadcrumb } from "../../components/BreadcrumbContext";
import "./creatives.css";

type Filter = "all" | CreativeKind;

// Manage → Creatives: widget designs and email templates. Built-in ones ship with Aplomb; duplicate one to change it.
export function CreativesPage() {
  const navigate = useNavigate();
  const [templates, setTemplates] = useState<Creative[]>();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState<{ kind: CreativeKind; from?: Creative }>();
  const [deleting, setDeleting] = useState<Creative>();
  const [error, setError] = useState("");
  useBreadcrumb("/creatives", [{ label: "Creatives" }]);

  useEffect(() => { api.get<Creative[]>(CREATIVES).then(setTemplates).catch(error => setError(String(error.message ?? error))); }, []);

  const shown = useMemo(() => (templates ?? []).filter(template => (filter === "all" || template.kind === filter)
    && `${template.name} ${template.slug} ${template.description}`.toLowerCase().includes(query.trim().toLowerCase())), [templates, filter, query]);

  async function remove(template: Creative) {
    setDeleting(undefined);
    try {
      await api.del(`${CREATIVES}/${encodeURIComponent(template.id)}`);
      setTemplates(list => list?.filter(item => item.id !== template.id));
    } catch { /* The API client displays the error. */ }
  }

  return <div className="ui-page">
    <div className="ui-pagehead ui-row" style={{ justifyContent: "space-between" }}>
      <div><h1>Creatives</h1><p className="ui-muted">Widget designs and email templates in HTML and CSS, ready to use across agents and scripts.</p></div>
      <div className="ui-row">
        <Btn variant="secondary" onClick={() => setCreating({ kind: "email" })}><Mail />New email</Btn>
        <Btn onClick={() => setCreating({ kind: "widget" })}><Plus />New widget design</Btn>
      </div>
    </div>
    <div className="ui-page__body ui-stack">
      {error && <ErrorBanner message={error} />}
      <div className="creatives-toolbar">
        <Tabs active={filter} onChange={key => setFilter(key as Filter)}
          tabs={[{ key: "all", label: "All" }, { key: "widget", label: "Widget designs" }, { key: "email", label: "Emails" }]} />
        <input className="ui-input creatives-search" type="search" placeholder="Search templates" aria-label="Search templates"
          value={query} onChange={event => setQuery(event.target.value)} />
      </div>
      {!templates && !error && <Spinner />}
      {templates && !shown.length && <p className="ui-muted">No templates match.</p>}
      <div className="creatives-grid">
        {shown.map(template => <article key={template.id} className="creative-card">
          <button className="creative-card__open" onClick={() => navigate(`/creatives/${encodeURIComponent(template.id)}`)}>
            <span className="creative-card__icon" data-kind={template.kind}>{template.kind === "email" ? <Mail /> : <LayoutTemplate />}</span>
            <span className="creative-card__text">
              <strong>{template.name}</strong>
              <span className="ui-muted">{template.description || KIND_LABEL[template.kind]}</span>
            </span>
          </button>
          <div className="creative-card__foot">
            <span className="ui-row"><Badge text={KIND_LABEL[template.kind]} />{template.builtin && <Badge text="Built-in" />}<code>{template.slug}</code></span>
            <span className="ui-row">
              <button className="ui-iconbtn" title="Duplicate" aria-label={`Duplicate ${template.name}`}
                onClick={() => setCreating({ kind: template.kind, from: template })}><Copy size={15} /></button>
              {!template.builtin && <button className="ui-iconbtn" title="Delete" aria-label={`Delete ${template.name}`}
                onClick={() => setDeleting(template)}><Trash2 size={15} /></button>}
            </span>
          </div>
        </article>)}
      </div>
    </div>
    {creating && <NewCreative kind={creating.kind} from={creating.from} templates={templates ?? []} onClose={() => setCreating(undefined)}
      onCreated={template => navigate(`/creatives/${encodeURIComponent(template.id)}`)} />}
    {deleting && <Confirm danger message={`Delete “${deleting.name}”? Scripts that render “${deleting.slug}” will stop working.`}
      onConfirm={() => void remove(deleting)} onCancel={() => setDeleting(undefined)} />}
  </div>;
}

/** A new template: blank, or a copy of another (built-in or your own). */
export function NewCreative({ kind, from, templates, onClose, onCreated, content }: {
  kind: CreativeKind; from?: Creative; templates: Creative[]; onClose: () => void; onCreated: (template: Creative) => void;
  content?: Creative["content"];  // start from this content instead (e.g. a widget design being edited)
}) {
  const [name, setName] = useState(from ? `${from.name} copy` : "");
  const [slug, setSlug] = useState(from ? slugify(`${from.slug}-copy`) : "");
  const [slugEdited, setSlugEdited] = useState(Boolean(from));
  const [base, setBase] = useState(from?.id ?? (kind === "widget" ? "builtin:starter" : ""));
  const [busy, setBusy] = useState(false);
  const options = templates.filter(template => template.kind === kind);

  async function create(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const source = options.find(template => template.id === base);
      const created = await api.post<Creative>(CREATIVES, {
        kind, name, slug, description: source?.description ?? "",
        content: content ?? source?.content ?? starterEmail,
      });
      onCreated(created);
    } catch { /* The API client displays the error. */ }
    finally { setBusy(false); }
  }

  return <Modal title={kind === "email" ? "New email template" : "New widget design"} onClose={() => { if (!busy) onClose(); }}>
    <form className="ui-stack" onSubmit={create}>
      <Field label="Name">
        <input style={inputStyle} required maxLength={100} autoFocus value={name}
          onChange={event => { setName(event.target.value); if (!slugEdited) setSlug(slugify(event.target.value)); }} />
      </Field>
      <Field label="Code name" hint={`How scripts refer to it: ctx.templates.render("${slug || "code-name"}", …). Lowercase letters, numbers and dashes.`}>
        <input style={inputStyle} required maxLength={60} pattern="[a-z0-9]+(-[a-z0-9]+)*" value={slug}
          onChange={event => { setSlug(event.target.value); setSlugEdited(true); }} />
      </Field>
      {!content && <Field label="Start from">
        <select className="ui-select" value={base} onChange={event => setBase(event.target.value)}>
          {kind === "email" && <option value="">Blank email</option>}
          {options.map(template => <option key={template.id} value={template.id}>{template.name}{template.builtin ? " (built-in)" : ""}</option>)}
        </select>
      </Field>}
      <div className="ui-row" style={{ justifyContent: "flex-end" }}>
        <Btn type="button" variant="secondary" disabled={busy} onClick={onClose}>Cancel</Btn>
        <Btn type="submit" disabled={busy || !name.trim() || !slug}>{busy ? "Creating…" : "Create"}</Btn>
      </div>
    </form>
  </Modal>;
}
