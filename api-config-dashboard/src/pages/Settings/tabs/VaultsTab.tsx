import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { api } from "../../../api/client";
import type { ListResult, Secret, VaultConnection, VaultKind } from "../../../api/types";
import { Btn, Card, Confirm, DeleteIcon, ErrorBanner, Field, Modal, Spinner, Table, inputStyle } from "../../../components";
import { CollectionHead } from "../../../components/CollectionHead";
import { PageHeaderActions } from "../../../components/PageSave";
import "./vaults.css";

const BASE = "/__config/admin/vaults";

export const VAULT_KINDS: Record<VaultKind, { label: string; path: string; pathHint: string; keyHint: string }> = {
  hashicorp: {
    label: "HashiCorp Vault", path: "apps/crm",
    pathHint: "The secret's path inside the KV mount, without the mount name.",
    keyHint: "Which key in that secret to use. Leave empty if it holds a single key.",
  },
  aws: {
    label: "AWS Secrets Manager", path: "prod/crm",
    pathHint: "The secret's name or ARN.",
    keyHint: "For a secret stored as JSON, which key to use. Leave empty to use the whole value.",
  },
  http: {
    label: "Other vault (HTTP API)", path: "team/crm",
    pathHint: "Fills {path} in the connection's URL.",
    keyHint: "Fills {key} in the URL, or picks a key from the answer. Leave empty if not needed.",
  },
};

/** Where a connection points, for the list. */
function target(vault: VaultConnection) {
  const config = vault.config;
  if (vault.kind === "aws") return `Region ${String(config.region ?? "")}`;
  const raw = String(vault.kind === "hashicorp" ? config.address ?? "" : config.url ?? "");
  try { return new URL(raw.replace(/{path}/g, "p").replace(/{key}/g, "k")).host; } catch { return raw; }
}

export function VaultsTab() {
  const [vaults, setVaults] = useState<VaultConnection[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<VaultConnection | "new" | null>(null);
  const [deleting, setDeleting] = useState<VaultConnection | null>(null);

  async function load() {
    setLoading(true);
    try { setVaults((await api.get<ListResult<VaultConnection>>(BASE)).results); }
    catch (e) { setError(String(e)); } finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);

  const cols = [
    { key: "name", label: "Name" },
    { key: "kind", label: "Type", render: (v: unknown) => VAULT_KINDS[v as VaultKind]?.label ?? String(v) },
    { key: "config", label: "Where", render: (_: unknown, row: Record<string, unknown>) => <span className="ui-mono">{target(row as unknown as VaultConnection)}</span> },
    { key: "credential_name", label: "Opened with", render: (v: unknown) => v ? <span className="ui-mono">{String(v)}</span> : <span className="ui-muted">No credential</span> },
    { key: "secrets_count", label: "Secrets", render: (v: unknown) => String(v ?? 0) },
    { key: "_id", label: "", render: (_: unknown, row: Record<string, unknown>) => <div className="ui-row" style={{ gap: 6 }}>
      <Btn size="sm" variant="ghost" onClick={() => setEditing(row as unknown as VaultConnection)}>Edit</Btn>
      <DeleteIcon onClick={() => setDeleting(row as unknown as VaultConnection)} label={`Delete vault connection ${row.name}`} />
    </div> },
  ];
  const shown = vaults.filter(vault => `${vault.name} ${VAULT_KINDS[vault.kind]?.label} ${target(vault)}`.toLowerCase().includes(query.toLowerCase()));

  return <div>
    <PageHeaderActions><Btn onClick={() => setEditing("new")}><Plus />Add vault connection</Btn></PageHeaderActions>
    {error && <ErrorBanner message={error} />}
    <Card>
      <CollectionHead count={vaults.length} noun="vault connections" query={query} onQuery={setQuery} onRefresh={load} />
      {loading ? <Spinner /> : !vaults.length
        ? <div className="ui-empty"><strong>Keep keys in your own vault</strong>
            <span>Connect HashiCorp Vault, AWS Secrets Manager or any vault with an HTTP API. Then add secrets under Secrets that read their value from it; Aplomb keeps the value in memory only.</span>
            <Btn variant="secondary" size="sm" onClick={() => setEditing("new")}>Add vault connection</Btn></div>
        : <Table cols={cols as Parameters<typeof Table>[0]["cols"]} rows={shown as unknown as Record<string, unknown>[]} />}
    </Card>
    {editing && <VaultFormModal vault={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}
    {deleting && <Confirm danger message={`Delete the vault connection "${deleting.name}"?`}
      onConfirm={async () => { try { await api.del(`${BASE}/${deleting._id}`); } catch { /* shown as a toast */ } setDeleting(null); void load(); }}
      onCancel={() => setDeleting(null)} />}
  </div>;
}

const text = (value: unknown, fallback = "") => typeof value === "string" ? value : fallback;

function VaultFormModal({ vault, onClose, onSaved }: { vault: VaultConnection | null; onClose: () => void; onSaved: () => void }) {
  const [kind, setKind] = useState<VaultKind>(vault?.kind ?? "hashicorp");
  const [name, setName] = useState(vault?.name ?? "");
  const [config, setConfig] = useState<Record<string, unknown>>(vault?.config ?? {});
  const [credential, setCredential] = useState(vault?.credential_secret_id ?? "");
  const [secrets, setSecrets] = useState<Secret[]>([]);
  const [testPath, setTestPath] = useState("");
  const [testKey, setTestKey] = useState("");
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [busy, setBusy] = useState<"" | "save" | "test">("");
  const [error, setError] = useState("");

  useEffect(() => {
    api.get<ListResult<Secret>>("/__config/admin/secrets").then(d => setSecrets(d.results.filter(s => s.source !== "vault"))).catch(() => undefined);
  }, []);

  const set = (field: string) => (value: unknown) => { setConfig(c => ({ ...c, [field]: value })); setResult(null); };
  const input = (field: string, placeholder = "", fallback = "") => ({
    style: inputStyle, value: text(config[field], fallback), placeholder,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => set(field)(e.target.value),
  });
  const body = { name, kind, config, credential_secret_id: credential || null };
  const approle = kind === "hashicorp" && config.auth === "approle";
  const credentialLabel = kind === "aws" ? "Secret access key" : kind === "http" ? "Credential (optional)" : approle ? "AppRole secret ID" : "Vault token";

  async function test() {
    setBusy("test"); setResult(null);
    try {
      const answer = await api.post<{ message: string }>(`${BASE}/test`, { ...body, path: testPath, key: testKey }, { quiet: true });
      setResult({ ok: true, message: answer.message });
    } catch (e) { setResult({ ok: false, message: String(e).replace(/^Error: /, "") }); }
    finally { setBusy(""); }
  }

  async function save(ev: React.FormEvent) {
    ev.preventDefault(); setBusy("save"); setError("");
    try {
      if (vault) await api.put(`${BASE}/${vault._id}`, body, { quiet: true });
      else await api.post(BASE, body, { quiet: true });
      onSaved();
    } catch (e) { setError(String(e).replace(/^Error: /, "")); setBusy(""); }
  }

  return <Modal title={vault ? `Edit ${vault.name}` : "Add vault connection"} width={620} onClose={onClose}
    description="Aplomb reads secret values from this vault when it needs them and keeps them in memory only.">
    <form onSubmit={save}>
      {!vault && <Field label="Type">
        <div className="ui-seg" role="group" aria-label="Vault type">
          {(Object.keys(VAULT_KINDS) as VaultKind[]).map(option => <button type="button" key={option} aria-pressed={kind === option}
            className={`ui-seg__item ${kind === option ? "is-active" : ""}`} onClick={() => { setKind(option); setConfig({}); setCredential(""); setResult(null); }}>
            {VAULT_KINDS[option].label}</button>)}
        </div>
      </Field>}
      <Field label="Name"><input style={inputStyle} value={name} onChange={e => setName(e.target.value)} placeholder="Company vault" required maxLength={100} /></Field>

      {kind === "hashicorp" && <>
        <Field label="Vault address" hint="Its hostname must be on Host Allowlist."><input {...input("address", "https://vault.example.com:8200")} required /></Field>
        <div className="app-vault-grid">
          <Field label="KV mount"><input {...input("mount", "secret")} /></Field>
          <Field label="KV version"><select {...input("kv_version", "", "2")} value={String(config.kv_version ?? "2")}><option value="2">Version 2</option><option value="1">Version 1</option></select></Field>
        </div>
        <Field label="Namespace" hint="Only for Vault Enterprise or HCP Vault."><input {...input("namespace", "admin/team-a")} /></Field>
        <Field label="Sign in with">
          <div className="ui-seg" role="group" aria-label="Sign in with">
            {([["token", "Token"], ["approle", "AppRole"]] as const).map(([value, label]) => <button type="button" key={value}
              aria-pressed={(config.auth ?? "token") === value} className={`ui-seg__item ${(config.auth ?? "token") === value ? "is-active" : ""}`}
              onClick={() => set("auth")(value)}>{label}</button>)}
          </div>
        </Field>
        {approle && <div className="app-vault-grid">
          <Field label="Role ID"><input {...input("role_id")} required /></Field>
          <Field label="AppRole mount"><input {...input("auth_mount", "approle")} /></Field>
        </div>}
      </>}

      {kind === "aws" && <div className="app-vault-grid">
        <Field label="Region"><input {...input("region", "ap-south-1")} required /></Field>
        <Field label="Access key ID"><input {...input("access_key_id", "AKIA…")} required /></Field>
      </div>}

      {kind === "http" && <>
        <Field label="URL" hint="Use {path} where the secret's path goes, and {key} if the API needs a key too. Its hostname must be on Host Allowlist.">
          <input {...input("url", "https://vault.example.com/v1/secrets/{path}")} required /></Field>
        <div className="app-vault-grid">
          <Field label="Method"><select {...input("method", "", "GET")}><option value="GET">GET</option><option value="POST">POST</option></select></Field>
          <Field label="Value in the answer" hint="Dotted path in the JSON answer, such as data.value. Empty for a plain-text answer."><input {...input("value_path", "data.value")} /></Field>
        </div>
        <div className="app-vault-grid">
          <Field label="Credential header"><input {...input("header", "Authorization")} /></Field>
          <Field label="Before the credential"><input {...input("prefix", "Bearer ", "Bearer ")} /></Field>
        </div>
      </>}

      <Field label={credentialLabel} hint="Choose a secret stored in Aplomb. Add it under Secrets first.">
        <select style={inputStyle} value={credential} onChange={e => { setCredential(e.target.value); setResult(null); }} required={kind !== "http"}>
          <option value="">{kind === "http" ? "None" : "Choose a secret"}</option>
          {secrets.map(secret => <option key={secret._id} value={secret._id}>{secret.name}</option>)}
        </select>
      </Field>

      <fieldset className="app-vault-test">
        <legend>Test by reading one secret</legend>
        <div className="app-vault-grid">
          <Field label="Path"><input style={inputStyle} value={testPath} onChange={e => { setTestPath(e.target.value); setResult(null); }} placeholder={VAULT_KINDS[kind].path} /></Field>
          <Field label="Key"><input style={inputStyle} value={testKey} onChange={e => { setTestKey(e.target.value); setResult(null); }} placeholder="Optional" /></Field>
        </div>
        <div className="ui-row" style={{ gap: 10, alignItems: "center" }}>
          <Btn variant="secondary" size="sm" disabled={busy !== "" || !testPath.trim()} onClick={test}>{busy === "test" ? "Testing…" : "Test"}</Btn>
          {result && <span role="status" className={result.ok ? "app-test-ok" : "app-test-fail"}>{result.message}</span>}
        </div>
        <p className="ui-hint">The value itself is never shown.</p>
      </fieldset>

      {error && <p className="app-test-fail" role="alert">{error}</p>}
      <div className="ui-row app-actions-end" style={{ marginTop: 12 }}>
        <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
        <Btn type="submit" disabled={busy !== ""}>{busy === "save" ? "Saving…" : vault ? "Save" : "Add connection"}</Btn>
      </div>
    </form>
  </Modal>;
}
