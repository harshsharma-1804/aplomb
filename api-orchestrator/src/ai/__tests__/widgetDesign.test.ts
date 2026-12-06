import { describe, expect, it } from "vitest";
import { checkWidgetCss, parseWidgetDesign, starterWidgetDesign } from "../widgetDesign.js";
import { agentWidget } from "../agentWidget.js";

describe("widget designs in the customer's page", () => {
  it("renders as HTML in the page, with no shadow root or iframe", () => {
    expect(agentWidget).not.toMatch(/attachShadow|"iframe"|srcdoc/);
    expect(agentWidget).toContain("data-widget-scope");
  });

  it("accepts CSS that only embeds files as data: URLs", () => {
    expect(() => checkWidgetCss(starterWidgetDesign.css)).not.toThrow();
    expect(() => checkWidgetCss(`/* see https://example.com */ .a { background: url(data:image/png;base64,AA==); }
      @font-face { font-family: X; src: url("data:font/woff2;base64,AA==") format("woff2"), local("Arial"); }
      .b::before { content: "\\2715"; } :root { --accent: #0a7f6f; }`)).not.toThrow();
  });

  it.each([
    ".a { background: url(https://tracker.example/p.gif); }",
    ".a { background: url( 'https://tracker.example/p.gif' ); }",
    "@import 'https://example.com/x.css';",
    "@\\69mport 'https://example.com/x.css';",
    ".a { background: u\\72l(https://tracker.example/p.gif); }",
    ".a { background: image-set('https://example.com/a.png' 1x); }",
    ".a { background: image-set(url(data:image/png;base64,AA==) 1x, 'https://example.com/b.png' 2x); }",
    ".a { background: url(//example.com/a.png); }",
  ])("refuses CSS that loads a file from elsewhere: %s", css => {
    expect(() => checkWidgetCss(css)).toThrow(/data: URLs/);
  });

  it("accepts an expand button in the panel and a mute button in the composer", () => {
    expect(starterWidgetDesign.html).toContain('data-widget="expand"');
    const mute = starterWidgetDesign.html.replace('<button data-widget="send"></button>', '<button data-widget="mute"></button><button data-widget="send"></button>');
    expect(mute).toContain('data-widget="mute"');
    expect(() => parseWidgetDesign({ html: mute, css: "" })).not.toThrow();
    expect(() => parseWidgetDesign({ html: starterWidgetDesign.html.replace('<button data-widget="expand"></button>', '') + '<button data-widget="expand"></button>', css: "" })).toThrow(/inside the panel/);
  });

  it("checks style attributes in the layout too", () => {
    const html = starterWidgetDesign.html.replace('<div class="widget">', '<div class="widget" style="background:url(https://example.com/a.png)">');
    expect(() => parseWidgetDesign({ html, css: "" })).toThrow(/style attribute on <div>/);
    expect(() => parseWidgetDesign({ html: starterWidgetDesign.html, css: ".x { background: url(https://example.com/a.png) }" }))
      .toThrow(/Widget CSS can only use data: URLs/);
  });
});
