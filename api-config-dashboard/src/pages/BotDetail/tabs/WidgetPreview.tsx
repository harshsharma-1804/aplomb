import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentDeployment, WidgetDesign } from "../../../api/agents";
import "./widget-design.css";

export function WidgetPreview({ deployment, design, mobile = false }: {
  deployment: AgentDeployment;
  design: WidgetDesign | null | undefined;
  mobile?: boolean;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.origin === window.location.origin && event.source === frame.current?.contentWindow
        && event.data?.type === "orchestrator-widget-preview-ready") setReady(true);
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    if (!ready || design === undefined) return;
    frame.current?.contentWindow?.postMessage(previewMessage(deployment, design), window.location.origin);
  }, [deployment, design, ready]);

  return <iframe ref={frame} title="Widget preview" className={mobile ? "widget-preview-frame is-mobile" : "widget-preview-frame"}
    src="/__ai/agents/widget-preview.html" />;
}

/** What the widget's preview mode is sent: the design (null for the default widget) and the deployment's appearance. */
export function previewMessage(deployment: AgentDeployment, design: WidgetDesign | null) {
  const { name, chat, voice, color, welcome, placement, widget_title, widget_subtitle, widget_launcher_text, widget_theme,
    widget_expand } = deployment;
  return { type: "orchestrator-widget-preview", design, name, chat, voice, color, welcome, placement,
    widget_title, widget_subtitle, widget_launcher_text, widget_theme, widget_expand: widget_expand !== false };
}

/**
 * The test page: a sample website in a new tab with the widget floating on it. It shows the design being edited
 * (unsaved changes too) and follows later edits while it stays open. Returns the function that opens it.
 */
export function useWidgetTestPage(deployment: AgentDeployment, design: WidgetDesign | null | undefined) {
  const page = useRef<Window | null>(null);
  const latest = useRef<ReturnType<typeof previewMessage>>();
  const layout = useRef<"custom" | "default">();
  latest.current = design === undefined ? undefined : previewMessage(deployment, design);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin || event.source !== page.current
        || event.data?.type !== "orchestrator-widget-preview-ready" || !latest.current) return;
      page.current?.postMessage(latest.current, window.location.origin);
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    const target = page.current;
    if (!target || target.closed || design === undefined) return;
    const next = design ? "custom" : "default";
    // Switching between the default widget and a custom design starts the page again (it says when it's ready).
    if (layout.current && layout.current !== next) target.location.reload();
    else target.postMessage(previewMessage(deployment, design), window.location.origin);
    layout.current = next;
  }, [deployment, design]);

  return useCallback(() => {
    layout.current = design === null ? "default" : "custom";
    if (page.current && !page.current.closed) { page.current.focus(); page.current.location.reload(); return; }
    page.current = window.open("/__ai/agents/widget-test.html", "aplomb-widget-test");
  }, [design]);
}
