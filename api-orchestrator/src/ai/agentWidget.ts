import { widgetAttributes, widgetTags } from "./widgetDesign.js";
import { defaultWidgetStyles } from "./agentWidgetStyles.js";

export const agentWidget = String.raw`
(() => {
  "use strict";
  const script = document.currentScript;
  // Preview mode is driven by the console: from the page around it (Customize widget's preview frame) or from the
  // console tab that opened it (the test page, /widget-test.html).
  const controller = window.parent !== window ? window.parent : window.opener;
  const preview = Boolean(script?.hasAttribute("data-widget-preview") && controller);
  const deployment = script?.dataset.deployment;
  if (!preview && (!deployment || !/^ad_[\w-]+$/.test(deployment))) return;
  const base = preview ? null : new URL("./" + deployment + "/", script.src);
  const mount = script.dataset.container ? document.getElementById(script.dataset.container) : null;
  const inline = Boolean(mount && !preview);
  // The widget is plain HTML in the page (no shadow root, no iframe), so the site's own CSS can restyle it:
  // its styles are scoped under .orchestrator-agent-widget with zero specificity for that part.
  const host = document.createElement("div");
  host.className = "orchestrator-agent-widget";
  const scope = "w" + Math.random().toString(36).slice(2, 10);
  host.dataset.widgetScope = scope;
  const anyWidget = ":where(.orchestrator-agent-widget)";
  const thisWidget = ':where(.orchestrator-agent-widget[data-widget-scope="' + scope + '"])';
  const attach = () => (mount || document.body).append(host);
  if (document.body) attach();
  else document.addEventListener("DOMContentLoaded", attach, { once: true });

  const make = (tag, text, parent, className) => {
    const item = document.createElement(tag);
    if (text) item.textContent = text;
    if (className) item.className = className;
    if (parent) parent.append(item);
    return item;
  };
  const button = (text, parent) => {
    const item = make("button", text, parent);
    item.type = "button";
    return item;
  };

  // Puts every selector of a stylesheet under the widget: "html", "body", ":root" and ":host" become the widget itself,
  // anything else a descendant. Rules that can't be scoped are dropped, and animation names get the widget's suffix,
  // so a design's CSS never reaches the rest of the page.
  function splitSelectors(text) {
    const parts = [];
    let depth = 0, quote = "", start = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quote) { if (c === "\\") i++; else if (c === quote) quote = ""; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === "(" || c === "[") depth++;
      else if (c === ")" || c === "]") depth--;
      else if (c === "," && !depth) { parts.push(text.slice(start, i)); start = i + 1; }
    }
    parts.push(text.slice(start));
    return parts.map(part => part.trim()).filter(Boolean);
  }
  function scopeSelector(selector, root) {
    if (selector.startsWith(":host(")) {
      let depth = 0, end = 5;
      for (; end < selector.length; end++) {
        if (selector[end] === "(") depth++;
        else if (selector[end] === ")" && !--depth) break;
      }
      return root + selector.slice(6, end) + selector.slice(end + 1);
    }
    const rooted = /^(?::root|html|body|:host)(?![\w-])/.exec(selector);
    return rooted ? root + selector.slice(rooted[0].length) : root + " " + selector;
  }
  function parseSheet(css) {
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      return sheet;
    } catch {
      const inert = document.implementation.createHTMLDocument("");
      const holder = inert.createElement("style");
      holder.textContent = css;
      inert.head.append(holder);
      return holder.sheet;
    }
  }
  function scopeCss(css, root) {
    const sheet = parseSheet(css);
    if (!sheet) return "";
    const names = new Map();
    for (const rule of sheet.cssRules) {
      if (rule instanceof CSSKeyframesRule) {
        if (!names.has(rule.name)) names.set(rule.name, rule.name + "-" + scope);
        rule.name = names.get(rule.name);
      }
    }
    const groups = ["CSSMediaRule", "CSSSupportsRule", "CSSContainerRule", "CSSLayerBlockRule", "CSSStartingStyleRule"]
      .map(name => window[name]).filter(type => typeof type === "function");
    const grouping = rule => groups.some(type => rule instanceof type);
    // Only style rules (scoped), their @media/@supports/@container/@layer groups, @keyframes and @font-face are kept.
    const visit = (owner, top) => {
      for (let i = owner.cssRules.length - 1; i >= 0; i--) {
        const rule = owner.cssRules[i];
        if (rule instanceof CSSStyleRule) {
          if (top) {
            rule.selectorText = splitSelectors(rule.selectorText).map(part => scopeSelector(part, root)).join(", ");
            if (!splitSelectors(rule.selectorText).every(part => part.startsWith(root))) { owner.deleteRule(i); continue; }
          }
          const animation = rule.style.animationName;
          if (animation) rule.style.animationName = animation.split(",").map(name => names.get(name.trim()) || name.trim()).join(", ");
          if (rule.cssRules) visit(rule, false);
        } else if (grouping(rule)) {
          visit(rule, top);
        } else if (top && !(rule instanceof CSSKeyframesRule || rule instanceof CSSFontFaceRule)) {
          owner.deleteRule(i);
        }
      }
    };
    visit(sheet, true);
    return [...sheet.cssRules].map(rule => rule.cssText).join("\n");
  }
  const sheet = text => {
    const item = make("style", "", host);
    item.textContent = text;
    return item;
  };
  sheet(".orchestrator-agent-widget{all:initial;display:block;font:15px/1.45 system-ui,sans-serif;color:#172139;text-align:start}");
  sheet(scopeCss([
    ":host{--accent:#254bb5}",
    "*{box-sizing:border-box}[hidden]{display:none!important}",
    ".shell{position:fixed;z-index:2147483000;bottom:20px;right:20px;width:min(370px,calc(100vw - 40px));display:grid;justify-items:end;gap:8px}",
    ".shell:not(.inline){pointer-events:none}.shell:not(.inline) :is(.panel,.launcher){pointer-events:auto}",
    // A floating design's panel stays on screen; the design's own CSS can change this.
    ":where(.shell:not(.inline)) :where(.widget-root) .panel{max-height:calc(100dvh - 40px)}",
    // A custom design keeps one size whatever it shows (chat, a call, a long caption): the conversation, or
    // on a call the captions, take the space and scroll. A design can set --widget-panel-height to change the size.
    ":where(.shell.custom-layout:not(.expanded)) .panel{display:flex;flex-direction:column;height:min(var(--widget-panel-height,640px),calc(100dvh - 96px))}",
    ":where(.shell.custom-layout:not(.expanded)) .panel > .messages{flex:1 1 0;height:auto;min-height:0;max-height:none}",
    ":where(.shell.custom-layout:not(.expanded)) :where([data-call]) .panel > .voice-captions{flex:1 1 0;min-height:0;overflow-y:auto}",
    ".left{left:20px;right:auto;justify-items:start}.inline{position:static;width:100%}.widget-root{display:flow-root}",
    "button,a,input{font:inherit}button{cursor:pointer;border:1px solid #c6cede;border-radius:8px;padding:7px 10px;background:#fff;color:inherit}button:disabled{cursor:wait;opacity:.6}",
    ".launcher,.send{background:var(--accent);color:#fff;border-color:transparent}.launcher{padding:11px 17px;box-shadow:0 4px 16px #1113}",
    ".panel{width:100%;background:#fff;border:1px solid #d5dcea;border-radius:12px;box-shadow:0 8px 30px #1113;overflow:hidden}",
    "header{display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid #d5dcea;gap:8px}",
    ".messages{height:min(320px,40dvh);overflow:auto;padding:12px;display:flex;flex-direction:column;gap:8px}:where(.custom-layout) .messages{height:220px}",
    ".messages p{max-width:90%;margin:0;padding:8px 10px;background:#edf1f8;border-radius:8px;white-space:pre-wrap;overflow-wrap:anywhere}",
    ".messages .user{align-self:end;background:#e4ebff}.controls{display:flex;gap:6px;padding:9px 12px;flex-wrap:wrap;align-items:center}",
    "form input{min-width:100px;flex:1;border:1px solid #aab5ca;border-radius:8px;padding:9px;color:inherit;background:#fff}",
    ".status{margin:0;padding:0 12px;color:#46546d}.status:empty{display:none}.link{color:#2249a6}",
  ].join(""), anyWidget));
  sheet(scopeCss(${JSON.stringify(defaultWidgetStyles)}, anyWidget));
  // Expanded: the widget opens as a centered window over the page. The shell is the dimmed backdrop; the panel is
  // centered on it. Chat keeps its usual column; on a call the transcript takes the left half and only the voice
  // button and call controls the right. Kept at low specificity so a design's [data-expanded] rules win.
  sheet(scopeCss([
    ":where(.shell:not(.expanded)) .voice-transcript{display:none}",
    ".expand-widget{border:0;background:transparent;color:inherit;border-radius:999px;width:30px;height:30px;padding:0;display:grid;place-items:center}",
    ".expand-icon{display:block;width:16px;height:16px;flex:none;pointer-events:none}",
    // The runtime's mute button for designs without a mute slot: a microphone, struck through while muted.
    ".mute-call{position:relative;flex:none;width:40px;height:40px;padding:0;border:0;border-radius:50%;display:grid;place-items:center;background-color:color-mix(in srgb,currentColor 10%,transparent);color:inherit;cursor:pointer}",
    ".mute-call::before{content:'';width:8px;height:13px;margin-top:-5px;border-radius:4px;background:currentColor}",
    ".mute-call::after{content:'';position:absolute;left:50%;top:50%;width:14px;height:10px;transform:translate(-50%,-25%);border:2px solid currentColor;border-top:0;border-radius:0 0 8px 8px;box-sizing:border-box}",
    // Hold to talk: no text selection or long-press menu while it's held, and a hint for the Space bar under its label
    // (put away on touch screens, where there's no keyboard to hold).
    ":where(.hold-talk){touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}",
    ":where(.hold-talk) :where(.talk-label,.talk-key){display:block;pointer-events:none}",
    ":where(.hold-talk) :where(.talk-key){font-size:.78em;font-weight:500;opacity:.78}",
    "@media (hover:none) and (pointer:coarse){:where(.hold-talk:not([aria-pressed=true])) :where(.talk-key){display:none}}",
    ".mute-call[aria-pressed=true]{background-color:var(--accent);color:var(--on-accent,#fff);background-image:linear-gradient(45deg,transparent calc(50% - 1px),currentColor calc(50% - 1px),currentColor calc(50% + 1px),transparent calc(50% + 1px));background-size:24px 24px;background-position:center;background-repeat:no-repeat}",
    ".shell.expanded{position:fixed;inset:0;width:auto;max-width:none;display:block;padding:0;background:rgba(12,16,28,.5);pointer-events:auto}",
    ":where(.shell).expanded .launcher{display:none}",
    ":where(.shell).expanded .panel{position:fixed;inset:0;margin:auto;width:min(980px,calc(100vw - 48px));height:min(680px,calc(100dvh - 48px));max-width:none;max-height:none;display:flex;flex-direction:column}",
    ":where(.shell).expanded .panel.standard{max-height:none;border-radius:20px}",
    // The call transcript: one bubble per turn, at reading size whatever size the design gives live captions.
    ":where(.shell).expanded .voice-captions > :is(.caller-caption,.agent-caption){display:none}",
    ":where(.shell).expanded .voice-transcript{display:flex;flex-direction:column;gap:10px;text-align:start}",
    ":where(.shell).expanded .voice-transcript p{margin:0;max-width:85%;padding:10px 14px;border-radius:16px;font-size:15px;line-height:1.45;font-weight:400;letter-spacing:normal;text-transform:none;white-space:pre-wrap;overflow-wrap:anywhere}",
    ":where(.shell).expanded .voice-transcript .agent-line{align-self:flex-start;background:color-mix(in srgb,currentColor 8%,transparent)}",
    ":where(.shell).expanded .voice-transcript .caller-line{align-self:flex-end;background:var(--accent);color:var(--on-accent,#fff)}",
    ":where(.shell).expanded .voice-transcript:empty::before{content:'The conversation appears here once the call starts.';font-size:14px;opacity:.7}",
    // Default layout: the transcript sits absolutely in the left half, so the voice controls keep their usual column.
    ":where(.shell).expanded .standard .chat-area{flex:1 1 0;min-height:0}",
    ":where(.shell).expanded .standard .talk-area{position:relative;display:flex;flex-direction:column;justify-content:center;align-items:center;flex:1 1 0;min-height:0;padding:0;padding-inline-start:50%;gap:14px}",
    ":where(.shell).expanded .standard .talk-area > :not(.voice-orb){width:100%}",
    ":where(.shell).expanded .standard .talk-area > .voice-captions{position:absolute;inset-block:0;inset-inline-start:0;width:50%;max-height:none;margin:0;padding:18px;overflow:auto;border-inline-end:1px solid var(--widget-line);background:var(--widget-surface)}",
    // Custom layouts: the conversation fills the window.
    ":where(.shell.custom-layout).expanded .panel > .messages{flex:1 1 0;height:auto;min-height:0;max-height:none}",
    // On a call the transcript is the left half. The header is put away (its expand and close buttons stay in the
    // corner), so the right half holds only the voice button, its state and the call controls, centered.
    ":where(.shell.custom-layout).expanded :where([data-call]) .panel{flex-wrap:wrap;justify-content:center;align-content:stretch}",
    ":where(.shell.custom-layout).expanded :where([data-call]) .panel > *{width:50%;flex-shrink:0}",
    ":where(.shell.custom-layout).expanded :where([data-call]) .panel > :where(:has([data-widget=title])){position:absolute;inset-block-start:0;inset-inline-end:0;width:50%;margin:0;visibility:hidden;z-index:1}",
    ":where(.shell.custom-layout).expanded :where([data-call]) .panel > :where(:has([data-widget=title])) :where([data-widget=close],[data-widget=expand]){visibility:visible}",
    ":where(.shell.custom-layout).expanded :where([data-call]) .panel > .voice-captions{display:block;order:-1;flex:0 0 100%;max-height:none;margin:0;padding:18px;overflow:auto;border-inline-end:1px solid color-mix(in srgb,currentColor 12%,transparent)}",
    "@media (max-width:640px){" + [
      ":where(.shell).expanded .panel{width:100vw;height:100dvh;border-radius:0}",
      ":where(.shell).expanded .panel.standard{border-radius:0}",
      ":where(.shell).expanded .standard .talk-area{padding-inline-start:0;padding-block-start:24px}",
      ":where(.shell).expanded .standard .talk-area > .voice-captions{position:static;order:1;flex:1 1 0;min-height:0;width:100%}",
      ":where(.shell.custom-layout).expanded :where([data-call]) .panel{flex-wrap:nowrap;justify-content:flex-start}",
      ":where(.shell.custom-layout).expanded :where([data-call]) .panel > *{width:auto}",
      ":where(.shell.custom-layout).expanded :where([data-call]) .panel > :where(:has([data-widget=title])){position:static;width:auto;visibility:visible}",
      ":where(.shell.custom-layout).expanded :where([data-call]) .panel > .voice-captions{order:1;flex:1 1 0;min-height:0;border:0}",
    ].join("") + "}",
  ].join(""), anyWidget));
  // The deployment's color and position, also with zero specificity: a design's CSS or the site's wins over them.
  const settingsStyle = sheet("");
  const designStyle = sheet("");
  const shell = make("div", "", host, mount ? "shell inline" : "shell");
  // Hidden until the deployment's settings and design are applied, so the default look never flashes first.
  shell.hidden = !preview;
  const panel = make("section", "", shell, "panel standard");
  panel.hidden = !mount;
  panel.setAttribute("aria-label", "AI assistant");
  const fallbackHeader = make("header");
  const header = make("header", "", panel, "widget-header");
  const identity = make("div", "", header, "identity");
  const title = make("strong", "Assistant", identity);
  const subtitle = make("span", "", identity, "subtitle");
  subtitle.hidden = true;
  const headerActions = make("div", "", header, "header-actions");
  const modeSwitch = make("div", "", headerActions, "mode-switch");
  modeSwitch.hidden = true;
  modeSwitch.setAttribute("role", "tablist");
  modeSwitch.setAttribute("aria-label", "Conversation mode");
  const chatTab = button("Chat", modeSwitch);
  const talkTab = button("Talk", modeSwitch);
  const expandButton = button("", headerActions);
  expandButton.className = "expand-widget";
  expandButton.hidden = true;
  const close = button("×", headerActions);
  close.className = "close-widget";
  close.setAttribute("aria-label", "Close");
  close.hidden = inline;
  const body = make("div", "", panel, "widget-body");
  // Shown beside the conversation when the widget is expanded.
  const status = make("p", "Loading assistant…", body, "status");
  status.setAttribute("role", "status");
  const access = make("div", "", body, "controls access-controls");
  const login = make("a", "Open sign-in page", access, "link");
  login.target = "_blank";
  login.rel = "noopener";
  login.hidden = true;
  const connect = button("Connect signed-in account", access);
  connect.hidden = true;
  const verify = button("Verify a booking or record", access);
  verify.hidden = true;
  const verification = make("form", "", body, "controls verify-form");
  verification.hidden = true;
  const reference = make("input", "", verification);
  reference.placeholder = "Reference";
  reference.setAttribute("aria-label", "Booking or record reference");
  reference.required = true;
  reference.maxLength = 160;
  const verificationCode = make("input", "", verification);
  verificationCode.placeholder = "Verification code";
  verificationCode.setAttribute("aria-label", "Verification code");
  verificationCode.autocomplete = "one-time-code";
  verificationCode.required = true;
  verificationCode.maxLength = 64;
  const sendCode = button("Send code", verification);
  const confirmCode = button("Verify", verification);
  confirmCode.type = "submit";
  // No language picker: the agent asks which language to continue in, and the answer is kept here.
  // (A design's old "language" slot stays empty.)
  const languageRow = make("div", "", body, "controls language-row");
  languageRow.hidden = true;
  let chosenLanguage = "";
  const chatArea = make("div", "", body, "chat-area");
  chatArea.hidden = true;
  const messages = make("div", "", chatArea, "messages");
  messages.setAttribute("role", "log");
  messages.setAttribute("aria-label", "Conversation");
  const chatFooter = make("div", "", chatArea, "chat-footer");
  const form = make("form", "", chatFooter, "controls composer");
  const input = make("input", "", form);
  input.placeholder = "Type a message…";
  input.setAttribute("aria-label", "Message");
  input.autocomplete = "off";
  input.maxLength = 2500;
  const send = make("button", "Send", form, "send");
  send.type = "submit";
  const reset = button("New conversation", chatFooter);
  reset.className = "reset-chat";
  reset.hidden = true;
  const talkArea = make("div", "", body, "talk-area");
  talkArea.hidden = true;
  const voice = button("", talkArea);
  voice.className = "voice-orb";
  const micGlyph = make("span", "", voice, "mic-glyph");
  micGlyph.setAttribute("aria-hidden", "true");
  const callStatus = make("p", "", talkArea, "call-status");
  callStatus.setAttribute("role", "status");
  const captions = make("div", "", talkArea, "voice-captions");
  captions.hidden = true;
  captions.setAttribute("aria-label", "Live captions");
  const callerCaption = make("p", "", captions, "caller-caption");
  const agentCaption = make("p", "", captions, "agent-caption");
  // The whole call, both sides in order: shown instead of the latest captions when the widget is expanded.
  const transcript = make("div", "", captions, "voice-transcript");
  transcript.setAttribute("role", "log");
  transcript.setAttribute("aria-label", "Call transcript");
  let transcriptLines = [];
  let transcriptTurn = false;  // the agent started a new turn: its next caption starts a new line
  let captionsShown = false;
  const voiceActions = make("div", "", talkArea, "controls voice-actions");
  voiceActions.hidden = true;
  const mute = button("Mute", voiceActions);
  mute.setAttribute("aria-label", "Mute microphone");
  const playVoice = button("Play voice audio", voiceActions);
  playVoice.hidden = true;
  const toggleTalk = button("Enable push-to-talk", voiceActions);
  toggleTalk.hidden = true;
  const holdTalk = button("Hold to talk", voiceActions);
  holdTalk.hidden = true;
  holdTalk.classList.add("hold-talk");
  holdTalk.setAttribute("aria-keyshortcuts", "Space");
  const callHint = make("p", "Uses your microphone. Headphones work best.", talkArea, "call-hint");
  make("footer", "Powered by Aplomb", panel, "widget-footer");
  for (const [tab, area, mode] of [[chatTab, chatArea, "chat"], [talkTab, talkArea, "talk"]]) {
    tab.id = scope + "-" + mode + "-tab";
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-controls", scope + "-" + mode + "-area");
    area.id = scope + "-" + mode + "-area";
    area.setAttribute("role", "tabpanel");
    area.setAttribute("aria-labelledby", tab.id);
  }
  const launcher = button("Chat with us", shell);
  launcher.className = "launcher standard-launcher";
  launcher.hidden = inline;
  launcher.setAttribute("aria-expanded", String(!panel.hidden));

  const designNodes = {
    panel, composer: form, launcher, title, close, expand: expandButton, messages, status, captions, access, verification, language: languageRow,
    input, send, voice, "play-voice": playVoice, "push-to-talk": toggleTalk, "hold-to-talk": holdTalk, reset, mute,
  };
  const allowedTags = new Set(${JSON.stringify([...widgetTags])});
  const allowedAttrs = new Set(${JSON.stringify([...widgetAttributes])});
  // A custom design's HTML goes in this root, inside the widget, in the page itself.
  const designRoot = make("div", "", null, "widget-root");
  let customLayout = false;
  let designExpand = false;
  let designMute = false;
  // The launcher's text: the deployment's Launcher text when set, else the design's own label, else the default.
  const launcherText = () => settings?.widget_launcher_text
    || label(launcher, settings?.voice && !settings?.chat ? "Talk to us" : "Chat with us");
  const label = (node, fallback) => node.dataset.widgetLabel || fallback;

  function renderDesign(design) {
    const template = document.createElement("template");
    template.innerHTML = design.html;
    for (const element of template.content.querySelectorAll("*")) {
      if (element.namespaceURI !== "http://www.w3.org/1999/xhtml" || !allowedTags.has(element.localName)) return;
      for (const attr of element.attributes) {
        const isImage = element.localName === "img" && (["alt", "width", "height"].includes(attr.name)
          || (attr.name === "src" && /^data:image\/(png|jpeg|gif|webp);base64,[a-z0-9+/=]+$/i.test(attr.value)));
        if (attr.namespaceURI || (!allowedAttrs.has(attr.name) && !/^aria-[a-z-]+$/.test(attr.name) && !isImage)) return;
      }
    }
    const placeholders = new Map([...template.content.querySelectorAll("[data-widget]")].map(node => [node.dataset.widget, node]));
    if (["launcher", "panel", "messages", "composer"].some(slot => !placeholders.has(slot))) return;
    customLayout = true;
    shell.classList.add("custom-layout");
    panel.classList.remove("standard");
    voice.classList.remove("voice-orb");
    voice.removeAttribute("aria-label");
    delete voice.dataset.live;
    close.classList.remove("close-widget");
    // Without an expand slot in the design, the runtime's expand button keeps its own icon.
    designExpand = placeholders.has("expand");
    expandButton.classList.toggle("expand-widget", !designExpand);
    close.removeAttribute("aria-label");
    launcher.classList.remove("standard-launcher");
    reset.classList.remove("reset-chat");
    for (const [slot, node] of Object.entries(designNodes)) {
      const replacement = placeholders.get(slot);
      const previous = node.dataset.designClass;
      if (previous) node.classList.remove(...previous.split(" "));
      const classes = replacement ? [...replacement.classList] : [];
      if (classes.length) node.classList.add(...classes);
      node.dataset.designClass = classes.filter(name => !["launcher", "panel", "messages", "status", "controls", "send"].includes(name)).join(" ");
      node.dataset.widget = slot;
      node.dataset.widgetLabel = replacement?.dataset.widgetLabel?.trim() || "";
      if (replacement?.id) node.id = replacement.id;
      else node.removeAttribute("id");
      const slotStyle = replacement?.getAttribute("style");
      if (slotStyle) node.setAttribute("style", slotStyle);
      else node.removeAttribute("style");
      if (!replacement) continue;
      if (slot === "panel" || slot === "composer") node.replaceChildren(...replacement.childNodes);
      replacement.replaceWith(node);
    }
    if (!panel.contains(title)) { fallbackHeader.prepend(title); panel.prepend(fallbackHeader); }
    if (!panel.contains(close)) {
      fallbackHeader.append(close);
      if (!panel.contains(fallbackHeader)) panel.prepend(fallbackHeader);
    }
    if (!panel.contains(expandButton)) close.before(expandButton);
    // Without a mute slot, the runtime puts its mute button beside the voice button during a call.
    designMute = placeholders.has("mute");
    mute.classList.toggle("mute-call", !designMute);
    for (const node of [status, access, verification, languageRow]) {
      if (!panel.contains(node)) form.before(node);
    }
    for (const node of [input, send, voice, playVoice, toggleTalk, holdTalk, reset]) {
      if (!form.contains(node)) form.append(node);
    }
    if (!panel.contains(mute)) voice.before(mute);
    for (const [node, fallback] of [[close,"Close"], [send,"Send"], [playVoice,"Play voice audio"], [reset,"New conversation"]]) {
      node.textContent = label(node, fallback);
    }
    drawHoldTalk();
    input.placeholder = label(input, "Type a message");
    input.setAttribute("aria-label", input.placeholder);
    launcher.textContent = launcherText();
    close.hidden = inline;
    updateVoiceButton();
    designStyle.textContent = scopeCss(design.css, thisWidget);
    designRoot.replaceChildren(template.content);
    if (designRoot.parentNode !== shell) shell.replaceChildren(designRoot);
    draw();
    updateControls();
  }

  let settings;
  let authToken = "";
  let verificationToken = "";
  let authenticated = false;
  let history = [];
  let intake;
  let intakeMessages = [];
  let conversationEnded = false;
  let busy = false;
  let chatTurn = null;  // the chat reply on its way, if any (see sendChat)
  let liveCall;
  let pushToTalk = false;
  let mode = "chat";
  let loadingConfig = false;
  let callFeedback = "";
  let popup;
  let state;
  let lastReplyResource = null;

  const show = text => { status.textContent = text || ""; };
  // Custom designs style voice mode from their root (.widget-root): data-call="connecting|listening|thinking|speaking" while a call runs.
  // A deployment with voice and no chat opens on its voice screen: data-call="ready" until the call starts and after it ends.
  // The widget element carries it too, for the site's own CSS.
  const voiceOnly = () => customLayout && Boolean(settings?.voice && !settings?.chat);
  const markCall = stage => {
    if (stage === "speaking" && host.dataset.call !== "speaking") transcriptTurn = true;
    for (const node of [host, designRoot]) {
      if (liveCall && stage) node.dataset.call = stage;
      else if (!liveCall && voiceOnly()) node.dataset.call = "ready";
      else if (!liveCall) delete node.dataset.call;
    }
    syncCaptions();
  };
  // Expanded: the widget and the design's root carry data-expanded while it's open as a centered window.
  let expanded = false;
  let pageOverflow = null;
  function syncCaptions() {
    captions.hidden = !captionsShown && !(expanded && (Boolean(liveCall) || !customLayout || voiceOnly()));
  }
  function addTranscript(from, text) {
    const last = transcriptLines.at(-1);
    if (last?.from === from && !(from === "agent" && transcriptTurn)) last.text = (last.text + " " + text).trim().slice(-4000);
    else transcriptLines.push({ from, text });
    if (from === "agent") transcriptTurn = false;
    transcriptLines = transcriptLines.slice(-80);
    transcript.replaceChildren(...transcriptLines.map(line => make("p", line.text, null, line.from + "-line")));
    captions.scrollTop = captions.scrollHeight;
  }
  // The expand and collapse icons: arrows out and in, drawn in the widget's text color. Sites and designs restyle or
  // replace them with CSS (the svg has class expand-icon; the widget and design root carry data-expanded).
  const expandIconPaths = ["M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7", "M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"];
  function expandIcon() {
    const svgNs = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNs, "svg");
    for (const [name, value] of [["viewBox", "0 0 24 24"], ["fill", "none"], ["stroke", "currentColor"], ["stroke-width", "2"],
      ["stroke-linecap", "round"], ["stroke-linejoin", "round"], ["aria-hidden", "true"], ["class", "expand-icon"]]) svg.setAttribute(name, value);
    const path = document.createElementNS(svgNs, "path");
    path.setAttribute("d", expandIconPaths[expanded ? 1 : 0]);
    svg.append(path);
    return svg;
  }
  function updateExpand() {
    expandButton.hidden = !settings || settings.widget_expand === false;
    expandButton.setAttribute("aria-pressed", String(expanded));
    expandButton.title = expanded ? "Collapse" : label(expandButton, "Expand");
    expandButton.setAttribute("aria-label", expandButton.title);
    if (expandButton.dataset.icon !== String(expanded)) {
      expandButton.dataset.icon = String(expanded);
      expandButton.replaceChildren(expandIcon());
    }
  }
  function setExpanded(next) {
    if (next === expanded || (next && expandButton.hidden)) return;
    expanded = next;
    if (next) {
      if (mount) host.style.minHeight = host.offsetHeight + "px";
      panel.hidden = false;
      launcher.setAttribute("aria-expanded", "true");
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-modal", "true");
      if (!preview) {
        pageOverflow = document.documentElement.style.overflow;
        document.documentElement.style.overflow = "hidden";
      }
    } else {
      host.style.removeProperty("min-height");
      panel.removeAttribute("role");
      panel.removeAttribute("aria-modal");
      if (pageOverflow !== null) {
        document.documentElement.style.overflow = pageOverflow;
        pageOverflow = null;
      }
    }
    shell.classList.toggle("expanded", expanded);
    for (const node of [host, designRoot]) node.toggleAttribute("data-expanded", expanded);
    syncCaptions();
    updateExpand();
    messages.scrollTop = messages.scrollHeight;
  }
  expandButton.onclick = () => setExpanded(!expanded);
  shell.addEventListener("click", event => { if (expanded && !panel.contains(event.target)) setExpanded(false); });
  document.addEventListener("keydown", event => {
    if (expanded && event.key === "Escape") { setExpanded(false); expandButton.focus(); }
  });
  const supportsVoice = () => typeof RTCPeerConnection !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);
  function updateVoiceButton() {
    if (customLayout) {
      voice.textContent = liveCall ? "End voice" : label(voice, "Start voice");
      voice.setAttribute("aria-pressed", String(Boolean(liveCall)));
    } else {
      voice.dataset.live = String(Boolean(liveCall));
      voice.setAttribute("aria-label", liveCall ? "End call" : "Start call");
    }
  }
  const showVoice = text => {
    if (customLayout) show(text);
    else {
      callFeedback = text || "";
      updateControls();
    }
  };
  const updateControls = () => {
    shell.dataset.mode = customLayout ? "custom" : mode;
    const ready = !!settings && (settings.access !== "session" || authenticated);
    const voiceAvailable = !!settings?.voice && (preview || (customLayout
      ? typeof RTCPeerConnection !== "undefined" : supportsVoice()));
    input.hidden = send.hidden = !settings?.chat;
    const intakeUnavailable = settings?.intake && settings.intake_ready === false;
    input.disabled = send.disabled = (busy && !chatTurn) || !ready || intakeUnavailable || intake?.status === "ended" || conversationEnded;
    voice.hidden = !settings?.voice || (customLayout && !voiceAvailable);
    voice.disabled = !liveCall && (busy || !ready || !voiceAvailable || intakeUnavailable);
    if (!liveCall) markCall();
    if (!customLayout) {
      modeSwitch.hidden = !(settings?.chat && settings?.voice);
      chatArea.hidden = !settings?.chat || mode !== "chat";
      talkArea.hidden = !settings?.voice || mode !== "talk";
      for (const [tab, active] of [[chatTab, mode === "chat"], [talkTab, mode === "talk"]]) {
        tab.setAttribute("aria-selected", String(active));
        tab.tabIndex = active ? 0 : -1;
      }
      voiceActions.hidden = !liveCall;
      callStatus.textContent = !voiceAvailable ? "Microphone access requires a supported browser and a secure page."
        : !ready ? "Sign in to start a call."
        : intakeUnavailable ? "Record verification is currently unavailable."
        : callFeedback || "Tap to talk to " + title.textContent;
      callHint.hidden = Boolean(liveCall);
    }
    // With push-to-talk the microphone is only open while "Hold to talk" is held, so there's nothing to mute.
    mute.hidden = (customLayout && !liveCall) || Boolean(liveCall && pushToTalk);
    mute.disabled = !liveCall?.stream && !liveCall?.sample;
    mute.title = liveCall?.muted ? "Unmute microphone" : "Mute microphone";
    mute.setAttribute("aria-label", mute.title);
    mute.setAttribute("aria-pressed", String(Boolean(liveCall?.muted)));
    mute.textContent = customLayout && !designMute ? "" : liveCall?.muted ? "Unmute" : label(mute, "Mute");
    updateVoiceButton();
    updateExpand();
    toggleTalk.hidden = !liveCall || settings?.push_to_talk !== "optional";
    toggleTalk.setAttribute("aria-pressed", String(pushToTalk));
    toggleTalk.textContent = pushToTalk ? "Disable push-to-talk" : label(toggleTalk, "Enable push-to-talk");
    holdTalk.hidden = !liveCall || !pushToTalk;
    holdTalk.disabled = !liveCall?.stream && !liveCall?.sample;
    reset.disabled = busy || Boolean(liveCall);
    reset.hidden = !customLayout && !history.length && !intakeMessages.length;
    login.hidden = !settings?.login_url || authenticated;
    connect.hidden = !settings?.sign_in || authenticated;
    verify.hidden = !settings?.verification || !ready
      || (settings.intake && (settings.intake_verifies_record || intake?.status !== "complete") && (customLayout || mode === "chat"))
      || (settings.intake_verifies_record && mode === "talk");
    access.hidden = login.hidden && connect.hidden && verify.hidden;
  };
  const draw = () => {
    messages.replaceChildren();
    const opening = settings?.opening ?? (settings?.welcome ? [settings.welcome] : []);
    for (const line of opening) make("p", line, messages);
    for (const { from, message } of intakeMessages) make("p", message, messages, from);
    for (const { from, message } of history) make("p", message, messages, from);
    messages.scrollTop = messages.scrollHeight;
  };
  const resetHistory = () => {
    history = [];
    conversationEnded = false;
    chosenLanguage = "";  // a new conversation is asked again
    intake = undefined;
    intakeMessages = [];
    input.value = "";
    verificationCode.value = "";
    verification.hidden = true;
    draw();
  };
  const request = async (path, body, method = body ? "POST" : "GET", signal) => {
    if (preview) return { messages: [...(body?.messages ?? []), { from: "bot", to: "user", message: "This is a sample reply. Your published widget uses the agent’s responses." }] };
    const headers = {};
    if (body) headers["Content-Type"] = "application/json";
    if (authToken) headers.Authorization = "Bearer " + authToken;
    if (verificationToken) headers["X-Agent-Verification"] = verificationToken;
    const response = await fetch(new URL(path, base), {
      credentials: "include", method, headers, signal,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const result = response.status === 204 ? {} : await response.json();
    if (!response.ok) {
      if (result.code === "AUTH_REQUIRED") {
        authToken = "";
        authenticated = false;
        verificationToken = "";
        lastReplyResource = null;
        resetHistory();
      }
      if (result.code === "VERIFICATION_REQUIRED") {
        verificationToken = "";
        lastReplyResource = null;
        resetHistory();
      }
      throw new Error(result.error || "The assistant could not complete this request.");
    }
    return result;
  };
  function selectMode(next, focus = false) {
    if (mode !== next) {
      stopVoice();
      callFeedback = "";
      mode = next;
      updateControls();
      if (mode === "chat") draw();
    }
    if (focus) (next === "chat" ? chatTab : talkTab).focus();
  }
  chatTab.onclick = () => selectMode("chat");
  talkTab.onclick = () => selectMode("talk");
  modeSwitch.onkeydown = event => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === "Home" ? "chat" : event.key === "End" ? "talk" : mode === "chat" ? "talk" : "chat";
    selectMode(next, true);
  };

  function applyAppearance() {
    title.textContent = settings.widget_title || settings.name || "Assistant";
    subtitle.textContent = settings.widget_subtitle ?? "AI assistant";
    subtitle.hidden = !subtitle.textContent;
    panel.setAttribute("aria-label", title.textContent + " assistant");
    launcher.textContent = launcherText();
    const theme = settings.widget_theme || "dark";
    host.dataset.widgetTheme = theme;
    panel.dataset.theme = theme;
    let colors = "";
    if (/^#[\da-f]{6}$/i.test(settings.color)) {
      const luminance = [1, 3, 5].map(offset => {
        const channel = parseInt(settings.color.slice(offset, offset + 2), 16) / 255;
        return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
      });
      const light = .2126 * luminance[0] + .7152 * luminance[1] + .0722 * luminance[2] > .179;
      colors = "--accent:" + settings.color + ";--on-accent:" + (light ? "#000" : "#fff") + ";";
    }
    settingsStyle.textContent = thisWidget + "{" + colors + "--launcher-alignment:" + (settings.placement === "left" ? "start" : "end") + "}";
    shell.classList.toggle("left", !mount && settings.placement === "left");
  }

  const initialize = async () => {
    if (loadingConfig) return;
    loadingConfig = true;
    updateControls();
    try {
      settings = await request("config");
      mode = settings.chat ? "chat" : "talk";
      applyAppearance();
      if (settings.login_url) login.href = settings.login_url;
      if (authenticated && !settings.authenticated) resetHistory();
      authenticated = settings.authenticated;
      sendCode.hidden = !settings.can_send_code;
      draw();
      show(!settings.chat && !settings.voice ? "This assistant is unavailable right now."
        : settings.intake && settings.intake_ready === false ? "Record verification is currently unavailable."
        : settings.access === "session" && !authenticated ? "Sign in to start a conversation."
        : settings.widget_design && settings.voice && !settings.chat ? "Tap the button to start talking." : "");
      if (settings.widget_design) renderDesign(settings.widget_design);
    } catch (error) { show(error.message); }
    finally { loadingConfig = false; updateControls(); shell.hidden = false; }
  };
  launcher.onclick = () => {
    panel.hidden = !panel.hidden;
    if (panel.hidden) stopVoice();
    launcher.setAttribute("aria-expanded", String(!panel.hidden));
    if (!panel.hidden) {
      if (!settings) void initialize();
      else if ((customLayout || mode === "chat") && !input.disabled && !input.hidden) input.focus();
    }
  };
  close.onclick = () => { setExpanded(false); stopVoice(); panel.hidden = true; launcher.setAttribute("aria-expanded", "false"); launcher.focus(); };
  reset.onclick = () => { verificationToken = ""; lastReplyResource = null; resetHistory(); show(""); updateControls(); };
  verify.onclick = () => { stopVoice(); verification.hidden = !verification.hidden; if (!verification.hidden) reference.focus(); };
  connect.onclick = () => {
    state = Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, "0")).join("");
    const target = new URL("authorize", base);
    target.search = new URLSearchParams({ origin: location.origin, state });
    popup = window.open(target, "_blank", "popup,width=440,height=440");
    if (!popup) show("Allow the sign-in popup and try again.");
  };
  window.addEventListener("message", event => {
    if (!base || event.origin !== base.origin || event.source !== popup || event.data?.type !== "orchestrator-agent-auth"
      || !state || event.data.state !== state) return;
    state = "";
    if (!event.data.token) { show("Open the sign-in page, sign in, then connect your account."); return; }
    authToken = event.data.token;
    authenticated = true;
    updateControls();
    show("Account connected.");
  });
  async function performVerification(step) {
    const ref = reference.value.trim();
    if (!ref || (step === "confirm" && !verificationCode.value.trim())) return;
    sendCode.disabled = confirmCode.disabled = true;
    try {
      const result = await request("verification/" + step, { reference: ref, code: step === "confirm" ? verificationCode.value : undefined });
      if (step === "start") show("If the reference is eligible, a code will be sent to the contact on file.");
      else {
        verificationToken = result.token;
        if (lastReplyResource && lastReplyResource !== ref) resetHistory();
        lastReplyResource = ref;
        verificationCode.value = "";
        verification.hidden = true;
        show("Verified. You can continue the conversation.");
      }
    } catch (error) { show(error.message); }
    finally { sendCode.disabled = confirmCode.disabled = false; updateControls(); }
  }
  sendCode.onclick = () => void performVerification("start");
  verification.onsubmit = event => { event.preventDefault(); void performVerification("confirm"); };

  // The newest message wins: sending again while a reply is on its way drops that reply, and the agent answers the
  // messages together, so a visitor can correct or add to a question without waiting.
  async function sendChat(optimistic) {
    chatTurn?.controller.abort();
    const turn = { controller: new AbortController() };
    chatTurn = turn;
    busy = true;
    updateControls();
    show("Waiting for a reply…");
    history.push(optimistic);
    draw();
    try {
      const result = await request("chat", { messages: history.slice(-28),
        ...(chosenLanguage ? { language: chosenLanguage } : {}),
        ...(intake?.session_id ? { intake_session: intake.session_id } : {}),
      }, "POST", turn.controller.signal);
      if (chatTurn !== turn) return;
      if (result.language) chosenLanguage = result.language;
      history = result.messages;
      conversationEnded = result.ended === true;
      draw();
      show(conversationEnded ? "Conversation ended. Select New conversation to start again." : "");
    } catch (error) {
      if (chatTurn !== turn) return;
      // Put back what went unanswered (one message or several sent in a row) so it can be sent again.
      const unanswered = [];
      while (history.at(-1)?.from === "user") unanswered.unshift(history.pop().message);
      if (unanswered.length && !input.value.trim()) input.value = unanswered.join("\n");
      draw();
      show(error.message);
    } finally {
      if (chatTurn === turn) { chatTurn = null; busy = false; updateControls(); }
    }
  }
  async function sendIntake(answer) {
    busy = true;
    updateControls();
    show("Checking your answer…");
    try {
      const choosing = settings.ask_language && !chosenLanguage && !intake?.session_id;  // the language, not a verification answer
      const result = await request("intake", { answer, session_id: intake?.session_id, language: chosenLanguage || undefined });
      if (result.language) chosenLanguage = result.language;
      intake = result;
      intakeMessages.push({ from: "user", message: choosing ? answer : "Answer submitted" });
      if (result.message) intakeMessages.push({ from: "bot", message: result.message });
      draw();
      show(result.ended === true ? "Conversation ended. Select New conversation to start again." : "");
    } catch (error) { show(error.message); }
    finally { busy = false; updateControls(); }
  }
  form.onsubmit = event => {
    event.preventDefault();
    const message = input.value.trim();
    if (!message || (busy && !chatTurn) || input.disabled) return;
    input.value = "";
    if (settings?.intake && intake?.status !== "complete") void sendIntake(message);
    else void sendChat({ from: "user", to: "bot", message });
  };

  function mic(open) {
    if (!liveCall) return;
    const enabled = open && !liveCall.muted;
    for (const track of liveCall.stream?.getAudioTracks() ?? []) track.enabled = enabled;
    holdTalk.setAttribute("aria-pressed", String(enabled && pushToTalk));
    drawHoldTalk();
  }
  // "Hold to talk", with what to do next under it: hold the Space bar, or, while held, let go when done.
  function drawHoldTalk() {
    const held = holdTalk.getAttribute("aria-pressed") === "true";
    const main = make("span", held ? "Listening…" : label(holdTalk, "Hold to talk"), null, "talk-label");
    const hint = make("span", held ? "Let go when you’re done" : "or hold the Space bar", null, "talk-key");
    holdTalk.replaceChildren(main, hint);
  }
  drawHoldTalk();
  // With push-to-talk on, holding the Space bar anywhere on the page works like holding the button, except while
  // typing in a text field. It doesn't scroll the page or press whichever button has focus.
  function spaceToTalk(event) {
    if (event.code !== "Space" || event.ctrlKey || event.metaKey || event.altKey) return;
    if (!liveCall || !pushToTalk || holdTalk.hidden || holdTalk.disabled) return;
    const target = event.composedPath?.()[0] ?? event.target;
    if (target instanceof Element && target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])")) return;
    event.preventDefault();
    if (event.type === "keyup") mic(false);
    else if (!event.repeat) mic(true);
  }
  document.addEventListener("keydown", spaceToTalk, true);
  document.addEventListener("keyup", spaceToTalk, true);
  window.addEventListener("blur", () => { if (liveCall && pushToTalk) mic(false); });
  mute.onclick = () => {
    if (!liveCall) return;
    liveCall.muted = !liveCall.muted;
    mic(!pushToTalk);
    updateControls();
  };
  toggleTalk.onclick = () => {
    pushToTalk = !pushToTalk;
    if (pushToTalk && liveCall) liveCall.muted = false;  // mute is put away: holding the button must open the microphone
    mic(!pushToTalk);
    updateControls();
  };
  holdTalk.onpointerdown = event => {
    holdTalk.setPointerCapture(event.pointerId);
    mic(true);
  };
  holdTalk.onpointerup = holdTalk.onpointercancel = holdTalk.onlostpointercapture = holdTalk.onblur = () => {
    if (pushToTalk) mic(false);
  };
  holdTalk.onkeydown = event => {  // the Space bar is handled for the whole page above
    if (event.key === "Enter") { event.preventDefault(); if (!event.repeat) mic(true); }
  };
  holdTalk.onkeyup = event => {
    if (event.key === "Enter") { event.preventDefault(); mic(false); }
  };

  function stopVoice(message) {
    if (!liveCall) return;
    const call = liveCall;
    liveCall = undefined;
    pushToTalk = false;
    holdTalk.setAttribute("aria-pressed", "false");
    drawHoldTalk();
    clearTimeout(call.timer);
    clearTimeout(call.slowTimer);
    captionsShown = false;
    callerCaption.textContent = agentCaption.textContent = "";
    call.peer?.close();
    call.stream?.getTracks().forEach(track => track.stop());
    call.speaker?.pause();
    if (call.speaker) call.speaker.srcObject = null;
    markCall();
    if (call.id) void request("voice/" + call.id, undefined, "DELETE").catch(() => {});
    playVoice.hidden = true;
    if (message) showVoice(message);
    updateControls();
  }

  function localIce(peer) {
    if (peer.iceGatheringState === "complete") return Promise.resolve();
    return new Promise(resolve => {
      const done = () => {
        clearTimeout(timer);
        peer.removeEventListener("icegatheringstatechange", onChange);
        resolve();
      };
      const onChange = () => { if (peer.iceGatheringState === "complete") done(); };
      const timer = setTimeout(done, 3500);
      peer.addEventListener("icegatheringstatechange", onChange);
    });
  }

  playVoice.onclick = () => {
    if (liveCall?.speaker) void liveCall.speaker.play().then(() => { playVoice.hidden = true; }).catch(() => {});
  };
  // A call's state and captions, from the call's data channel (or the preview's sample call).
  function voiceEvent(data) {
      switch (data.event) {
        case "starting": markCall("connecting"); showVoice(title.textContent + " is getting ready…"); break;
        case "listening": markCall("listening"); showVoice(pushToTalk ? "Hold to talk when you’re ready." : "Go ahead, I’m listening."); break;
        case "thinking": markCall("thinking"); showVoice(title.textContent + " is thinking…"); break;
        case "speaking": markCall("speaking"); showVoice(title.textContent + " is speaking"); break;
        case "ended": stopVoice("Call ended."); break;
        case "caller_caption":
        case "agent_caption": {
          // Custom designs show captions only when they place the captions slot.
          if (typeof data.text !== "string" || (customLayout && !captions.isConnected)) return;
          if (data.event === "caller_caption") {
            callerCaption.textContent = data.text.slice(0, 4000);
            agentCaption.textContent = "";
          } else {
            agentCaption.textContent = (agentCaption.textContent + " " + data.text).trim().slice(-4000);
          }
          addTranscript(data.event === "caller_caption" ? "caller" : "agent", data.text.slice(0, 4000));
          captionsShown = true;
          syncCaptions();
          break;
        }
      }
  }
  function connectVoiceEvents(call) {
    const channel = call.peer.createDataChannel?.("orchestrator-voice");
    if (!channel) return false;
    channel.onmessage = message => {
      if (liveCall !== call || typeof message.data !== "string" || message.data.length > 24000) return;
      let data;
      try { data = JSON.parse(message.data); } catch { return; }
      if (data?.type === "orchestrator-voice") voiceEvent(data);
    };
    return true;
  }
  // In the console's preview the voice button runs a sample call, with no microphone or server, so the voice mode can
  // be seen and styled before publishing: each state in turn and a short transcript, until the visitor ends it.
  function sampleCall() {
    const call = { sample: true };
    liveCall = call;
    transcriptLines = [];
    transcript.replaceChildren();
    callerCaption.textContent = agentCaption.textContent = "";
    pushToTalk = settings.push_to_talk === "required";
    updateControls();
    const steps = [
      [0, { event: "starting" }],
      [900, { event: "speaking" }, { event: "agent_caption", text: "Hello! How can I help you today?" }],
      [2600, { event: "listening" }],
      [1800, { event: "caller_caption", text: "I’d like to check the status of my claim." }, { event: "thinking" }],
      [1400, { event: "speaking" }, { event: "agent_caption", text: "Sure. Could you tell me your claim number?" }],
      [2600, { event: "listening" }],
    ];
    const next = index => {
      if (liveCall !== call || index >= steps.length) return;
      const [, ...events] = steps[index];
      for (const data of events) voiceEvent(data);
      updateControls();
      if (index + 1 < steps.length) call.timer = setTimeout(() => next(index + 1), steps[index + 1][0]);
    };
    next(0);
  }
  voice.onclick = async () => {
    if (liveCall) { stopVoice("Voice call ended."); return; }
    if (preview) { sampleCall(); return; }
    if (voice.disabled) return;
    const call = {};
    liveCall = call;
    transcriptLines = [];
    transcript.replaceChildren();
    markCall("connecting");
    pushToTalk = settings.push_to_talk === "required";
    showVoice("Waiting for microphone access…");
    updateControls();
    call.slowTimer = setTimeout(() => {
      if (liveCall === call) showVoice("Allow microphone access in your browser to continue.");
    }, 5000);
    call.timer = setTimeout(() => stopVoice("Microphone access timed out. Allow access in your browser and try again."), 30000);
    try {
      call.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false } });
      if (liveCall !== call) { call.stream.getTracks().forEach(track => track.stop()); return; }
      clearTimeout(call.slowTimer);
      clearTimeout(call.timer);
      showVoice("Connecting voice…");
      call.slowTimer = setTimeout(() => showVoice("Still connecting. Check your network if this continues."), 8000);
      call.timer = setTimeout(() => stopVoice("The voice connection timed out. Check your network and try again."), 25000);
      mic(!pushToTalk);
      updateControls();
      call.peer = new RTCPeerConnection({ bundlePolicy: "max-bundle", iceServers: settings.ice_servers ?? [] });
      const widgetEvents = connectVoiceEvents(call);
      call.speaker = new Audio();
      call.speaker.autoplay = true;
      call.peer.ontrack = event => {
        call.speaker.srcObject = event.streams[0] || new MediaStream([event.track]);
        void call.speaker.play().catch(() => { if (liveCall === call) playVoice.hidden = false; });
      };
      call.peer.onconnectionstatechange = () => {
        if (liveCall !== call) return;
        const state = call.peer.connectionState;
        if (state === "connected") {
          clearTimeout(call.timer);
          clearTimeout(call.slowTimer);
          showVoice("Voice connected.");
        } else if (state === "failed" || state === "closed") {
          stopVoice("Voice connection ended.");
        } else if (state === "disconnected") {
          clearTimeout(call.timer);
          clearTimeout(call.slowTimer);
          call.timer = setTimeout(() => stopVoice("The voice connection dropped."), 10000);
          showVoice("Reconnecting voice…");
        }
      };
      for (const track of call.stream.getAudioTracks()) call.peer.addTrack(track, call.stream);
      await call.peer.setLocalDescription(await call.peer.createOffer());
      await localIce(call.peer);
      if (liveCall !== call) return;
      const answer = await request("voice", {
        type: "offer", sdp: call.peer.localDescription.sdp,
        // A language already chosen in the chat carries over when it has a voice; otherwise the agent asks.
        ...(settings.voice_languages?.includes(chosenLanguage) ? { language: chosenLanguage } : {}),
        ...(widgetEvents ? { widget_events: true } : {}),
      });
      if (liveCall !== call) {
        void request("voice/" + answer.session_id, undefined, "DELETE").catch(() => {});
        return;
      }
      call.id = answer.session_id;
      await call.peer.setRemoteDescription({ type: answer.type, sdp: answer.sdp });
    } catch (error) {
      if (liveCall === call) stopVoice(error.name === "NotAllowedError" ? "Allow microphone access in your browser, then try again."
        : error.message || "Microphone or voice access is unavailable.");
    }
  };
  window.addEventListener("pagehide", () => stopVoice());
  if (preview) {
    const origin = location.origin;
    let previewDesign = null;
    window.addEventListener("message", event => {
      if (event.source !== controller || event.origin !== origin || event.data?.type !== "orchestrator-widget-preview") return;
      const { design, name, chat, voice: voiceEnabled, color, welcome, placement, widget_title, widget_subtitle, widget_launcher_text, widget_theme,
        widget_expand, push_to_talk } = event.data;
      if (design !== null && (typeof design?.html !== "string" || typeof design.css !== "string")) return;
      const first = !settings, previousWelcome = settings?.welcome;
      if (!settings && design) history = [
        { from: "user", to: "bot", message: "What can you help me with?" },
        { from: "bot", to: "user", message: "I can answer questions and help you get started." },
      ];
      if (!settings || (mode === "chat" && !chat) || (mode === "talk" && !voiceEnabled)) mode = chat ? "chat" : "talk";
      settings = { chat, voice: voiceEnabled, color, placement, welcome: welcome || "Hi! How can I help?", access: "public", name,
        widget_title, widget_subtitle, widget_launcher_text, widget_theme, widget_expand,
        push_to_talk: ["optional", "required"].includes(push_to_talk) ? push_to_talk : "off" };
      authenticated = true;
      applyAppearance();
      show("");
      updateControls();
      // The console sends every edit (each step of the color picker, each key in the CSS). Redraw only what changed:
      // the messages when the greeting does, the layout when its HTML does, and otherwise just the styles, so the
      // preview changes smoothly instead of flickering.
      if (first || settings.welcome !== previousWelcome) draw();
      if (design) {
        if (design.html !== previewDesign?.html) renderDesign(design);
        else if (design.css !== previewDesign.css) designStyle.textContent = scopeCss(design.css, thisWidget);
        previewDesign = design;
      }
      else close.hidden = launcher.hidden = Boolean(mount);  // the test page floats it like a website would
    });
    controller.postMessage({ type: "orchestrator-widget-preview-ready" }, origin);
  } else void initialize();
})();
`;
