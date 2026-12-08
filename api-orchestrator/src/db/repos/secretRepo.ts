import { eq } from "drizzle-orm";
import { randomUUID } from "crypto";
import { secrets } from "../schema.js";
import type { DrizzleDb } from "./types.js";

export type CreateSecretInput = {
  name: string;
  description?: string;
  ciphertext: string;
  iv: string;
  auth_tag: string;
  created_by?: string;
};

/** A secret whose value lives in an outside vault rather than in Aplomb. */
export type VaultSecretInput = {
  name: string;
  description?: string;
  vault_id: string;
  vault_path: string;
  vault_key?: string | null;
  created_by?: string;
};

const now = () => new Date().toISOString();

// Fields returned in list — no ciphertext exposed
const SAFE_FIELDS = {
  id: secrets.id, name: secrets.name, description: secrets.description,
  created_by: secrets.created_by, rotated_at: secrets.rotated_at,
  last_used_at: secrets.last_used_at, created_at: secrets.created_at,
  source: secrets.source, vault_id: secrets.vault_id, vault_path: secrets.vault_path, vault_key: secrets.vault_key,
};

function withId<T extends { id: string }>(row: T) { return { ...row, _id: row.id }; }

export const secretRepo = {
  create(db: DrizzleDb, input: CreateSecretInput) {
    const id = randomUUID();
    db.insert(secrets).values({
      id,
      name: input.name.trim(),
      description: input.description ?? "",
      ciphertext: input.ciphertext,
      iv: input.iv,
      auth_tag: input.auth_tag,
      created_by: input.created_by ?? null,
      created_at: now(),
    }).run();
    return withId(db.select().from(secrets).where(eq(secrets.id, id)).get()!);
  },

  createFromVault(db: DrizzleDb, input: VaultSecretInput) {
    const id = randomUUID();
    db.insert(secrets).values({
      id,
      name: input.name.trim(),
      description: input.description ?? "",
      ciphertext: "", iv: "", auth_tag: "",
      source: "vault",
      vault_id: input.vault_id,
      vault_path: input.vault_path.trim(),
      vault_key: input.vault_key?.trim() || null,
      created_by: input.created_by ?? null,
      created_at: now(),
    }).run();
    return withId(db.select().from(secrets).where(eq(secrets.id, id)).get()!);
  },

  /** Point a vault-backed secret at a different path or key. */
  updateVaultRef(db: DrizzleDb, id: string, ref: { vault_path: string; vault_key?: string | null; description?: string }) {
    db.update(secrets).set({
      vault_path: ref.vault_path.trim(),
      vault_key: ref.vault_key?.trim() || null,
      ...(ref.description === undefined ? {} : { description: ref.description }),
      rotated_at: now(),
    }).where(eq(secrets.id, id)).run();
  },

  /** Every vault-backed secret (all fields), for warming the cache. */
  listFromVaults(db: DrizzleDb) {
    return db.select().from(secrets).where(eq(secrets.source, "vault")).all().map(withId);
  },

  countUsingVault(db: DrizzleDb, vaultId: string) {
    return db.select({ id: secrets.id }).from(secrets).where(eq(secrets.vault_id, vaultId)).all().length;
  },

  findById(db: DrizzleDb, id: string) {
    const row = db.select().from(secrets).where(eq(secrets.id, id)).get();
    return row ? withId(row) : null;
  },

  findByName(db: DrizzleDb, name: string) {
    const row = db.select().from(secrets).where(eq(secrets.name, name.trim())).get();
    return row ? withId(row) : null;
  },

  list(db: DrizzleDb) {
    return db.select(SAFE_FIELDS).from(secrets).all().map(r => ({ ...r, _id: r.id }));
  },

  rotate(db: DrizzleDb, id: string, data: { ciphertext: string; iv: string; auth_tag: string }) {
    db.update(secrets).set({ ...data, rotated_at: now() }).where(eq(secrets.id, id)).run();
  },

  touchLastUsed(db: DrizzleDb, id: string) {
    db.update(secrets).set({ last_used_at: now() }).where(eq(secrets.id, id)).run();
  },

  delete(db: DrizzleDb, id: string) {
    db.delete(secrets).where(eq(secrets.id, id)).run();
  },
};
