import { eq } from "drizzle-orm";
import { randomUUID } from "crypto";
import { vault_connections } from "../schema.js";
import type { DrizzleDb } from "./types.js";

export const VAULT_KINDS = ["hashicorp", "aws", "http"] as const;
export type VaultKind = typeof VAULT_KINDS[number];

export type VaultConnectionInput = {
  name: string;
  kind: VaultKind;
  config: Record<string, unknown>;
  credential_secret_id?: string | null;
  created_by?: string;
};

const now = () => new Date().toISOString();

function parse(row: typeof vault_connections.$inferSelect) {
  let config: Record<string, unknown> = {};
  try { config = JSON.parse(row.config) as Record<string, unknown>; } catch { /* keep empty */ }
  return { ...row, kind: row.kind as VaultKind, config, _id: row.id };
}
export type StoredVaultConnection = ReturnType<typeof parse>;

export const vaultConnectionRepo = {
  create(db: DrizzleDb, input: VaultConnectionInput) {
    const id = randomUUID();
    db.insert(vault_connections).values({
      id,
      name: input.name.trim(),
      kind: input.kind,
      config: JSON.stringify(input.config),
      credential_secret_id: input.credential_secret_id ?? null,
      created_by: input.created_by ?? null,
      created_at: now(),
      updated_at: now(),
    }).run();
    return this.findById(db, id)!;
  },

  update(db: DrizzleDb, id: string, input: Omit<VaultConnectionInput, "created_by" | "kind">) {
    db.update(vault_connections).set({
      name: input.name.trim(),
      config: JSON.stringify(input.config),
      credential_secret_id: input.credential_secret_id ?? null,
      updated_at: now(),
    }).where(eq(vault_connections.id, id)).run();
    return this.findById(db, id);
  },

  findById(db: DrizzleDb, id: string) {
    const row = db.select().from(vault_connections).where(eq(vault_connections.id, id)).get();
    return row ? parse(row) : null;
  },

  list(db: DrizzleDb) {
    return db.select().from(vault_connections).all().map(parse);
  },

  /** Whether any connection opens with this Aplomb secret. */
  usesCredential(db: DrizzleDb, secretId: string) {
    return db.select({ id: vault_connections.id }).from(vault_connections)
      .where(eq(vault_connections.credential_secret_id, secretId)).all().length > 0;
  },

  delete(db: DrizzleDb, id: string) {
    db.delete(vault_connections).where(eq(vault_connections.id, id)).run();
  },
};
