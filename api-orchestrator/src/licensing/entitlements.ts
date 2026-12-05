import { readFileSync } from "node:fs";
import { eq, and, sql } from "drizzle-orm";
import { compactVerify, importSPKI } from "jose";
import { config } from "../config/appConfig.js";
import { getDb } from "../db/client.js";
import { organizationRepo } from "../db/repos/organizationRepo.js";
import type { DrizzleDb } from "../db/repos/types.js";
import { installation_license, monthly_usage } from "../db/schema.js";

export const FEATURES = ["agent_chat", "browser_voice", "telephony"] as const;
export const METERS = ["gateway_requests", "agent_turns", "browser_voice_minutes", "telephony_minutes"] as const;
export type Feature = typeof FEATURES[number];
export type Meter = typeof METERS[number];

interface License {
  id: string;
  plan: string;
  expires: number;
  graceUntil: number;
  features: Set<Feature>;
  gatewayEnabled: boolean;
  limits: Partial<Record<Meter, number>>;
}

let license: License | null = null;
let invalidStoredLicense = false;

function publicKey() {
  return config.licensing.publicKeyFile
    ? readFileSync(config.licensing.publicKeyFile, "utf8")
    : config.licensing.publicKey.replace(/\\n/g, "\n");
}

async function verifyLicense(token: string, installationId: string): Promise<License> {
  const pem = publicKey();
  if (!pem) throw new Error("Configure the installation’s license public key first.");
  if (token.length > 15000) throw new Error("The signed license is too large.");
  let claims: Record<string, unknown>;
  try {
    const key = await importSPKI(pem, "RS256");
    const { payload } = await compactVerify(token, key, { algorithms: ["RS256"] });
    const decoded: unknown = JSON.parse(Buffer.from(payload).toString("utf8"));
    if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) throw new Error("Invalid claims");
    claims = decoded as Record<string, unknown>;
  } catch {
    throw new Error("The license signature or format is invalid.");
  }

  const { iss, aud, sub, jti, exp: expires, nbf, plan, features, limits, grace_until, gateway_enabled } = claims;
  const graceUntil = grace_until ?? expires;
  const now = Math.floor(Date.now() / 1000);
  if (iss !== "aplomb-licensing" || aud !== "aplomb-self-hosted" || sub !== installationId
    || typeof jti !== "string" || !jti || typeof plan !== "string" || !plan
    || typeof expires !== "number" || !Number.isSafeInteger(expires) || expires > 253402300799
    || typeof graceUntil !== "number" || !Number.isSafeInteger(graceUntil) || graceUntil < expires || graceUntil > 253402300799
    || (nbf !== undefined && (typeof nbf !== "number" || !Number.isSafeInteger(nbf) || nbf > now || nbf >= expires))
    || (gateway_enabled !== undefined && typeof gateway_enabled !== "boolean")
    || !Array.isArray(features) || features.some(feature => !FEATURES.includes(feature as Feature))
    || !limits || typeof limits !== "object" || Array.isArray(limits)) {
    throw new Error("The license claims are invalid or belong to a different installation.");
  }
  const validatedLimits: License["limits"] = {};
  for (const [name, value] of Object.entries(limits)) {
    if (!METERS.includes(name as Meter) || typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
      throw new Error("The license contains an invalid usage limit.");
    }
    validatedLimits[name as Meter] = value;
  }
  return { id: jti, plan, expires, graceUntil, features: new Set(features as Feature[]), gatewayEnabled: gateway_enabled !== false, limits: validatedLimits };
}

export async function loadInstallationLicense() {
  const row = getDb().select().from(installation_license).get();
  license = null;
  invalidStoredLicense = false;
  if (!row) return;
  const installation = organizationRepo.get(getDb());
  if (!installation) return;
  try { license = await verifyLicense(row.token, installation.id); }
  catch {
    invalidStoredLicense = true;
    console.error("[license] Stored license could not be verified");
  }
}

export async function importInstallationLicense(token: string) {
  const db = getDb();
  const installation = organizationRepo.get(db);
  if (!installation) throw new Error("Installation is unavailable.");
  const verified = await verifyLicense(token, installation.id);
  if (verified.expires <= Math.floor(Date.now() / 1000)) throw new Error("The license has expired.");
  db.insert(installation_license).values({ id: installation.id, token })
    .onConflictDoUpdate({ target: installation_license.id, set: { token } }).run();
  license = verified;
  invalidStoredLicense = false;
  return licenseStatus();
}

export function allowsGateway() { return license?.gatewayEnabled ?? true; }

export function allowsFeature(feature: Feature, use: "runtime" | "publish" = "runtime") {
  if (!license?.features.has(feature)) return false;
  return use === "runtime" || Math.floor(Date.now() / 1000) < license.graceUntil;
}

export function allowsAgents(use: "runtime" | "publish" = "runtime") {
  return allowsFeature("agent_chat", use) || allowsFeature("browser_voice", use);
}

export const usagePeriod = (epoch = Date.now()) => new Date(epoch).toISOString().slice(0, 7);

export function meterUsage(db: Pick<DrizzleDb, "insert">, meter: Meter, units = 1, period = usagePeriod()) {
  const limit = license?.limits[meter] ?? Number.MAX_SAFE_INTEGER;
  if (units > limit) return false;
  const usage = db.insert(monthly_usage).values({ period, meter, units }).onConflictDoUpdate({
    target: [monthly_usage.period, monthly_usage.meter],
    set: { units: sql`${monthly_usage.units} + ${units}` },
    setWhere: sql`${monthly_usage.units} <= ${limit - units}`,
  }).returning({ units: monthly_usage.units }).get();
  return Boolean(usage);
}

function issuerUrl() {
  try {
    const url = new URL(config.licensing.issuerUrl);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export function licenseStatus() {
  const db = getDb();
  const period = usagePeriod();
  const now = Math.floor(Date.now() / 1000);
  const status = license
    ? (now < license.expires ? "active" : now < license.graceUntil ? "grace" : "expired")
    : (invalidStoredLicense ? "invalid" : "unlicensed");
  return {
    installation_id: organizationRepo.get(db)?.id ?? null,
    status,
    plan: license?.plan ?? null,
    features: [...(license?.features ?? [])],
    gateway_enabled: allowsGateway(),
    issuer_url: issuerUrl(),
    expires_at: license ? new Date(license.expires * 1000).toISOString() : null,
    grace_until: license ? new Date(license.graceUntil * 1000).toISOString() : null,
    publish_allowed: status === "active" || status === "grace",
    usage: METERS.map(meter => ({
      meter, period, limit: license?.limits[meter] ?? null,
      units: db.select({ units: monthly_usage.units }).from(monthly_usage)
        .where(and(eq(monthly_usage.period, period), eq(monthly_usage.meter, meter))).get()?.units ?? 0,
    })),
  };
}
