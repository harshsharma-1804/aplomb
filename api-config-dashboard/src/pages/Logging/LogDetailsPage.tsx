import { useEffect, useState } from "react";
import { Copy, List } from "lucide-react";
import { Link, useLocation, useParams } from "react-router-dom";
import { api } from "../../api/client";
import { Badge, Btn, Card, ErrorBanner, SectionHead, Spinner } from "../../components";
import { useBreadcrumb } from "../../components/BreadcrumbContext";
import { DetailBackLink } from "../../components/DetailBackLink";
import { notifyToast } from "../../components/PageSave";
import { categories, directions, modes, path, type LogDetail } from "./loggingData";
import "./logging.css";

export function LogDetailsPage() {
  const { logId } = useParams();
  const location = useLocation();
  const from: unknown = location.state?.returnTo;
  const back = typeof from === "string" && /^\/logging(?:\?|$)/.test(from) ? from : "/logging";
  useBreadcrumb(location.pathname, [{ label: "Logging", to: back }, { label: "Log details" }]);
  const [data, setData] = useState<LogDetail>();
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setData(undefined);
    setError("");
    if (logId) api.get<LogDetail>(`${path}/${encodeURIComponent(logId)}`, { signal: controller.signal, quiet: true })
      .then(value => { if (!controller.signal.aborted) setData(value); })
      .catch(err => { if (!controller.signal.aborted) setError(String(err)); });
    return () => controller.abort();
  }, [logId]);

  const captureQuery = new URLSearchParams(back.split("?")[1]);
  captureQuery.set("capture", "true");
  const captureLink = "/logging?" + captureQuery;
  const log = data?.id === logId ? data : undefined;

  return <div className="app-page">
    <div className="ui-pagehead">
      <div className="ui-detail-heading">
        <DetailBackLink to={back} label="Back to logs" />
        <div className="logging-details-header">
          <h1>Log details</h1>
          {log && <div className="logging-details-target">
            {log.method && <Badge text={log.method} />}
            <code>{log.target}</code>
          </div>}
        </div>
      </div>
    </div>
    <div className="ui-page__body ui-stack">
      {error && <ErrorBanner message={error} />}
      {!log && !error && <Spinner />}
      {log && <>
        <Card>
          <SectionHead title="Overview" action={<Link className="ui-btn ui-btn--sm"
            to={"/logging?request_id=" + encodeURIComponent(log.request_id)}><List aria-hidden="true" />Related logs</Link>} />
          <dl className="ui-card__body logging-details-meta">
            <div><dt>Outcome</dt><dd><Badge text={log.status == null ? log.outcome : `${log.status} · ${log.outcome}`} /></dd></div>
            <div><dt>Duration</dt><dd>{log.duration_ms.toLocaleString()} ms</dd></div>
            <div><dt>Started</dt><dd>{new Date(log.started_at).toLocaleString()}</dd></div>
            <div><dt>Traffic</dt><dd>{categories[log.category]} · {directions[log.direction]}</dd></div>
            <div><dt>Capture rule</dt><dd>{log.rule_name ?? "—"}{log.detail.capture && <span className="ui-muted"> · {log.detail.capture.protected ? "Protected payload" : modes[log.detail.capture.mode]}</span>}</dd></div>
            <div><dt>Request ID</dt><dd><code>{log.request_id}</code></dd></div>
          </dl>
        </Card>
        <div className="logging-detail-payloads">
          <LogPayload log={log} side="request" captureLink={captureLink} />
          <LogPayload log={log} side="response" captureLink={captureLink} />
        </div>
      </>}
    </div>
  </div>;
}

function LogPayload({ log, side, captureLink }: { log: LogDetail; side: "request" | "response"; captureLink: string }) {
  const title = side === "request" ? "Request" : "Response";
  const payload = log.detail[side];
  const headers = Object.entries(log.detail[`${side}_headers`] ?? {});
  const mode = log.detail.capture?.mode;
  const protectedPayload = log.detail.capture?.protected ?? (log.category === "authentication" || log.category === "system");
  const body = payload && Object.prototype.hasOwnProperty.call(payload, "value")
    ? typeof payload.value === "string" ? payload.value : JSON.stringify(payload.value, null, 2)
    : undefined;
  const excluded = Boolean(mode && mode !== "full" && mode !== side);
  const missing = payload?.omitted
    ?? (protectedPayload ? "This payload is protected. This entry contains metadata."
      : excluded ? `The capture rule saved this entry without the ${side} body.`
      : mode ? `This ${side} had no body to capture.` : "No body was stored for this entry.");

  async function copy() {
    try {
      await navigator.clipboard.writeText(body ?? "");
      notifyToast(`${title} body copied`, "success");
    } catch { notifyToast("Could not copy the body", "danger"); }
  }

  return <Card>
    <SectionHead title={`${title} body`} action={body !== undefined
      ? <Btn variant="secondary" size="sm" onClick={() => void copy()}><Copy aria-hidden="true" />Copy body</Btn>
      : undefined} />
    <div className="ui-card__body ui-stack">
      {body !== undefined ? <pre className="logging-code" tabIndex={0} aria-label={`${title} body`}>{body || "(Empty body)"}</pre>
        : <div className="logging-body-empty">
          <p className="ui-muted">{missing}</p>
          {excluded && !protectedPayload && <Link to={captureLink}>Capture settings</Link>}
        </div>}
      {headers.length > 0 && <details className="logging-detail-headers">
        <summary>{title} headers <span className="ui-muted">({headers.length})</span></summary>
        <dl>
          {headers.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
        </dl>
      </details>}
    </div>
  </Card>;
}
