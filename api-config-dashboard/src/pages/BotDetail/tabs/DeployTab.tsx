import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { DeploymentCard } from "./DeploymentCard";
import { DeploymentEditor, type GatewaySettings } from "./DeploymentEditor";
import { WidgetDesignEditor } from "./WidgetDesignEditor";
import { Link } from "react-router-dom";
import { AGENT_ADMIN, type AgentDeployment, type AgentSettings, type AgentTool } from "../../../api/agents";
import { api } from "../../../api/client";
import type { App, ListResult } from "../../../api/types";
import { Btn, Card, Confirm, ErrorBanner, Field, SectionHead, Spinner, inputStyle } from "../../../components";

export function DeployTab({ agentId, readonly }: { agentId: string; readonly: boolean }) {
  const [items, setItems] = useState<AgentDeployment[] | null>(null);
  const [settings, setSettings] = useState<AgentSettings | null>(null);
  const [apps, setApps] = useState<App[]>([]);
  const [tools, setTools] = useState<AgentTool[]>([]);
  const [draft, setDraft] = useState<AgentDeployment | null>(null);
  const [designing, setDesigning] = useState<AgentDeployment | null>(null);
  const [deleting, setDeleting] = useState<AgentDeployment | null>(null);
  const [gateway, setGateway] = useState<GatewaySettings | null>(null);
  const [gatewayUrl, setGatewayUrl] = useState(window.location.origin);
  const [error, setError] = useState("");
  const path = `${AGENT_ADMIN}/${agentId}/deployments`;

  useEffect(() => {
    Promise.all([
      api.get<AgentDeployment[]>(path), api.get<AgentSettings>(`${AGENT_ADMIN}/${agentId}/settings`),
      api.get<ListResult<App>>("/__config/apps"), api.get<AgentTool[]>(`${AGENT_ADMIN}/verification-tools`),
      api.get<GatewaySettings>(`${AGENT_ADMIN}/gateway`),
    ]).then(([items, settings, apps, tools, gateway]) => {
      setItems(items);
      setSettings(settings);
      setApps(apps.results);
      setTools(tools);
      setGateway(gateway);
      if (gateway.public_base_url) setGatewayUrl(gateway.public_base_url);
    }).catch(error => setError(String(error)));
  }, [agentId, path]);

  function open(item?: AgentDeployment) {
    setDraft(item ?? {
      id: "", name: "", active: Boolean((settings?.chat && gateway?.publish_chat) || (settings?.voice && gateway?.publish_voice)), origins: [], access: "public", auth_app_id: null, login_url: null,
      chat: Boolean(settings?.chat && (gateway?.publish_chat || !gateway?.publish_voice)),
      voice: Boolean(settings?.voice && (gateway?.publish_voice || !gateway?.publish_chat)), color: "#254bb5", welcome: "", placement: "right",
      verifier_endpoint_id: null, challenge_endpoint_id: null,
    });
  }

  async function save(body: AgentDeployment) {
    const row = body.id
      ? await api.put<AgentDeployment>(`${path}/${body.id}`, body, { quiet: true })
      : await api.post<AgentDeployment>(path, body, { quiet: true });
    setItems(items => body.id ? (items ?? []).map(item => item.id === row.id ? row : item) : [...(items ?? []), row]);
    setDraft(null);
  }

  const base = gatewayUrl.trim().replace(/\/+$/, "") + "/__ai/agents";
  const verificationTools = tools.filter(tool => tool.method === "POST" && tool.arguments.includes("reference")
    && !settings?.tools.some(binding => binding.endpoint_id === tool.id));
  return <div className="ui-stack">
    {error && <ErrorBanner message={error} />}
    <Card>
      <SectionHead title="Deployments" action={!readonly && <Btn disabled={!settings} onClick={() => open()}><Plus />New deployment</Btn>} />
      <div className="ui-card__body ui-stack">
        <Field label="Gateway base URL" hint="The URL your website or API client can reach.">
          <input type="url" style={inputStyle} value={gatewayUrl} onChange={event => setGatewayUrl(event.target.value)} />
        </Field>
        {gateway && !gateway.publish_chat && !gateway.publish_voice && <p className="ui-muted">Import or renew a license to publish an agent. <Link to="/settings/license">License & usage</Link></p>}
        {!items && !error && <Spinner />}
        {items?.length === 0 && <p className="ui-muted">Create a deployment to get a website embed and API URLs.</p>}
      </div>
    </Card>
    {items?.map(item => <DeploymentCard key={item.id} item={item} base={base} actions={readonly ? undefined : {
      edit: () => open(item), customize: () => setDesigning(item), remove: () => setDeleting(item),
    }} />)}
    {designing && <WidgetDesignEditor deployment={designing} path={path} onClose={() => setDesigning(null)}
      onPublished={row => {
        setItems(items => items?.map(item => item.id === row.id ? row : item) ?? [row]);
        setDesigning(null);
      }} />}
    {draft && <DeploymentEditor initial={draft} settings={settings} gateway={gateway} apps={apps} verificationTools={verificationTools}
      onClose={() => setDraft(null)} onSave={save} />}
    {deleting && <Confirm danger message={`Delete “${deleting.name}” and disable its widget and API URLs?`} onCancel={() => setDeleting(null)} onConfirm={async () => {
      try {
        await api.del(`${path}/${deleting.id}`);
        setItems(items => (items ?? []).filter(item => item.id !== deleting.id));
        setDeleting(null);
      } catch { /* The API client displays the error. */ }
    }} />}
  </div>;
}
