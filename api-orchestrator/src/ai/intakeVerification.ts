import { appRepo } from "../db/repos/appRepo.js";
import { endpointRepo } from "../db/repos/endpointRepo.js";
import { getDb } from "../db/client.js";
import { getTools, type ToolDef } from "./toolRegistry.js";
import type { AgentIntake, IntakeValue, IntakeVerification } from "./agentIntake.js";

type Scalar = "string" | "number" | "boolean";
type Field = { field_path: string; type: string; item_schema?: Field[] };

function responseFields(fields: Field[], prefix = ""): { path: string; type: Scalar }[] {
  return fields.flatMap(field => {
    const path = prefix ? prefix + "." + field.field_path : field.field_path;
    if (field.type === "object") return responseFields(field.item_schema ?? [], path);
    return field.type === "string" || field.type === "number" || field.type === "boolean" ? [{ path, type: field.type }] : [];
  });
}

function sourceSchema(tool: ToolDef) {
  const db = getDb();
  const app = appRepo.findById(db, tool._exec.app_id);
  const endpoint = endpointRepo.findById(db, tool._exec.endpoint_id);
  if (tool._exec.method !== "POST" || !app?.ai_expose || app.status !== "active"
    || (app.auth_required && ["session", "both"].includes(app.auth_mode)) || !endpoint?.is_active
    || endpoint.output_array_mode || tool.identity_args.length) return;
  // Intake answers belong in the request body. URLs are captured in operational logs.
  const routed = new Set([
    ...endpoint.path_params.map((parameter: { name: string }) => parameter.name),
    ...endpoint.query_params.map((parameter: { frontend_param: string }) => parameter.frontend_param),
  ]);
  const inputs: { name: string; type: Scalar; required: boolean }[] = [];
  for (const field of (endpoint.request.input_schema ?? []) as Field[]) {
    if (routed.has(field.field_path)) continue;
    const type = (tool.parameters.properties[field.field_path] as { type?: string } | undefined)?.type;
    if (type !== "string" && type !== "boolean" && type !== "number") continue;
    inputs.push({ name: field.field_path, type, required: tool.parameters.required?.includes(field.field_path) ?? false });
  }
  if (!inputs.length || tool.parameters.required?.some(name => !inputs.some(input => input.name === name))) return;
  const outputs = responseFields(endpoint.output_schema as Field[]);
  if (!outputs.some(field => field.type === "boolean")) return;
  return { id: endpoint.id, name: app.name + " · " + endpoint.name, inputs, outputs };
}

export function intakeVerificationSources(tools: ToolDef[]) {
  return tools.flatMap(tool => sourceSchema(tool) ?? []);
}

export function intakeVerificationTool(intake: AgentIntake, legacyEndpoint: string | null, tools = getTools()) {
  const configured = intake.verification;
  const tool = tools.find(item => item._exec.endpoint_id === (configured?.endpoint_id ?? legacyEndpoint));
  if (!tool) return;
  if (!configured) return tool;
  const schema = sourceSchema(tool);
  if (!schema || !configured.inputs.length) return;
  const { inputs, outputs } = schema;
  const compatible = configured.inputs.every(mapping => {
    const question = intake.questions.find(item => item.id === mapping.question_id);
    const field = inputs.find(input => input.name === mapping.argument);
    return question && field && field.type === (question.kind === "boolean" || question.kind === "number" ? question.kind : "string");
  });
  if (!compatible || inputs.some(input => input.required && !configured.inputs.some(mapping => mapping.argument === input.name))
    || !outputs.some(field => field.path === configured.verified_field && field.type === "boolean")
    || (configured.resource_field && !outputs.some(field => field.path === configured.resource_field && field.type !== "boolean"))) return;
  return tool;
}

export function intakeVerificationArgs(intake: AgentIntake, answers: ReadonlyMap<string, IntakeValue>) {
  const inputs = intake.verification?.inputs ?? intake.questions.flatMap(question => {
    if (question.kind === "reference") return [{ argument: "reference", question_id: question.id }];
    if (question.kind === "code" || question.kind === "phone") return [{ argument: "code", question_id: question.id }];
    return [];
  });
  return Object.fromEntries(inputs.map(input => [input.argument, answers.get(input.question_id)]));
}

function readResult(value: unknown, path: string): unknown {
  if (value && typeof value === "object" && Object.hasOwn(value, path)) return (value as Record<string, unknown>)[path];
  return path.split(".").reduce<unknown>((current, part) => current && typeof current === "object" && Object.hasOwn(current, part)
    ? (current as Record<string, unknown>)[part] : undefined, value);
}

export function mappedVerificationResult(result: unknown, mapping: IntakeVerification) {
  if (readResult(result, mapping.verified_field) !== true) return;
  if (!mapping.resource_field) return {};
  const value = readResult(result, mapping.resource_field);
  const resource = typeof value === "string" ? value : typeof value === "number" && Number.isSafeInteger(value) ? String(value) : "";
  if (resource.trim() && resource.length <= 200) return { resource };
}
