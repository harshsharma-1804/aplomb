import { useEffect, useId, useState } from "react";
import { Braces, Check, Code2, Copy, Globe, LockKeyhole, MessageSquareText, PanelTop, Pencil } from "lucide-react";
import type { AgentDeployment } from "../../../api/agents";
import { Badge, Btn, DeleteIcon, MethodBadge } from "../../../components";
import { notifyToast } from "../../../components/PageSave";
import "./deployment-card.css";

interface Props {
  item: AgentDeployment;
  base: string;
  actions?: { edit: () => void; customize: () => void; remove: () => void };
}

export function DeploymentCard({ item, base, actions }: Props) {
  const titleId = useId();
  const [copied, setCopied] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const widgetBase = base.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const widgetSrc = `${widgetBase}/widget.js`;
  const snippet = `<script async src="${widgetSrc}" data-deployment="${item.id}"></script>`;
  const channels = [
    ...(item.chat ? [{ path: "chat", label: "Chat" }] : []),
    ...(item.voice ? [{ path: "voice", label: "Voice" }] : []),
  ];
  const AccessIcon = item.access === "session" ? LockKeyhole : Globe;

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => { setCopied(""); setAnnouncement(""); }, 2500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copy(key: string, value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      setAnnouncement(`${label} copied`);
    } catch {
      setCopied("");
      notifyToast(`Could not copy ${label.toLowerCase()}`, "danger");
    }
  }

  return <article className="ui-card app-card deployment-card" aria-labelledby={titleId}>
    <header className="deployment-card__head">
      <div className="deployment-card__identity">
        <span className="deployment-card__icon"><PanelTop size={19} aria-hidden="true" /></span>
        <div className="deployment-card__name">
          <h2 className="ui-card__title" id={titleId}>{item.name}</h2>
          <div className="deployment-card__meta">
            <Badge text={item.active ? "Active" : "Disabled"} />
            <span><AccessIcon size={13} aria-hidden="true" />{item.access === "session" ? "Sign-in required" : "Public"}</span>
            {channels.length > 0 && <span className="deployment-card__channels">{channels.map(channel => channel.label).join(" + ")}</span>}
          </div>
        </div>
      </div>
      {actions && <div className="deployment-card__actions">
        <Btn variant="secondary" size="sm" onClick={actions.edit}><Pencil aria-hidden="true" />Edit</Btn>
        <DeleteIcon onClick={actions.remove} label="Delete deployment" />
      </div>}
    </header>

    <div className="deployment-card__sections">
      <section className="deployment-card__section">
        <div className="deployment-card__section-head">
          <div className="deployment-card__section-title">
            <h3><Code2 size={16} aria-hidden="true" />Website widget</h3>
            <span className="deployment-card__design">
              <span className="deployment-card__swatch" style={{ backgroundColor: item.color }} aria-hidden="true" />
              {item.widget_design ? "Custom design" : "Default design"}
            </span>
          </div>
          {actions && <Btn size="sm" variant="secondary" onClick={actions.customize}>Customize widget</Btn>}
        </div>
        {item.origins.length ? <>
          <div className="ui-code deployment-card__embed">
            <div className="ui-code__bar">
              <span>Embed code</span>
              <Btn variant="ghost" size="sm" aria-label="Copy embed code" data-copied={copied === "embed"}
                onClick={() => void copy("embed", snippet, "Embed code")}>
                {copied === "embed" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                {copied === "embed" ? "Copied" : "Copy"}
              </Btn>
            </div>
            <pre><code><span className="tok-lit">&lt;script</span> <span className="tok-key">async</span>{"\n  "}<span className="tok-key">src</span>=<span className="tok-str">"{widgetSrc}"</span>{"\n  "}<span className="tok-key">data-deployment</span>=<span className="tok-str">"{item.id}"</span><span className="tok-lit">&gt;&lt;/script&gt;</span></code></pre>
          </div>
          <p className="ui-hint">For an inline widget, set <code>data-container</code> to the target element’s ID.</p>
        </> : <p className="deployment-card__origin-note">Add an allowed website origin in deployment settings to enable the embed code.</p>}
      </section>

      <section className="deployment-card__section">
        <div className="deployment-card__section-head">
          <div className="deployment-card__section-title">
            <h3><Braces size={16} aria-hidden="true" />API endpoints</h3>
          </div>
        </div>
        <ul className="deployment-card__endpoints">
          {channels.map(({ path, label }) => {
            const url = `${base}/${item.id}/${path}`;
            return <li key={path}>
              <div className="deployment-card__endpoint-label"><MethodBadge method="POST" /><strong>{label}</strong></div>
              <button type="button" className="ui-iconbtn ui-iconbtn--sm deployment-card__copy"
                aria-label={`Copy ${label.toLowerCase()} endpoint`} title={copied === path ? "Copied" : `Copy ${label.toLowerCase()} endpoint`}
                data-copied={copied === path} onClick={() => void copy(path, url, `${label} endpoint`)}>
                {copied === path ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              </button>
              <code>{base}/<wbr />{item.id}/<wbr />{path}</code>
            </li>;
          })}
        </ul>
      </section>
    </div>
    {item.welcome && <div className="deployment-card__greeting">
      <MessageSquareText size={16} aria-hidden="true" />
      <strong>Fallback greeting</strong>
      <p>{item.welcome}</p>
    </div>}
    <span className="deployment-card__announcement" role="status">{announcement}</span>
  </article>;
}
