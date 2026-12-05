import { beginLog } from "../logging/capture.js";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

export interface ActivitySpan {
  stage: string;
  start_ms: number;
  duration_ms: number;
  outcome?: "ok" | "error" | "skipped";
  detail?: string;
  model?: { provider_id: string; provider: string; requested: string; reported?: string; purpose: string };
}

export const MEDIA_INPUT_STAGES = ["speech", "stt", "turn_detection"] as const;
export const MEDIA_OUTPUT_STAGES = ["relay_round_trip", "tts", "audio_output"] as const;
export type VoiceOutcome = "completed" | "interrupted" | "abandoned";

const maxTurnMs = 20 * 60_000;
function validMs(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= maxTurnMs;
}

function mediaSpans(input: unknown, stages: readonly string[], elapsed: number): ActivitySpan[] | undefined {
  if (!Array.isArray(input) || input.length > stages.length) return undefined;
  const seen = new Set<string>();
  const spans: ActivitySpan[] = [];
  for (const span of input) {
    if (!span || !stages.includes(span.stage) || seen.has(span.stage) ||
      !validMs(span.start_ms) || !validMs(span.duration_ms) || span.start_ms + span.duration_ms > elapsed) return undefined;
    seen.add(span.stage);
    spans.push({ stage: span.stage, start_ms: span.start_ms, duration_ms: span.duration_ms,
      ...(span.outcome === "error" || span.outcome === "skipped" ? { outcome: span.outcome } : { outcome: "ok" }) });
  }
  return spans;
}

export function readVoiceStart(input: unknown) {
  if (!input || typeof input !== "object") return undefined;
  const { elapsed_ms, spans } = input as Record<string, unknown>;
  if (!validMs(elapsed_ms)) return undefined;
  const timing = mediaSpans(spans, MEDIA_INPUT_STAGES, elapsed_ms);
  return timing && { elapsed_ms, spans: timing };
}

export function readVoiceCompletion(input: unknown) {
  if (!input || typeof input !== "object") return undefined;
  const { elapsed_ms, response_ms, spans, outcome } = input as Record<string, unknown>;
  if (!validMs(elapsed_ms) || (response_ms !== null && (!validMs(response_ms) || response_ms > elapsed_ms))
    || (outcome !== "completed" && outcome !== "interrupted" && outcome !== "abandoned")) return undefined;
  const timing = mediaSpans(spans, MEDIA_OUTPUT_STAGES, elapsed_ms);
  return timing && { elapsed_ms, response_ms: response_ms as number | null, spans: timing, outcome };
}

export class ActivityTrace {
  readonly id = randomUUID();
  readonly startedAt: string;
  readonly spans: ActivitySpan[];
  recorded = false;
  private readonly origin: number;

  constructor(media?: ReturnType<typeof readVoiceStart>) {
    const elapsed = media?.elapsed_ms ?? 0;
    this.origin = performance.now() - elapsed;
    this.startedAt = new Date(Date.now() - elapsed).toISOString();
    this.spans = [...(media?.spans ?? [])];
  }

  elapsed() { return Math.max(0, Math.round(performance.now() - this.origin)); }

  start(stage: string, detail?: string) {
    const start = this.elapsed();
    let closed = false;
    const authLog = stage === "authentication" ? beginLog("authentication", "internal", detail ?? "Authentication", { metadataOnly: true }) : undefined;
    return (outcome: ActivitySpan["outcome"] = "ok", model?: ActivitySpan["model"]) => {
      if (closed) return;
      closed = true;
      if (outcome !== "skipped") authLog?.finish({ outcome });
      this.spans.push({ stage, start_ms: start, duration_ms: this.elapsed() - start, outcome, detail, model });
    };
  }

  skip(stage: string, detail?: string) { this.start(stage, detail)("skipped"); }

  measure<T>(stage: string, work: () => T, detail?: string): T {
    const end = this.start(stage, detail);
    try { const result = work(); end(); return result; }
    catch (error) { end("error"); throw error; }
  }

  async measureAsync<T>(stage: string, work: () => Promise<T>, detail?: string): Promise<T> {
    const end = this.start(stage, detail);
    try { const result = await work(); end(); return result; }
    catch (error) { end("error"); throw error; }
  }
}
