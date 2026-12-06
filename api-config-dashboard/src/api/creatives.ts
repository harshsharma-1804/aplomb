import type { WidgetDesign } from "./agents";

export const CREATIVES = "/__config/admin/creatives";

export type CreativeKind = "widget" | "email";
export interface EmailContent { subject: string; html: string; css: string; text: string }
export type CreativeContent = WidgetDesign | EmailContent;

export interface Creative {
  id: string;
  kind: CreativeKind;
  name: string;
  slug: string;  // the code name scripts use: ctx.templates.render(slug, values)
  description: string;
  content: CreativeContent;
  builtin: boolean;
  created_at: string | null;
  updated_at: string | null;
  placeholders: string[];
}

export const isEmail = (content: CreativeContent): content is EmailContent => "subject" in content;

export const KIND_LABEL: Record<CreativeKind, string> = { widget: "Widget design", email: "Email" };

/** "Order shipped!" -> "order-shipped" */
export const slugify = (name: string) => name.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
  .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

const PLACEHOLDER = /\{\{\{\s*([\w.]+)\s*\}\}\}|\{\{\s*([\w.]+)\s*\}\}/g;

/** The {{placeholders}} a template uses, in order. */
export function placeholdersOf(content: CreativeContent) {
  const names = new Set<string>();
  const sources = isEmail(content) ? [content.subject, content.html, content.text] : [content.html];
  for (const source of sources) for (const match of source.matchAll(PLACEHOLDER)) names.add(match[1] ?? match[2]!);
  return [...names];
}
