import { Plus } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { PageHeaderActions } from "../../components/PageSave";
import { CollectionHead } from "../../components/CollectionHead";
import { useState, useEffect } from "react";
import { api } from "../../api/client";
import type { Secret, ListResult, VaultConnection } from "../../api/types";
import { Card, Table, Btn, Modal, Field, inputStyle, Spinner, ErrorBanner, Confirm, C, DeleteIcon } from "../../components";
import { VAULT_KINDS } from "../Settings/tabs/VaultsTab";
import "../Settings/tabs/vaults.css";

const BASE = "/__config/admin/secrets";
const day = (value: unknown) => value ? new Date(String(value)).toLocaleDateString() : "Never";

/** Where a secret's value is kept, for the list. */
function StoredIn({ secret }: { secret: Secret }) {
  if (secret.source !== "vault") return <span>Aplomb</span>;
  const where = `${secret.vault_path}${secret.vault_key ? ` → ${secret.vault_key}` : ""}`;
  return <span className="app-secret-where">
    <span>{secret.vault_name ?? "Deleted vault"}</span>
    <span className="ui-mono" title={where}>{where}</span>
  </span>;
}

function ValueStatus({ secret }: { secret: Secret }) {
  if (secret.source !== "vault") return <span style={{ color: C.muted, fontFamily: "monospace" }}>••••••••</span>;
  const status = secret.status;
  if (status?.error) return <span className="ui-badge ui-badge--danger" title={status.error}><i className="ui-dot" />Can't read</span>;
  if (status?.loaded_at) return <span className="ui-badge ui-badge--success" title={`Read ${new Date(status.loaded_at).toLocaleString()}`}><i className="ui-dot" />Loaded</span>;
  return <span className="ui-badge ui-badge--warning"><i className="ui-dot" />Not read yet</span>;
}

export function SecretsPage() {
  const [secrets, setSecrets] = useState<Secret[]>([]);
  const [vaults, setVaults] = useState<VaultConnection[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [rotateTarget, setRotateTarget] = useState<Secret | null>(null);
  const [pathTarget, setPathTarget] = useState<Secret | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Secret | null>(null);
  const [checking, setChecking] = useState("");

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

  async function check(secret: Secret) {
    setChecking(secret._id);
    try { await api.post(`${BASE}/${secret._id}/check`, {}); } catch { /* shown as a toast */ }
    setChecking("");
    void load();
  }

  const cols = [
    { key: "name", label: "Name", render: (name: unknown) => <span style={{ whiteSpace: "nowrap" }}>{String(name)}</span> },
    { key: "description", label: "Description" },
    { key: "source", label: "Stored in", render: (_: unknown, row: Record<string, unknown>) => <StoredIn secret={row as unknown as Secret} /> },
    { key: "value", label: "Value", render: (_: unknown, row: Record<string, unknown>) => <ValueStatus secret={row as unknown as Secret} /> },
    { key: "created_at", label: "Created", render: day },
    { key: "rotated_at", label: "Last Changed", render: day },
    { key: "_id", label: "", render: (_: unknown, row: Record<string, unknown>) => {
      const secret = row as unknown as Secret;
      return <div style={{ display: "flex", gap: 6 }}>
        {secret.source === "vault" ? <>
          <Btn size="sm" variant="ghost" disabled={checking === secret._id} onClick={() => void check(secret)}>{checking === secret._id ? "Checking…" : "Check"}</Btn>
          <Btn size="sm" variant="ghost" onClick={() => setPathTarget(secret)}>Change path</Btn>
        </> : <Btn size="sm" variant="ghost" onClick={() => setRotateTarget(secret)}>Rotate</Btn>}
        <DeleteIcon onClick={() => setDeleteTarget(secret)} label={`Delete secret ${secret.name}`} />
      </div>;
    } },
  ];
  const shown = secrets.filter(p => `${p.name} ${p.description} ${p.vault_name ?? ""} ${p.vault_path ?? ""}`.toLowerCase().includes(query.toLowerCase()));

  return (
    <div>
      <PageHeaderActions><Btn onClick={()=>setShowCreate(true)}><Plus/>Add secret</Btn></PageHeaderActions>
      {error && <ErrorBanner message={error} />}
      <Card>
        <CollectionHead count={secrets.length} noun="secrets" query={query} onQuery={setQuery} onRefresh={load}/>
        {loading ? <Spinner /> : <Table cols={cols as Parameters<typeof Table>[0]["cols"]} rows={shown as unknown as Record<string, unknown>[]} />}
      </Card>
      {showCreate && <SecretFormModal title="Add Secret" vaults={vaults} onClose={() => setShowCreate(false)} onSaved={() => { setShowCreate(false); void load(); }} />}
      {rotateTarget && <SecretFormModal title={`Rotate — ${rotateTarget.name}`} vaults={vaults} secretId={rotateTarget._id} onClose={() => setRotateTarget(null)} onSaved={() => { setRotateTarget(null); void load(); }} />}
      {pathTarget && <VaultPathModal secret={pathTarget} vault={vaults.find(v => v._id === pathTarget.vault_id)} onClose={() => setPathTarget(null)} onSaved={() => { setPathTarget(null); void load(); }} />}
      {deleteTarget && <Confirm danger
        message={`Delete secret "${deleteTarget.name}"? Any endpoint using it will fail until updated.${deleteTarget.source === "vault" ? " The value in the vault is not touched." : ""}`}
        onConfirm={async () => { try { await api.del(`${BASE}/${deleteTarget._id}`); } catch { /* shown as a toast */ } setDeleteTarget(null); void load(); }}
        onCancel={() => setDeleteTarget(null)} />}
    </div>
  );
}

function SecretFormModal({ title, secretId, vaults, onClose, onSaved }: { title: string; secretId?: string; vaults: VaultConnection[]; onClose: () => void; onSaved: () => void }) {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [value, setValue] = useState("");
  const [source, setSource] = useState<"aplomb" | "vault">("aplomb");
  const [vaultId, setVaultId] = useState(vaults[0]?._id ?? "");
  const [path, setPath] = useState("");
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const help = VAULT_KINDS[vaults.find(v => v._id === vaultId)?.kind ?? "hashicorp"];
  const fromVault = source === "vault" && !secretId;

  async function submit(ev: React.FormEvent) {
    ev.preventDefault(); setSaving(true); setError("");
    try {
      if (secretId) { await api.post(`${BASE}/${secretId}/rotate`, { value }); }
      else if (fromVault) { await api.post(BASE, { name, description, source: "vault", vault_id: vaultId, vault_path: path, vault_key: key }, { quiet: true }); }
      else { await api.post(BASE, { name, description, value }); }
      onSaved();
    } catch (e) { setError(String(e).replace(/^Error: /, "")); setSaving(false); }
  }

  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit}>
        {error && <p className="app-test-fail" role="alert">{error}</p>}
        {!secretId && (
          <>
            <Field label="Name"><input style={inputStyle} value={name} onChange={e => setName(e.target.value)} placeholder="mulesoft-api-key" required /></Field>
            <Field label="Description"><input style={inputStyle} value={description} onChange={e => setDescription(e.target.value)} /></Field>
            <Field label="Where is the value kept?">
              <div className="ui-seg" role="group" aria-label="Where is the value kept?">
                {([["aplomb", "In Aplomb"], ["vault", "In a vault"]] as const).map(([option, label]) => <button type="button" key={option}
                  aria-pressed={source === option} className={`ui-seg__item ${source === option ? "is-active" : ""}`}
                  onClick={() => { setSource(option); setError(""); }}>{label}</button>)}
              </div>
            </Field>
          </>
        )}
        {fromVault ? (vaults.length ? <>
          <Field label="Vault connection">
            <select style={inputStyle} value={vaultId} onChange={e => setVaultId(e.target.value)} required>
              {vaults.map(v => <option key={v._id} value={v._id}>{v.name} ({VAULT_KINDS[v.kind]?.label ?? v.kind})</option>)}
            </select>
          </Field>
          <Field label="Path" hint={help.pathHint}><input style={inputStyle} value={path} onChange={e => setPath(e.target.value)} placeholder={help.path} required /></Field>
          <Field label="Key" hint={help.keyHint}><input style={inputStyle} value={key} onChange={e => setKey(e.target.value)} placeholder="Optional" /></Field>
          <p className="ui-hint">Aplomb reads the value once now to check it, then keeps it in memory only and reads it again every few minutes.</p>
        </> : <div className="ui-empty" style={{ padding: "18px 8px" }}>
          <strong>No vault connections yet</strong>
          <span>Connect HashiCorp Vault, AWS Secrets Manager or another vault first.</span>
          <Btn variant="secondary" size="sm" onClick={() => navigate("/settings/vaults")}>Go to Vaults</Btn>
        </div>) : (
          <Field label="Secret Value" hint="Write-only — will never be shown after saving.">
            <input style={inputStyle} type="password" autoComplete="new-password" value={value} onChange={e => setValue(e.target.value)} required />
          </Field>
        )}
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 8 }}>
          <Btn variant="ghost" type="button" onClick={onClose}>Cancel</Btn>
          <Btn type="submit" disabled={saving || (fromVault && !vaults.length)}>
            {saving ? (fromVault ? "Reading from vault…" : "Saving…") : (secretId ? "Rotate" : "Create")}</Btn>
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
