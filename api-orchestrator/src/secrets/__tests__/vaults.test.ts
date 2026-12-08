import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DB_PATH = ":memory:";
  process.env.SECRETS_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef";
  process.env.UPSTREAM_HOST_ALLOWLIST = "vault.test,*.vault.test";
});

import { initDb, getDb } from "../../db/client.js";
import { secretRepo } from "../../db/repos/secretRepo.js";
import { vaultConnectionRepo } from "../../db/repos/vaultConnectionRepo.js";
import { normalizeVaultConfig, readFromVault, signAwsRequest, VaultError } from "../vaults.js";
import {
  clearVaultValues, encryptSecret, FRESH_MS, refreshVaultSecrets, resolveSecret, resolveSecretAsync, STALE_MS, vaultSecretStatus,
} from "../resolver.js";

type Call = { url: string; init: RequestInit };
let calls: Call[] = [];

function respond(...answers: Array<(call: Call) => Response>) {
  let next = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const call = { url: String(url), init };
    calls.push(call);
    const answer = answers[Math.min(next++, answers.length - 1)]!;
    return answer(call);
  }));
}
const jsonResponse = (body: unknown, status = 200) => () =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const header = (call: Call, name: string) => (call.init.headers as Record<string, string>)[name];
const connection = (kind: "hashicorp" | "aws" | "http", config: Record<string, unknown>, id = "vault-1") =>
  ({ id, kind, config, updated_at: "2026-12-08T00:00:00.000Z" });

beforeEach(() => { calls = []; });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("AWS request signing", () => {
  it("matches the AWS Signature Version 4 example", () => {
    const headers = signAwsRequest({
      method: "GET",
      url: "https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08",
      region: "us-east-1", service: "iam",
      headers: { Host: "iam.amazonaws.com", "Content-Type": "application/x-www-form-urlencoded; charset=utf-8" },
      body: "",
      accessKeyId: "AKIDEXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
      date: new Date("2015-08-30T12:36:00Z"),
    });
    expect(headers["X-Amz-Date"]).toBe("20150830T123600Z");
    expect(headers["Authorization"]).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request, "
      + "SignedHeaders=content-type;host;x-amz-date, "
      + "Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7",
    );
  });
});

describe("vault settings", () => {
  it("fills in HashiCorp defaults and requires a role ID for AppRole", () => {
    expect(normalizeVaultConfig("hashicorp", { address: "https://vault.test/" })).toEqual({
      address: "https://vault.test", mount: "secret", kv_version: 2, auth: "token", auth_mount: "approle",
    });
    expect(() => normalizeVaultConfig("hashicorp", { address: "https://vault.test", auth: "approle" })).toThrow("role ID");
    expect(() => normalizeVaultConfig("hashicorp", { address: "ftp://vault.test" })).toThrow(VaultError);
    expect(() => normalizeVaultConfig("hashicorp", { address: "https://user:pass@vault.test" })).toThrow("username or password");
  });

  it("checks the AWS region and access key ID", () => {
    expect(normalizeVaultConfig("aws", { region: "ap-south-1", access_key_id: "AKIAEXAMPLE123456789" }))
      .toEqual({ region: "ap-south-1", access_key_id: "AKIAEXAMPLE123456789" });
    expect(() => normalizeVaultConfig("aws", { region: "mumbai", access_key_id: "AKIAEXAMPLE123456789" })).toThrow("region");
  });

  it("needs {path} in a custom vault's URL", () => {
    expect(() => normalizeVaultConfig("http", { url: "https://vault.test/secrets" })).toThrow("{path}");
  });
});

describe("reading from HashiCorp Vault", () => {
  const config = { address: "https://vault.test", namespace: "team-a" };

  it("reads one key from a KV version 2 secret with a token", async () => {
    respond(jsonResponse({ data: { data: { api_key: "crm-key-1", region: "in" } } }));
    const value = await readFromVault(connection("hashicorp", config), "vault-token", "apps/crm", "api_key");
    expect(value).toBe("crm-key-1");
    expect(calls[0]!.url).toBe("https://vault.test/v1/secret/data/apps/crm");
    expect(header(calls[0]!, "X-Vault-Token")).toBe("vault-token");
    expect(header(calls[0]!, "X-Vault-Namespace")).toBe("team-a");
  });

  it("asks which key to use when a secret holds several, without showing values", async () => {
    respond(jsonResponse({ data: { data: { api_key: "crm-key-1", region: "in" } } }));
    const error = await readFromVault(connection("hashicorp", config), "vault-token", "apps/crm").then(() => null, (e: Error) => e);
    expect(error?.message).toBe('The secret at "apps/crm" holds several keys; choose one: api_key, region.');
    expect(error?.message).not.toContain("crm-key-1");
  });

  it("signs in with AppRole once and reuses the token", async () => {
    respond(
      jsonResponse({ auth: { client_token: "approle-token", lease_duration: 3600 } }),
      jsonResponse({ data: { data: { password: "p1" } } }),
    );
    const vault = connection("hashicorp", { address: "https://vault.test", auth: "approle", role_id: "role-1" }, "approle-vault");
    expect(await readFromVault(vault, "secret-id-1", "db/main")).toBe("p1");
    expect(await readFromVault(vault, "secret-id-1", "db/main")).toBe("p1");
    expect(calls.map(call => call.url)).toEqual([
      "https://vault.test/v1/auth/approle/login",
      "https://vault.test/v1/secret/data/db/main",
      "https://vault.test/v1/secret/data/db/main",
    ]);
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ role_id: "role-1", secret_id: "secret-id-1" });
    expect(header(calls[2]!, "X-Vault-Token")).toBe("approle-token");
  });

  it("explains refused access and rejects paths that climb out of the mount", async () => {
    respond(jsonResponse({ errors: ["permission denied"] }, 403));
    await expect(readFromVault(connection("hashicorp", config), "bad", "apps/crm", "api_key"))
      .rejects.toThrow("refused access (HTTP 403)");
    await expect(readFromVault(connection("hashicorp", config), "t", "../sys/raw", "x")).rejects.toThrow(". or ..");
  });

  it("won't call a vault that isn't on the Host Allowlist", async () => {
    respond(jsonResponse({}));
    await expect(readFromVault(connection("hashicorp", { address: "https://evil.example" }), "t", "a", "b"))
      .rejects.toThrow("Host Allowlist");
    expect(calls).toHaveLength(0);
  });
});

describe("reading from AWS Secrets Manager", () => {
  const vault = connection("aws", { region: "ap-south-1", access_key_id: "AKIAEXAMPLE123456789" });

  it("reads a key from a JSON secret with a signed request", async () => {
    respond(jsonResponse({ SecretString: JSON.stringify({ username: "svc", password: "hunter22" }) }));
    expect(await readFromVault(vault, "aws-secret", "prod/crm", "password")).toBe("hunter22");
    const call = calls[0]!;
    expect(call.url).toBe("https://secretsmanager.ap-south-1.amazonaws.com/");
    expect(header(call, "X-Amz-Target")).toBe("secretsmanager.GetSecretValue");
    expect(header(call, "Authorization")).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE123456789\/\d{8}\/ap-south-1\/secretsmanager\/aws4_request, SignedHeaders=content-type;host;x-amz-date;x-amz-target, Signature=[0-9a-f]{64}$/);
    expect(JSON.parse(String(call.init.body))).toEqual({ SecretId: "prod/crm" });
  });

  it("returns a plain-text secret whole and names AWS errors", async () => {
    respond(jsonResponse({ SecretString: "plain-value" }));
    expect(await readFromVault(vault, "aws-secret", "prod/plain")).toBe("plain-value");
    respond(jsonResponse({ __type: "ResourceNotFoundException", message: "no" }, 400));
    await expect(readFromVault(vault, "aws-secret", "prod/missing")).rejects.toThrow('has no secret "prod/missing"');
  });
});

describe("reading from any vault with an HTTP API", () => {
  it("fills the path into the URL, sends the credential and picks the value", async () => {
    respond(jsonResponse({ data: { value: "from-http" } }));
    const vault = connection("http", { url: "https://keys.vault.test/v1/{path}", header: "X-Api-Token", prefix: "", value_path: "data.value" });
    expect(await readFromVault(vault, "http-token", "team/crm key")).toBe("from-http");
    expect(calls[0]!.url).toBe("https://keys.vault.test/v1/team/crm%20key");
    expect(header(calls[0]!, "X-Api-Token")).toBe("http-token");
  });

  it("reads plain-text answers whole", async () => {
    respond(() => new Response("text-secret\n", { status: 200, headers: { "content-type": "text/plain" } }));
    const vault = connection("http", { url: "https://vault.test/{path}" });
    expect(await readFromVault(vault, null, "one")).toBe("text-secret");
    expect(header(calls[0]!, "Authorization")).toBeUndefined();
  });
});

describe("secrets read from vaults", () => {
  let secretId = "";

  beforeAll(async () => {
    await initDb();
    const db = getDb();
    const token = secretRepo.create(db, { name: "vault-token", ...encryptSecret("vault-token-value") });
    const vault = vaultConnectionRepo.create(db, {
      name: "Team vault", kind: "hashicorp", config: { address: "https://vault.test" }, credential_secret_id: token.id,
    });
    secretId = secretRepo.createFromVault(db, { name: "crm-key", vault_id: vault.id, vault_path: "apps/crm", vault_key: "api_key" }).id;
  });
  beforeEach(() => clearVaultValues());

  it("loads in the background for code that can't wait, then serves from memory", async () => {
    respond(jsonResponse({ data: { data: { api_key: "v1" } } }));
    expect(() => resolveSecret(secretId)).toThrow('Secret "crm-key" is still loading from its vault');
    await refreshVaultSecrets();
    expect(resolveSecret(secretId)).toBe("v1");
    expect(await resolveSecretAsync(secretId)).toBe("v1");
    expect(calls).toHaveLength(1);
    expect(header(calls[0]!, "X-Vault-Token")).toBe("vault-token-value");
    expect(vaultSecretStatus(secretId)).toMatchObject({ error: null });
  });

  it("reads again once the value is old, and keeps the last value through a short outage", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-08T10:00:00Z"));
    respond(jsonResponse({ data: { data: { api_key: "v1" } } }));
    expect(await resolveSecretAsync(secretId)).toBe("v1");

    vi.setSystemTime(new Date(Date.now() + FRESH_MS + 1000));
    respond(jsonResponse({ data: { data: { api_key: "v2" } } }));
    expect(await resolveSecretAsync(secretId)).toBe("v2");

    vi.setSystemTime(new Date(Date.now() + FRESH_MS + 1000));
    respond(() => { throw new TypeError("fetch failed"); });
    expect(await resolveSecretAsync(secretId)).toBe("v2");
    expect(vaultSecretStatus(secretId).error).toBe("Vault could not be reached.");

    vi.setSystemTime(new Date(Date.now() + STALE_MS));
    await expect(resolveSecretAsync(secretId)).rejects.toThrow('Secret "crm-key" could not be read from its vault: Vault could not be reached.');
  });

  it("doesn't ask a failing vault again straight away", async () => {
    respond(jsonResponse({}, 503));
    await expect(resolveSecretAsync(secretId)).rejects.toThrow("answered HTTP 503");
    await expect(resolveSecretAsync(secretId)).rejects.toThrow("answered HTTP 503");
    expect(() => resolveSecret(secretId)).toThrow("answered HTTP 503");
    expect(calls).toHaveLength(1);
  });
});
