import { useEffect, useState, type FormEvent } from "react";
import { useLocation } from "react-router-dom";
import { RefreshCw, Search } from "lucide-react";
import { api } from "../../api/client";
import { Badge, Btn, Card, ErrorBanner, Modal, Spinner } from "../../components";
import { ActivityOverview, ActivityWaterfall, formatTime, type ActivitySummary, type Span } from "./ActivityTimings";
import { ActivityFilterDialog, AppliedActivityFilters, activeFilterCount, defaultFilters, filtersForKind, SOURCE_LABELS,
  type ActivityFilters, type Kind } from "./ActivityFilters";
import { FilterButton } from "../../components/FilterControls";
import { useBreadcrumb } from "../../components/BreadcrumbContext";

type Activity = {
  id: string; kind: Kind; source: string; target: string; status: number | null; outcome: string;
  app_name: string | null; agent_name: string | null; created_at: string; duration_ms: number; turn_id: string | null;
  started_at: string | null; response_ms: number | null; voice_session_id: string | null; voice_outcome: string | null;
};
type Detail = Activity & { question: string | null; answer: string | null; timing: Span[]; tools: Activity[] };
const PATH = "/__config/admin/activity";
const FILTERS = [["", "All activity"], ["api", "API requests"], ["agent", "Agent turns"], ["tool", "Tool calls"]] as const;
const KIND_LABELS = { api: "API request", agent: "Agent turn", tool: "Tool call" };
export function ActivityPage() {
  useBreadcrumb("/activity", [{ label: "Activity" }]);
  const { search: locationSearch } = useLocation();
  const initial = new URLSearchParams(locationSearch);
  const initialKind = initial.get("kind");
  const initialQuery = (initial.get("q") ?? "").slice(0, 100);
  const [kind, setKind] = useState<Kind | "">(initialKind === "api" || initialKind === "agent" || initialKind === "tool" ? initialKind : "");
  const [input, setInput] = useState(initialQuery);
  const [query, setQuery] = useState(initialQuery);
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState(defaultFilters);
  const [showFilters, setShowFilters] = useState(false);
  const [agents, setAgents] = useState<{ agent_id: string; agent_name: string }[]>([]);
  const [summary, setSummary] = useState<ActivitySummary>();
  const [summaryError, setSummaryError] = useState("");
  const [revision, refresh] = useState(0);
  const [events, setEvents] = useState<{ rows: Activity[]; has_more: boolean }>();
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<Activity>();

  const { order, hours, agent, channel, outcome, source, range } = filters;
  const params = new URLSearchParams(range ?? { hours: String(hours) });
  if (kind) params.set("kind", kind);
  if (query) params.set("q", query);
  if (channel) params.set("channel", channel);
  if (agent) params.set("agent", agent);
  if (outcome) params.set("outcome", outcome);
  if (source) params.set("source", source);
  const criteria = params.toString();
  const filterCount = activeFilterCount(filters);

  useEffect(() => {
    let current = true;
    api.get<typeof agents>(`${PATH}/agents`)
      .then(value => { if (current) setAgents(value); })
      .catch(() => {});
    return () => { current = false; };
  }, [revision]);

  useEffect(() => {
    const request = new AbortController();
    setError("");
    setEvents(undefined);
    const params = new URLSearchParams(criteria);
    params.set("page", String(page));
    params.set("order", order);
    api.get<{ rows: Activity[]; has_more: boolean }>(`${PATH}?${params}`, { signal: request.signal, quiet: true })
      .then(rows => { if (!request.signal.aborted) setEvents(rows); })
      .catch(error => { if (!request.signal.aborted) setError(String(error)); });
    return () => request.abort();
  }, [page, order, criteria, revision]);

  useEffect(() => {
    const request = new AbortController();
    setSummary(undefined);
    setSummaryError("");
    api.get<ActivitySummary>(`${PATH}/summary?${criteria}`, { signal: request.signal, quiet: true })
      .then(value => { if (!request.signal.aborted) setSummary(value); })
      .catch(error => { if (!request.signal.aborted) setSummaryError(String(error)); });
    return () => request.abort();
  }, [criteria, revision]);

  function applyFilters(next: ActivityFilters) {
    setFilters(next);
    setPage(1);
  }

  function changeKind(value: Kind | "") {
    setKind(value);
    applyFilters(filtersForKind(filters, value));
  }

  function search(event: FormEvent) {
    event.preventDefault();
    setQuery(input.trim());
    setPage(1);
  }

  return <div className="app-page">
    <div className="ui-pagehead ui-row" style={{ justifyContent: "space-between" }}>
      <div><h1>Activity</h1><p className="ui-muted">Review gateway requests, agent conversations, and tool calls.</p></div>
      <Btn variant="secondary" onClick={() => { setPage(1); refresh(value => value + 1); }}><RefreshCw />Refresh</Btn>
    </div>
    <div className="ui-page__body ui-stack activity-page__body" role="region" aria-label="Activity results" tabIndex={0}>
      <div className="activity-toolbar">
        <div className="ui-seg activity-toolbar__types" aria-label="Activity type">
          {FILTERS.map(([value, text]) => <button key={value} type="button" aria-pressed={kind === value}
            className={`ui-seg__item ${kind === value ? "is-active" : ""}`}
            onClick={() => changeKind(value)}>{text}</button>)}
        </div>
        <div className="filter-toolbar-actions">
          <form className="filter-toolbar-search" onSubmit={search}>
            <div className="ui-search"><Search aria-hidden="true" /><input className="ui-input" type="search" value={input} maxLength={100}
              aria-label="Search by agent, app, or endpoint" placeholder="Search activity"
              onChange={event => { setInput(event.target.value); if (!event.target.value) { setQuery(""); setPage(1); } }} /></div>
            <Btn variant="secondary" type="submit">Search</Btn>
          </form>
          <FilterButton count={filterCount} open={showFilters} onClick={() => setShowFilters(true)} />
        </div>
      </div>
      <AppliedActivityFilters value={filters} agents={agents} onChange={applyFilters} />
      {summary && <ActivityOverview summary={summary} trendPath={`${PATH}/trend`} criteria={criteria} onAgent={id => {
        setKind("agent");
        applyFilters({ ...filtersForKind(filters, "agent"), agent: id });
      }} />}
      {summaryError && <ErrorBanner message={summaryError} />}
      {error && <ErrorBanner message={error} />}
      {!events && !error && <Spinner />}
      {events && <Card>
        {events.rows.length === 0 ? <p className="ui-card__body ui-muted">No activity matches these filters.</p> : (
          <div style={{ overflowX: "auto" }}><table className="ui-table">
            <thead><tr><th>Event</th><th>Source</th><th>Outcome</th><th>Duration</th><th>Time</th><th aria-label="Details" /></tr></thead>
            <tbody>{events.rows.map(event => <tr key={event.id}>
              <td><strong>{event.agent_name || event.app_name || KIND_LABELS[event.kind]}</strong>
                <div className="ui-muted">{KIND_LABELS[event.kind]} · {event.target}</div></td>
              <td>{SOURCE_LABELS[event.source] ?? event.source}</td>
              <td><Badge text={event.status === null ? event.outcome : String(event.status)} /></td>
              <td>{formatTime(event.duration_ms)}</td>
              <td>{new Date(event.started_at ?? event.created_at).toLocaleString()}</td>
              <td><Btn size="sm" variant="ghost" onClick={() => setSelected(event)}>Details</Btn></td>
            </tr>)}</tbody>
          </table></div>
        )}
        {(page > 1 || events.has_more) && <div className="ui-card__foot ui-row">
          <Btn size="sm" variant="secondary" disabled={page === 1} onClick={() => setPage(value => value - 1)}>Previous</Btn>
          <span>Page {page}</span>
          <Btn size="sm" variant="secondary" disabled={!events.has_more} onClick={() => setPage(value => value + 1)}>Next</Btn>
        </div>}
      </Card>}
    </div>
    {showFilters && <ActivityFilterDialog kind={kind} value={filters} agents={agents} onClose={() => setShowFilters(false)}
      onApply={next => { applyFilters(next); setShowFilters(false); }} />}
    {selected && <ActivityDetail key={selected.id} event={selected} onClose={() => setSelected(undefined)} />}
  </div>;
}

function ActivityDetail({ event, onClose }: { event: Activity; onClose: () => void }) {
  const [detail, setDetail] = useState<Detail>();
  const [error, setError] = useState("");

  useEffect(() => {
    if (event.kind === "tool" && !event.turn_id) return;
    let current = true;
    api.get<Detail>(`${PATH}/${event.turn_id || event.id}`)
      .then(value => { if (current) setDetail(value); })
      .catch(error => { if (current) setError(String(error)); });
    return () => { current = false; };
  }, [event]);

  const measured = detail ?? event;
  return <Modal title={event.agent_name || event.app_name || KIND_LABELS[event.kind]} onClose={onClose} width={800}>
    <div className="ui-stack activity-event-details">
      <div className="ui-row"><strong>{event.target}</strong><Badge text={event.status === null ? event.outcome : String(event.status)} /></div>
      <div className="ui-muted">{SOURCE_LABELS[event.source] ?? event.source} · Total {formatTime(measured.duration_ms)} · Started {new Date(measured.started_at ?? measured.created_at).toLocaleString()}</div>
      {measured.response_ms != null && <div>{measured.target === "voice" ? "End of speech to first audio" : "Time to response"} · <strong>{formatTime(measured.response_ms)}</strong></div>}
      {measured.voice_session_id && <div className="ui-muted">Voice session <code>{measured.voice_session_id}</code>{measured.voice_outcome && ` · ${measured.voice_outcome}`}</div>}
      {error && <ErrorBanner message={error} />}
      {!detail && !error && (event.kind !== "tool" || event.turn_id) && <Spinner />}
      {detail && <ActivityWaterfall timing={detail.timing} duration={detail.duration_ms} />}
      {detail?.kind === "agent" && <>
        <div><strong>Question</strong><p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{detail.question ?? "No question recorded."}</p></div>
        <div><strong>Response</strong><p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{detail.answer ?? "No response recorded."}</p></div>
        {detail.tools.length > 0 && <div className="ui-stack"><strong>Tool calls in this turn</strong>
          {detail.tools.map(tool => <div className="ui-row" key={tool.id}>
            <code className="ui-grow">{tool.target}</code><Badge text={tool.outcome} /><span className="ui-muted">{tool.duration_ms} ms</span>
          </div>)}
        </div>}
      </>}
    </div>
  </Modal>;
}
