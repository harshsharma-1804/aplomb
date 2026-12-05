import { useEffect, useState } from "react";
import { api } from "../../../api/client";
import { Btn, Field, inputStyle } from "../../../components";

type Catalog = { models: { id: string; label: string }[]; message?: string };
type Discovery = { base_url?: string; secret_id: string | null; driver?: string; kind?: "stt" | "tts" };

export function providerOrigin(value: string) {
  try {
    const url = new URL(value.trim());
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash) return url.origin;
  } catch { /* The URL is still being edited. */ }
}

export function ProviderModelField({ path, discovery, value, disabled, maxLength, onChange }: {
  path: string; discovery?: Discovery; value: string; disabled: boolean; maxLength: number; onChange: (value: string) => void;
}) {
  const [manual, setManual] = useState(false);
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ input: string; revision: number; result: Catalog }>();
  const input = discovery ? JSON.stringify(discovery) : "";
  const result = state?.input === input && state.revision === revision ? state.result : undefined;
  const loading = Boolean(input && !result);
  const models = result?.models ?? [];

  useEffect(() => {
    if (!input) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api.post<Catalog>(path, JSON.parse(input), { signal: controller.signal, quiet: true })
        .then(result => { if (!controller.signal.aborted) setState({ input, revision, result }); })
        .catch(() => {
          if (!controller.signal.aborted) setState({ input, revision, result: {
            models: [], message: "Could not load models. Enter a model ID or try again.",
          } });
        });
    }, 200);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [path, input, revision]);

  const hint = loading ? "Loading models…" : result?.message
    ?? (result && models.length === 0 ? "The provider returned no matching models." : undefined);

  return <div className="ui-stack" style={{ gap: 4 }}>
    <Field label="Model">
      {models.length > 0 && !manual ? <select className="ui-select" value={value} required disabled={disabled}
        onChange={event => onChange(event.target.value)}>
        <option value="">Select a model</option>
        {value && !models.some(model => model.id === value) && <option value={value}>{value} (current)</option>}
        {models.map(({ id, label }) => <option key={id} value={id}>{id === label ? id : `${label} (${id})`}</option>)}
      </select> : <input autoComplete="off" style={inputStyle} required maxLength={maxLength} disabled={disabled}
        value={value} onChange={event => onChange(event.target.value)} />}
    </Field>
    {hint && <span className="ui-muted" role="status">{hint}</span>}
    {(models.length > 0 || (result && input)) && <div className="ui-row" style={{ flexWrap: "wrap" }}>
      {models.length > 0 && <Btn type="button" variant="ghost" size="sm" disabled={disabled}
        onClick={() => setManual(previous => !previous)}>{manual ? "Choose from list" : "Enter model ID manually"}</Btn>}
      {input && <Btn type="button" variant="ghost" size="sm" disabled={disabled || loading}
        onClick={() => setRevision(previous => previous + 1)}>Refresh models</Btn>}
    </div>}
  </div>;
}
