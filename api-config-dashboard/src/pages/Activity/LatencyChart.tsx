import { useEffect, useState, type KeyboardEvent, type PointerEvent } from "react";
import { ChevronLeft, ChevronRight, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { api } from "../../api/client";
import { Btn, Card, SectionHead } from "../../components";
import { timeAxis, windowFor, type TimeWindow } from "./activityTimeline";

export type TrendPoint = { start: string; count: number; failed: number; p50: number | null; p95: number | null };
export type TrendSnapshot = { trend: TrendPoint[]; bucket_seconds: number; from?: string; to?: string };
type PositionedPoint = TrendPoint & { time: number; x: number; end: number };
const height = 138;
const plotWidth = 1000;
const series = [{ key: "p95", label: "p95" }, { key: "p50", label: "Median" }] as const;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function LatencyChart({ snapshot, trendPath, criteria, formatDuration }: {
  snapshot: TrendSnapshot; trendPath: string; criteria: string; formatDuration: (ms: number | null | undefined) => string;
}) {
  const bounds = windowFor(snapshot);
  const [zoom, setZoom] = useState<TimeWindow>();
  const [loaded, setLoaded] = useState<{ range: TimeWindow; trend: TrendSnapshot }>();
  const [error, setError] = useState("");
  const [focus, setFocus] = useState<number>();
  const [drag, setDrag] = useState<{ start: number; end: number }>();
  const range = zoom ?? bounds;

  useEffect(() => {
    if (!zoom) return;
    const request = new AbortController();
    const query = new URLSearchParams(criteria);
    query.delete("hours");
    query.set("from", new Date(zoom.from).toISOString());
    query.set("to", new Date(zoom.to).toISOString());
    setError("");
    api.get<TrendSnapshot>(`${trendPath}?${query}`, { signal: request.signal, quiet: true })
      .then(trend => { if (!request.signal.aborted) setLoaded({ range: zoom, trend }); })
      .catch(() => { if (!request.signal.aborted) setError("Could not load latency for this time range."); });
    return () => request.abort();
  }, [criteria, trendPath, zoom]);

  if (!range || !bounds) return <Card><SectionHead title="Latency over time" />
    <p className="ui-card__body ui-muted">No latency samples in this time range.</p></Card>;

  const data = zoom ? loaded?.range === zoom ? loaded.trend : undefined : snapshot;
  const span = range.to - range.from;
  const fullSpan = bounds.to - bounds.from;
  const minimum = Math.min(fullSpan, 10_000);
  const bucketMs = (data?.bucket_seconds ?? snapshot.bucket_seconds) * 1000;
  const observed: PositionedPoint[] = (data?.trend ?? []).flatMap(point => {
    if (point.p50 == null && point.p95 == null) return [];
    const time = Date.parse(point.start);
    const start = Math.max(range.from, time);
    const end = Math.min(range.to, time + bucketMs);
    if (!(end > start)) return [];
    return [{ ...point, time, end, x: ((start + end) / 2 - range.from) / span }];
  });
  const yMax = Math.max(1, ...observed.map(point => Math.max(point.p95 ?? 0, point.p50 ?? 0))) * 1.08;
  const selected = focus === undefined ? undefined : observed.reduce<PositionedPoint | undefined>((best, point) =>
    !best || Math.abs(point.time - focus) < Math.abs(best.time - focus) ? point : best, undefined);
  const axis = timeAxis(range);
  const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: span < 120_000 ? "medium" : "short" });
  const interval = (start: number, end: number) => `${dateTime.format(start)} – ${dateTime.format(end)}`;

  function showWindow(from: number, width: number) {
    if (!bounds || width >= fullSpan) { setZoom(undefined); setError(""); return; }
    const start = clamp(Math.round(from), bounds.from, bounds.to - width);
    if (range?.from !== start || range.to !== start + width) setZoom({ from: start, to: start + width });
  }

  function changeZoom(factor: number) {
    if (!range) return;
    const nextSpan = clamp(Math.round(span * factor), minimum, fullSpan);
    const anchor = selected ?? observed[observed.length - 1];
    const center = anchor ? range.from + span * anchor.x : range.from + span / 2;
    showWindow(center - nextSpan / 2, nextSpan);
  }

  function pointRatio(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return clamp((event.clientX - rect.left) / rect.width, 0, 1);
  }

  function inspect(ratio: number) {
    const point = observed.reduce<PositionedPoint | undefined>((best, point) =>
      !best || Math.abs(point.x - ratio) < Math.abs(best.x - ratio) ? point : best, undefined);
    setFocus(point?.time);
  }

  function inspectByKey(event: KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) || !observed.length) return;
    event.preventDefault();
    const current = selected ? observed.indexOf(selected) : -1;
    const next = event.key === "Home" ? 0 : event.key === "End" ? observed.length - 1
      : clamp(current + (event.key === "ArrowLeft" ? -1 : 1), 0, observed.length - 1);
    setFocus(observed[next]?.time);
  }

  return <Card><SectionHead title="Latency over time" />
    <div className="ui-card__body activity-line">
      <div className="activity-line__controls" role="group" aria-label="Latency chart controls">
        <Btn size="sm" variant="secondary" aria-label="Zoom in" title="Zoom in" disabled={span <= minimum} onClick={() => changeZoom(.5)}><ZoomIn /></Btn>
        <Btn size="sm" variant="secondary" aria-label="Zoom out" title="Zoom out" disabled={!zoom} onClick={() => changeZoom(2)}><ZoomOut /></Btn>
        <Btn size="sm" variant="ghost" aria-label="Earlier" title="Earlier" disabled={range.from <= bounds.from}
          onClick={() => showWindow(range.from - span / 2, span)}><ChevronLeft /></Btn>
        <Btn size="sm" variant="ghost" aria-label="Later" title="Later" disabled={range.to >= bounds.to}
          onClick={() => showWindow(range.from + span / 2, span)}><ChevronRight /></Btn>
        <Btn size="sm" variant="ghost" disabled={!zoom} onClick={() => { setZoom(undefined); setFocus(undefined); setError(""); }}><RotateCcw />Reset zoom</Btn>
      </div>
      <div className="activity-line__window ui-muted" aria-live="polite">{interval(range.from, range.to)}</div>
      <div className="activity-line__chart">
        <div className="activity-line__y" aria-hidden="true">
          <span>{formatDuration(Math.round(yMax))}</span><span>{formatDuration(Math.round(yMax / 2))}</span><span>0 ms</span>
        </div>
        <div className="activity-line__plot" role="group" tabIndex={0} aria-label="Latency samples. Use the left and right arrow keys to inspect points."
          aria-describedby="latency-point-details" aria-busy={!data && !error} onKeyDown={inspectByKey}
          onFocus={() => { if (focus === undefined) inspect(0); }}
          onPointerDown={event => {
            const ratio = pointRatio(event);
            inspect(ratio);
            if (event.pointerType !== "touch" && event.button === 0) {
              event.currentTarget.setPointerCapture(event.pointerId);
              setDrag({ start: ratio, end: ratio });
            }
          }}
          onPointerMove={event => {
            const ratio = pointRatio(event);
            if (drag) setDrag({ start: drag.start, end: ratio });
            else if (event.pointerType !== "touch") inspect(ratio);
          }}
          onPointerUp={event => {
            if (!drag) return;
            const ratio = pointRatio(event);
            setDrag(undefined);
            const fraction = Math.abs(ratio - drag.start);
            if (fraction < .04 || span <= minimum) return;
            showWindow(range.from + Math.min(ratio, drag.start) * span, Math.max(minimum, Math.round(fraction * span)));
          }}
          onPointerCancel={() => setDrag(undefined)}>
          <svg className="activity-line__lines" viewBox={`0 0 ${plotWidth} ${height}`} preserveAspectRatio="none" aria-hidden="true">
            {series.map(({ key }) => {
              const points = observed.filter(point => point[key] != null);
              return points.slice(1).map((point, index) => {
                const previous = points[index]!;
                const gap = point.time - previous.time > bucketMs;
                return <line key={`${key}-${point.start}`} className={`activity-line__${key}${gap ? " activity-line__gap" : ""}`}
                  x1={previous.x * plotWidth} y1={height * (1 - previous[key]! / yMax)}
                  x2={point.x * plotWidth} y2={height * (1 - point[key]! / yMax)} vectorEffect="non-scaling-stroke" />;
              });
            })}
          </svg>
          {series.flatMap(({ key }) => observed.map(point => point[key] != null && <span
            key={`${key}-${point.start}`} aria-hidden="true" className={`activity-line__dot activity-line__${key}`}
            style={{ left: `${point.x * 100}%`, top: `${(1 - point[key]! / yMax) * 100}%` }} />))}
          {selected && <span className="activity-line__focus" aria-hidden="true" style={{ left: `${selected.x * 100}%` }} />}
          {drag && <span className="activity-line__selection" aria-hidden="true" style={{
            left: `${Math.min(drag.start, drag.end) * 100}%`, width: `${Math.abs(drag.end - drag.start) * 100}%`,
          }} />}
          {!observed.length && <span className="activity-line__empty">{error || (data ? "No latency samples in this interval." : "Loading latency…")}</span>}
        </div>
        <div className="activity-line__x" aria-hidden="true">
          {[0, .5, 1].map(fraction => <span key={fraction}>{axis.format(new Date(range.from + span * fraction))}</span>)}
        </div>
      </div>
      <div className="activity-line__legend">{series.map(({ key, label }) => <span key={key}><i className={`activity-line__${key}`} aria-hidden="true" />{label}</span>)}</div>
      <div id="latency-point-details" className="activity-line__detail ui-muted" aria-live="polite">
        {selected ? <>
          <strong>{interval(Math.max(range.from, selected.time), selected.end)}</strong>
          <span>Median {formatDuration(selected.p50)} · p95 {formatDuration(selected.p95)} · {selected.count} {selected.count === 1 ? "event" : "events"}</span>
        </> : <span>Hover or focus the chart to inspect points. Drag to zoom in.</span>}
      </div>
    </div>
  </Card>;
}
