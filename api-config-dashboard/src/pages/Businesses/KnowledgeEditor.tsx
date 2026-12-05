import { useState, type FormEvent } from "react";
import { AGENT_ADMIN, type KnowledgeDocumentDetail } from "../../api/agents";
import { api } from "../../api/client";
import { Btn, Field } from "../../components";

export const knowledgeDocumentsPath = `${AGENT_ADMIN}/knowledge`;

export function KnowledgeEditor({ document, businessId, busy, setBusy, onSaved, onCancel }: {
  document?: KnowledgeDocumentDetail;
  businessId: string | null;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onSaved: (document: KnowledgeDocumentDetail) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(document?.title ?? "");
  const [content, setContent] = useState(document?.content ?? "");
  const [visibility, setVisibility] = useState(document?.visibility ?? "authenticated");
  const [fileMode, setFileMode] = useState(false);
  const [file, setFile] = useState<File>();
  const [error, setError] = useState("");

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError("");
    if (fileMode && (!file || file.size > 5 * 1024 * 1024)) {
      setError("Choose a supported file up to 5 MB.");
      return;
    }
    setBusy(true);
    try {
      const body = { title, visibility, ...(fileMode && file
        ? { file: { name: file.name, data: await readFile(file) } } : { content }) };
      const saved = document
        ? await api.put<KnowledgeDocumentDetail>(`${knowledgeDocumentsPath}/${encodeURIComponent(document.id)}`, body, { quiet: true })
        : await api.post<KnowledgeDocumentDetail>(knowledgeDocumentsPath, { ...body, business_id: businessId }, { quiet: true });
      onSaved(saved);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  return <form className="ui-stack knowledge-editor" onSubmit={save}>
    <div className="knowledge-editor__fields">
      <Field label="Title">
        <input className="ui-input" value={title} required={!fileMode} maxLength={160} disabled={busy} onChange={event => setTitle(event.target.value)} />
      </Field>
      <Field label="Visibility">
        <select className="ui-select" value={visibility} disabled={busy} onChange={event => setVisibility(event.target.value as typeof visibility)}>
          <option value="authenticated">Signed-in users</option><option value="public">Public</option>
        </select>
      </Field>
    </div>
    <div className="ui-seg" aria-label="Document input">
      <button type="button" aria-pressed={!fileMode} className={`ui-seg__item${!fileMode ? " is-active" : ""}`} disabled={busy} onClick={() => setFileMode(false)}>
        {document ? "Edit text" : "Enter text"}
      </button>
      <button type="button" aria-pressed={fileMode} className={`ui-seg__item${fileMode ? " is-active" : ""}`} disabled={busy} onClick={() => setFileMode(true)}>
        {document ? "Replace from file" : "Upload file"}
      </button>
    </div>
    {fileMode ? <Field label="Knowledge file" hint="Markdown, PDF, Word (.doc or .docx), or plain text. Up to 5 MB.">
      <input className="ui-input" type="file" accept=".md,.markdown,.pdf,.doc,.docx,.txt" required={!file} disabled={busy}
        onChange={event => {
          const picked = event.target.files?.[0];
          setFile(picked);
          setError("");
          if (picked && !title) setTitle(picked.name.replace(/\.[^.]+$/, "").slice(0, 160));
        }} />
    </Field> : <Field label="Document text">
      <textarea className="ui-textarea ui-textarea--mono knowledge-editor__text" rows={document ? 16 : 8} value={content}
        required maxLength={500000} autoFocus={Boolean(document)} disabled={busy} onChange={event => setContent(event.target.value)} />
    </Field>}
    {error && <p className="knowledge-error" role="alert">{error}</p>}
    <div className="ui-row knowledge-editor__actions">
      <Btn variant="secondary" disabled={busy} onClick={onCancel}>Cancel</Btn>
      <Btn type="submit" disabled={busy}>{busy ? "Saving…" : document ? "Save changes" : "Save document"}</Btn>
    </div>
  </form>;
}

function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(new Error("Could not read the selected file."));
    reader.readAsDataURL(file);
  });
}
