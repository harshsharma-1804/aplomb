import { param } from "../../utils/params.js";
import { Router, type Response } from "express";
import { getDb } from "../../db/client.js";
import { secretRepo } from "../../db/repos/secretRepo.js";
import { vaultConnectionRepo } from "../../db/repos/vaultConnectionRepo.js";
import { requirePermission } from "../../auth/rbac.js";
import { encryptSecret, forgetVaultValues, rememberVaultValue, vaultCredential, vaultSecretStatus } from "../../secrets/resolver.js";
import { readFromVault, VaultError } from "../../secrets/vaults.js";

const MASKED = "••••••••";
const router = Router();

const text = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";

/** Reads a vault reference once to prove it works. Returns the value, or sends a 400 and returns null. */
async function readVaultRef(res: Response, vaultId: string, path: string, key: string | null) {
  const connection = vaultConnectionRepo.findById(getDb(), vaultId);
  if (!connection) { res.status(400).json({ error: "Choose a vault connection.", code: "VALIDATION_ERROR" }); return null; }
  if (!path) { res.status(400).json({ error: "Enter the secret's path in the vault.", code: "VALIDATION_ERROR" }); return null; }
  try {
    return await readFromVault(connection, vaultCredential(connection), path, key);
  } catch (error) {
    if (error instanceof VaultError) { res.status(400).json({ error: error.message, code: "VAULT_READ_FAILED" }); return null; }
    throw error;
  }
}

router.get("/", requirePermission("manage:secrets"), (_req, res) => {
  const db = getDb();
  const vaults = new Map(vaultConnectionRepo.list(db).map(vault => [vault.id, vault]));
  const list = secretRepo.list(db).map(secret => ({
    ...secret,
    value: MASKED,
    ...(secret.source === "vault" ? {
      vault_name: vaults.get(secret.vault_id ?? "")?.name ?? null,
      vault_kind: vaults.get(secret.vault_id ?? "")?.kind ?? null,
      status: vaultSecretStatus(secret.id),
    } : {}),
  }));
  res.json({ count: list.length, results: list });
});

router.post("/", requirePermission("manage:secrets"), async (req, res) => {
  const { name, description, value, source } = req.body ?? {};
  if (source === "vault") {
    const secretName = text(name, 120);
    if (!secretName) { res.status(400).json({ error: "name is required", code: "VALIDATION_ERROR" }); return; }
    if (secretRepo.findByName(getDb(), secretName)) { res.status(409).json({ error: "Secret name already exists", code: "DUPLICATE_SECRET" }); return; }
    const vaultId = text(req.body.vault_id, 64);
    const path = text(req.body.vault_path, 512);
    const key = text(req.body.vault_key, 256) || null;
    const read = await readVaultRef(res, vaultId, path, key);
    if (read === null) return;
    const secret = secretRepo.createFromVault(getDb(), {
      name: secretName, description: text(description, 500), vault_id: vaultId, vault_path: path, vault_key: key,
      created_by: req.dashboardUser?.id,
    });
    rememberVaultValue(secret.id, read);
    res.status(201).json({ id: secret.id, name: secret.name, description: secret.description, source: "vault", value: MASKED });
    return;
  }
  if (!name || !value) { res.status(400).json({ error: "name and value are required", code: "VALIDATION_ERROR" }); return; }
  try {
    const encrypted = encryptSecret(value);
    const secret = secretRepo.create(getDb(), { name, description: description ?? "", ...encrypted, created_by: req.dashboardUser?.id });
    res.status(201).json({ id: secret.id, name: secret.name, description: secret.description, value: MASKED });
  } catch (err: any) {
    if (err.message?.includes("UNIQUE")) { res.status(409).json({ error: "Secret name already exists", code: "DUPLICATE_SECRET" }); return; }
    res.status(500).json({ error: "Internal server error", code: "INTERNAL_ERROR" });
  }
});

router.post("/:id/rotate", requirePermission("manage:secrets"), (req, res) => {
  const { value } = req.body ?? {};
  if (!value) { res.status(400).json({ error: "value is required", code: "VALIDATION_ERROR" }); return; }
  const secret = secretRepo.findById(getDb(), param(param(req.params["id"])));
  if (!secret) { res.status(404).json({ error: "Not found", code: "NOT_FOUND" }); return; }
  if (secret.source === "vault") {
    res.status(400).json({ error: "This secret is read from a vault. Change it in the vault, or point it at another path.", code: "VAULT_SECRET" });
    return;
  }
  const encrypted = encryptSecret(value);
  secretRepo.rotate(getDb(), param(param(req.params["id"])), encrypted);
  const updated = secretRepo.findById(getDb(), param(param(req.params["id"])))!;
  res.json({ id: updated.id, name: updated.name, rotated_at: updated.rotated_at, value: MASKED });
});

/** Point a vault-backed secret at another path or key. */
router.patch("/:id/vault", requirePermission("manage:secrets"), async (req, res) => {
  const id = param(req.params["id"]);
  const secret = secretRepo.findById(getDb(), id);
  if (!secret) { res.status(404).json({ error: "Not found", code: "NOT_FOUND" }); return; }
  if (secret.source !== "vault") { res.status(400).json({ error: "This secret is stored in Aplomb.", code: "VALIDATION_ERROR" }); return; }
  const path = text(req.body?.vault_path, 512);
  const key = text(req.body?.vault_key, 256) || null;
  const read = await readVaultRef(res, secret.vault_id ?? "", path, key);
  if (read === null) return;
  secretRepo.updateVaultRef(getDb(), id, {
    vault_path: path, vault_key: key,
    ...(typeof req.body?.description === "string" ? { description: text(req.body.description, 500) } : {}),
  });
  rememberVaultValue(id, read);
  res.json({ id, value: MASKED, status: vaultSecretStatus(id) });
});

/** Read a vault-backed secret again now, to check it still works. */
router.post("/:id/check", requirePermission("manage:secrets"), async (req, res) => {
  const id = param(req.params["id"]);
  const secret = secretRepo.findById(getDb(), id);
  if (!secret) { res.status(404).json({ error: "Not found", code: "NOT_FOUND" }); return; }
  if (secret.source !== "vault") { res.json({ ok: true, status: null }); return; }
  const read = await readVaultRef(res, secret.vault_id ?? "", secret.vault_path ?? "", secret.vault_key);
  if (read === null) return;
  rememberVaultValue(id, read);
  res.json({ ok: true, status: vaultSecretStatus(id) });
});

router.delete("/:id", requirePermission("manage:secrets"), (req, res) => {
  const id = param(param(req.params["id"]));
  const opener = vaultConnectionRepo.list(getDb()).find(vault => vault.credential_secret_id === id);
  if (opener) {
    res.status(409).json({ error: `This secret opens the vault connection "${opener.name}". Change or delete that connection first.`, code: "SECRET_IN_USE" });
    return;
  }
  secretRepo.delete(getDb(), id);
  forgetVaultValues({ secretId: id });
  res.json({ success: true });
});

export default router;
