import { Edit, Lock, Plus, Trash2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "../../../api/client";
import type { AiProvider } from "../../../api/types";
import { Badge, Btn, Card, Confirm, ErrorBanner, Field, Spinner, Table, inputStyle } from "../../../components";
import { PageHeaderActions } from "../../../components/PageSave";
import { CollectionHead } from "../../../components/CollectionHead";
import { useSession } from "../../../auth/SessionContext";
import { ProviderModelField, providerOrigin } from "./ProviderModelField";
import type { ProviderTest } from "./ProviderTestFeedback";
import { NO_PROVIDER_AUTH, ProviderEditor } from "./ProviderEditor";

const path = "/__config/admin/ai/providers";
interface VaultSecret { _id: string; name: string }
type Draft = { id: string; name: string; base_url: string; model: string; secret_id: string | null };
const emptyDraft: Draft = { id: "", name: "", base_url: "", model: "", secret_id: "" };
const LLM_PRESETS = [
  { label: "OpenAI", name: "OpenAI", baseUrl: "https://api.openai.com/v1", local: false },
  { label: "Groq", name: "Groq", baseUrl: "https://api.groq.com/openai/v1", local: false },
  { label: "Ollama (local)", name: "Ollama", baseUrl: "http://localhost:11434/v1", local: true },
] as const;

export function LlmProvidersTab() {
  const { can } = useSession();
  const editable = can("manage:providers");
  const [providers, setProviders] = useState<AiProvider[]>([]);
  const [vaultSecrets, setVaultSecrets] = useState<VaultSecret[]>([]);
  const [draft, setDraft] = useState<Draft>();
  const [deleting, setDeleting] = useState<AiProvider>();
  const [toggling, setToggling] = useState("");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function load() {
    setLoading(true);
    setError("");
    try {
      const [records, vault] = await Promise.all([
        api.get<{ results: AiProvider[] }>(path),
        api.get<{ results: VaultSecret[] }>("/__config/admin/secrets"),
      ]);
      setProviders(records.results);
      setVaultSecrets(vault.results);
    } catch (err) { setError(String(err)); }
    finally { setLoading(false); }
  }

  useEffect(() => { void load(); }, []);

  function updated(provider: AiProvider) {
    setProviders(rows => [...rows.filter(row => row._id !== provider._id), provider].sort((a, b) => a.name.localeCompare(b.name)));
  }

  async function toggle(provider: AiProvider) {
    setToggling(provider._id);
    try { updated(await api.put<AiProvider>(`${path}/${provider._id}`, { is_active: !provider.is_active })); }
    catch { /* The shared client displays the error. */ }
    finally { setToggling(""); }
  }

  return <div className="ui-stack">
    {error && <ErrorBanner message={error} />}
    {editable && <PageHeaderActions><Btn onClick={() => setDraft(emptyDraft)}><Plus />Add provider</Btn></PageHeaderActions>}
    <Card>
      <CollectionHead count={providers.length} noun="providers" query={query} onQuery={setQuery} onRefresh={load} />
      {loading ? <Spinner /> : <Table cols={[
        { key: "name", label: "Provider", render: value => <strong>{String(value)}</strong> },
        { key: "base_url", label: "Base URL", render: value => <span className="ui-mono ui-muted">{String(value)}</span> },
        { key: "model", label: "Model", render: value => <span className="ui-mono">{String(value)}</span> },
        { key: "secret_id", label: "Auth", render: (value, row) => value
          ? <span className="ui-row ui-mono ui-muted"><Lock size={14} />{String(row.secret_name || "Vault reference")}</span>
          : <span className="ui-badge">No auth</span> },
        { key: "is_active", label: "Status", render: value => <Badge text={value ? "Active" : "Inactive"} /> },
        { key: "_actions", label: "Actions", render: (_, row) => {
          const provider = row as unknown as AiProvider;
          return editable && <div className="ui-row" style={{ flexWrap: "wrap" }}>
            <Btn variant="secondary" size="sm" onClick={() => setDraft({ id: provider._id, name: provider.name, base_url: provider.base_url,
              model: provider.model, secret_id: provider.secret_id ?? null })}><Edit />Edit</Btn>
            <Btn variant="ghost" size="sm" disabled={toggling !== ""} onClick={() => void toggle(provider)}>
              {provider.is_active ? "Deactivate" : "Activate"}
            </Btn>
            <button type="button" className="ui-iconbtn" aria-label={`Delete provider ${provider.name}`}
              onClick={() => setDeleting(provider)}><Trash2 /></button>
          </div>;
        } },
      ]} rows={providers.filter(provider => `${provider.name} ${provider.model} ${provider.base_url}`.toLowerCase().includes(query.toLowerCase())) as unknown as Record<string, unknown>[]} />}
      <div className="ui-card__foot">Manage agent assignments in Agent Registry → Bindings.</div>
    </Card>
    {draft && <AiProviderEditor initial={draft} secrets={vaultSecrets} onClose={() => setDraft(undefined)}
      onSave={provider => { updated(provider); setDraft(undefined); }} />}
    {deleting && <Confirm danger message={`Delete provider “${deleting.name}”? Agents using it will need another provider.`}
      onCancel={() => setDeleting(undefined)} onConfirm={async () => {
        try {
          await api.del(`${path}/${deleting._id}`);
          setProviders(rows => rows.filter(row => row._id !== deleting._id));
          setDeleting(undefined);
        } catch { /* The shared client displays the error. */ }
      }} />}
  </div>;
}

function AiProviderEditor({ initial, secrets, onClose, onSave }: {
  initial: Draft; secrets: VaultSecret[]; onClose: () => void; onSave: (updated: AiProvider) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [service, setService] = useState<string>(() =>
    LLM_PRESETS.find(preset => preset.baseUrl === initial.base_url.replace(/\/$/, ""))?.label ?? "custom");
  const [committedBase, setCommittedBase] = useState(initial.base_url.trim());
  const [working, setWorking] = useState<"test" | "save">();
  const [result, setResult] = useState<ProviderTest>();
  const [error, setError] = useState("");
  const endpoint = draft.id ? `${path}/${draft.id}` : path;
  // Only what the form edits: a stale field from the provider list (such as no_auth) must not override the key.
  const body = { name: draft.name, base_url: draft.base_url, model: draft.model, secret_id: draft.secret_id };

  function update(patch: Partial<Draft>) {
    setDraft(previous => ({ ...previous, ...patch }));
    setResult(undefined);
    setError("");
  }

  function chooseService(label: string) {
    setService(label);
    const preset = LLM_PRESETS.find(item => item.label === label);
    if (!preset) return;
    const previous = LLM_PRESETS.find(item => item.label === service);
    const sameOrigin = providerOrigin(committedBase) === providerOrigin(preset.baseUrl);
    update({
      name: !draft.name.trim() || draft.name === previous?.name ? preset.name : draft.name,
      base_url: preset.baseUrl,
      model: sameOrigin ? draft.model : "",
      secret_id: sameOrigin && draft.secret_id ? draft.secret_id : preset.local ? null : "",
    });
    setCommittedBase(preset.baseUrl);
  }

  function commitBase() {
    const next = providerOrigin(draft.base_url);
    const previous = providerOrigin(committedBase);
    if (!next) return;
    if (previous && previous !== next && draft.secret_id) update({ secret_id: "" });
    setCommittedBase(draft.base_url.trim());
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setWorking("save");
    setError("");
    try {
      onSave(draft.id ? await api.put<AiProvider>(endpoint, body) : await api.post<AiProvider>(endpoint, body));
    } catch (err) { setError(String(err)); }
    finally { setWorking(undefined); }
  }

  async function test() {
    setWorking("test");
    setResult(undefined);
    setError("");
    try { setResult(await api.post<ProviderTest>(`${endpoint}/test`, body)); }
    catch (err) { setError(String(err)); }
    finally { setWorking(undefined); }
  }

  const disabled = Boolean(working);
  return <ProviderEditor title={draft.id ? "Edit LLM provider" : "Add LLM provider"}
    description="Choose a service or connect an OpenAI-compatible endpoint."
    editing={Boolean(draft.id)} pending={working} error={error} result={result}
    onCancel={onClose} onSave={submit} onTest={() => void test()}>
    <Field label="Service">
      <select className="ui-select" disabled={disabled} value={service} onChange={event => chooseService(event.target.value)}>
        {LLM_PRESETS.map(preset => <option key={preset.label} value={preset.label}>{preset.label}</option>)}
        <option value="custom">Custom OpenAI-compatible</option>
      </select>
    </Field>
    <Field label="Name"><input style={inputStyle} required maxLength={160} disabled={disabled}
      value={draft.name} onChange={event => update({ name: event.target.value })} /></Field>
    <div className="provider-editor__wide">
      <Field label="Base URL" hint="Use a URL reachable from Orchestrator. Include /v1 when required.">
        <input style={inputStyle} required type="url" disabled={disabled} value={draft.base_url}
          onChange={event => update({ base_url: event.target.value })} onBlur={commitBase} />
      </Field>
    </div>
    <Field label="API key" hint="Choose a key from Tenant Settings → Secrets.">
      <select className="ui-select" required disabled={disabled} value={draft.secret_id ?? NO_PROVIDER_AUTH}
        onChange={event => update({ secret_id: event.target.value === NO_PROVIDER_AUTH ? null : event.target.value })}>
        <option value="">Choose a vault secret</option>
        {secrets.map(secret => <option key={secret._id} value={secret._id}>{secret.name}</option>)}
        <option value={NO_PROVIDER_AUTH}>No authentication</option>
      </select>
    </Field>
    <ProviderModelField path={`${path}/models`} value={draft.model} disabled={disabled} maxLength={240}
      discovery={providerOrigin(committedBase) && committedBase === draft.base_url.trim() && draft.secret_id !== ""
        ? { base_url: committedBase, secret_id: draft.secret_id } : undefined}
      onChange={model => update({ model })} />
  </ProviderEditor>;
}
