import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { RequestHandler } from "express";
import { loggingStore, matchingRule, type Category, type Direction } from "./store.js";

const requestContext = new AsyncLocalStorage<{ id: string; protectedPayload: boolean }>();
const secretKey = /password|passwd|secret|token|authorization|cookie|api[-_ ]?key|^key$|^code$|credential|private[-_ ]?key|connection[-_ ]?(string|url)|db[-_ ]?url|otp|pin|passcode|verification[-_ ]?code|signature|license|sdp/i;
const scrubText = (text: string) => text
  .replace(/\b(?:Bearer|Basic)\s+[^\s,;"']+/gi, "[redacted]")
  .replace(/\b(?:obk_|sk-|gh[pousr]_|AKIA)[\w-]{12,}\b/g, "[redacted]")
  .replace(/\beyJ[\w-]+\.eyJ[\w-]+\.[\w-]+\b/g, "[redacted]")
  .replace(/\b(\w*(?:password|secret|token|credential|api[-_]?key|passcode)\w*\s*[:=]\s*)[^\s,;"']+/gi, "$1[redacted]")
  .replace(/([a-z][a-z+.-]*:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1[redacted]@")
  .replace(/-----BEGIN [^-]+PRIVATE KEY-----[\s\S]*?-----END [^-]+PRIVATE KEY-----/g, "[redacted]");

function scrub(value: unknown, depth = 0): unknown {
  if (depth > 12) return "[depth limit]";
  if (typeof value === "string") {
    // Function arguments and tool results can themselves be serialized JSON.
    if (/^[\s]*[\[{]/.test(value)) {
      try { return scrub(JSON.parse(value), depth + 1); } catch { /* ordinary text */ }
    }
    return scrubText(value);
  }
  if (Array.isArray(value)) return value.slice(0, 200).map(item => scrub(item, depth + 1));
  if (value && typeof value === "object") return Object.fromEntries(
    Object.entries(value).slice(0, 200).map(([key, item]) => [key, secretKey.test(key) ? "[redacted]" : scrub(item, depth + 1)]),
  );
  return value;
}

function captureBody(value: unknown, limit: number, contentType?: string) {
  if (value == null) return undefined;
  if (value instanceof URLSearchParams) value = Object.fromEntries(value);
  if (value instanceof FormData || value instanceof Blob || value instanceof ReadableStream) return { omitted: "Binary or streamed content" };
  if (contentType && /^(?:image|audio|video|multipart)\/|octet-stream|application\/pdf|text\/html/i.test(contentType)) {
    return { omitted: "Binary, multipart, or HTML content" };
  }
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return { omitted: "Binary content" };
  // Omit a raw oversized string before parsing to avoid a partial credential value in a preview.
  if (typeof value === "string" && Buffer.byteLength(value) > limit) return { omitted: "Body exceeds the capture limit" };
  if (typeof value === "string" && contentType?.includes("x-www-form-urlencoded")) value = Object.fromEntries(new URLSearchParams(value));
  const sanitized = scrub(value);
  if (Buffer.byteLength(JSON.stringify(sanitized) ?? "") > limit) return { omitted: "Body exceeds the capture limit" };
  return { value: sanitized };
}

const loggedHeaders = ["accept", "cache-control", "content-length", "content-type", "origin", "retry-after"] as const;
function safeHeaders(headers?: NonNullable<RequestInit["headers"]> | Record<string, unknown>) {
  if (!headers) return undefined;
  const result: Record<string, string> = {};
  const entries = headers instanceof Headers ? [...headers.entries()] : Array.isArray(headers) ? headers : Object.entries(headers);
  for (const [key, value] of entries) {
    const name = key.toLowerCase();
    if (loggedHeaders.some(header => header === name) && typeof value === "string") result[name] = scrubText(value.slice(0, 400));
  }
  return result;
}

function pathOnly(value: string) {
  // Query strings and URL credentials are never used as log targets.
  const path = value.split(/[?#]/, 1)[0];
  return scrubText(path).replace(/\/[^/]{80,}/g, "/[redacted]").slice(0, 500);
}

export function remoteTarget(value: string) {
  try {
    const url = new URL(value);
    return url.origin + pathOnly(url.pathname);
  } catch { return "[upstream]"; }
}

type LogResult = {
  status?: number; outcome?: "ok" | "error" | "aborted";
  response?: unknown; responseType?: string; responseHeaders?: NonNullable<RequestInit["headers"]> | Record<string, unknown>; responseNote?: string;
};

export function beginLog(category: Category, direction: Direction, target: string, options: {
  method?: string; metadataOnly?: boolean; requestHeaders?: NonNullable<RequestInit["headers"]> | Record<string, unknown>; requestBody?: unknown; requestType?: string;
} = {}) {
  try {
    const policy = loggingStore.policy();
    if (!policy.enabled) return;
    const safeTarget = scrubText(target).slice(0, 600);
    const rule = matchingRule(policy, category, direction, safeTarget);
    const mode = rule?.categories[category];
    if (!rule || !mode || mode === "off") return;
    const context = requestContext.getStore();
    const requestId = context?.id ?? randomUUID();
    const startedAt = new Date().toISOString();
    const start = performance.now();
    const limit = policy.max_body_kb * 1024;
    const protectedPayload = Boolean(options.metadataOnly || context?.protectedPayload);
    const saveRequest = !protectedPayload && (mode === "request" || mode === "full");
    const saveResponse = !protectedPayload && (mode === "response" || mode === "full");
    let request = saveRequest ? captureBody(options.requestBody, limit, options.requestType) : undefined;
    let didFinish = false;
    return {
      responseLimit: saveResponse ? limit : 0,
      setRequest(body: unknown, type?: string) {
        try { if (saveRequest) request = captureBody(body, limit, type); } catch { /* request capture is best effort */ }
      },
      finish(result: LogResult = {}, elapsedOverride?: number) {
        if (didFinish) return;
        didFinish = true;
        try {
          const status = result.status ?? null;
          const response = saveResponse && (result.responseNote ? { omitted: result.responseNote }
            : captureBody(result.response, limit, result.responseType));
          loggingStore.write({
            id: randomUUID(), request_id: requestId, category, direction, target: safeTarget,
            rule_id: rule.id, rule_name: rule.name,
            method: options.method ?? null, status, outcome: result.outcome ?? (status !== null && status >= 400 ? "error" : "ok"),
            started_at: startedAt, duration_ms: elapsedOverride ?? Math.round(performance.now() - start),
            detail: JSON.stringify({ capture: { mode, protected: protectedPayload }, request_headers: safeHeaders(options.requestHeaders),
              response_headers: safeHeaders(result.responseHeaders), request, response: response || undefined }),
          });
        } catch { /* logging cannot fail a request */ }
      },
    };
  } catch { /* database may be unavailable during startup or shutdown */ }
}

async function responsePreview(response: Response, limit: number) {
  const type = response.headers.get("content-type") ?? "";
  if (!response.body) return {};
  if (!/json|^text\/plain\b|x-www-form-urlencoded/i.test(type)) return { responseNote: "Content type is not captured" };
  if (Number(response.headers.get("content-length")) > limit) return { responseNote: "Body exceeds the capture limit" };
  const reader = response.clone().body!.getReader();
  try {
    const chunks: Uint8Array[] = [];
    let length = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) return { response: Buffer.concat(chunks).toString("utf8"), responseType: type };
      length += value.length;
      if (length > limit) return { responseNote: "Body exceeds the capture limit" };
      chunks.push(value);
    }
  } finally { void reader.cancel().catch(() => {}); }
}

export async function loggedFetch(category: Category, input: Parameters<typeof fetch>[0], init?: RequestInit) {
  const url = input instanceof Request ? input.url : String(input);
  const headers = init?.headers ?? (input instanceof Request ? input.headers : undefined);
  const log = beginLog(category, "outbound", remoteTarget(url), {
    method: init?.method ?? (input instanceof Request ? input.method : "GET"),
    metadataOnly: category === "authentication",
    requestHeaders: headers, requestBody: init?.body, requestType: new Headers(headers).get("content-type") ?? undefined,
  });
  const start = performance.now();
  try {
    const response = await fetch(input, init);
    if (log?.responseLimit) {
      void responsePreview(response, log.responseLimit).then(
        preview => log.finish({ status: response.status, responseHeaders: response.headers, ...preview }),
        () => log.finish({ status: response.status, responseHeaders: response.headers, responseNote: "Response capture unavailable" }),
      );
    } else {
      log?.finish({ status: response.status, responseHeaders: response.headers }, Math.round(performance.now() - start));
    }
    return response;
  } catch (error) { log?.finish({ outcome: "error" }); throw error; }
}

function classify(path: string): Category {
  if (/^\/__ai\/agents\/.*\/intake\/?$/i.test(path)) return "authentication";
  if (/(?:^|\/)(?:auth|login|logout|signup|__2fa|verification|verify-email|oauth|password|reset|token|callback)(?:\/|$)/i.test(path)) return "authentication";
  if (path.startsWith("/__ai/agents/") || path.includes("/ai/chat")) return "agent";
  if (/^\/(?:__ai\/)?(?:mcp|sse)(?:\/|$)/.test(path)) return "tool";
  if (/^\/(?:__config|__health|assets|activity|logging|settings|businesses|apps|bots)(?:\/|$)/.test(path)) return "system";
  return "api";
}

export const logGatewayRequest: RequestHandler = (req, res, next) => {
  const path = req.path;
  // Avoid copying log payloads back into the log store when viewing them.
  if (path.startsWith("/__config/admin/logging")) return next();
  const category = classify(path);
  const protectedPayload = category === "authentication" || category === "system";
  requestContext.run({ id: randomUUID(), protectedPayload }, () => {
    const log = beginLog(category, "inbound", pathOnly(category === "authentication" ? path.replace(/(\/(?:callback|reset|token)\/).*$/i, "$1[redacted]") : path), {
      method: req.method,
      requestHeaders: req.headers,
    });
    if (!log) return next();
    let body: unknown;
    if (log.responseLimit) {
      const send = res.send;
      res.send = function (value?: unknown) {
        body = value;
        return send.call(this, value);
      };
    }
    const finish = (aborted = false) => {
      log.setRequest(req.body, req.get("content-type"));
      const hasResponseBody = req.method !== "HEAD" && res.statusCode !== 204 && res.statusCode !== 304;
      log.finish({
        status: aborted && !res.headersSent ? undefined : res.statusCode, outcome: aborted ? "aborted" : undefined,
        response: hasResponseBody ? body : undefined, responseHeaders: res.getHeaders(), responseType: res.getHeader("content-type")?.toString(),
        responseNote: hasResponseBody && body === undefined && res.getHeader("content-type") ? "Streamed or file response" : undefined,
      });
    };
    res.once("finish", () => finish());
    res.once("close", () => { if (!res.writableFinished) finish(true); });
    next();
  });
};
