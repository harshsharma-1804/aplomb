import { Card, SectionHead } from "../../components";
import { LatencyChart, type TrendSnapshot } from "./LatencyChart";
import { timeAxis, windowFor } from "./activityTimeline";
import "./activity.css";

type Stats = { count: number; p50: number | null; p95: number | null };
export type AgentTiming = Stats & { agent_id: string; agent_name: string; failed: number };
type ModelTiming = Stats & { provider_id: string | null; provider: string | null; model: string; failed: number };
export type ActivitySummary = TrendSnapshot & {
  totals: Stats & { failed: number }; response: Stats;
  agents: AgentTiming[]; models: ModelTiming[]; stages: (Stats & { stage: string })[];
};
export type Span = { stage: string; start_ms: number; duration_ms: number; outcome?: string; detail?: string; model?: { provider: string; requested: string; reported?: string; purpose: string } };

const STAGE_LABELS: Record<string, string> = {
  speech: "Caller speech", stt: "Speech-to-text", turn_detection: "End-of-turn detection",
  routing: "Route lookup", authentication: "Authentication", validation: "Input validation",
  entitlement: "License and usage check", verification: "Record verification", tool_selection: "Tool permissions",
  knowledge_search: "Knowledge retrieval", knowledge_scoring: "Knowledge scoring",
  provider: "Model selection", intent_validation: "Intent validation", llm: "LLM response", tool: "Tool execution",
  tool_authorization: "Tool authorization", tool_validation: "Tool input validation", tool_upstream: "Tool upstream",
  upstream: "Upstream call", script: "Runtime script", transform: "Response transformation",
  relay_round_trip: "Relay gateway round trip", tts: "Text-to-speech · first audio", audio_output: "Audio output",
};
const STAGE_COLORS: Record<string, string> = {
  speech: "var(--series-1, #476de0)", stt: "var(--series-1, #476de0)",
  authentication: "var(--series-2, #5a8a77)", validation: "var(--series-2, #5a8a77)",
  knowledge_search: "var(--series-3, #947b42)", knowledge_scoring: "var(--series-3, #947b42)",
  llm: "var(--series-4, #7856c0)", tool: "var(--series-5, #a95672)", tts: "var(--series-6, #478282)",
};
const stageLabel = (stage: string) => STAGE_LABELS[stage] ?? stage.replace(/_/g, " ");
const stageColor = (stage: string) => STAGE_COLORS[stage] ?? "var(--primary)";

export function formatTime(ms: number | null | undefined) {
  if (ms == null) return "—";
  return ms < 1000 ? `${ms.toLocaleString()} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 2 : 1)} s`;
}

export function ActivityTrend({ points, bucket, from, to, compact = false }: {
  points: { start: string; count: number; failed: number }[]; bucket: number; from?: string; to?: string; compact?: boolean;
}) {
  const range = windowFor({ trend: points, bucket_seconds: bucket, from, to });
  if (!range) return <p className="ui-muted">No activity in this time range.</p>;
  const span = range.to - range.from;
  const peak = Math.max(1, ...points.map(point => point.count));
  const max = peak === 1 ? 1 : Math.ceil(peak / 2) * 2;
  const axis = timeAxis(range);
  const interval = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: bucket < 60 ? "medium" : "short" });
  return <div className={`activity-trend${compact ? " activity-trend--compact" : ""}`}>
    <div className="activity-trend__axis" aria-hidden="true">
      {(max === 1 ? [max, 0] : [max, max / 2, 0]).map(value => <span key={value} style={{ top: `${(1 - value / max) * 100}%` }}>{value.toLocaleString()}</span>)}
    </div>
    <div className="activity-trend__grid" role="list" aria-label="Activity volume buckets">
      {points.map(point => {
        const start = Date.parse(point.start);
        const first = Math.max(start, range.from);
        const last = Math.min(start + bucket * 1000, range.to);
        if (!(last > first)) return null;
        const hint = `${interval.format(first)} – ${interval.format(last)}, ${point.count} events, ${point.failed} unsuccessful`;
        return <div className="activity-trend__column" role="listitem" aria-label={hint} key={point.start} title={hint}
          style={{ left: `${(first - range.from) / span * 100}%`, width: `${(last - first) / span * 100}%` }}>
          <span className="activity-trend__bar activity-trend__bar--total" style={{ height: `${point.count / max * 100}%` }} />
          <span className="activity-trend__bar" style={{ height: `${point.failed / max * 100}%` }} />
        </div>;
      })}
    </div>
    <div className="activity-trend__labels" aria-hidden="true">
      {[0, .5, 1].map(fraction => <span key={fraction}>{axis.format(range.from + span * fraction)}</span>)}
    </div>
  </div>;
}

export function ActivityOverview({ summary, onAgent, trendPath, criteria }: {
  summary: ActivitySummary; onAgent: (id: string) => void; trendPath: string; criteria: string;
}) {
  return <div className="ui-stack">
    <div className="activity-stat-grid">
      {([
        ["Events", summary.totals.count.toLocaleString()],
        ["Unsuccessful", summary.totals.failed.toLocaleString()],
        ["Median duration", formatTime(summary.totals.p50)],
        ["p95 duration", formatTime(summary.totals.p95)],
        ["Median time to response", formatTime(summary.response.p50)],
      ] as const).map(([label, value]) => <Card key={label}><div className="ui-card__body activity-stat">
        <span className="ui-muted">{label}</span><strong>{value}</strong>
      </div></Card>)}
    </div>
    {summary.totals.count > 0 && <div className="activity-chart-grid">
      <Card style={{ display: "flex", flexDirection: "column" }}><SectionHead title="Activity volume" />
        <div className="ui-card__body activity-volume">
          <ActivityTrend points={summary.trend} bucket={summary.bucket_seconds} from={summary.from} to={summary.to} />
          <div className="activity-trend__legend"><span>Events</span><span>Unsuccessful</span></div>
        </div>
      </Card>
      <LatencyChart key={criteria} snapshot={summary} trendPath={trendPath} criteria={criteria} formatDuration={formatTime} />
    </div>}
    {summary.agents.length > 0 && <Card>
      <SectionHead title="Latency by agent" />
      <div className="ui-card__body activity-stage-summary">
        <table className="ui-table">
          <thead><tr><th>Agent</th><th>Median</th><th>p95</th><th>Turns</th><th>Unsuccessful</th></tr></thead>
          <tbody>{summary.agents.map(agent => <tr key={agent.agent_id}>
            <td><button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={() => onAgent(agent.agent_id)}>{agent.agent_name}</button></td>
            <td>{formatTime(agent.p50)}</td><td>{formatTime(agent.p95)}</td><td>{agent.count.toLocaleString()}</td><td>{agent.failed.toLocaleString()}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </Card>}
    {summary.models.length > 0 && <Card>
      <SectionHead title="Latency by model" />
      <div className="ui-card__body activity-stage-summary">
        <p className="ui-muted">Each model call counts separately, including intent classification and follow-ups after tool calls.</p>
        <table className="ui-table">
          <thead><tr><th>Model</th><th>Provider</th><th>Median</th><th>p95</th><th>Calls</th><th>Failed</th></tr></thead>
          <tbody>{summary.models.map(model => <tr key={JSON.stringify([model.provider_id, model.model])}>
            <td>{model.model}</td><td>{model.provider ?? "Unknown"}</td><td>{formatTime(model.p50)}</td><td>{formatTime(model.p95)}</td>
            <td>{model.count.toLocaleString()}</td><td>{model.failed.toLocaleString()}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </Card>}
    {summary.stages.length > 0 && <Card>
      <SectionHead title="Latency by stage" />
      <div className="ui-card__body activity-stage-summary">
        <p className="ui-muted">Repeated steps are added per event. Stage timings can overlap.</p>
        <table className="ui-table">
          <thead><tr><th>Stage</th><th>Median</th><th>p95</th><th>Events measured</th></tr></thead>
          <tbody>{summary.stages.map(stage => <tr key={stage.stage}>
            <td><span className="activity-stage-dot" style={{ background: stageColor(stage.stage) }} />{stageLabel(stage.stage)}</td>
            <td>{formatTime(stage.p50)}</td><td>{formatTime(stage.p95)}</td><td>{stage.count.toLocaleString()}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </Card>}
  </div>;
}

export function ActivityWaterfall({ timing, duration }: { timing: Span[]; duration: number }) {
  if (!timing.length) return <p className="ui-muted">Stage timings are available for activity recorded after this update.</p>;
  const rows = [...timing].sort((a, b) => a.start_ms - b.start_ms);
  const max = Math.max(duration, 1, ...rows.map(row => row.start_ms + row.duration_ms));
  return <section className="ui-stack" aria-label="Timing breakdown">
    <strong>Timing breakdown</strong>
    <div className="activity-waterfall">
      <div className="activity-waterfall__axis"><span>0 ms</span><span>{formatTime(max / 2)}</span><span>{formatTime(max)}</span></div>
      {rows.map((row, index) => <div className="activity-waterfall__row" key={`${row.stage}-${index}`}>
        <div className="activity-waterfall__label">
          <strong>{stageLabel(row.stage)}</strong>
          {row.model ? <small>
            {row.model.provider} · {row.model.reported ?? row.model.requested} · {row.model.purpose.replace(/_/g, " ")}
            {row.model.reported && row.model.reported !== row.model.requested && <span> (requested {row.model.requested})</span>}
          </small> : row.detail && <small>{row.detail}</small>}
        </div>
        <div className="activity-waterfall__track" title={`Start ${formatTime(row.start_ms)}, duration ${formatTime(row.duration_ms)}`}>
          {row.outcome !== "skipped" && <span style={{
            left: `${row.start_ms / max * 100}%`, width: `${row.duration_ms / max * 100}%`,
            background: stageColor(row.stage),
          }} />}
        </div>
        <div className="activity-waterfall__time">
          {row.outcome === "skipped" ? "Skipped" : formatTime(row.duration_ms)}
          {row.outcome === "error" && <small>Failed</small>}
        </div>
      </div>)}
    </div>
  </section>;
}
