import { and, desc, eq, getTableColumns, lt, sql } from "drizzle-orm";
import { getDb } from "../db/client.js";
import { gateway_logs, logging_policy } from "../db/schema.js";

export const CATEGORIES = ["api", "agent", "tool", "authentication", "model", "upstream", "relay", "system"] as const;
export const DIRECTIONS = ["inbound", "outbound", "internal"] as const;
export const MODES = ["off", "metadata", "request", "response", "full"] as const;
export type Category = typeof CATEGORIES[number];
export type Direction = typeof DIRECTIONS[number];
type Mode = typeof MODES[number];
type RuleSet = {
  id: string;
  name: string;
  enabled: boolean;
  target_prefix: string;
  categories: Partial<Record<Category, Mode>>;
  directions: Direction[];
};
type Policy = {
  enabled: boolean;
  retention_days: number;
  max_body_kb: number;
  rules: RuleSet[];
};
type LogEntry = typeof gateway_logs.$inferInsert;

const defaultRule: RuleSet = {
  id: "default", name: "Default capture", enabled: true, target_prefix: "",
  categories: { api: "metadata", agent: "metadata", tool: "metadata", authentication: "metadata",
    model: "metadata", upstream: "metadata", relay: "metadata", system: "metadata" },
  directions: [...DIRECTIONS],
};
const defaultPolicy: Policy = { enabled: false, retention_days: 7, max_body_kb: 16, rules: [defaultRule] };
let cached: { policy: Policy; expiresAt: number } | undefined;
let writes = 0;
const maxEntries = 100_000;

function isEnum<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === "string" && values.some(entry => entry === value);
}

export function isRuleId(value: unknown): value is string {
  return typeof value === "string" && /^[\w-]{1,64}$/.test(value);
}

function parseRule(value: unknown): RuleSet | undefined {
  if (!value || typeof value !== "object") return;
  const rule = value as RuleSet;
  if (!isRuleId(rule.id) || typeof rule.name !== "string" || !rule.name.trim() || rule.name.trim().length > 80
    || typeof rule.enabled !== "boolean" || typeof rule.target_prefix !== "string" || rule.target_prefix.length > 500
    || /[?#\x00-\x1f\x7f]/.test(rule.target_prefix)
    || !Array.isArray(rule.directions) || !rule.directions.every(direction => isEnum(DIRECTIONS, direction))
    || !rule.categories || typeof rule.categories !== "object" || Array.isArray(rule.categories)) return;
  const categories: RuleSet["categories"] = {};
  for (const category of CATEGORIES) {
    const mode = rule.categories[category];
    if (mode === undefined) continue;
    if (!isEnum(MODES, mode)) return;
    const metadataOnly = category === "authentication" || category === "system";
    categories[category] = metadataOnly && mode !== "off" ? "metadata" : mode;
  }
  return { id: rule.id, name: rule.name.trim(), enabled: rule.enabled, target_prefix: rule.target_prefix.trim(),
    categories, directions: [...new Set(rule.directions)] };
}

export function parsePolicy(value: unknown): Policy | undefined {
  if (!value || typeof value !== "object") return;
  const p = value as Policy & { categories?: unknown; directions?: unknown };
  if (typeof p.enabled !== "boolean" || !Number.isInteger(p.retention_days) || p.retention_days < 1 || p.retention_days > 30
    || ![4, 16, 64].includes(p.max_body_kb)) return;

  // Convert an existing single policy to one rule set when it is read.
  const entries = p.rules === undefined ? [{ ...defaultRule, directions: p.directions, categories: p.categories }] : p.rules;
  if (!Array.isArray(entries) || entries.length > 50) return;
  const rules: RuleSet[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const entry of entries) {
    const rule = parseRule(entry);
    if (!rule || ids.has(rule.id) || names.has(rule.name.toLowerCase())) return;
    ids.add(rule.id);
    names.add(rule.name.toLowerCase());
    rules.push(rule);
  }
  return { enabled: p.enabled, retention_days: p.retention_days, max_body_kb: p.max_body_kb, rules };
}

export function matchingRule(policy: Policy, category: Category, direction: Direction, target: string) {
  if (!policy.enabled) return;
  return policy.rules.find(rule => rule.enabled && rule.categories[category] !== undefined
    && rule.directions.includes(direction) && target.startsWith(rule.target_prefix));
}

function currentPolicy() {
  if (cached && cached.expiresAt > Date.now()) return cached.policy;
  const row = getDb().select().from(logging_policy).where(eq(logging_policy.id, 1)).get();
  const policy = (row && parsePolicy(JSON.parse(row.settings))) || defaultPolicy;
  cached = { policy, expiresAt: Date.now() + 5000 };
  return policy;
}

function cutoff(policy: Policy) {
  return new Date(Date.now() - policy.retention_days * 86_400_000).toISOString();
}

export const loggingStore = {
  policy: currentPolicy,
  save(policy: Policy) {
    const settings = JSON.stringify(policy);
    getDb().insert(logging_policy).values({ id: 1, settings })
      .onConflictDoUpdate({ target: logging_policy.id, set: { settings } }).run();
    cached = { policy, expiresAt: Date.now() + 5000 };
  },
  write(entry: LogEntry) {
    getDb().insert(gateway_logs).values(entry).run();
    if (++writes % 250 === 0) this.purge();
  },
  purge() {
    const db = getDb();
    db.delete(gateway_logs).where(lt(gateway_logs.started_at, cutoff(currentPolicy()))).run();
    db.run(sql`DELETE FROM gateway_logs WHERE (started_at, id) < (
      SELECT started_at, id FROM gateway_logs ORDER BY started_at DESC, id DESC LIMIT 1 OFFSET ${maxEntries - 1}
    )`);
  },
  list(filter: { category?: Category; direction?: Direction; requestId?: string; ruleId?: string; query?: string; failed?: boolean; withBody?: boolean; page: number }) {
    const { category, direction, requestId, ruleId, query, failed, page } = filter;
    const like = query && "%" + query.toLowerCase().replace(/[\\%_]/g, "\\$&") + "%";
    const { detail: _detail, ...columns } = getTableColumns(gateway_logs);
    const requestBody = sql<number>`json_type(${gateway_logs.detail}, '$.request.value') IS NOT NULL`;
    const responseBody = sql<number>`json_type(${gateway_logs.detail}, '$.response.value') IS NOT NULL`;
    const rows = getDb().select({ ...columns, has_request_body: requestBody, has_response_body: responseBody }).from(gateway_logs).where(and(
      sql`${gateway_logs.started_at} >= ${cutoff(currentPolicy())}`,
      category && eq(gateway_logs.category, category), direction && eq(gateway_logs.direction, direction),
      requestId ? eq(gateway_logs.request_id, requestId) : undefined,
      ruleId ? eq(gateway_logs.rule_id, ruleId) : undefined,
      failed ? sql`${gateway_logs.outcome} != 'ok'` : undefined,
      filter.withBody ? sql`(${requestBody} OR ${responseBody})` : undefined,
      like ? sql`lower(${gateway_logs.target}) LIKE ${like} ESCAPE char(92)` : undefined,
    )).orderBy(desc(gateway_logs.started_at), desc(gateway_logs.id)).limit(51).offset((page - 1) * 50).all();
    return { rows: rows.slice(0, 50), has_more: rows.length > 50 };
  },
  detail(id: string) {
    const row = getDb().select().from(gateway_logs).where(and(eq(gateway_logs.id, id),
      sql`${gateway_logs.started_at} >= ${cutoff(currentPolicy())}`,
    )).get();
    return row && { ...row, detail: JSON.parse(row.detail) };
  },
};
