// Creatives: reusable HTML and CSS templates, in two kinds.
//  - widget: a chat and voice widget design ({html, css}, the format of Customize widget, see ai/widgetDesign.ts).
//    Deployments start from one in Customize widget; the design is copied into the deployment.
//  - email: {subject, html, css, text} with {{placeholders}}. Endpoint scripts render one by its slug,
//    ctx.templates.render("welcome", { name: "Asha" }) -> { subject, html, text }, and send it however they like.
// Built-in templates (bundled.ts) are read-only; duplicate one to change it. Your own are kept in the database.

import { parse, type DefaultTreeAdapterTypes } from "parse5";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { creative_templates } from "../db/schema.js";
import { getDb } from "../db/client.js";
import { parseWidgetDesign, type WidgetDesign } from "../ai/widgetDesign.js";
import { BUNDLED } from "./bundled.js";

export type CreativeKind = "widget" | "email";
export type EmailContent = { subject: string; html: string; css: string; text: string };
export type CreativeContent = WidgetDesign | EmailContent;
export interface Creative {
  id: string;
  kind: CreativeKind;
  name: string;
  slug: string;
  description: string;
  content: CreativeContent;
  builtin: boolean;
  created_at: string | null;
  updated_at: string | null;
}

export class CreativeError extends Error {}

const KINDS: CreativeKind[] = ["widget", "email"];
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function text(value: unknown, max: number, label: string, required = false) {
  const result = typeof value === "string" ? value.trim() : "";
  if (required && !result) throw new CreativeError(`Enter the ${label}.`);
  if (result.length > max) throw new CreativeError(`Keep the ${label} to ${max} characters.`);
  return result;
}

// Email HTML is sent to people's inboxes and previewed in the console: no scripts, frames, forms or javascript: links.
const BLOCKED_TAGS = new Set(["script", "iframe", "frame", "frameset", "object", "embed", "applet", "form", "input", "button",
  "textarea", "select", "base", "link", "noscript"]);

function checkEmailHtml(html: string) {
  const document = parse(html);
  let count = 0;
  const visit = (node: DefaultTreeAdapterTypes.ChildNode | DefaultTreeAdapterTypes.Document) => {
    if ("tagName" in node) {
      if (++count > 3000) throw new CreativeError("Use at most 3,000 HTML elements in an email.");
      if (BLOCKED_TAGS.has(node.tagName)) throw new CreativeError(`<${node.tagName}> is unavailable in emails.`);
      if (node.tagName === "meta" && node.attrs.some(attr => attr.name === "http-equiv" && /refresh/i.test(attr.value))) {
        throw new CreativeError("Refresh tags are unavailable in emails.");
      }
      for (const attr of node.attrs) {
        if (attr.name.startsWith("on")) throw new CreativeError(`The ${attr.name} attribute is unavailable in emails.`);
        if (/^\s*(javascript|vbscript|data:text\/html)/i.test(attr.value) && ["href", "src", "action", "background"].includes(attr.name)) {
          throw new CreativeError("Links in emails must be web or mail links.");
        }
      }
    }
    const children = "childNodes" in node ? node.childNodes : [];
    for (const child of children) visit(child);
    if ("content" in node && node.content) for (const child of node.content.childNodes) visit(child);
  };
  visit(document);
}

/** A template's content, checked for its kind. Throws CreativeError with a message for the console. */
export function parseContent(kind: CreativeKind, input: unknown): CreativeContent {
  const value = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if (kind === "widget") {
    try { return parseWidgetDesign(value); } catch (error) { throw new CreativeError(error instanceof Error ? error.message : String(error)); }
  }
  const html = text(value.html, 200_000, "email HTML", true);
  const css = text(value.css, 64_000, "email CSS");
  if (/<\/style/i.test(css) || /@import/i.test(css)) throw new CreativeError("The email CSS can't contain </style> or @import.");
  checkEmailHtml(html);
  return { subject: text(value.subject, 200, "subject", true), html, css, text: text(value.text, 20_000, "plain-text version") };
}

export function parseMeta(input: Record<string, unknown>) {
  const kind = input.kind as CreativeKind;
  if (!KINDS.includes(kind)) throw new CreativeError("Choose a widget design or an email template.");
  const slug = text(input.slug, 60, "code name", true).toLowerCase();
  if (!SLUG.test(slug)) throw new CreativeError("Use lowercase letters, numbers and dashes for the code name, e.g. welcome-email.");
  if (BUNDLED.some(template => template.slug === slug)) throw new CreativeError(`"${slug}" is a built-in template's code name. Choose another.`);
  return { kind, slug, name: text(input.name, 100, "name", true), description: text(input.description, 300, "description") };
}

// ── Placeholders ──────────────────────────────────────────────────────────────
// {{ name }} or {{ user.first_name }}: the value, HTML-escaped in HTML. {{{ name }}}: as given (trusted HTML).
const PLACEHOLDER = /\{\{\{\s*([\w.]+)\s*\}\}\}|\{\{\s*([\w.]+)\s*\}\}/g;
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

function lookup(values: Record<string, unknown>, path: string) {
  let current: unknown = values;
  for (const key of path.split(".")) {
    if (!current || typeof current !== "object" || !Object.hasOwn(current, key)) return "";
    current = (current as Record<string, unknown>)[key];
  }
  return current === null || current === undefined ? "" : typeof current === "object" ? JSON.stringify(current) : String(current);
}

function fill(template: string, values: Record<string, unknown>, html: boolean) {
  return template.replace(PLACEHOLDER, (_, raw: string | undefined, plain: string | undefined) =>
    raw ? lookup(values, raw) : html ? escapeHtml(lookup(values, plain!)) : lookup(values, plain!));
}

/** The placeholder names a template uses, for the console's sample values and the code example. */
export function placeholders(content: CreativeContent) {
  const names = new Set<string>();
  const sources = "subject" in content ? [content.subject, content.html, content.text] : [content.html];
  for (const source of sources) for (const match of source.matchAll(PLACEHOLDER)) names.add(match[1] ?? match[2]!);
  return [...names];
}

const plainText = (html: string) => html
  .replace(/<(style|head)[\s\S]*?<\/\1>/gi, " ").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|h[1-6]|li|tr)>/gi, "\n")
  .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&quot;/g, "\"").replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
  .replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();

/** An email template filled in: the subject, a complete HTML document (its CSS in <head>) and a plain-text version. */
export function renderEmail(content: EmailContent, values: Record<string, unknown> = {}) {
  const body = fill(content.html, values, true);
  const style = content.css ? `<style>${content.css}</style>` : "";
  const html = /<\/head>/i.test(body) ? body.replace(/<\/head>/i, `${style}</head>`)
    : /<html[\s>]/i.test(body) ? body.replace(/<html[^>]*>/i, tag => `${tag}<head>${style}</head>`)
    : `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${style}</head><body>${body}</body></html>`;
  return { subject: fill(content.subject, values, false).replace(/\s+/g, " ").trim(), html,
    text: content.text ? fill(content.text, values, false) : plainText(body) };
}

// ── Store ─────────────────────────────────────────────────────────────────────
type Row = typeof creative_templates.$inferSelect;
const fromRow = (row: Row): Creative => ({
  id: row.id, kind: row.kind as CreativeKind, name: row.name, slug: row.slug, description: row.description,
  content: JSON.parse(row.content) as CreativeContent, builtin: false, created_at: row.created_at, updated_at: row.updated_at,
});

export const creatives = {
  list(kind?: CreativeKind): Creative[] {
    const own = getDb().select().from(creative_templates).all().map(fromRow).sort((a, b) => a.name.localeCompare(b.name));
    return [...BUNDLED, ...own].filter(template => !kind || template.kind === kind);
  },

  /** A template by id or code name (slug). */
  find(idOrSlug: string): Creative | undefined {
    const builtin = BUNDLED.find(template => template.id === idOrSlug || template.slug === idOrSlug);
    if (builtin) return builtin;
    const db = getDb();
    const row = db.select().from(creative_templates).where(eq(creative_templates.id, idOrSlug)).get()
      ?? db.select().from(creative_templates).where(eq(creative_templates.slug, idOrSlug)).get();
    return row && fromRow(row);
  },

  slugTaken(slug: string, exceptId?: string) {
    const row = getDb().select().from(creative_templates).where(eq(creative_templates.slug, slug)).get();
    return Boolean(row && row.id !== exceptId);
  },

  create(input: { kind: CreativeKind; name: string; slug: string; description: string; content: CreativeContent }): Creative {
    const now = new Date().toISOString();
    const row = getDb().insert(creative_templates).values({
      id: `cr_${randomBytes(12).toString("base64url")}`, ...input, content: JSON.stringify(input.content), created_at: now, updated_at: now,
    }).returning().get();
    return fromRow(row);
  },

  update(id: string, input: { name: string; slug: string; description: string; content: CreativeContent }): Creative | undefined {
    const row = getDb().update(creative_templates).set({ ...input, content: JSON.stringify(input.content), updated_at: new Date().toISOString() })
      .where(eq(creative_templates.id, id)).returning().get();
    return row && fromRow(row);
  },

  remove(id: string) {
    return getDb().delete(creative_templates).where(eq(creative_templates.id, id)).run().changes > 0;
  },
};

/** For endpoint scripts (ctx.templates): render an email template, or get a widget design, by its code name. */
export function scriptTemplates() {
  return {
    render(slug: string, values: Record<string, unknown> = {}) {
      const template = creatives.find(String(slug));
      if (!template) throw Object.assign(new Error(`No template with the code name "${slug}" in Creatives.`), { code: "TEMPLATE_NOT_FOUND" });
      if (template.kind === "email") return renderEmail(template.content as EmailContent, values ?? {});
      const design = template.content as WidgetDesign;
      return { html: fill(design.html, values ?? {}, true), css: design.css };
    },
  };
}
