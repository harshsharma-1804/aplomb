import { createHash, createHmac } from "crypto";
import { isHostAllowedForOrg } from "../cache/allowlistCache.js";
import type { VaultKind } from "../db/repos/vaultConnectionRepo.js";

/**
 * Reads secret values from outside vaults. Values are returned to the caller
 * and never written anywhere; error messages never include response bodies,
 * which may contain secret material.
 */

export class VaultError extends Error {}

const TIMEOUT_MS = 8000;

export type HashicorpConfig = {
  address: string; namespace?: string; mount: string; kv_version: 1 | 2;
  auth: "token" | "approle"; role_id?: string; auth_mount: string;
};
export type AwsConfig = { region: string; access_key_id: string };
export type HttpConfig = { url: string; method: "GET" | "POST"; header: string; prefix: string; value_path: string };
export type VaultConfig = HashicorpConfig | AwsConfig | HttpConfig;

export type VaultConnectionLike = { id: string; kind: VaultKind; config: Record<string, unknown>; updated_at: string };

// ── Config validation ────────────────────────────────────────────────────────

const str = (value: unknown) => typeof value === "string" ? value.trim() : "";

function httpUrl(value: unknown, label: string) {
  const raw = str(value);
  let url: URL;
  try { url = new URL(raw.replaceAll("{path}", "p").replaceAll("{key}", "k")); } catch { throw new VaultError(`${label} must be a full URL.`); }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new VaultError(`${label} must start with https:// or http://.`);
  if (url.username || url.password) throw new VaultError(`${label} must not contain a username or password.`);
  return raw.replace(/\/+$/, "");
}

/** Checks and tidies a connection's settings. Throws VaultError with a message for the admin. */
export function normalizeVaultConfig(kind: VaultKind, raw: Record<string, unknown>): VaultConfig {
  if (kind === "hashicorp") {
    const auth = raw.auth === "approle" ? "approle" : "token";
    const config: HashicorpConfig = {
      address: httpUrl(raw.address, "Vault address"),
      mount: str(raw.mount).replace(/^\/+|\/+$/g, "") || "secret",
      kv_version: raw.kv_version === 1 || raw.kv_version === "1" ? 1 : 2,
      auth,
      auth_mount: str(raw.auth_mount).replace(/^\/+|\/+$/g, "") || "approle",
    };
    if (str(raw.namespace)) config.namespace = str(raw.namespace);
    if (auth === "approle") {
      if (!str(raw.role_id)) throw new VaultError("Enter the AppRole role ID.");
      config.role_id = str(raw.role_id);
    }
    return config;
  }
  if (kind === "aws") {
    const region = str(raw.region);
    if (!/^[a-z]{2}(-gov)?-[a-z]+-\d$/.test(region)) throw new VaultError("Enter an AWS region such as ap-south-1.");
    const accessKeyId = str(raw.access_key_id);
    if (!/^[A-Z0-9]{16,128}$/.test(accessKeyId)) throw new VaultError("Enter the AWS access key ID.");
    return { region, access_key_id: accessKeyId };
  }
  const url = httpUrl(raw.url, "URL");
  if (!url.includes("{path}")) throw new VaultError("The URL must include {path}, where the secret's path goes.");
  const header = str(raw.header) || "Authorization";
  if (!/^[A-Za-z0-9-]{1,64}$/.test(header)) throw new VaultError("The header name can only contain letters, numbers and dashes.");
  return {
    url, header,
    method: raw.method === "POST" ? "POST" : "GET",
    prefix: typeof raw.prefix === "string" ? raw.prefix.slice(0, 40) : "Bearer ",
    value_path: str(raw.value_path).replace(/^\.+|\.+$/g, ""),
  };
}

/** The host a connection talks to, for the Host Allowlist (AWS endpoints are fixed). */
export function vaultHost(kind: VaultKind, config: Record<string, unknown>): string | null {
  if (kind === "hashicorp") return String(config.address ?? "");
  if (kind === "http") return String(config.url ?? "").replaceAll("{path}", "p").replaceAll("{key}", "k");
  return null;
}

function checkHost(kind: VaultKind, config: Record<string, unknown>) {
  const target = vaultHost(kind, config);
  if (target && !isHostAllowedForOrg(target, "")) throw new VaultError("Add the vault's hostname to Host Allowlist.");
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function pathSegments(path: string) {
  const parts = path.split("/").filter(Boolean);
  if (!parts.length) throw new VaultError("Enter the secret's path.");
  if (parts.some(part => part === "." || part === "..")) throw new VaultError("The path can't contain . or .. segments.");
  return parts.map(encodeURIComponent).join("/");
}

async function send(url: string, init: RequestInit, what: string): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    const reason = error instanceof Error && error.name === "TimeoutError" ? "timed out" : "could not be reached";
    throw new VaultError(`${what} ${reason}.`);
  }
  return response;
}

function statusError(what: string, status: number) {
  if (status === 401 || status === 403) return new VaultError(`${what} refused access (HTTP ${status}). Check the credential and its permissions.`);
  if (status === 404) return new VaultError(`${what} has nothing at that path (HTTP 404).`);
  return new VaultError(`${what} answered HTTP ${status}.`);
}

async function json(response: Response, what: string): Promise<unknown> {
  try { return await response.json(); } catch { throw new VaultError(`${what} did not answer with JSON.`); }
}

/** Picks one string value out of what a vault returned. */
function pickValue(value: unknown, key: string | null | undefined, where: string): string {
  let picked = value;
  if (key) {
    if (!picked || typeof picked !== "object" || Array.isArray(picked)) throw new VaultError(`${where} is not a set of keys, so it has no key "${key}".`);
    if (!Object.prototype.hasOwnProperty.call(picked, key)) {
      const names = Object.keys(picked as object).slice(0, 20).join(", ");
      throw new VaultError(`${where} has no key "${key}".${names ? ` Keys there: ${names}.` : ""}`);
    }
    picked = (picked as Record<string, unknown>)[key];
  } else if (picked && typeof picked === "object" && !Array.isArray(picked)) {
    const entries = Object.entries(picked as Record<string, unknown>);
    if (entries.length !== 1) {
      throw new VaultError(`${where} holds several keys; choose one: ${entries.map(([name]) => name).slice(0, 20).join(", ")}.`);
    }
    picked = entries[0]![1];
  }
  if (typeof picked === "string") return picked;
  if (typeof picked === "number" || typeof picked === "boolean") return String(picked);
  throw new VaultError(`${where}${key ? ` key "${key}"` : ""} is not a text value.`);
}

function atPath(value: unknown, path: string) {
  if (!path) return value;
  let current = value;
  for (const part of path.split(".")) {
    if (!current || typeof current !== "object") throw new VaultError(`The response has nothing at "${path}".`);
    current = (current as Record<string, unknown>)[part];
  }
  if (current === undefined) throw new VaultError(`The response has nothing at "${path}".`);
  return current;
}

// ── HashiCorp Vault ──────────────────────────────────────────────────────────

const approleTokens = new Map<string, { token: string; expiresAt: number }>();

async function hashicorpToken(connection: VaultConnectionLike, config: HashicorpConfig, credential: string) {
  if (config.auth === "token") return credential;
  const cacheKey = `${connection.id}:${connection.updated_at}`;
  const cached = approleTokens.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.token;
  const response = await send(`${config.address}/v1/auth/${pathSegments(config.auth_mount)}/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(config.namespace ? { "X-Vault-Namespace": config.namespace } : {}) },
    body: JSON.stringify({ role_id: config.role_id, secret_id: credential }),
  }, "Vault sign-in");
  if (!response.ok) throw statusError("Vault sign-in", response.status);
  const body = await json(response, "Vault sign-in") as { auth?: { client_token?: unknown; lease_duration?: unknown } };
  const token = body.auth?.client_token;
  if (typeof token !== "string" || !token) throw new VaultError("Vault sign-in returned no token.");
  const lease = typeof body.auth?.lease_duration === "number" && body.auth.lease_duration > 0 ? body.auth.lease_duration : 300;
  for (const key of approleTokens.keys()) if (key.startsWith(`${connection.id}:`)) approleTokens.delete(key);
  approleTokens.set(cacheKey, { token, expiresAt: Date.now() + lease * 800 });
  return token;
}

async function readHashicorp(connection: VaultConnectionLike, credential: string, path: string, key?: string | null) {
  const config = normalizeVaultConfig("hashicorp", connection.config) as HashicorpConfig;
  const token = await hashicorpToken(connection, config, credential);
  const mount = pathSegments(config.mount);
  const url = config.kv_version === 2
    ? `${config.address}/v1/${mount}/data/${pathSegments(path)}`
    : `${config.address}/v1/${mount}/${pathSegments(path)}`;
  const response = await send(url, {
    headers: { "X-Vault-Token": token, ...(config.namespace ? { "X-Vault-Namespace": config.namespace } : {}) },
  }, "Vault");
  if (response.status === 403 && config.auth === "approle") approleTokens.delete(`${connection.id}:${connection.updated_at}`);
  if (!response.ok) throw statusError("Vault", response.status);
  const body = await json(response, "Vault") as { data?: { data?: unknown } & Record<string, unknown> };
  const data = config.kv_version === 2 ? body.data?.data : body.data;
  if (!data || typeof data !== "object") throw new VaultError("Vault returned no data at that path.");
  return pickValue(data, key, `The secret at "${path}"`);
}

// ── AWS Secrets Manager ──────────────────────────────────────────────────────

const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const hmac = (key: string | Buffer, value: string) => createHmac("sha256", key).update(value).digest();

/**
 * AWS Signature Version 4 for a request. Returns the headers to send,
 * including Authorization. `headers` must already include Host.
 */
export function signAwsRequest(request: {
  method: string; url: string; region: string; service: string;
  headers: Record<string, string>; body: string;
  accessKeyId: string; secretAccessKey: string; sessionToken?: string; date?: Date;
}): Record<string, string> {
  const date = request.date ?? new Date();
  const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = { ...request.headers, "X-Amz-Date": amzDate };
  if (request.sessionToken) headers["X-Amz-Security-Token"] = request.sessionToken;
  const canonical = Object.entries(headers)
    .map(([name, value]) => [name.toLowerCase(), value.trim().replace(/\s+/g, " ")] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const signedHeaders = canonical.map(([name]) => name).join(";");
  const url = new URL(request.url);
  const query = [...url.searchParams.entries()]
    .map(([name, value]) => [encodeURIComponent(name), encodeURIComponent(value)] as const)
    .sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
    .map(([name, value]) => `${name}=${value}`).join("&");
  const canonicalRequest = [
    request.method, url.pathname || "/", query,
    canonical.map(([name, value]) => `${name}:${value}\n`).join(""),
    signedHeaders, sha256(request.body),
  ].join("\n");
  const scope = `${day}/${request.region}/${request.service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonicalRequest)].join("\n");
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${request.secretAccessKey}`, day), request.region), request.service), "aws4_request");
  const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");
  headers["Authorization"] = `AWS4-HMAC-SHA256 Credential=${request.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return headers;
}

async function readAws(connection: VaultConnectionLike, credential: string, path: string, key?: string | null) {
  const config = normalizeVaultConfig("aws", connection.config) as AwsConfig;
  const secretId = path.trim();
  if (!secretId) throw new VaultError("Enter the secret's name or ARN.");
  const host = `secretsmanager.${config.region}.amazonaws.com`;
  const body = JSON.stringify({ SecretId: secretId });
  const headers = signAwsRequest({
    method: "POST", url: `https://${host}/`, region: config.region, service: "secretsmanager",
    headers: { Host: host, "Content-Type": "application/x-amz-json-1.1", "X-Amz-Target": "secretsmanager.GetSecretValue" },
    body, accessKeyId: config.access_key_id, secretAccessKey: credential,
  });
  delete headers.Host;
  const response = await send(`https://${host}/`, { method: "POST", headers, body }, "AWS Secrets Manager");
  if (!response.ok) {
    if (response.status === 400) {
      const error = await response.json().catch(() => null) as { __type?: unknown } | null;
      const type = typeof error?.__type === "string" ? error.__type.split("#").pop() : "";
      if (type === "ResourceNotFoundException") throw new VaultError(`AWS Secrets Manager has no secret "${secretId}".`);
      if (type === "AccessDeniedException" || type === "UnrecognizedClientException" || type === "InvalidSignatureException") {
        throw new VaultError(`AWS Secrets Manager refused access (${type}). Check the access key and its permissions.`);
      }
      throw new VaultError(`AWS Secrets Manager answered HTTP 400${type ? ` (${type})` : ""}.`);
    }
    throw statusError("AWS Secrets Manager", response.status);
  }
  const result = await json(response, "AWS Secrets Manager") as { SecretString?: unknown };
  if (typeof result.SecretString !== "string") throw new VaultError("That AWS secret is binary; only text secrets are supported.");
  if (!key) return result.SecretString;
  let parsed: unknown;
  try { parsed = JSON.parse(result.SecretString); } catch { throw new VaultError(`The AWS secret "${secretId}" is plain text, so it has no key "${key}".`); }
  return pickValue(parsed, key, `The AWS secret "${secretId}"`);
}

// ── Any vault with an HTTP API ───────────────────────────────────────────────

async function readHttp(connection: VaultConnectionLike, credential: string | null, path: string, key?: string | null) {
  const config = normalizeVaultConfig("http", connection.config) as HttpConfig;
  const keyInUrl = config.url.includes("{key}");
  if (keyInUrl && !key) throw new VaultError("This vault's URL needs a key.");
  const url = config.url.replaceAll("{path}", pathSegments(path)).replaceAll("{key}", keyInUrl ? encodeURIComponent(key!) : "");
  const headers: Record<string, string> = { Accept: "application/json, text/plain" };
  if (credential) headers[config.header] = `${config.prefix}${credential}`;
  const response = await send(url, { method: config.method, headers }, "The vault");
  if (!response.ok) throw statusError("The vault", response.status);
  const type = response.headers.get("content-type") ?? "";
  if (!type.includes("json")) {
    if (config.value_path || (key && !keyInUrl)) throw new VaultError("The vault answered with plain text, not JSON.");
    return (await response.text()).trim();
  }
  const body = await json(response, "The vault");
  return pickValue(atPath(body, config.value_path), keyInUrl ? null : key, "The vault's answer");
}

// ── Entry point ──────────────────────────────────────────────────────────────

/** Reads one value from a vault connection. `credential` is the plaintext that opens it. */
export async function readFromVault(
  connection: VaultConnectionLike, credential: string | null, path: string, key?: string | null,
): Promise<string> {
  checkHost(connection.kind, connection.config);
  if (connection.kind === "hashicorp") {
    if (!credential) throw new VaultError("This vault connection has no token or AppRole secret ID.");
    return readHashicorp(connection, credential, path, key);
  }
  if (connection.kind === "aws") {
    if (!credential) throw new VaultError("This vault connection has no AWS secret access key.");
    return readAws(connection, credential, path, key);
  }
  return readHttp(connection, credential, path, key);
}

/** Forget cached sign-ins for a connection (after it changes or is deleted). */
export function forgetVaultSignIn(connectionId: string) {
  for (const key of approleTokens.keys()) if (key.startsWith(`${connectionId}:`)) approleTokens.delete(key);
}
