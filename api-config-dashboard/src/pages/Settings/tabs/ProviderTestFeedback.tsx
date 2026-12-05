import { ErrorBanner } from "../../../components";

export type ProviderTest = { ok: boolean; latency_ms: number; message: string; model?: string };

export function ProviderTestFeedback({ result }: { result: ProviderTest }) {
  const text = `${result.message} ${result.model ? `Model ${result.model} · ` : ""}${result.latency_ms} ms`;
  return result.ok ? <p role="status">{text}</p> : <ErrorBanner message={text} />;
}
