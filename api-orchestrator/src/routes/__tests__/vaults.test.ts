import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

vi.hoisted(() => {
  process.env.DB_PATH = ":memory:";
  process.env.SECRETS_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef";
  process.env.UPSTREAM_HOST_ALLOWLIST = "vault.test,127.0.0.1";
});
vi.mock("../../auth/rbac.js", () => ({ requirePermission: () => (_req: unknown, _res: unknown, next: () => void) => next() }));

import express from "express";
import { initDb } from "../../db/client.js";
import secretsRouter from "../admin/secrets.routes.js";
import vaultsRouter from "../admin/vaults.routes.js";
import { clearVaultValues, resolveSecret } from "../../secrets/resolver.js";

const realFetch = globalThis.fetch;
let server: Server;
let base = "";
let vaultAnswers: Array<() => Response> = [];
let vaultCalls = 0;

async function call(method: string, path: string, body?: unknown) {
  const response = await realFetch(`${base}${path}`, {
    method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() as Record<string, any> };
}
const vaultJson = (body: unknown, status = 200) => () =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeAll(async () => {
  await initDb();
  const app = express();
  app.use(express.json());
  app.use("/secrets", secretsRouter);
  app.use("/vaults", vaultsRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (String(url).startsWith(base)) return realFetch(url, init);
    vaultCalls++;
    return (vaultAnswers.shift() ?? vaultJson({}, 500))();
  });
});
afterAll(() => { vi.unstubAllGlobals(); server?.close(); });
beforeEach(() => { vaultAnswers = []; vaultCalls = 0; clearVaultValues(); });

describe("vault connections and vault-backed secrets", () => {
  let tokenId = "";
  let vaultId = "";
  let secretId = "";

  it("needs a credential stored in Aplomb to open a HashiCorp vault", async () => {
    tokenId = (await call("POST", "/secrets", { name: "hc-token", value: "token-value" })).body.id;
    const missing = await call("POST", "/vaults", { name: "Team vault", kind: "hashicorp", config: { address: "https://vault.test" } });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toContain("Vault token");

    const created = await call("POST", "/vaults", { name: "Team vault", kind: "hashicorp", config: { address: "https://vault.test/" }, credential_secret_id: tokenId });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: "Team vault", kind: "hashicorp", credential_name: "hc-token", secrets_count: 0 });
    expect(created.body.config.address).toBe("https://vault.test");
    vaultId = created.body.id;

    const duplicate = await call("POST", "/vaults", { name: "team VAULT", kind: "hashicorp", config: { address: "https://vault.test" }, credential_secret_id: tokenId });
    expect(duplicate.status).toBe(409);
  });

  it("tests settings before they are saved without returning the value", async () => {
    vaultAnswers = [vaultJson({ data: { data: { api_key: "abcdefgh" } } })];
    const tested = await call("POST", "/vaults/test", {
      kind: "hashicorp", config: { address: "https://vault.test" }, credential_secret_id: tokenId, path: "apps/crm", key: "api_key",
    });
    expect(tested.status).toBe(200);
    expect(tested.body.message).toBe('Read a value of 8 characters from "apps/crm", key "api_key".');
    expect(JSON.stringify(tested.body)).not.toContain("abcdefgh");
  });

  it("adds a secret that reads from the vault, checking it first", async () => {
    vaultAnswers = [vaultJson({ errors: ["denied"] }, 403)];
    const refused = await call("POST", "/secrets", { name: "crm-key", source: "vault", vault_id: vaultId, vault_path: "apps/crm", vault_key: "api_key" });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain("refused access");

    vaultAnswers = [vaultJson({ data: { data: { api_key: "crm-value" } } })];
    const created = await call("POST", "/secrets", { name: "crm-key", source: "vault", vault_id: vaultId, vault_path: "apps/crm", vault_key: "api_key" });
    expect(created.status).toBe(201);
    secretId = created.body.id;
    expect(JSON.stringify(created.body)).not.toContain("crm-value");
  });

  it("lists where each secret is kept and serves the value from memory", async () => {
    vaultAnswers = [vaultJson({ data: { data: { api_key: "crm-value" } } })];
    await call("POST", `/secrets/${secretId}/check`);
    const list = await call("GET", "/secrets");
    const secret = list.body.results.find((s: { id: string }) => s.id === secretId);
    expect(secret).toMatchObject({ source: "vault", vault_name: "Team vault", vault_kind: "hashicorp", vault_path: "apps/crm", vault_key: "api_key", value: "••••••••" });
    expect(secret.status.loaded_at).toBeTruthy();
    expect(JSON.stringify(list.body)).not.toContain("crm-value");
    expect(resolveSecret(secretId)).toBe("crm-value");
    expect((await call("GET", "/vaults")).body.results[0].secrets_count).toBe(1);
  });

  it("changes a vault secret's path instead of rotating it", async () => {
    const rotate = await call("POST", `/secrets/${secretId}/rotate`, { value: "x" });
    expect(rotate.status).toBe(400);
    vaultAnswers = [vaultJson({ data: { data: { token: "new-value" } } })];
    const moved = await call("PATCH", `/secrets/${secretId}/vault`, { vault_path: "apps/crm-v2", vault_key: "token" });
    expect(moved.status).toBe(200);
    expect(resolveSecret(secretId)).toBe("new-value");
  });

  it("won't delete a vault in use, or the secret that opens a vault", async () => {
    expect((await call("DELETE", `/vaults/${vaultId}`)).status).toBe(409);
    const opener = await call("DELETE", `/secrets/${tokenId}`);
    expect(opener.status).toBe(409);
    expect(opener.body.error).toContain('opens the vault connection "Team vault"');
    expect((await call("DELETE", `/secrets/${secretId}`)).status).toBe(200);
    expect((await call("DELETE", `/vaults/${vaultId}`)).status).toBe(200);
    expect(vaultCalls).toBe(0);
  });

  it("refuses a vault opened by a secret from another vault", async () => {
    const http = await call("POST", "/vaults", { name: "Keys API", kind: "http", config: { url: "https://vault.test/{path}" } });
    expect(http.status).toBe(201);
    vaultAnswers = [() => new Response("inner-token", { status: 200, headers: { "content-type": "text/plain" } })];
    const fromVault = await call("POST", "/secrets", { name: "inner", source: "vault", vault_id: http.body.id, vault_path: "inner" });
    expect(fromVault.status).toBe(201);
    const chained = await call("POST", "/vaults", { name: "Chained", kind: "hashicorp", config: { address: "https://vault.test" }, credential_secret_id: fromVault.body.id });
    expect(chained.status).toBe(400);
    expect(chained.body.error).toContain("must be stored in Aplomb");
  });
});
