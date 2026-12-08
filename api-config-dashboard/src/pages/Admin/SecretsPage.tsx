import { Plus } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { PageHeaderActions } from "../../components/PageSave";
import { CollectionHead } from "../../components/CollectionHead";
import { useState, useEffect } from "react";
import { api } from "../../api/client";
import type { Secret, ListResult, VaultConnection } from "../../api/types";
import { Card, Table, Btn, Modal, Field, inputStyle, Spinner, ErrorBanner, Confirm, C, DeleteIcon, Tabs } from "../../components";
import { VAULT_KINDS, VaultFormModal, target } from "./VaultConnections";
import "./secrets.css";

const BASE = "/__config/admin/secrets";
const day = (value: unknown) => value ? new Date(String(value)).toLocaleDateString() : "Never";
type TableCols = Parameters<typeof Table>[0]["cols"];
type Rows = Record<string, unknown>[];
const nameCol = { key: "name", label: "Name", render: (name: unknown) => <span style={{ whiteSpace: "nowrap" }}>{String(name)}</span> };

/** The path (and key) a vault secret reads, inside its connection's card. */
function VaultPath({ secret }: { secret: Secret }) {
  return <span className="ui-mono">{secret.vault_path}{secret.vault_key ? ` → ${secret.vault_key}` : ""}</span>;
}

function ValueStatus({ secret }: { secret: Secret }) {
  const status = secret.status;
  if (status?.error) return <span className="ui-badge ui-badge--danger" title={status.error}><i className="ui-dot" />Can't read</span>;
  if (status?.loaded_at) return <span className="ui-badge ui-badge--success" title={`Read ${new Date(status.loaded_at).toLocaleString()}`}><i className="ui-dot" />Loaded</span>;
  return <span className="ui-badge ui-badge--warning"><i className="ui-dot" />Not read yet</span>;
}

const TABS = [{ key: "aplomb", label: "Aplomb secrets" }, { key: "vault", label: "Vault secrets" }];

export function SecretsPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "vault" ? "vault" : "aplomb";
  const [secrets, setSecrets] = useState<Secret[]>([]);
  const [vaults, setVaults] = useState<VaultConnection[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState<"secret" | "vault" | null>(null);

  async function load() {
    setLoading(true);
    try {
      const [list, vaultList] = await Promise.all([
        api.get<ListResult<Secret>>(BASE),
        api.get<ListResult<VaultConnection>>("/__config/admin/vaults", { quiet: true }).catch(() => ({ count: 0, results: [] as VaultConnection[] })),
      ]);
      setSecrets(list.results); setVaults(vaultList.results);
    }
    catch (e) { setError(String(e)); } finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);

  const own = secrets.filter(secret => secret.source !== "vault");
  const fromVaults = secrets.filter(secret => secret.source === "vault");
  const done = () => { setAdding(null); void load(); };

  return (
    <div>
      <PageHeaderActions>{tab === "aplomb"
        ? <Btn onClick={() => setAdding("secret")}><Plus />Add secret</Btn>
        : <Btn onClick={() => setAdding("vault")}><Plus />Add vault connection</Btn>}
      </PageHeaderActions>
      <Tabs tabs={TABS} active={tab} onChange={key => setParams(key === "vault" ? { tab: "vault" } : {}, { replace: true })} />
      {error && <ErrorBanner message={error} />}
      <div className="app-secrets-body">
        {tab === "aplomb"
          ? <AplombSecrets secrets={own} loading={loading} onChanged={load} />
          : loading && !vaults.length ? <Card><Spinner /></Card>
          : !vaults.length ? <Card><div className="ui-empty"><strong>Keep keys in your own vault</strong>
              <span>Connect HashiCorp Vault, AWS Secrets Manager or any vault with an HTTP API, then add the secrets Aplomb should read from it. Aplomb keeps their values in memory only.</span>
              <Btn variant="secondary" size="sm" onClick={() => setAdding("vault")}>Add vault connection</Btn></div></Card>
          : vaults.map(vault => <VaultCard key={vault._id} vault={vault} secrets={fromVaults.filter(s => s.vault_id === vault._id)} onChanged={load} />)}
      </div>
      {adding === "secret" && <SecretFormModal title="Add secret" onClose={() => setAdding(null)} onSaved={done} />}
      {adding === "vault" && <VaultFormModal vault={null} onClose={() => setAdding(null)} onSaved={done} />}
    </div>
  );
}

/** Secrets whose encrypted value is kept in Aplomb. */
function AplombSecrets({ secrets, loading, onChanged }: { secrets: Secret[]; loading: boolean; onChanged: () => void }) {
  const [query, setQuery] = useState("");
  const [rotating, setRotating] = useState<Secret | null>(null);
  const [deleting, setDeleting] = useState<Secret | null>(null);
  const cols = [
    nameCol,
    { key: "description", label: "Description" },
    { key: "value", label: "Value", render: () => <span style={{ color: C.muted, fontFamily: "monospace" }}>••••••••</span> },
    { key: "created_at", label: "Created", render: day },
    { key: "rotated_at", label: "Last changed", render: day },
    { key: "_id", label: "", render: (_: unknown, row: Record<string, unknown>) => {
      const secret = row as unknown as Secret;
      return <div style={{ display: "flex", gap: 6 }}>
        <Btn size="sm" variant="ghost" onClick={() => setRotating(secret)}>Rotate</Btn>
        <DeleteIcon onClick={() => setDeleting(secret)} label={`Delete secret ${secret.name}`} />
      </div>;
    } },
  ];
  const shown = secrets.filter(s => `${s.name} ${s.description}`.toLowerCase().includes(query.toLowerCase()));
  return <>
    <Card>
      <CollectionHead count={secrets.length} noun="secrets" query={query} onQuery={setQuery} onRefresh={onChanged} />
      {loading ? <Spinner /> : <Table cols={cols as TableCols} rows={shown as unknown as Rows} />}
    </Card>
    {rotating && <SecretFormModal title={`Rotate — ${rotating.name}`} secretId={rotating._id} onClose={() => setRotating(null)} onSaved={() => { setRotating(null); onChanged(); }} />}
    {deleting && <DeleteSecret secret={deleting} onDone={() => { setDeleting(null); onChanged(); }} />}
  </>;
}

/** One vault connection, with the secrets that read from it. */
function VaultCard({ vault, secrets, onChanged }: { vault: VaultConnection; secrets: Secret[]; onChanged: () => void }) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [moving, setMoving] = useState<Secret | null>(null);
  const [deleting, setDeleting] = useState<Secret | null>(null);
  const [checking, setChecking] = useState("");

  async function check(secret: Secret) {
    setChecking(secret._id);
    try { await api.post(`${BASE}/${secret._id}/check`, {}); } catch { /* shown as a toast */ }
    setChecking("");
    onChanged();
  }

  const cols = [
    nameCol,
    { key: "description", label: "Description" },
    { key: "vault_path", label: "Path", render: (_: unknown, row: Record<string, unknown>) => <VaultPath secret={row as unknown as Secret} /> },
    { key: "status", label: "Value", render: (_: unknown, row: Record<string, unknown>) => <ValueStatus secret={row as unknown as Secret} /> },
    { key: "created_at", label: "Created", render: day },
    { key: "_id", label: "", render: (_: unknown, row: Record<string, unknown>) => {
      const secret = row as unknown as Secret;
      return <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
        <Btn size="sm" variant="ghost" disabled={checking === secret._id} onClick={() => void check(secret)}>{checking === secret._id ? "Checking…" : "Check"}</Btn>
        <Btn size="sm" variant="ghost" onClick={() => setMoving(secret)}>Change path</Btn>
        <DeleteIcon onClick={() => setDeleting(secret)} label={`Delete secret ${secret.name}`} />
      </div>;
    } },
  ];

  return <>
    <Card>
      <div className="ui-card__head app-vault-head">
        <div className="app-vault-title">
          <h2 className="ui-card__title ui-row"><span className="ui-count">{secrets.length}</span>{vault.name}</h2>
          <span className="app-vault-meta">
            <span>{VAULT_KINDS[vault.kind]?.label ?? vault.kind}</span>
            <span className="ui-mono">{target(vault)}</span>
            <span>{vault.credential_name ? <>Opened with <span className="ui-mono">{vault.credential_name}</span></> : "No credential"}</span>
          </span>
        </div>
        <div className="ui-row" style={{ gap: 6 }}>
          <Btn size="sm" variant="secondary" onClick={() => setAdding(true)}><Plus />Add secret</Btn>
          <Btn size="sm" variant="ghost" onClick={() => setEditing(true)}>Edit</Btn>
          <DeleteIcon onClick={() => setRemoving(true)} label={`Delete vault connection ${vault.name}`} />
        </div>
      </div>
      {secrets.length
        ? <Table cols={cols as TableCols} rows={secrets as unknown as Rows} />
        : <div className="ui-empty app-vault-empty"><span>No secrets read from this vault yet. Select <strong>Add secret</strong> to add one.</span></div>}
    </Card>
    {adding && <VaultSecretModal vault={vault} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); onChanged(); }} />}
    {editing && <VaultFormModal vault={vault} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); onChanged(); }} />}
    {removing && <Confirm danger
      message={secrets.length
        ? `${secrets.length} secret${secrets.length === 1 ? " reads" : "s read"} from "${vault.name}". Delete ${secrets.length === 1 ? "it" : "them"} first, then the connection.`
        : `Delete the vault connection "${vault.name}"?`}
      onConfirm={async () => { if (!secrets.length) { try { await api.del(`/__config/admin/vaults/${vault._id}`); } catch { /* shown as a toast */ } } setRemoving(false); onChanged(); }}
      onCancel={() => setRemoving(false)} />}
    {moving && <VaultPathModal secret={moving} vault={vault} onClose={() => setMoving(null)} onSaved={() => { setMoving(null); onChanged(); }} />}
    {deleting && <DeleteSecret secret={deleting} onDone={() => { setDeleting(null); onChanged(); }} />}
  </>;
}

function DeleteSecret({ secret, onDone }: { secret: Secret; onDone: () => void }) {
  return <Confirm danger
    message={`Delete secret "${secret.name}"? Any endpoint using it will fail until updated.${secret.source === "vault" ? " The value in the vault is not touched." : ""}`}
    onConfirm={async () => { try { await api.del(`${BASE}/${secret._id}`); } catch { /* shown as a toast */ } onDone(); }}
    onCancel={onDone} />;
}

function SecretFormModal({ title, secretId, onClose, onSaved }: { title: string; secretId?: string; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);

  async function submit(ev: React.FormEvent) {
    ev.preventDefault(); setSaving(true);
    try {
      if (secretId) await api.post(`${BASE}/${secretId}/rotate`, { value });
      else await api.post(BASE, { name, description, value });
      onSaved();
    } catch { setSaving(false); /* shown as a toast */ }
  }

  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit}>
        {!secretId && <>
          <Field label="Name"><input style={inputStyle} value={name} onChange={e => setName(e.target.value)} placeholder="mulesoft-api-key" required /></Field>
          <Field label="Description"><input style={inputStyle} value={description} onChange={e => setDescription(e.target.value)} /></Field>
        </>}
        <Field label="Secret value" hint="Write-only — will never be shown after saving.">
          <input style={inputStyle} type="password" autoComplete="new-password" value={value} onChange={e => setValue(e.target.value)} required />
        </Field>
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 8 }}>
          <Btn variant="ghost" type="button" onClick={onClose}>Cancel</Btn>
          <Btn type="submit" disabled={saving}>{saving ? "Saving…" : secretId ? "Rotate" : "Create"}</Btn>
        </div>
      </form>
    </Modal>
  );
}

function VaultSecretModal({ vault, onClose, onSaved }: { vault: VaultConnection; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [path, setPath] = useState("");
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const help = VAULT_KINDS[vault.kind] ?? VAULT_KINDS.hashicorp;

  async function submit(ev: React.FormEvent) {
    ev.preventDefault(); setSaving(true); setError("");
    try {
      await api.post(BASE, { name, description, source: "vault", vault_id: vault._id, vault_path: path, vault_key: key }, { quiet: true });
      onSaved();
    } catch (e) { setError(String(e).replace(/^Error: /, "")); setSaving(false); }
  }

  return (
    <Modal title={`Add secret — ${vault.name}`} description="Aplomb reads the value once now to check it, then keeps it in memory only and reads it again every few minutes." onClose={onClose}>
      <form onSubmit={submit}>
        {error && <p className="app-test-fail" role="alert">{error}</p>}
        <Field label="Name"><input style={inputStyle} value={name} onChange={e => setName(e.target.value)} placeholder="crm-api-key" required /></Field>
        <Field label="Description"><input style={inputStyle} value={description} onChange={e => setDescription(e.target.value)} /></Field>
        <Field label="Path" hint={help.pathHint}><input style={inputStyle} value={path} onChange={e => setPath(e.target.value)} placeholder={help.path} required /></Field>
        <Field label="Key" hint={help.keyHint}><input style={inputStyle} value={key} onChange={e => setKey(e.target.value)} placeholder="Optional" /></Field>
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 8 }}>
          <Btn variant="ghost" type="button" onClick={onClose}>Cancel</Btn>
          <Btn type="submit" disabled={saving}>{saving ? "Reading from vault…" : "Add secret"}</Btn>
        </div>
      </form>
    </Modal>
  );
}

function VaultPathModal({ secret, vault, onClose, onSaved }: { secret: Secret; vault?: VaultConnection; onClose: () => void; onSaved: () => void }) {
  const [path, setPath] = useState(secret.vault_path ?? "");
  const [key, setKey] = useState(secret.vault_key ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const help = VAULT_KINDS[vault?.kind ?? "hashicorp"];

  async function submit(ev: React.FormEvent) {
    ev.preventDefault(); setSaving(true); setError("");
    try { await api.patch(`${BASE}/${secret._id}/vault`, { vault_path: path, vault_key: key }, { quiet: true }); onSaved(); }
    catch (e) { setError(String(e).replace(/^Error: /, "")); setSaving(false); }
  }

  return <Modal title={`Change path — ${secret.name}`} description={vault ? `Reads from ${vault.name}.` : undefined} onClose={onClose}>
    <form onSubmit={submit}>
      {error && <p className="app-test-fail" role="alert">{error}</p>}
      <Field label="Path" hint={help.pathHint}><input style={inputStyle} value={path} onChange={e => setPath(e.target.value)} placeholder={help.path} required /></Field>
      <Field label="Key" hint={help.keyHint}><input style={inputStyle} value={key} onChange={e => setKey(e.target.value)} placeholder="Optional" /></Field>
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 8 }}>
        <Btn variant="ghost" type="button" onClick={onClose}>Cancel</Btn>
        <Btn type="submit" disabled={saving}>{saving ? "Reading from vault…" : "Save"}</Btn>
      </div>
    </form>
  </Modal>;
}
