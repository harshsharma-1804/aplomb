import { useEffect, useState, type FormEvent } from "react";
import { Plus } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { AGENT_ADMIN, type Business, type KnowledgeDocument } from "../../api/agents";
import { api } from "../../api/client";
import { Badge, Btn, Card, Confirm, ErrorBanner, Field, Modal, SectionHead, Spinner, inputStyle } from "../../components";
import { KnowledgeEditor, knowledgeDocumentsPath } from "./KnowledgeEditor";
import { useBreadcrumb } from "../../components/BreadcrumbContext";
import "./knowledge.css";

export function BusinessesPage() {
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [params, setParams] = useSearchParams();
  const businessId = params.get("business_id") ?? "";
  const [newBusiness, setNewBusiness] = useState(false);
  const [businessName, setBusinessName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useBreadcrumb("/businesses", [{ label: "Businesses" }]);

  useEffect(() => {
    api.get<Business[]>(`${AGENT_ADMIN}/businesses`).then(setBusinesses).catch(error => setError(String(error)));
  }, []);

  function setBusinessId(id: string) {
    setParams(id ? { business_id: id } : {});
  }

  async function addBusiness(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const business = await api.post<Business>(`${AGENT_ADMIN}/businesses`, { name: businessName });
      setBusinesses(previous => [...previous, business].sort((a, b) => a.name.localeCompare(b.name)));
      setBusinessId(business.id);
      setBusinessName("");
      setNewBusiness(false);
    } catch { /* The API client displays the error. */ }
    finally { setBusy(false); }
  }

  return <div className="app-page">
    <div className="ui-pagehead ui-row" style={{ justifyContent: "space-between" }}>
      <div><h1>Businesses</h1><p className="ui-muted">Manage business and organization knowledge.</p></div>
      <Btn onClick={() => setNewBusiness(true)}><Plus />New business</Btn>
    </div>
    <div className="ui-page__body ui-stack">
      {error && <ErrorBanner message={error} />}
      <Card>
        <div className="ui-card__body">
          <Field label="Knowledge collection">
            <select className="ui-select" value={businessId} onChange={event => setBusinessId(event.target.value)}>
              <option value="">Organization knowledge</option>
              {businesses.map(business => <option key={business.id} value={business.id}>{business.name}</option>)}
            </select>
          </Field>
        </div>
      </Card>
      <KnowledgeCollection key={businessId} businessId={businessId} />
    </div>
    {newBusiness && <Modal title="New business" onClose={() => !busy && setNewBusiness(false)}>
      <form onSubmit={addBusiness}>
        <Field label="Business name"><input style={inputStyle} required maxLength={100} value={businessName} onChange={event => setBusinessName(event.target.value)} /></Field>
        <Btn type="submit" disabled={busy}>Create business</Btn>
      </form>
    </Modal>}
  </div>;
}

function KnowledgeCollection({ businessId }: { businessId: string }) {
  const [documents, setDocuments] = useState<KnowledgeDocument[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<KnowledgeDocument | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const path = knowledgeDocumentsPath;

  useEffect(() => {
    let current = true;
    api.get<KnowledgeDocument[]>(`${path}?summary=1${businessId ? `&business_id=${encodeURIComponent(businessId)}` : ""}`)
      .then(rows => { if (current) setDocuments(rows); })
      .catch(error => { if (current) setError(String(error)); });
    return () => { current = false; };
  }, [businessId, path]);

  return <Card>
    <SectionHead title="Knowledge documents" action={<Btn onClick={() => setAdding(true)}><Plus />Add document</Btn>} />
    <div className="ui-card__body ui-stack">
      {error && <ErrorBanner message={error} />}
      {!documents && !error && <Spinner />}
      {documents?.length === 0 && <p className="ui-muted">This collection has no documents yet.</p>}
      {documents?.map(document => {
        const url = `/businesses/knowledge/${encodeURIComponent(document.id)}`;
        const search = new URLSearchParams(businessId ? { business_id: businessId } : {});
        const viewUrl = search.size ? `${url}?${search}` : url;
        search.set("edit", "1");
        return <div className="knowledge-list-row" key={document.id}>
          <div className="knowledge-list-row__description">
            <div className="ui-row ui-row--wrap"><strong>{document.title}</strong><Badge text={document.approved_for_agents ? "Approved" : "Pending approval"} /></div>
            <div className="ui-muted">{document.visibility === "public" ? "Public" : "Signed-in users"}{document.source_name && ` · ${document.source_name}`}</div>
          </div>
          <div className="ui-row ui-row--wrap">
            <Link className="ui-btn" to={viewUrl}>View</Link>
            <Link className="ui-btn ui-btn--quiet" to={`${url}?${search}`}>Edit</Link>
            <Btn variant="ghost" onClick={() => setDeleting(document)}>Delete</Btn>
          </div>
        </div>;
      })}
    </div>
    {adding && <Modal title="Add knowledge document" onClose={() => !busy && setAdding(false)}>
      <KnowledgeEditor businessId={businessId || null} busy={busy} setBusy={setBusy} onCancel={() => setAdding(false)} onSaved={saved => {
        setDocuments(rows => [...(rows ?? []), saved].sort((a, b) => a.title.localeCompare(b.title)));
        setAdding(false);
      }} />
    </Modal>}
    {deleting && <Confirm danger message={`Delete “${deleting.title}” from this knowledge collection?`}
      onCancel={() => setDeleting(null)} onConfirm={async () => {
        try {
          await api.del(`${path}/${deleting.id}`);
          setDocuments(rows => (rows ?? []).filter(row => row.id !== deleting.id));
          setDeleting(null);
        } catch { /* The API client displays the error. */ }
      }} />}
  </Card>;
}
