// Creatives (Manage → Creatives): reusable widget designs and email templates. See creatives/templates.ts.

import { Router, type Response } from "express";
import { requirePermission } from "../../auth/rbac.js";
import {
  creatives, CreativeError, parseContent, parseMeta, placeholders, renderEmail,
  type CreativeKind, type EmailContent, type Creative,
} from "../../creatives/templates.js";

const router = Router();
router.use(requirePermission("manage:creatives"));

const bad = (error: unknown) => ({ error: error instanceof Error ? error.message : "Check the template.", code: "VALIDATION_ERROR" });
const missing = { error: "Template not found.", code: "NOT_FOUND" };
const withPlaceholders = (template: Creative) => ({ ...template, placeholders: placeholders(template.content) });

function fail(res: Response, error: unknown) {
  if (error instanceof CreativeError) return void res.status(400).json(bad(error));
  throw error;
}

router.get("/", (req, res) => {
  const kind = req.query.kind === "widget" || req.query.kind === "email" ? req.query.kind as CreativeKind : undefined;
  res.json(creatives.list(kind).map(withPlaceholders));
});

router.get("/:id", (req, res) => {
  const template = creatives.find(req.params.id);
  if (!template) return void res.status(404).json(missing);
  res.json(withPlaceholders(template));
});

router.post("/", (req, res) => {
  try {
    const body = req.body ?? {};
    const meta = parseMeta(body);
    if (creatives.slugTaken(meta.slug)) return void res.status(409).json({ error: `Another template uses the code name "${meta.slug}".`, code: "CONFLICT" });
    res.status(201).json(withPlaceholders(creatives.create({ ...meta, content: parseContent(meta.kind, body.content) })));
  } catch (error) { fail(res, error); }
});

router.put("/:id", (req, res) => {
  const current = creatives.find(req.params.id);
  if (!current) return void res.status(404).json(missing);
  if (current.builtin) return void res.status(403).json({ error: "Built-in templates can't be changed. Duplicate it to make your own.", code: "READ_ONLY" });
  try {
    const body = req.body ?? {};
    const meta = parseMeta({ ...body, kind: current.kind });
    if (creatives.slugTaken(meta.slug, current.id)) return void res.status(409).json({ error: `Another template uses the code name "${meta.slug}".`, code: "CONFLICT" });
    res.json(withPlaceholders(creatives.update(current.id, { ...meta, content: parseContent(current.kind, body.content) })!));
  } catch (error) { fail(res, error); }
});

router.delete("/:id", (req, res) => {
  const current = creatives.find(req.params.id);
  if (!current) return void res.status(404).json(missing);
  if (current.builtin) return void res.status(403).json({ error: "Built-in templates can't be deleted.", code: "READ_ONLY" });
  creatives.remove(current.id);
  res.sendStatus(204);
});

// A widget design checked as Customize widget would save it, for the live preview.
router.post("/check-widget", (req, res) => {
  try { res.json(parseContent("widget", req.body)); } catch (error) { fail(res, error); }
});

// Fill in an email template with sample values, saved or not: the console's preview, and a way to check the output.
router.post("/render", (req, res) => {
  try {
    const content = parseContent("email", req.body?.content) as EmailContent;
    const values = req.body?.values && typeof req.body.values === "object" ? req.body.values as Record<string, unknown> : {};
    res.json(renderEmail(content, values));
  } catch (error) { fail(res, error); }
});

export default router;
