import { useEffect, useRef, useState } from "react";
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
    const { name, chat, voice, color, welcome, placement, widget_title, widget_subtitle, widget_launcher_text, widget_theme,
      widget_expand } = deployment;
    frame.current?.contentWindow?.postMessage({
      type: "orchestrator-widget-preview", design, name, chat, voice, color, welcome, placement,
      widget_title, widget_subtitle, widget_launcher_text, widget_theme, widget_expand: widget_expand !== false,
    }, window.location.origin);
  }, [deployment, design, ready]);

  return <iframe ref={frame} title="Widget preview" className={mobile ? "widget-preview-frame is-mobile" : "widget-preview-frame"}
    src="/__ai/agents/widget-preview.html" />;
}
