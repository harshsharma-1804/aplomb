import { describe, expect, it } from "vitest";
import { BUNDLED } from "../bundled.js";
import { parseContent, placeholders, renderEmail, type EmailContent } from "../templates.js";

describe("Creatives templates", () => {
  const email: EmailContent = {
    subject: "Hi {{ name }}", css: "p { color: red; }",
    html: "<p>Hello {{name}}, code {{code}}. {{{signature}}} {{missing}} {{user.city}}</p>", text: "",
  };

  it("fills placeholders, escaping HTML, and builds a full document and a plain-text version", () => {
    const out = renderEmail(email, { name: "<Asha>", code: 123456, signature: "<b>Team</b>", user: { city: "Pune" } });
    expect(out.subject).toBe("Hi <Asha>");
    expect(out.html).toContain("Hello &#60;Asha&#62;, code 123456. <b>Team</b>  Pune</p>");
    expect(out.html).toMatch(/^<!DOCTYPE html><html><head>.*<style>p \{ color: red; \}<\/style><\/head><body>/);
    expect(out.text).toBe("Hello <Asha>, code 123456. Team Pune");
    expect(placeholders(email)).toEqual(["name", "code", "signature", "missing", "user.city"]);
  });

  it("puts the CSS into a template's own <head>", () => {
    const out = renderEmail({ ...email, html: "<html><head><title>x</title></head><body>{{name}}</body></html>" }, { name: "A" });
    expect(out.html).toBe("<html><head><title>x</title><style>p { color: red; }</style></head><body>A</body></html>");
  });

  it("refuses scripts, event handlers and javascript: links in emails", () => {
    const check = (html: string) => () => parseContent("email", { subject: "s", html });
    expect(check("<p>ok</p><script>x()</script>")).toThrow("<script> is unavailable");
    expect(check('<img src="a.png" onerror="x()">')).toThrow("onerror");
    expect(check('<a href="javascript:x()">x</a>')).toThrow("web or mail links");
    expect(check("<p>{{name}}</p>")).not.toThrow();
    expect(() => parseContent("email", { subject: "", html: "<p>x</p>" })).toThrow("subject");
  });

  it("ships valid built-in templates with unique code names", () => {
    expect(new Set(BUNDLED.map(template => template.slug)).size).toBe(BUNDLED.length);
    for (const template of BUNDLED) expect(() => parseContent(template.kind, template.content)).not.toThrow();
    expect(BUNDLED.filter(template => template.kind === "widget").map(template => template.slug)).toEqual(["starter", "pulse", "concierge", "ember"]);
  });
});
