import { useState } from "react";
import { ArrowDownUp, Clock3 } from "lucide-react";
import { Field } from "../../components";
import { FilterChip, FilterDialog } from "../../components/FilterControls";

export type Kind = "api" | "agent" | "tool";
export type ActivityFilters = {
  hours: number; channel: "" | "chat" | "voice"; order: "recent" | "slowest" | "agent";
  agent: string; source: string; outcome: "" | "successful" | "unsuccessful" | "blocked";
  range?: { from: string; to: string };
};
type Agents = { agent_id: string; agent_name: string }[];
export const defaultFilters: ActivityFilters = { hours: 24, channel: "", order: "recent", agent: "", source: "", outcome: "" };
export const SOURCE_LABELS: Record<string, string> = {
  browser: "Browser", client: "API client", relay: "Browser voice", agent: "LLM",
  mcp: "MCP", historical: "Previous audit", verification: "Record verification",
};
const SOURCE_GROUPS = {
  api: ["browser", "client"],
  agent: ["browser", "client", "relay"],
  tool: ["agent", "mcp", "verification", "historical"],
};
const TIME_RANGES: Record<number, string> = { 1: "Last hour", 24: "Last 24 hours", 168: "Last 7 days", 720: "Last 30 days" };
const ORDERS = { recent: "Most recent", slowest: "Slowest first", agent: "Agent A–Z, then slowest" };
const OUTCOMES = { successful: "Successful", unsuccessful: "Unsuccessful", blocked: "Blocked or out of scope" };
const CHANNELS = { chat: "Chat", voice: "Voice" };

function localDateTime(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function filtersForKind(value: ActivityFilters, kind: Kind | ""): ActivityFilters {
  const canFilterAgentTurns = !kind || kind === "agent";
  return {
    ...value,
    agent: kind === "agent" ? value.agent : "",
    channel: kind === "agent" ? value.channel : "",
    order: kind !== "agent" && value.order === "agent" ? "recent" : value.order,
    source: !kind || SOURCE_GROUPS[kind].includes(value.source) ? value.source : "",
    outcome: !canFilterAgentTurns && value.outcome === "blocked" ? "" : value.outcome,
  };
}

export function activeFilterCount(value: ActivityFilters) {
  return Number(Boolean(value.range) || value.hours !== defaultFilters.hours) + [value.channel, value.agent, value.source, value.outcome].filter(Boolean).length;
}

export function AppliedActivityFilters({ value, agents, onChange }: {
  value: ActivityFilters; agents: Agents; onChange: (value: ActivityFilters) => void;
}) {
  const removable = [
    ...(value.channel ? [{ key: "channel", label: CHANNELS[value.channel], description: "channel" } as const] : []),
    ...(value.agent ? [{ key: "agent", label: agents.find(agent => agent.agent_id === value.agent)?.agent_name ?? value.agent, description: "agent" } as const] : []),
    ...(value.source ? [{ key: "source", label: SOURCE_LABELS[value.source] ?? value.source, description: "source" } as const] : []),
    ...(value.outcome ? [{ key: "outcome", label: OUTCOMES[value.outcome], description: "outcome" } as const] : []),
  ];
  const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
  const interval = value.range ? `${dateTime.format(new Date(value.range.from))} – ${dateTime.format(new Date(value.range.to))}` : TIME_RANGES[value.hours];
  return <div className="filter-chips" role="group" aria-label="Applied activity filters">
    <FilterChip icon={<Clock3 size={13} aria-hidden="true" />} removeLabel={`Reset time range from ${interval}`}
      onRemove={!value.range && value.hours === defaultFilters.hours ? undefined : () => onChange({ ...value, hours: defaultFilters.hours, range: undefined })}>
      {interval}
    </FilterChip>
    {removable.map(({ key, label, description }) => <FilterChip key={key}
      removeLabel={`Remove ${description} filter: ${label}`} onRemove={() => onChange({ ...value, [key]: "" })}>
      {label}
    </FilterChip>)}
    {value.order !== defaultFilters.order && <FilterChip icon={<ArrowDownUp size={13} aria-hidden="true" />}
      removeLabel={`Reset sort order from ${ORDERS[value.order]}`} onRemove={() => onChange({ ...value, order: defaultFilters.order })}>
      {ORDERS[value.order]}
    </FilterChip>}
  </div>;
}

export function ActivityFilterDialog({ kind, value, agents, onApply, onClose }: {
  kind: Kind | ""; value: ActivityFilters; agents: Agents;
  onApply: (value: ActivityFilters) => void; onClose: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const [custom, setCustom] = useState(Boolean(value.range));
  const [from, setFrom] = useState(() => localDateTime(new Date(value.range?.from ?? Date.now() - value.hours * 3_600_000)));
  const [to, setTo] = useState(() => localDateTime(new Date(value.range?.to ?? Date.now())));
  const [error, setError] = useState("");
  const sources = kind ? SOURCE_GROUPS[kind] : Object.keys(SOURCE_LABELS);
  const edited = custom || Object.keys(defaultFilters).some(key => draft[key as keyof ActivityFilters] !== defaultFilters[key as keyof ActivityFilters]);

  function apply() {
    const start = new Date(from);
    const end = new Date(to);
    if (custom && (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start >= end)) {
      setError("Enter an end date and time after the start.");
      return;
    }
    onApply({ ...draft, hours: custom ? defaultFilters.hours : draft.hours,
      range: custom ? { from: start.toISOString(), to: end.toISOString() } : undefined });
  }

  return <FilterDialog title="Activity filters" canReset={edited} onReset={() => { setDraft(defaultFilters); setCustom(false); setError(""); }}
    onClose={onClose} onApply={apply}>
      <Field label="Time range">
        <select className="ui-select" value={custom ? "custom" : draft.hours} onChange={event => {
          const customRange = event.target.value === "custom";
          setCustom(customRange);
          setError("");
          if (!customRange) setDraft({ ...draft, hours: Number(event.target.value), range: undefined });
          else if (!draft.range) {
            const now = Date.now();
            setFrom(localDateTime(new Date(now - draft.hours * 3_600_000)));
            setTo(localDateTime(new Date(now)));
          }
        }}>
          {Object.entries(TIME_RANGES).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
          <option value="custom">Custom date and time</option>
        </select>
      </Field>
      {custom && <>
        <Field label="From">
          <input className="ui-input" type="datetime-local" required value={from} onChange={event => { setFrom(event.target.value); setError(""); }} />
        </Field>
        <Field label="To">
          <input className="ui-input" type="datetime-local" required value={to} onChange={event => { setTo(event.target.value); setError(""); }} />
        </Field>
        <p className="activity-range-help ui-muted">Times use your browser’s time zone ({Intl.DateTimeFormat().resolvedOptions().timeZone}).</p>
      </>}
      {error && <p className="activity-range-help" role="alert">{error}</p>}
      <Field label="Sort by">
        <select className="ui-select" value={draft.order} onChange={event => setDraft({ ...draft, order: event.target.value as ActivityFilters["order"] })}>
          <option value="recent">{ORDERS.recent}</option><option value="slowest">{ORDERS.slowest}</option>
          {kind === "agent" && <option value="agent">{ORDERS.agent}</option>}
        </select>
      </Field>
      <Field label="Outcome">
        <select className="ui-select" value={draft.outcome} onChange={event => setDraft({ ...draft, outcome: event.target.value as ActivityFilters["outcome"] })}>
          <option value="">All outcomes</option>
          <option value="successful">{OUTCOMES.successful}</option><option value="unsuccessful">{OUTCOMES.unsuccessful}</option>
          {(!kind || kind === "agent") && <option value="blocked">{OUTCOMES.blocked}</option>}
        </select>
      </Field>
      <Field label="Source">
        <select className="ui-select" value={draft.source} onChange={event => setDraft({ ...draft, source: event.target.value })}>
          <option value="">All sources</option>
          {sources.map(source => <option value={source} key={source}>{SOURCE_LABELS[source]}</option>)}
        </select>
      </Field>
      {kind === "agent" && <>
        <Field label="Channel">
          <select className="ui-select" value={draft.channel} onChange={event => setDraft({ ...draft, channel: event.target.value as ActivityFilters["channel"] })}>
            <option value="">All channels</option><option value="chat">{CHANNELS.chat}</option><option value="voice">{CHANNELS.voice}</option>
          </select>
        </Field>
        <Field label="Agent">
          <select className="ui-select" value={draft.agent} onChange={event => setDraft({ ...draft, agent: event.target.value })}>
            <option value="">All agents</option>
            {draft.agent && !agents.some(agent => agent.agent_id === draft.agent) && <option value={draft.agent}>{draft.agent}</option>}
            {agents.map(agent => <option value={agent.agent_id} key={agent.agent_id}>{agent.agent_name}</option>)}
          </select>
        </Field>
      </>}
  </FilterDialog>;
}
