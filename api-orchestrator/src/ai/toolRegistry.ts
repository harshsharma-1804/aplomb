import { getDb } from "../db/client.js";
import { agentRegistryRepo } from "../db/repos/agentRegistryRepo.js";
import { appRepo } from "../db/repos/appRepo.js";
import { endpointRepo } from "../db/repos/endpointRepo.js";
import type { ISchemaField } from "../runtime/inputValidator.js";
import type { AppPermissionsMap } from "../db/repos/aiBotRepo.js";

// Backend ISchemaField lacks item_type (frontend-only field) — the DB JSON
// blob may still carry it, so read it defensively here.
type RegistryField = ISchemaField & { item_type?: string };

/**
 * Converts the orchestrator's AI-exposed endpoints into LLM/MCP tool
 * definitions. JSON Schema is derived from the endpoint's existing
 * path_params, query_params and request.input_schema.
 */

export interface ToolDef {
  name: string;
  description: string;
  parameters: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  // Endpoint-declared identity argument names (e.g. ["memberId"], ["sub"]).
  // In session mode these are stripped from the LLM schema and pinned
  // server-side to the verified session sub.
  identity_args: string[];
  // execution metadata — never sent to the LLM
  _exec: {
    app_id: string;
    app_base_path: string;
    endpoint_id: string;
    method: string;
    path: string;
  };
}

function sanitiseName(s: string): string {
  return s.replace(/[^a-zA-Z0-9_]/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "").toLowerCase().slice(0, 60);
}

// SchemaField tree → JSON Schema properties
function schemaFieldsToJsonSchema(fields: RegistryField[] | undefined): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  for (const f of fields ?? []) {
    const jsType = f.type === "number" ? "number"
      : f.type === "boolean" ? "boolean"
      : f.type === "object" ? "object"
      : f.type === "array" ? "array"
      : f.type === "null" ? "null"
      : "string";

    const prop: Record<string, unknown> = { type: jsType };
    if (f.description) prop["description"] = f.description;

    if (jsType === "object" && f.item_schema) {
      const nested = schemaFieldsToJsonSchema(f.item_schema) as any;
      prop["properties"] = nested.properties;
      if (nested.required?.length) prop["required"] = nested.required;
    }
    if (jsType === "array") {
      if (f.item_type === "object" && f.item_schema) {
        const nested = schemaFieldsToJsonSchema(f.item_schema) as any;
        prop["items"] = { type: "object", properties: nested.properties, ...(nested.required?.length ? { required: nested.required } : {}) };
      } else if (f.item_type) {
        prop["items"] = { type: f.item_type };
      } else {
        prop["items"] = {};
      }
    }

    properties[f.field_path] = prop;
    if (!f.nullable) required.push(f.field_path);
  }

  return { properties, required };
}

export function buildTools(): ToolDef[] {
  const db = getDb();
  const tools: ToolDef[] = [];

  const apps = appRepo.list(db).filter(a => a.ai_expose && a.status === "active");

  for (const app of apps) {
    const endpoints = endpointRepo.findByAppId(db, app.id);
    for (const ep of endpoints) {
      if (!ep.is_active) continue;

      const request = (ep.request ?? {}) as any;
      const inputSchema = (request.input_schema ?? []) as RegistryField[];

      const properties: Record<string, unknown> = {};
      const required: string[] = [];

      // path params — always required
      for (const pp of (ep.path_params ?? []) as any[]) {
        properties[pp.name] = { type: "string", description: `Path parameter ${pp.name}` };
        required.push(pp.name);
      }

      // query params — optional unless default implies required
      for (const qp of (ep.query_params ?? []) as any[]) {
        if (!properties[qp.frontend_param]) {
          properties[qp.frontend_param] = {
            type: "string",
            description: `Query parameter (upstream: ${qp.upstream_param})`,
          };
        }
      }

      // body fields from input schema
      if (inputSchema?.length) {
        const bodySchema = schemaFieldsToJsonSchema(inputSchema) as any;
        for (const [k, v] of Object.entries(bodySchema.properties ?? {})) {
          properties[k] = v;
        }
        for (const r of bodySchema.required ?? []) {
          if (!required.includes(r)) required.push(r);
        }
      }

      const toolName = sanitiseName(`${app.base_path}_${ep.name}`);
      const description = ep.description?.trim()
        ? `${ep.description} (${ep.method} ${app.base_path}${ep.path})`
        : `${ep.method} ${app.base_path}${ep.path}`;

      tools.push({
        name: toolName,
        description,
        identity_args: ((ep as any).identity_args ?? []) as string[],
        parameters: {
          type: "object",
          properties,
          ...(required.length ? { required } : {}),
        },
        _exec: {
          app_id: app.id,
          app_base_path: app.base_path,
          endpoint_id: ep.id,
          method: ep.method,
          path: ep.path,
        },
      });
    }
  }

  return tools;
}

// ── Cache ─────────────────────────────────────────────────────────────────────

let cache: ToolDef[] = [];
let cacheLoaded = false;
let pollInterval: ReturnType<typeof setInterval> | null = null;

export function initToolRegistry(): void {
  refreshToolRegistry();
  console.log(`[ai] Tool registry loaded: ${cache.length} tools from AI-exposed apps`);
  // Safety-net poll — explicit refreshes happen on app/endpoint writes
  pollInterval = setInterval(() => { try { refreshToolRegistry(); } catch {} }, 30_000);
  pollInterval.unref();
}

export function stopToolRegistryPolling(): void {
  if (pollInterval) { clearInterval(pollInterval); pollInterval = null; }
}

export function refreshToolRegistry(): void {
  cache = buildTools();
  cacheLoaded = true;
}

export function getTools(): ToolDef[] {
  if (!cacheLoaded) refreshToolRegistry();
  return cache;
}

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function toolAllowedByApp(tool: ToolDef, appPermissions: AppPermissionsMap): boolean {
  const permission = appPermissions[tool._exec.app_id];
  return Boolean(permission && (WRITE_METHODS.has(tool._exec.method.toUpperCase()) ? permission.write : permission.read));
}

/**
 * Per-bot tool catalog filtered by app_permissions (read/write per app).
 * - read: true  → GET / HEAD tools for that app are visible
 * - write: true → POST / PUT / PATCH / DELETE tools for that app are visible
 * Deny-by-default: no permissions = no tools.
 */
export function getToolsForBot(appPermissions: AppPermissionsMap, endpointIds?: ReadonlySet<string>, workflow = false): ToolDef[] {
  if (!Object.keys(appPermissions).length) return [];
  const workflowEndpoints = workflow ? null : agentRegistryRepo.workflowEndpoints(getDb());
  return getTools().filter(t => {
    if (workflowEndpoints?.has(t._exec.endpoint_id)) return false;
    if (endpointIds && !endpointIds.has(t._exec.endpoint_id)) return false;
    return toolAllowedByApp(t, appPermissions);
  });
}

export function findTool(name: string): ToolDef | undefined {
  return getTools().find(t => t.name === name);
}

/**
 * Find a tool for a specific bot — checks app_permissions for the tool's app
 * AND the HTTP method group (read/write). Used by tools/call enforcement.
 */
export function findToolForBot(name: string, appPermissions: AppPermissionsMap, endpointIds?: ReadonlySet<string>, workflow = false): ToolDef | undefined {
  return getToolsForBot(appPermissions, endpointIds, workflow).find(t => t.name === name);
}
