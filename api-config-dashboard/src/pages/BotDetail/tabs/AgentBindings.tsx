import { useEffect, useId, useState, type FormEvent } from "react";
import { BookOpen } from "lucide-react";
import { Link } from "react-router-dom";
import { AGENT_ADMIN, type AgentSettings, type AgentTool, type Business, type ToolBinding } from "../../../api/agents";
import { api } from "../../../api/client";
import { Btn, Card, ErrorBanner, Field, SectionHead, Spinner } from "../../../components";
import "./agent-bindings.css";

export function AgentBindings({ agentId, permissionsKey, readonly }: { agentId: string; permissionsKey: string; readonly: boolean }) {
  const [settings, setSettings] = useState<AgentSettings | null>(null);
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [tools, setTools] = useState<AgentTool[] | null>(null);
  const [nextTool, setNextTool] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const additionalKnowledgeHeading = useId();
  const path = `${AGENT_ADMIN}/${agentId}/settings`;

  useEffect(() => {
    Promise.all([
      api.get<AgentSettings>(path), api.get<Business[]>(`${AGENT_ADMIN}/businesses`),
    ]).then(([settings, businesses]) => {
      setSettings(settings);
      setBusinesses(businesses);
    }).catch(error => setError(String(error)));
  }, [path]);

  useEffect(() => {
    let current = true;
    setTools(null);
    setNextTool("");
    api.get<AgentTool[]>(`${AGENT_ADMIN}/${agentId}/tools`)
      .then(rows => { if (current) setTools(rows); })
      .catch(error => { if (current) setError(String(error)); });
    return () => { current = false; };
  }, [agentId, permissionsKey]);

  function update(patch: Partial<AgentSettings>) {
    setSaved(false);
    setSettings(settings => settings && { ...settings, ...patch });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!settings || !tools) return;
    setBusy(true);
    try {
      setSettings(await api.put<AgentSettings>(path, {
        business_id: settings.business_id, shared_knowledge: settings.shared_knowledge, chat: settings.chat,
        all_business_knowledge: settings.all_business_knowledge, additional_knowledge: settings.additional_knowledge,
        tools: settings.tools.filter(binding => tools.some(tool => tool.id === binding.endpoint_id)),
      }));
      setSaved(true);
    } catch { /* The API client displays the error. */ }
    finally { setBusy(false); }
  }

  if (error) return <ErrorBanner message={error} />;
  if (!settings || !tools) return <Spinner />;
  const additionalBusinesses = businesses.filter(business => business.id !== settings.business_id);
  const unbound = tools.filter(tool => !settings.tools.some(binding => binding.endpoint_id === tool.id));
  const unavailableCount = settings.tools.filter(binding => !tools.some(tool => tool.id === binding.endpoint_id)).length;
  return <form className="ui-stack" onSubmit={save}>
    <Card>
      <SectionHead title="Business and knowledge" action={<Link className="ui-btn ui-btn--sm" to="/businesses">
        <BookOpen size={14} aria-hidden="true" />Manage knowledge
      </Link>} />
      <div className="ui-card__body ui-stack agent-knowledge">
        <div className="agent-knowledge__overview">
          <Field label="Owning business">
            <select className="ui-select" disabled={readonly} value={settings.business_id ?? ""} onChange={event => update({ business_id: event.target.value || null })}>
              <option value="">Unassigned</option>{businesses.map(business => <option key={business.id} value={business.id}>{business.name}</option>)}
            </select>
          </Field>
          <label className="agent-knowledge__check">
            <input type="checkbox" disabled={readonly} checked={settings.shared_knowledge}
              onChange={event => update({ shared_knowledge: event.target.checked })} />
            <span>Include organization knowledge</span>
          </label>
        </div>
        <div className="agent-knowledge__additional" role="group" aria-labelledby={additionalKnowledgeHeading}>
          <div className="agent-knowledge__heading">
            <h3 id={additionalKnowledgeHeading}>Additional business knowledge</h3>
            <label className="agent-knowledge__check">
              <input type="checkbox" disabled={readonly} checked={settings.all_business_knowledge}
                onChange={event => update({ all_business_knowledge: event.target.checked })} />
              <span>Include public knowledge from all businesses</span>
            </label>
          </div>
          {additionalBusinesses.length > 0 && <ul className="agent-knowledge__list" role="list">
            {additionalBusinesses.map(business => {
              const selected = settings.additional_knowledge.find(item => item.business_id === business.id);
              const other = settings.additional_knowledge.filter(item => item.business_id !== business.id);
              return <li className="agent-knowledge__business" key={business.id}>
                <label className="agent-knowledge__check">
                  <input type="checkbox" checked={settings.all_business_knowledge || Boolean(selected)}
                    disabled={readonly || settings.all_business_knowledge}
                    onChange={event => update({ additional_knowledge: event.target.checked
                      ? [...other, { business_id: business.id, include_authenticated: false }] : other })} />
                  <span>{business.name}</span>
                </label>
                {(selected || settings.all_business_knowledge) && <label className="agent-knowledge__check agent-knowledge__signed-in ui-muted">
                  <input type="checkbox" aria-label={`Include signed-in documents for ${business.name}`}
                    checked={selected?.include_authenticated ?? false} disabled={readonly}
                    onChange={event => update({ additional_knowledge: settings.all_business_knowledge && !event.target.checked
                      ? other : [...other, { business_id: business.id, include_authenticated: event.target.checked }] })} />
                  <span>Include signed-in documents</span>
                </label>}
              </li>;
            })}
          </ul>}
        </div>
      </div>
    </Card>
    <Card>
      <SectionHead title="Chat" />
      <div className="ui-card__body">
        <label className="ui-row"><input type="checkbox" disabled={readonly} checked={settings.chat} onChange={event => update({ chat: event.target.checked })} />Enable chat</label>
      </div>
    </Card>
    <Card>
      <SectionHead title="Deployment tools" />
      <div className="ui-card__body ui-stack agent-deployment-tools">
        <p className="ui-muted">Select endpoints from this agent’s AI-enabled application bindings. Endpoint methods follow the app’s read and write permissions.</p>
        {!tools.length && <p className="ui-muted">Bind an AI-enabled application above to make its permitted endpoints available.</p>}
        {unavailableCount > 0 && <p className="ui-muted">{unavailableCount} previous {unavailableCount === 1 ? "binding is" : "bindings are"} unavailable and will be cleared when you save.</p>}
        {settings.tools.map((binding, index) => {
          const tool = tools.find(candidate => candidate.id === binding.endpoint_id);
          if (!tool) return null;
          const change = (value: ToolBinding) => update({ tools: settings.tools.map((row, rowIndex) => rowIndex === index ? value : row) });
          const resourceArguments = tool.arguments.filter(argument => !tool.identity_args.includes(argument) && !/^(member|user)[_-]?id$/i.test(argument));
          return <div className="agent-deployment-tool" key={binding.endpoint_id}>
            <div className="agent-deployment-tool__details">
              <strong>{tool.name}</strong>
              {tool.description && <p className="ui-muted">{tool.description}</p>}
            </div>
            <div className="agent-deployment-tool__controls">
              <Field label="Access">
                <select className="ui-select" aria-label={`Access for ${tool.name}`} disabled={readonly} value={binding.access}
                  onChange={event => change({ endpoint_id: binding.endpoint_id, access: event.target.value as ToolBinding["access"] })}>
                  <option value="public">Public</option><option value="session">Signed-in account</option><option value="verified">Verified record</option>
                </select>
              </Field>
              {!readonly && <Btn type="button" variant="ghost" onClick={() => update({ tools: settings.tools.filter(row => row.endpoint_id !== binding.endpoint_id) })}>Remove</Btn>}
              {binding.access === "verified" && <Field label="Resource argument" hint={resourceArguments.length
                ? "Filled with the verified record ID from Intake."
                : "Define an eligible input argument on the endpoint in App Registry."}>
                <select className="ui-select" aria-label={`Resource argument for ${tool.name}`} required disabled={readonly}
                  value={binding.resource_arg ?? ""} onChange={event => change({ ...binding, resource_arg: event.target.value })}>
                  <option value="">Choose an argument</option>
                  {resourceArguments.map(argument => <option key={argument} value={argument}>{argument}</option>)}
                </select>
              </Field>}
            </div>
          </div>;
        })}
        {!readonly && unbound.length > 0 && <div className="agent-deployment-tools__add">
          <select className="ui-select" aria-label="Endpoint to bind" value={nextTool} onChange={event => setNextTool(event.target.value)}>
            <option value="">Select an endpoint</option>{unbound.map(tool => <option key={tool.id} value={tool.id}>{tool.name}</option>)}
          </select>
          <Btn type="button" variant="secondary" disabled={!nextTool} onClick={() => {
            update({ tools: [...settings.tools, { endpoint_id: nextTool, access: "session" }] });
            setNextTool("");
          }}>Add tool</Btn>
        </div>}
      </div>
    </Card>
    {!readonly && <div className="ui-row"><Btn type="submit" disabled={busy}>Save agent settings</Btn>{saved && <span role="status">Saved</span>}</div>}
  </form>;
}
