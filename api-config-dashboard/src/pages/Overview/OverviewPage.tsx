import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Activity, ArrowRight, Bot, Boxes, CircleAlert, CircleCheck, Plus, RadioTower, RefreshCw, TriangleAlert } from "lucide-react";
import { api } from "../../api/client";
import { useSession } from "../../auth/SessionContext";
import { Btn, Card, SectionHead, Spinner } from "../../components";
import { ActivityTrend } from "../Activity/ActivityTimings";
import "./overview.css";

interface WorkspaceOverview {
  snapshot: { active_apps: number; active_agents?: number; active_deployments?: number };
  activity: {
    totals: { api_requests: number; chat_turns: number; voice_sessions: number; failed: number };
    trend: { start: string; count: number; failed: number }[];
    bucket_seconds: number;
    from?: string; to?: string;
  } | null;
  attention: { level: "warning" | "error"; title: string; description: string; href: string; action: string }[] | null;
  can_create_agent: boolean;
}

const snapshotItems = [
  { key: "active_apps", label: "Active apps", icon: Boxes, path: "/apps" },
  { key: "active_agents", label: "Active agents", icon: Bot, path: "/bots" },
  { key: "active_deployments", label: "Active deployments", icon: RadioTower, path: "/bots" },
] as const;
const activityMetrics = [
  { key: "api_requests", label: "API requests" },
  { key: "chat_turns", label: "Chat turns" },
  { key: "voice_sessions", label: "Voice sessions", hint: "WebRTC offers accepted by the voice runtime" },
  { key: "failed", label: "Errors", hint: "Server errors and failed agent turns" },
] as const;

export function OverviewPage() {
  const { can } = useSession();
  const [overview, setOverview] = useState<WorkspaceOverview>();
  const [waiting, setWaiting] = useState(true);
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);

  useEffect(() => {
    const request = new AbortController();
    setWaiting(true);
    setError("");
    api.get<WorkspaceOverview>("/__config/overview", { signal: request.signal, quiet: true })
      .then(value => { if (!request.signal.aborted) setOverview(value); })
      .catch(error => { if (!request.signal.aborted) setError(error instanceof Error ? error.message : String(error)); })
      .finally(() => { if (!request.signal.aborted) setWaiting(false); });
    return () => request.abort();
  }, [revision]);

  const actions = [
    ...(can("manage:apps") ? [{ path: "/apps?create=1", label: "Register an app", icon: Plus }] : []),
    ...(overview?.can_create_agent ? [{ path: "/bots?create=1", label: "Create an agent", icon: Bot }] : []),
    ...(can("view:activity") ? [{ path: "/activity", label: "View activity", icon: Activity }] : []),
  ];
  const activity = overview?.activity;
  const attention = overview?.attention;
  const hasTraffic = activity?.trend.some(point => point.count > 0);

  return <div className="app-page workspace-overview">
    <header className="ui-pagehead workspace-overview__heading">
      <h1>Overview</h1>
      <Btn variant="secondary" disabled={waiting} onClick={() => refresh(value => value + 1)}><RefreshCw />Refresh</Btn>
    </header>
    <div className="ui-page__body workspace-overview__body">
      {error && <div className="ui-callout ui-callout--danger" role="alert"><CircleAlert /><span>{error}</span></div>}
      {waiting && !overview && <Spinner />}
      {overview && <>
        <section className="workspace-overview__snapshot" aria-label="Workspace snapshot">
          {snapshotItems.map(({ key, label, icon: Icon, path }) => {
            const value = overview.snapshot[key];
            if (value === undefined) return null;
            return <Link key={key} to={path} className="ui-card workspace-overview__metric">
              <span className="workspace-overview__metric-icon"><Icon size={18} aria-hidden="true" /></span>
              <ArrowRight size={16} className="workspace-overview__metric-arrow" aria-hidden="true" />
              <span className="workspace-overview__metric-label">{label}</span>
              <strong className="workspace-overview__metric-value">{value.toLocaleString()}</strong>
            </Link>;
          })}
        </section>
        <div className="workspace-overview__panels" data-columns={activity && (attention || actions.length) ? "two" : "one"}>
          {activity && <Card>
            <SectionHead title="Last 24 hours" action={<Link className="workspace-overview__link" to="/activity">Activity details <ArrowRight size={14} aria-hidden="true" /></Link>} />
            <div className="ui-card__body workspace-overview__activity">
              <dl className="workspace-overview__totals">
                {activityMetrics.map(metric => <div key={metric.key} title={"hint" in metric ? metric.hint : undefined}>
                  <dt>{metric.label}</dt><dd>{activity.totals[metric.key].toLocaleString()}</dd>
                </div>)}
              </dl>
              {hasTraffic ? <>
                <ActivityTrend points={activity.trend} bucket={activity.bucket_seconds} from={activity.from} to={activity.to} compact />
                <div className="activity-trend__legend"><span>Recorded events</span><span>Errors</span></div>
              </> : <p className="workspace-overview__empty">No activity in the last 24 hours.</p>}
            </div>
          </Card>}
          {(attention || actions.length > 0) && <div className="workspace-overview__side">
            {attention && <Card>
              <SectionHead title="Needs attention" />
              {attention.length > 0 ? <ul className="workspace-overview__alerts">
                {attention.map(item => {
                  const Icon = item.level === "error" ? CircleAlert : TriangleAlert;
                  return <li key={`${item.title}:${item.href}`} data-level={item.level}>
                    <Icon size={17} aria-hidden="true" />
                    <div>
                      <strong>{item.title}</strong>
                      <p>{item.description}</p>
                      <Link className="workspace-overview__link" to={item.href}>{item.action} <ArrowRight size={14} aria-hidden="true" /></Link>
                    </div>
                  </li>;
                })}
              </ul> : <div className="ui-card__body workspace-overview__clear"><CircleCheck size={18} aria-hidden="true" /><p>No issues need attention.</p></div>}
            </Card>}
            {actions.length > 0 && <Card>
              <SectionHead title="Quick actions" />
              <div className="workspace-overview__actions">
                {actions.map(({ path, label, icon: Icon }) => <Link key={path} to={path}>
                  <Icon size={17} aria-hidden="true" /><span>{label}</span><ArrowRight size={15} aria-hidden="true" />
                </Link>)}
              </div>
            </Card>}
          </div>}
        </div>
      </>}
    </div>
  </div>;
}
