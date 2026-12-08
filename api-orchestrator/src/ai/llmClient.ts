import type { ActivityTrace } from "../activity/timing.js";
import { loggedFetch } from "../logging/capture.js";
import { config } from "../config/appConfig.js";
import { resolveSecretAsync } from "../secrets/resolver.js";

/**
 * Minimal OpenAI-compatible chat-completions client with tool calling.
 * Works with OpenAI, Azure OpenAI (via base_url), OpenRouter, Ollama, vLLM, etc.
 * Provider + key come from the admin-managed ai_providers table — no env config.
 */

export interface LlmToolDef {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface LlmMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

export interface LlmProviderConfig {
  id: string;
  name: string;
  base_url: string;
  model: string;
  secret_id: string | null;
}

/**
 * Resolves the provider API key at call time.
 * - Vault reference (secret_id set) → resolved via the Secrets store
 * - null secret_id → returns "" (no auth, local/open models like Ollama/llama.cpp)
 * Key is never logged, never included in LLM messages, exists in memory
 * only for the duration of the HTTP request.
 */
export async function resolveProviderKey(provider: LlmProviderConfig): Promise<string> {
  if (!provider.secret_id) return "";   // local model — no Authorization header needed
  return resolveSecretAsync(provider.secret_id);
}

export interface LlmResponse {
  model?: string;
  content: string | null;
  tool_calls: Array<{ id: string; name: string; args: Record<string, unknown> }>;
}

export async function chatCompletion(
  provider: LlmProviderConfig,
  messages: LlmMessage[],
  tools?: LlmToolDef[],
  timeoutMs?: number,
  observation?: { trace?: ActivityTrace; purpose: string; signal?: AbortSignal },
): Promise<LlmResponse> {
  const end = observation?.trace?.start("llm");
  const model = { provider_id: provider.id, provider: provider.name, requested: provider.model,
    purpose: observation?.purpose ?? "response", reported: undefined as string | undefined };
  const effectiveTimeout = timeoutMs ?? config.ai.llmTimeoutMs;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), effectiveTimeout);
  // The turn was replaced (the caller spoke again): stop waiting for this answer.
  const cancel = () => controller.abort();
  observation?.signal?.addEventListener("abort", cancel, { once: true });

  try {
    const apiKey = await resolveProviderKey(provider);
    const url = `${provider.base_url.replace(/\/$/, "")}/chat/completions`;
    const res = await loggedFetch("model", url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(apiKey.trim() ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: provider.model,
        messages,
        ...(tools && tools.length > 0 ? { tools, tool_choice: "auto" } : {}),
      }),
      signal: controller.signal,
      redirect: observation?.purpose === "connection_test" ? "error" : undefined,
    });
    if (!res.ok) throw providerError(`LLM provider returned ${res.status}`);
    const data = await res.json() as any;
    if (typeof data.model === "string" && data.model.trim()) model.reported = data.model.trim().slice(0, 240);
    const choice = data.choices?.[0];
    if (!choice) throw providerError("LLM provider returned no choices");

    const rawToolCalls = (choice.message?.tool_calls ?? []).map((tc: any) => {
      let args: Record<string, unknown> = {};
      try { args = JSON.parse(tc.function?.arguments ?? "{}"); } catch { /* empty */ }
      return { id: tc.id ?? "", name: tc.function?.name ?? "", args };
    });
    end?.("ok", model);
    return { content: choice.message?.content ?? null, tool_calls: rawToolCalls, model: model.reported };
  } catch (error) {
    end?.("error", model);
    if (observation?.signal?.aborted) throw providerError("LLM request cancelled: the turn was replaced");
    if (controller.signal.aborted) throw Object.assign(providerError(`LLM request timed out after ${effectiveTimeout}ms`), { timedOut: true });
    if (error instanceof Error && "code" in error && error.code === "AI_PROVIDER_ERROR") throw error;
    throw providerError("LLM provider request failed");
  } finally {
    clearTimeout(timer);
    observation?.signal?.removeEventListener("abort", cancel);
  }
}

function providerError(message: string) {
  return Object.assign(new Error(message), { code: "AI_PROVIDER_ERROR" });
}
