import { parseFragment, serialize, type DefaultTreeAdapterTypes } from "parse5";

export interface WidgetDesign { html: string; css: string }

export const starterWidgetDesign: WidgetDesign = {
  html: `<div class="widget">
  <section data-widget="panel">
    <header class="widget-header">
      <strong data-widget="title"></strong>
      <button data-widget="expand"></button>
      <button data-widget="close"></button>
    </header>
    <div data-widget="messages"></div>
    <p data-widget="status"></p>
    <div data-widget="access"></div>
    <div data-widget="verification"></div>
    <form data-widget="composer">
      <input data-widget="input">
      <button data-widget="send"></button>
      <button data-widget="voice"></button>
      <button data-widget="play-voice"></button>
      <button data-widget="push-to-talk"></button>
      <button data-widget="hold-to-talk"></button>
      <button data-widget="reset"></button>
    </form>
  </section>
  <button data-widget="launcher"></button>
</div>`,
  css: `/* --accent is the deployment's widget color. Set it here to use another, e.g. :root { --accent: #0a7f6f; } */
.widget {
  display: grid;
  gap: 8px;
}
.widget-header {
  background: var(--accent);
  color: white;
}
.widget-header button {
  color: var(--accent);
}
[data-widget="panel"] {
  border-radius: 16px;
}
[data-widget="launcher"] {
  justify-self: var(--launcher-alignment, end);
  border-radius: 999px;
}
[data-widget="messages"] .user {
  border-inline-end: 3px solid var(--accent);
}
/* Expanded: the widget opens as a centered window and its root carries data-expanded. */
[data-expanded] [data-widget="panel"] {
  border-radius: 20px;
}
@media (max-width: 340px) {
  [data-widget="input"] { flex-basis: 100%; }
}`,
};

const required = ["launcher", "panel", "messages", "composer"];
const panelSlots = new Set(["title", "close", "expand", "messages", "status", "captions", "access", "verification", "language", "composer"]);
const composerSlots = new Set(["input", "send", "voice", "mute", "play-voice", "push-to-talk", "hold-to-talk", "reset"]);
const containers = new Set(["panel", "composer", "captions"]);
export const widgetTags = new Set([
  "article", "aside", "blockquote", "br", "button", "code", "dd", "div", "dl", "dt", "em", "figure", "figcaption",
  "footer", "form", "h1", "h2", "h3", "h4", "header", "hr", "img", "input", "label", "li", "main", "ol", "p",
  "section", "small", "span", "strong", "ul",
]);
export const widgetAttributes = new Set(["class", "dir", "id", "lang", "role", "style", "title", "data-widget", "data-widget-label"]);
const rasterImage = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=]+$/i;

// The design's HTML and CSS go into the customer's page, so they may only use files embedded as data: URLs, as the
// widget never loads anything from other sites. Checked after comments and CSS escapes are taken out.
export function checkWidgetCss(css: string, where = "Widget CSS") {
  const text = css.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, " ")
    .replace(/\\([\da-f]{1,6})[ \t\n\r\f]?/gi, (_, hex: string) => String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff) || 0xfffd))
    .replace(/\\([^\n])/g, "$1").toLowerCase();
  const refused = new Error(`${where} can only use data: URLs: the widget doesn't load files from other sites.`);
  if (text.includes("@import")) throw refused;
  for (const match of text.matchAll(/(?<![\w-])(url|src|image-set|-webkit-image-set|image)\(/g)) {
    let depth = 0, end = match.index + match[0].length - 1;
    for (; end < text.length; end++) {
      if (text[end] === "(") depth++;
      else if (text[end] === ")" && !--depth) break;
    }
    const inside = text.slice(match.index + match[0].length, end);
    const targets = match[1] === "url"
      ? [inside.trim().replace(/^['"]/, "")]
      : [...inside.matchAll(/(['"])([^'"]*)\1/g)].map(string => string[2].trim());
    if (targets.some(target => !target.startsWith("data:"))) throw refused;
  }
}

function validateTree(fragment: DefaultTreeAdapterTypes.DocumentFragment) {
  const found = new Set<string>();
  let count = 0;
  function visit(node: DefaultTreeAdapterTypes.ChildNode, parentSlot?: string) {
    if (!("tagName" in node)) return;
    const { tagName, namespaceURI } = node;
    const slot = node.attrs.find(attr => attr.name === "data-widget")?.value;
    if (++count > 500) throw new Error("Use at most 500 HTML elements in the widget layout.");
    if (namespaceURI !== "http://www.w3.org/1999/xhtml" || !widgetTags.has(tagName)) {
      throw new Error(`<${tagName}> is unavailable in widget layouts.`);
    }
    if ((tagName === "form" && slot !== "composer") || (tagName === "input" && slot !== "input") || (tagName === "button" && !slot)) {
      throw new Error(`Use a widget slot for <${tagName}>.`);
    }
    for (const { name, value, namespace } of node.attrs) {
      const common = widgetAttributes.has(name) || /^aria-[a-z-]+$/.test(name);
      const image = tagName === "img" && (["alt", "width", "height"].includes(name) || (name === "src" && rasterImage.test(value)));
      if (namespace || (!common && !image)) throw new Error(`The ${name} attribute on <${tagName}> is unavailable in widget layouts.`);
      if (name === "data-widget-label" && value.length > 120) throw new Error("Keep widget labels to 120 characters.");
      if (name === "style") checkWidgetCss(value, `The style attribute on <${tagName}>`);
    }
    if (slot !== undefined) {
      if (found.has(slot)) throw new Error(`Use the ${slot} slot once.`);
      if (slot === "launcher" || slot === "panel") {
        if (parentSlot) throw new Error(`Place the ${slot} slot outside other widget slots.`);
      } else if (panelSlots.has(slot)) {
        if (parentSlot !== "panel") throw new Error(`Place the ${slot} slot inside the panel.`);
      } else if (composerSlots.has(slot)) {
        if (parentSlot !== "composer") throw new Error(`Place the ${slot} slot inside the composer.`);
      } else {
        throw new Error(`Unknown widget slot "${slot}".`);
      }
      if (containers.has(slot) && ["img", "input", "hr", "br"].includes(tagName)) {
        throw new Error(`Use a container element for the ${slot} slot.`);
      }
      found.add(slot);
    }
    for (const child of node.childNodes) visit(child, slot ?? parentSlot);
  }
  for (const child of fragment.childNodes) visit(child);
  for (const slot of required) {
    if (!found.has(slot)) throw new Error(`Add the required data-widget="${slot}" slot.`);
  }
}

export function parseWidgetDesign(input: unknown): WidgetDesign {
  const design = input as Partial<WidgetDesign> | null;
  if (!design || typeof design.html !== "string" || typeof design.css !== "string" || !design.html.trim()) {
    throw new Error("Enter the widget HTML and CSS.");
  }
  if (design.html.length > 65_536 || design.css.length > 32_768) {
    throw new Error("Keep HTML to 64,000 characters and CSS to 32,000 characters.");
  }
  const fragment = parseFragment(design.html);
  validateTree(fragment);
  checkWidgetCss(design.css);
  return { html: serialize(fragment), css: design.css };
}
