import { isHostAllowedForOrg } from "../cache/allowlistCache.js";
import { getDb } from "../db/client.js";
import { secretRepo } from "../db/repos/secretRepo.js";
import { loggedFetch } from "../logging/capture.js";
import { resolveSecretAsync } from "../secrets/resolver.js";
import { LOCAL_SPEECH_DRIVERS, SPEECH_DRIVERS } from "./relayVoice.js";

type Service = "llm" | "stt" | "tts";
type Model = { id: string; label: string };
type ModelSource = "provider" | "public";
type ModelCatalog = { models: Model[]; source?: ModelSource; message?: string };
type RecordValue = Record<string, unknown>;
const maxResponseBytes = 2 * 1024 * 1024;

function object(value: unknown): RecordValue {
  return value && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : {};
}

function records(value: unknown) {
  return Array.isArray(value) ? value.map(object) : [];
}

function catalogRows(value: unknown) {
  const body = object(value);
  return records(body.data ?? body.models ?? value);
}

function modelName(value: unknown, limit = 240) {
  return typeof value === "string" && value.trim() && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value)
    ? value.trim() : "";
}

function formatModels(entries: RecordValue[], idField: string, apiKey: string, limit: number) {
  const models = new Map<string, Model>();
  for (const entry of entries) {
    const id = modelName(entry[idField], limit);
    const name = modelName(entry.name ?? entry.display_name);
    if (!id || (apiKey.length > 3 && id.includes(apiKey))) continue;
    const label = name && !(apiKey.length > 3 && name.includes(apiKey)) ? name : id;
    models.set(id, { id, label });
  }
  return [...models.values()].sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}

class CatalogError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function getCatalog(url: string, headers: Record<string, string>, signal: AbortSignal): Promise<unknown> {
  const response = await loggedFetch("model", url, { headers, redirect: "error", signal });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 401 || response.status === 403) {
      throw new CatalogError(response.status, "This key cannot list models. Check its permissions or enter a model ID.");
    }
    if (response.status === 404 || response.status === 405) {
      throw new CatalogError(response.status, "This endpoint does not publish a model list. Enter a model ID.");
    }
    if (response.status === 429) throw new CatalogError(429, "The provider rate-limited model discovery. Try again shortly.");
    throw new CatalogError(response.status, `The model list returned HTTP ${response.status}. Enter a model ID or try again.`);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new CatalogError(502, "The provider returned an empty response.");
  try {
    const parts: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(Buffer.concat(parts).toString("utf8"));
      size += value.length;
      if (size > maxResponseBytes) throw new CatalogError(502, "The provider's model list is too large. Enter a model ID.");
      parts.push(value);
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

function compatibleMode(model: RecordValue): Service | "other" | undefined {
  const id = modelName(model.id).toLowerCase();
  const tag = modelName(model.capability ?? model.type).toLowerCase().replaceAll("_", "-");
  if (["stt", "asr", "transcription", "speech-to-text"].includes(tag)) return "stt";
  if (["tts", "synthesis", "text-to-speech"].includes(tag)) return "tts";
  if (["chat", "llm", "text-generation"].includes(tag)) return "llm";
  if (/whisper|transcri|speech[-_ ]?to[-_ ]?text|(?:^|[-_.])(?:asr|stt)(?:$|[-_.])/.test(id)) return "stt";
  if (/tts|text[-_ ]?to[-_ ]?speech|synthesis|kokoro/.test(id)) return "tts";
  if (/embedding|rerank|moderation|realtime|dall-e|image|video/.test(id)) return "other";
  if (/^(?:gpt|claude|gemini|llama|mistral|qwen|deepseek)[-_.]/.test(id)) return "llm";
}

function compatibleBase(value: unknown) {
  if (typeof value !== "string" || value.length > 2048 || /[{}]/.test(value)) return;
  try {
    const url = new URL(value.trim());
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash) {
      return url.toString().replace(/\/+$/, "");
    }
  } catch { /* The form may not have a complete URL yet. */ }
}

export async function discoverModels(service: Service, input: unknown): Promise<ModelCatalog> {
  const { base_url, driver, secret_id } = object(input);
  if (service !== "llm" && (typeof driver !== "string" || !(SPEECH_DRIVERS[service] as readonly string[]).includes(driver))) {
    return { models: [], message: "Select a speech provider driver." };
  }
  if (typeof driver === "string" && LOCAL_SPEECH_DRIVERS.has(driver) && service !== "llm") {
    return { models: [], message: "Enter the model installed on your Relay runtime." };
  }
  const compatible = service === "llm" || driver === "openai_stt" || driver === "openai_tts";
  const base = compatible ? compatibleBase(base_url) : undefined;
  if (compatible && (!base || !isHostAllowedForOrg(base, ""))) {
    return { models: [], message: base ? "Allow this hostname in Host Allowlist to load models." : "Enter a valid HTTP(S) base URL to load models." };
  }
  if ((secret_id !== null || !compatible) && (typeof secret_id !== "string" || !secretRepo.findById(getDb(), secret_id))) {
    return { models: [], message: "Select a valid vault key to load models." };
  }

  try {
    const apiKey = typeof secret_id === "string" ? (await resolveSecretAsync(secret_id)).trim() : "";
    if (secret_id !== null && !apiKey) return { models: [], message: "The selected vault key is empty." };
    const signal = AbortSignal.timeout(8000);
    if (base) {
      const headers: Record<string, string> = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
      const rows = catalogRows(await getCatalog(base + "/models", headers, signal));
      const matching = rows.filter(row => compatibleMode(row) === service);
      const unknown = rows.filter(row => !compatibleMode(row));
      const models = formatModels(service === "llm" ? [...matching, ...unknown] : matching.length ? matching : unknown,
        "id", apiKey, service === "llm" ? 240 : 120);
      return {
        models, source: "provider",
        ...(service !== "llm" && !matching.length && models.length
          ? { message: "The provider did not specify speech capabilities. Use Test connection to verify your selection." } : {}),
      };
    }
    if (driver === "elevenlabs") {
      const rows = catalogRows(await getCatalog("https://api.elevenlabs.io/v1/models", { "xi-api-key": apiKey }, signal));
      return { models: formatModels(rows.filter(row => row.can_do_text_to_speech === true), "model_id", apiKey, 120), source: "provider" };
    }
    if (driver === "cartesia") {
      const rows = catalogRows(await getCatalog("https://api.cartesia.ai/models?capability=tts",
        { "X-API-Key": apiKey, "Cartesia-Version": "2026-08-14" }, signal));
      return { models: formatModels(rows.filter(row => !row.capability || row.capability === "tts"), "id", apiKey, 120),
        source: "public", message: "Showing Cartesia’s speech catalog. Use Test connection to verify access with this key." };
    }
    return await deepgramCatalog(service as "stt" | "tts", apiKey, signal);
  } catch (error) {
    return { models: [], message: error instanceof CatalogError ? error.message : "Could not load models. Enter a model ID or try again." };
  }
}

async function deepgramCatalog(service: "stt" | "tts", apiKey: string, signal: AbortSignal): Promise<ModelCatalog> {
  const base = "https://api.deepgram.com/v1";
  const headers = { Authorization: `Token ${apiKey}` };
  try {
    const projects = records(object(await getCatalog(base + "/projects", headers, signal)).projects);
    const projectIds = [...new Set(projects.map(project => modelName(project.project_id)).filter(id => /^[\w-]+$/.test(id)))];
    const lists = await Promise.allSettled(projectIds.slice(0, 5).map(async id =>
      records(object(await getCatalog(`${base}/projects/${id}/models`, headers, signal))[service])));
    const available = lists.flatMap(result => result.status === "fulfilled" ? result.value : []);
    if (available.length || (lists.length && lists.every(result => result.status === "fulfilled"))) {
      return { models: formatModels(available.filter(row => service !== "stt" || row.streaming !== false), "canonical_name", apiKey, 120),
        source: "provider",
        ...(projectIds.length > lists.length || lists.some(result => result.status === "rejected")
          ? { message: "Showing the Deepgram project catalogs that could be loaded." } : {}) };
    }
  } catch (error) {
    if (!(error instanceof CatalogError) || ![403, 404].includes(error.status)) throw error;
  }
  const publicRows = records(object(await getCatalog(base + "/models", {}, signal))[service]);
  return {
    models: formatModels(publicRows.filter(row => service !== "stt" || row.streaming !== false), "canonical_name", apiKey, 120),
    source: "public", message: "Showing the public Deepgram catalog. Use Test connection to verify access with this key.",
  };
}
