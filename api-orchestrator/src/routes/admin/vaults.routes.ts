import { Router, type Request, type Response } from "express";
import { randomUUID } from "crypto";
import { param } from "../../utils/params.js";
import { getDb } from "../../db/client.js";
import { requirePermission } from "../../auth/rbac.js";
import { secretRepo } from "../../db/repos/secretRepo.js";
import { VAULT_KINDS, vaultConnectionRepo, type VaultKind } from "../../db/repos/vaultConnectionRepo.js";
import { forgetVaultValues, vaultCredential } from "../../secrets/resolver.js";
import { forgetVaultSignIn, normalizeVaultConfig, readFromVault, VaultError } from "../../secrets/vaults.js";

/** Outside vault connections. Settings only: the credential is an Aplomb secret, never returned. */
const router = Router();

function present(vault: NonNullable<ReturnType<typeof vaultConnectionRepo.findById>>) {
  const db = getDb();
  const credential = vault.credential_secret_id ? secretRepo.findById(db, vault.credential_secret_id) : null;
  return {
    _id: vault.id, id: vault.id, name: vault.name, kind: vault.kind, config: vault.config,
    credential_secret_id: vault.credential_secret_id, credential_name: credential?.name ?? null,
    secrets_count: secretRepo.countUsingVault(db, vault.id),
    created_at: vault.created_at, updated_at: vault.updated_at,
  };
}

/** Checks a create or update body. Sends a 400 and returns null when it's not valid. */
function validate(req: Request, res: Response, kind: VaultKind, ownId?: string, forTest = false) {
  const body = req.body ?? {};
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 100) : "";
  if (!name && !forTest) { res.status(400).json({ error: "Enter a name for this vault connection.", code: "VALIDATION_ERROR" }); return null; }
  const clash = !forTest && vaultConnectionRepo.list(getDb()).find(vault => vault.name.toLowerCase() === name.toLowerCase() && vault.id !== ownId);
  if (clash) { res.status(409).json({ error: "A vault connection with that name already exists.", code: "DUPLICATE_VAULT" }); return null; }
  let config;
  try {
    config = normalizeVaultConfig(kind, body.config && typeof body.config === "object" ? body.config : {});
  } catch (error) {
    if (error instanceof VaultError) { res.status(400).json({ error: error.message, code: "VALIDATION_ERROR" }); return null; }
    throw error;
  }
  const credentialId = typeof body.credential_secret_id === "string" && body.credential_secret_id ? body.credential_secret_id : null;
  if (credentialId) {
    const credential = secretRepo.findById(getDb(), credentialId);
    if (!credential) { res.status(400).json({ error: "Choose the secret that opens this vault.", code: "VALIDATION_ERROR" }); return null; }
    if (credential.source !== "aplomb") {
      res.status(400).json({ error: "The secret that opens a vault must be stored in Aplomb, not in another vault.", code: "VALIDATION_ERROR" });
      return null;
    }
  } else if (kind !== "http") {
    res.status(400).json({ error: kind === "aws" ? "Choose the secret holding the AWS secret access key." : "Choose the secret holding the Vault token or AppRole secret ID.", code: "VALIDATION_ERROR" });
    return null;
  }
  return { name, config: config as Record<string, unknown>, credential_secret_id: credentialId };
}

router.get("/", requirePermission("manage:secrets"), (_req, res) => {
  const results = vaultConnectionRepo.list(getDb()).map(present);
  res.json({ count: results.length, results });
});

router.post("/", requirePermission("manage:secrets"), (req, res) => {
  const kind = req.body?.kind;
  if (!VAULT_KINDS.includes(kind)) { res.status(400).json({ error: "Choose a vault type.", code: "VALIDATION_ERROR" }); return; }
  const input = validate(req, res, kind);
  if (!input) return;
  const vault = vaultConnectionRepo.create(getDb(), { ...input, kind, created_by: req.dashboardUser?.id });
  res.status(201).json(present(vault));
});

router.put("/:id", requirePermission("manage:secrets"), (req, res) => {
  const id = param(req.params["id"]);
  const existing = vaultConnectionRepo.findById(getDb(), id);
  if (!existing) { res.status(404).json({ error: "Not found", code: "NOT_FOUND" }); return; }
  const input = validate(req, res, existing.kind, id);
  if (!input) return;
  const vault = vaultConnectionRepo.update(getDb(), id, input)!;
  forgetVaultSignIn(id);
  forgetVaultValues({ vaultId: id });
  res.json(present(vault));
});

/** Reads one path through a connection to check it works. The value is never returned. */
async function testRead(req: Request, res: Response, vault: Parameters<typeof readFromVault>[0] & { credential_secret_id: string | null }) {
  const path = typeof req.body?.path === "string" ? req.body.path.trim().slice(0, 512) : "";
  const key = typeof req.body?.key === "string" && req.body.key.trim() ? req.body.key.trim().slice(0, 256) : null;
  if (!path) { res.status(400).json({ error: "Enter a path to read as a test.", code: "VALIDATION_ERROR" }); return; }
  try {
    const value = await readFromVault(vault, vaultCredential(vault), path, key);
    res.json({ ok: true, message: `Read a value of ${value.length} characters from "${path}"${key ? `, key "${key}"` : ""}.` });
  } catch (error) {
    if (error instanceof VaultError) { res.status(400).json({ ok: false, error: error.message, code: "VAULT_READ_FAILED" }); return; }
    throw error;
  }
}

/** Test settings before they're saved. */
router.post("/test", requirePermission("manage:secrets"), async (req, res) => {
  const kind = req.body?.kind;
  if (!VAULT_KINDS.includes(kind)) { res.status(400).json({ error: "Choose a vault type.", code: "VALIDATION_ERROR" }); return; }
  const input = validate(req, res, kind, undefined, true);
  if (!input) return;
  const trial = `test-${randomUUID()}`;
  try {
    await testRead(req, res, { id: trial, kind, config: input.config, credential_secret_id: input.credential_secret_id, updated_at: new Date().toISOString() });
  } finally {
    forgetVaultSignIn(trial);
  }
});

router.post("/:id/test", requirePermission("manage:secrets"), async (req, res) => {
  const vault = vaultConnectionRepo.findById(getDb(), param(req.params["id"]));
  if (!vault) { res.status(404).json({ error: "Not found", code: "NOT_FOUND" }); return; }
  await testRead(req, res, vault);
});

router.delete("/:id", requirePermission("manage:secrets"), (req, res) => {
  const id = param(req.params["id"]);
  const using = secretRepo.countUsingVault(getDb(), id);
  if (using) {
    res.status(409).json({ error: `${using} secret${using === 1 ? " reads" : "s read"} from this vault. Delete or move ${using === 1 ? "it" : "them"} first.`, code: "VAULT_IN_USE" });
    return;
  }
  vaultConnectionRepo.delete(getDb(), id);
  forgetVaultSignIn(id);
  res.json({ success: true });
});

export default router;
