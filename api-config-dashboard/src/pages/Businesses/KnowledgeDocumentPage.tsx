import { useEffect, useMemo, useState } from "react";
import { Download, Pencil, Search } from "lucide-react";
import { useLocation, useParams, useSearchParams } from "react-router-dom";
import { AGENT_ADMIN, type Business, type KnowledgeDocumentDetail } from "../../api/agents";
import { api } from "../../api/client";
import { Badge, Btn, Spinner } from "../../components";
import { useBreadcrumb } from "../../components/BreadcrumbContext";
import { DetailBackLink } from "../../components/DetailBackLink";
import { DocumentSource, FormattedDocument, RetrievalChunks, documentLines, isMarkdown } from "./KnowledgeDocumentViews";
import { KnowledgeEditor, knowledgeDocumentsPath } from "./KnowledgeEditor";
import "./knowledge.css";

type DocumentView = "formatted" | "source" | "retrieval";

export function KnowledgeDocumentPage() {
  const { documentId = "" } = useParams();
  return <KnowledgeReader key={documentId} documentId={documentId} />;
}

function KnowledgeReader({ documentId }: { documentId: string }) {
  const { pathname } = useLocation();
  const [params, setParams] = useSearchParams();
  const [detail, setDetail] = useState<KnowledgeDocumentDetail>();
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [view, setView] = useState<DocumentView>("formatted");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const editing = params.get("edit") === "1";
  const businessId = detail ? detail.business_id : params.get("business_id");
  const back = businessId ? `/businesses?${new URLSearchParams({ business_id: businessId })}` : "/businesses";
  const collection = businessId ? businesses.find(business => business.id === businessId)?.name ?? "Business knowledge" : "Organization knowledge";
  const path = `${knowledgeDocumentsPath}/${encodeURIComponent(documentId)}`;
  useBreadcrumb(pathname, [{ label: "Businesses", to: back }, { label: detail?.title ?? "Knowledge document" }]);

  useEffect(() => {
    const controller = new AbortController();
    const options = { quiet: true, signal: controller.signal };
    api.get<KnowledgeDocumentDetail>(path, options).then(setDetail).catch(error => {
      if (!controller.signal.aborted) setError(error.message);
    });
    api.get<Business[]>(`${AGENT_ADMIN}/businesses`, options).then(setBusinesses).catch(() => {});
    return () => controller.abort();
  }, [path]);

  const lines = useMemo(() => detail ? documentLines(detail.content) : [], [detail?.content]);
  const filter = query.trim().toLowerCase();
  const tabs: { id: DocumentView; label: string }[] = [
    { id: "formatted", label: "Formatted" },
    { id: "source", label: "Source" },
    { id: "retrieval", label: "Retrieval chunks" },
  ];

  function setEditing(enabled: boolean) {
    const next = new URLSearchParams(params);
    if (enabled) next.set("edit", "1");
    else next.delete("edit");
    setStatus("");
    setError("");
    setParams(next, { replace: true });
  }

  async function changeApproval(approved: boolean) {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const result = await api.put<Pick<KnowledgeDocumentDetail, "approved_for_agents">>(`${path}/approval`, { approved_for_agents: approved }, { quiet: true });
      setDetail(current => current && { ...current, ...result });
      setStatus(result.approved_for_agents ? "Document approved for agents." : "Document approval removed.");
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  return <div className="app-page knowledge-page">
    <div className="ui-page__body knowledge-page__body">
      <header className="knowledge-page__header">
        <div className="ui-detail-heading">
          <DetailBackLink to={back} label="Back to knowledge documents" />
          <div className="knowledge-page__summary">
            <div className="knowledge-page__title">
              <h1>{detail?.title ?? "Knowledge document"}</h1>
              {detail && <Badge text={detail.approved_for_agents ? "Approved" : "Pending approval"} />}
            </div>
            {detail && <ul className="knowledge-metadata" aria-label="Document information" role="list">
              <li>{collection}</li><li>{detail.source_name ?? "Entered text"}</li>
              <li>{detail.visibility === "public" ? "Public" : "Signed-in users"}</li>
              <li>{detail.content.length.toLocaleString()} characters</li>
              <li>{lines.length.toLocaleString()} {lines.length === 1 ? "line" : "lines"}</li>
              <li>{detail.chunks.length.toLocaleString()} {detail.chunks.length === 1 ? "chunk" : "chunks"}</li>
              {detail.updated_at && <li>Updated <time dateTime={detail.updated_at}>{new Date(detail.updated_at).toLocaleString()}</time></li>}
            </ul>}
          </div>
        </div>
        {detail && !editing && <div className="knowledge-page__actions">
          <label className="knowledge-approval">
            <input type="checkbox" checked={detail.approved_for_agents} disabled={busy}
              onChange={event => void changeApproval(event.target.checked)} />
            Approved for agents
          </label>
          <div className="ui-row ui-row--wrap">
            <Btn variant="secondary" disabled={busy} onClick={() => downloadDocument(detail)}><Download size={15} />Download text</Btn>
            <Btn disabled={busy} onClick={() => setEditing(true)}><Pencil size={15} />Edit</Btn>
          </div>
        </div>}
        {error && <p className="knowledge-error" role="alert">{error}</p>}
        {status && <p className="knowledge-status" role="status">{status}</p>}
      </header>
      {!detail && !error && <Spinner />}
      {detail && (editing
        ? <section className="knowledge-reader-surface knowledge-edit-surface" aria-label="Edit knowledge document">
          <h2>Edit document</h2>
          <KnowledgeEditor document={detail} businessId={detail.business_id} busy={busy} setBusy={setBusy}
            onCancel={() => setEditing(false)} onSaved={saved => {
              setDetail(saved);
              setView("formatted");
              setQuery("");
              setEditing(false);
              setStatus("Document saved. Retrieval chunks updated.");
            }} />
        </section>
        : <>
          <div className="knowledge-viewbar">
            <div className="ui-seg" role="group" aria-label="Document view">
              {tabs.map(tab => <button key={tab.id} type="button" aria-pressed={view === tab.id}
                className={`ui-seg__item${view === tab.id ? " is-active" : ""}`} onClick={() => {
                  setView(tab.id);
                  setQuery("");
                }}>{tab.label}</button>)}
            </div>
            {view !== "formatted" && <div className="ui-search knowledge-search">
              <Search aria-hidden="true" />
              <input className="ui-input" type="search" aria-label={view === "source" ? "Find in source" : "Find in chunks"}
                placeholder={view === "source" ? "Find in source" : "Find in chunks"} value={query}
                onChange={event => setQuery(event.target.value)} />
            </div>}
          </div>
          {view === "formatted" && <FormattedDocument content={detail.content} sourceName={detail.source_name} />}
          {view === "source" && <DocumentSource key={filter} lines={lines} filter={filter} />}
          {view === "retrieval" && <RetrievalChunks chunks={detail.chunks} filter={filter} />}
        </>)}
    </div>
  </div>;
}

function downloadDocument(detail: KnowledgeDocumentDetail) {
  const markdown = isMarkdown(detail.source_name);
  const name = (detail.source_name?.replace(/\.[^.]+$/, "") ?? detail.title).replace(/[<>:"/\\|?*]/g, "_");
  const blob = new Blob([detail.content], { type: markdown ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name || "document"}.${markdown ? "md" : "txt"}`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
