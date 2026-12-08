import { createDecipheriv, createCipheriv, randomBytes } from "crypto";
import { getDb } from "../db/client.js";
import { secretRepo } from "../db/repos/secretRepo.js";
import { vaultConnectionRepo, type StoredVaultConnection } from "../db/repos/vaultConnectionRepo.js";
import { config } from "../config/appConfig.js";
import { readFromVault, VaultError } from "./vaults.js";

function getKey(): Buffer {
  const keyEnv = config.secrets.encryptionKey;
  if (keyEnv.length !== config.secrets.keyLengthRequired) {
    throw new Error(`SECRETS_ENCRYPTION_KEY must be exactly ${config.secrets.keyLengthRequired} ASCII characters`);
  }
  return Buffer.from(keyEnv, "utf8");
}

// ── Vault-backed values: kept in memory only ─────────────────────────────────
// A value read from a vault is reused for FRESH_MS, then read again. If the
// vault can't be reached, the last value keeps working for up to STALE_MS so a
// short outage doesn't stop agents. Nothing read from a vault is written to disk.

export const FRESH_MS = 5 * 60_000;
export const STALE_MS = 60 * 60_000;
const RETRY_MS = 30_000;

type Secret = NonNullable<ReturnType<typeof secretRepo.findById>>;
const values = new Map<string, { value: string; at: number }>();
const failures = new Map<string, { message: string; at: number }>();
const loading = new Map<string, Promise<string>>();

/** The plaintext that opens a vault connection: always an Aplomb-stored secret. */
export function vaultCredential(connection: Pick<StoredVaultConnection, "credential_secret_id">): string | null {
  if (!connection.credential_secret_id) return null;
  const secret = secretRepo.findById(getDb(), connection.credential_secret_id);
  if (!secret) throw new VaultError("The secret that opens this vault was deleted.");
  if (secret.source !== "aplomb") throw new VaultError("A vault must be opened with a secret stored in Aplomb.");
  return decryptRaw(secret.ciphertext, secret.iv, secret.auth_tag);
}

function fetchFromVault(secret: Secret): Promise<string> {
  const running = loading.get(secret.id);
  if (running) return running;
  const task = (async () => {
    const connection = secret.vault_id ? vaultConnectionRepo.findById(getDb(), secret.vault_id) : null;
    if (!connection) throw new VaultError("Its vault connection was deleted.");
    const value = await readFromVault(connection, vaultCredential(connection), secret.vault_path ?? "", secret.vault_key);
    values.set(secret.id, { value, at: Date.now() });
    failures.delete(secret.id);
    return value;
  })();
  loading.set(secret.id, task);
  task.catch(error => {
    failures.set(secret.id, { message: error instanceof Error ? error.message : String(error), at: Date.now() });
  }).finally(() => loading.delete(secret.id));
  return task;
}

/** A vault that just failed isn't asked again for RETRY_MS. */
function recentlyFailed(failure: { at: number } | undefined) {
  return Boolean(failure && Date.now() - failure.at < RETRY_MS);
}

function cannotRead(secret: Secret, reason: string) {
  return new Error(`Secret "${secret.name}" could not be read from its vault: ${reason}`);
}

function findSecret(secretRef: string): Secret {
  const secret = secretRepo.findById(getDb(), secretRef);
  if (!secret) throw new Error(`Secret not found: ${secretRef}`);
  return secret;
}

/**
 * The plaintext of a secret, for code that can't wait. Vault-backed secrets are
 * served from memory (warmed at start-up and refreshed in the background); a
 * value that isn't loaded yet throws and starts loading it.
 */
export function resolveSecret(secretRef: string): string {
  const secret = findSecret(secretRef);
  if (secret.source !== "vault") return decryptRaw(secret.ciphertext, secret.iv, secret.auth_tag);
  const cached = values.get(secret.id);
  const age = cached ? Date.now() - cached.at : Infinity;
  const failure = failures.get(secret.id);
  if (age >= FRESH_MS && !recentlyFailed(failure)) void fetchFromVault(secret).catch(() => undefined);
  if (cached && age < STALE_MS) return cached.value;
  if (failure) throw cannotRead(secret, failure.message);
  throw new Error(`Secret "${secret.name}" is still loading from its vault. Try again in a moment.`);
}

/** The plaintext of a secret, reading its vault now if the value in memory is old. */
export async function resolveSecretAsync(secretRef: string): Promise<string> {
  const secret = findSecret(secretRef);
  if (secret.source !== "vault") return decryptRaw(secret.ciphertext, secret.iv, secret.auth_tag);
  const cached = values.get(secret.id);
  if (cached && Date.now() - cached.at < FRESH_MS) return cached.value;
  const failure = failures.get(secret.id);
  if (recentlyFailed(failure)) {
    if (cached && Date.now() - cached.at < STALE_MS) return cached.value;
    throw cannotRead(secret, failure!.message);
  }
  try {
    return await fetchFromVault(secret);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (cached && Date.now() - cached.at < STALE_MS) {
      console.warn(`[secrets] Using the last value of "${secret.name}": ${reason}`);
      return cached.value;
    }
    throw cannotRead(secret, reason);
  }
}

/** Keep a value just read and checked (when a vault-backed secret is saved). */
export function rememberVaultValue(secretId: string, value: string) {
  values.set(secretId, { value, at: Date.now() });
  failures.delete(secretId);
}

/** Drop what's in memory for one secret, or for every secret from one vault. */
export function forgetVaultValues(filter: { secretId?: string; vaultId?: string }) {
  const ids = filter.secretId ? [filter.secretId]
    : secretRepo.listFromVaults(getDb()).filter(secret => secret.vault_id === filter.vaultId).map(secret => secret.id);
  for (const id of ids) { values.delete(id); failures.delete(id); }
}

/** When each vault-backed secret was last read, and the last error if any. */
export function vaultSecretStatus(secretId: string) {
  const value = values.get(secretId);
  const failure = failures.get(secretId);
  return {
    loaded_at: value ? new Date(value.at).toISOString() : null,
    error: failure && (!value || failure.at > value.at) ? failure.message : null,
  };
}

/** Read every vault-backed secret whose value is missing or getting old. */
export async function refreshVaultSecrets() {
  const secrets = secretRepo.listFromVaults(getDb());
  const present = new Set(secrets.map(secret => secret.id));
  for (const id of values.keys()) if (!present.has(id)) values.delete(id);
  for (const id of failures.keys()) if (!present.has(id)) failures.delete(id);
  const now = Date.now();
  const due = secrets.filter(secret => {
    const value = values.get(secret.id);
    if (recentlyFailed(failures.get(secret.id))) return false;
    return !value || now - value.at >= FRESH_MS - 60_000;
  });
  await Promise.allSettled(due.map(fetchFromVault));
}

let timer: NodeJS.Timeout | null = null;

/** Warm vault-backed secrets at start-up (waiting at most `waitMs`), then keep them fresh. */
export async function startVaultRefresh(waitMs = 10_000) {
  if (timer) return;
  timer = setInterval(() => { void refreshVaultSecrets().catch(() => undefined); }, 60_000);
  timer.unref();
  await Promise.race([
    refreshVaultSecrets().catch(error => console.warn(`[secrets] Vault warm-up failed: ${error instanceof Error ? error.message : error}`)),
    new Promise(resolve => setTimeout(resolve, waitMs).unref()),
  ]);
}

export function stopVaultRefresh() {
  if (timer) clearInterval(timer);
  timer = null;
}

/** For tests: forget everything held in memory. */
export function clearVaultValues() {
  values.clear(); failures.clear(); loading.clear();
}

// ── Aplomb-stored values ─────────────────────────────────────────────────────

/** AES-256-GCM decrypt of raw stored parts (used for TOTP secrets on user rows). */
export function decryptRaw(ciphertext: string, iv: string, authTag: string): string {
  const key = getKey();
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(authTag, "base64"));
  const plaintext = Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64")), decipher.final()]);
  return plaintext.toString("utf8");
}

export function encryptSecret(plaintext: string): { ciphertext: string; iv: string; auth_tag: string } {
  const key = getKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    ciphertext: encrypted.toString("base64"),
    iv: iv.toString("base64"),
    auth_tag: authTag.toString("base64"),
  };
}
