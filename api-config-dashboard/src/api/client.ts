/**
 * Typed API client for the orchestrator config API.
 * All requests go through /__config/* or /auth/* — proxied by nginx (prod)
 * or vite dev server (local).
 * Cookies are always included (credentials: "include").
 * On 401, dispatches a "dashboard:unauthenticated" event so SessionContext
 * can redirect to login.
 */

type RequestOptions = { signal?: AbortSignal; quiet?: boolean };

async function request<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
  options?: RequestOptions,
): Promise<T> {
  try {
  const res = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    signal: options?.signal,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (res.status === 401) {
    window.dispatchEvent(new CustomEvent("dashboard:unauthenticated"));
    throw new Error("Session expired — please log in again");
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText })) as { error?: string };
    throw new Error(err.error ?? `HTTP ${res.status}`);
  }

  if (res.status === 204) return undefined as T;
  return await res.json() as T;
  } catch(error) {
    if (!options?.quiet && !options?.signal?.aborted) window.dispatchEvent(new CustomEvent("dashboard:toast",{detail:{message:String(error).replace(/^Error: /,""),tone:"danger",detail:"Request failed"}}));
    throw error;
  }
}

export const api = {
  get:  <T>(path: string, options?: RequestOptions) => request<T>("GET", path, undefined, options),
  post: <T>(path: string, body: unknown, options?: RequestOptions) => request<T>("POST", path, body, options),
  put:  <T>(path: string, body: unknown, options?: RequestOptions) => request<T>("PUT", path, body, options),
  patch: <T>(path: string, body: unknown, options?: RequestOptions) => request<T>("PATCH", path, body, options),
  del:  <T>(path: string)               => request<T>("DELETE",  path),
};
