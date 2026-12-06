import { widgetAttributes, widgetTags } from "./widgetDesign.js";
import { defaultWidgetStyles } from "./agentWidgetStyles.js";

export const agentWidget = String.raw`
(() => {
  "use strict";
  const script = document.currentScript;
  const preview = script?.hasAttribute("data-widget-preview") && window.parent !== window;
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
  const close = button("×", headerActions);
  close.className = "close-widget";
  close.setAttribute("aria-label", "Close");
  close.hidden = inline;
  const body = make("div", "", panel, "widget-body");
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
  const languageRow = make("div", "", body, "controls language-row");
  languageRow.hidden = true;
  make("span", "Language", languageRow);
  const language = make("select", "", languageRow);
  language.setAttribute("aria-label", "Language");
  language.style.cssText = "min-width: 0; flex: 1";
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
  const callHint = make("p", "Uses your microphone. Headphones work best.", talkArea, "call-hint");
  make("footer", "Powered by Orchestrator", panel, "widget-footer");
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
    panel, composer: form, launcher, title, close, messages, status, captions, access, verification, language: languageRow,
    input, send, voice, "play-voice": playVoice, "push-to-talk": toggleTalk, "hold-to-talk": holdTalk, reset,
  };
  const allowedTags = new Set(${JSON.stringify([...widgetTags])});
  const allowedAttrs = new Set(${JSON.stringify([...widgetAttributes])});
  // A custom design's HTML goes in this root, inside the widget, in the page itself.
  const designRoot = make("div", "", null, "widget-root");
  let customLayout = false;
  const fallbackLauncher = () => settings?.widget_launcher_text || (settings?.voice && !settings?.chat ? "Talk to us" : "Chat with us");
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
    for (const node of [status, access, verification, languageRow]) {
      if (!panel.contains(node)) form.before(node);
    }
    for (const node of [input, send, voice, playVoice, toggleTalk, holdTalk, reset]) {
      if (!form.contains(node)) form.append(node);
    }
    for (const [node, fallback] of [[close,"Close"], [send,"Send"], [playVoice,"Play voice audio"], [holdTalk,"Hold to talk"], [reset,"New conversation"]]) {
      node.textContent = label(node, fallback);
    }
    input.placeholder = label(input, "Type a message");
    input.setAttribute("aria-label", input.placeholder);
    launcher.textContent = label(launcher, fallbackLauncher());
    close.hidden = inline;
    updateVoiceButton();
    designStyle.textContent = scopeCss(design.css, thisWidget);
    designRoot.replaceChildren(template.content);
    if (designRoot.parentNode !== shell) shell.replaceChildren(designRoot);
    updateLanguages();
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
  let liveCall;
  let pushToTalk = false;
  let mode = "chat";
  let loadingConfig = false;
  let callFeedback = "";
  const selectedLanguages = {};
  let popup;
  let state;
  let lastReplyResource = null;

  const show = text => { status.textContent = text || ""; };
  // Custom designs style voice mode from their root (.widget-root): data-call="connecting|listening|thinking|speaking" while a call runs.
  // The widget element carries it too, for the site's own CSS.
  const markCall = stage => {
    for (const node of [host, designRoot]) {
      if (liveCall && stage) node.dataset.call = stage;
      else if (!liveCall) delete node.dataset.call;
    }
  };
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
    const ready = !!settings && (settings.access !== "session" || authenticated);
    const voiceAvailable = !!settings?.voice && (preview || (customLayout
      ? typeof RTCPeerConnection !== "undefined" : supportsVoice()));
    const voiceLanguageReady = !settings?.voice_languages?.length || settings.voice_languages.includes(language.value);
    input.hidden = send.hidden = !settings?.chat;
    const intakeUnavailable = settings?.intake && settings.intake_ready === false;
    input.disabled = send.disabled = busy || !ready || intakeUnavailable || intake?.status === "ended" || conversationEnded;
    voice.hidden = !settings?.voice || (customLayout && !voiceAvailable);
    voice.disabled = !liveCall && (busy || !ready || !voiceLanguageReady || !voiceAvailable || intakeUnavailable);
    if (!customLayout) {
      modeSwitch.hidden = !(settings?.chat && settings?.voice);
      chatArea.hidden = !settings?.chat || mode !== "chat";
      talkArea.hidden = !settings?.voice || mode !== "talk";
      for (const [tab, active] of [[chatTab, mode === "chat"], [talkTab, mode === "talk"]]) {
        tab.setAttribute("aria-selected", String(active));
        tab.tabIndex = active ? 0 : -1;
      }
      voiceActions.hidden = !liveCall;
      mute.disabled = !liveCall?.stream;
      mute.textContent = liveCall?.muted ? "Unmute" : "Mute";
      mute.setAttribute("aria-label", liveCall?.muted ? "Unmute microphone" : "Mute microphone");
      mute.setAttribute("aria-pressed", String(Boolean(liveCall?.muted)));
      callStatus.textContent = !voiceAvailable ? "Microphone access requires a supported browser and a secure page."
        : !ready ? "Sign in to start a call."
        : intakeUnavailable ? "Record verification is currently unavailable."
        : !voiceLanguageReady ? "Choose a language to start a call."
        : callFeedback || "Tap to talk to " + title.textContent;
      callHint.hidden = Boolean(liveCall);
    }
    updateVoiceButton();
    language.disabled = busy || Boolean(liveCall);
    toggleTalk.hidden = !liveCall || settings?.push_to_talk !== "optional";
    toggleTalk.setAttribute("aria-pressed", String(pushToTalk));
    toggleTalk.textContent = pushToTalk ? "Disable push-to-talk" : label(toggleTalk, "Enable push-to-talk");
    holdTalk.hidden = !liveCall || !pushToTalk;
    holdTalk.disabled = !liveCall?.stream;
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
    const opening = settings?.openings?.[language.value] ?? (settings?.welcome ? [settings.welcome] : []);
    for (const line of opening) make("p", line, messages);
    for (const { from, message } of intakeMessages) make("p", message, messages, from);
    for (const { from, message } of history) make("p", message, messages, from);
    messages.scrollTop = messages.scrollHeight;
  };
  const resetHistory = () => {
    history = [];
    conversationEnded = false;
    intake = undefined;
    intakeMessages = [];
    input.value = "";
    verificationCode.value = "";
    verification.hidden = true;
    draw();
  };
  const request = async (path, body, method = body ? "POST" : "GET") => {
    if (preview) return { messages: [...(body?.messages ?? []), { from: "bot", to: "user", message: "This is a sample reply. Your published widget uses the agent’s responses." }] };
    const headers = {};
    if (body) headers["Content-Type"] = "application/json";
    if (authToken) headers.Authorization = "Bearer " + authToken;
    if (verificationToken) headers["X-Agent-Verification"] = verificationToken;
    const response = await fetch(new URL(path, base), {
      credentials: "include", method, headers,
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
  function updateLanguages() {
    const voiceMode = customLayout ? !settings.chat : mode === "talk";
    const previous = customLayout ? language.value : selectedLanguages[mode];
    const codes = voiceMode ? settings.voice_languages : settings.languages;
    language.replaceChildren();
    languageRow.hidden = !Array.isArray(codes) || codes.length < 2;
    if (!Array.isArray(codes) || !codes.length) return;
    let names;
    try { names = new Intl.DisplayNames([navigator.language || "en"], { type: "language" }); } catch {}
    if (voiceMode && !settings.default_voice_language && codes.length > 1) {
      const planned = make("option", "Choose a language", language);
      planned.value = "";
    }
    for (const code of codes) {
      const option = make("option", names?.of(code) || code, language);
      option.value = code;
    }
    const preferred = voiceMode ? settings.default_voice_language : settings.default_language;
    if (codes.includes(previous)) language.value = previous;
    else if (codes.includes(preferred)) language.value = preferred;
  }
  language.onchange = () => {
    if (!customLayout) selectedLanguages[mode] = language.value;
    draw();
    if (customLayout) {
      show(settings?.voice && !settings.voice_languages?.includes(language.value)
        ? "Choose a voice-enabled language to start a call." : "");
    } else callFeedback = "";
    updateControls();
  };

  function selectMode(next, focus = false) {
    if (mode !== next) {
      stopVoice();
      callFeedback = "";
      mode = next;
      updateLanguages();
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
    launcher.textContent = label(launcher, fallbackLauncher());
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
      updateLanguages();
      applyAppearance();
      if (settings.login_url) login.href = settings.login_url;
      if (authenticated && !settings.authenticated) resetHistory();
      authenticated = settings.authenticated;
      sendCode.hidden = !settings.can_send_code;
      draw();
      show(!settings.chat && !settings.voice ? "This assistant is unavailable right now."
        : settings.intake && settings.intake_ready === false ? "Record verification is currently unavailable."
        : settings.access === "session" && !authenticated ? "Sign in to start a conversation." : "");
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
  close.onclick = () => { stopVoice(); panel.hidden = true; launcher.setAttribute("aria-expanded", "false"); launcher.focus(); };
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

  async function sendChat(optimistic) {
    busy = true;
    updateControls();
    show("Waiting for a reply…");
    history.push(optimistic);
    draw();
    try {
      const result = await request("chat", { messages: history.slice(-28),
        ...(settings?.chat_language_selection && language.value ? { language: language.value } : {}),
        ...(intake?.session_id ? { intake_session: intake.session_id } : {}),
      });
      history = result.messages;
      conversationEnded = result.ended === true;
      draw();
      show(conversationEnded ? "Conversation ended. Select New conversation to start again." : "");
    } catch (error) {
      if (history.at(-1) === optimistic) {
        history.pop();
        input.value = optimistic.message;
      }
      draw();
      show(error.message);
    } finally { busy = false; updateControls(); }
  }
  async function sendIntake(answer) {
    busy = true;
    updateControls();
    show("Checking your answer…");
    try {
      const result = await request("intake", { answer, session_id: intake?.session_id, language: language.value || undefined });
      intake = result;
      intakeMessages.push({ from: "user", message: "Answer submitted" });
      if (result.message) intakeMessages.push({ from: "bot", message: result.message });
      draw();
      show(result.ended === true ? "Conversation ended. Select New conversation to start again." : "");
    } catch (error) { show(error.message); }
    finally { busy = false; updateControls(); }
  }
  form.onsubmit = event => {
    event.preventDefault();
    const message = input.value.trim();
    if (!message || busy || input.disabled) return;
    input.value = "";
    if (settings?.intake && intake?.status !== "complete") void sendIntake(message);
    else void sendChat({ from: "user", to: "bot", message });
  };

  function mic(open) {
    if (!liveCall?.stream) return;
    const enabled = open && !liveCall.muted;
    for (const track of liveCall.stream.getAudioTracks()) track.enabled = enabled;
    holdTalk.setAttribute("aria-pressed", String(enabled && pushToTalk));
  }
  mute.onclick = () => {
    if (!liveCall) return;
    liveCall.muted = !liveCall.muted;
    mic(!pushToTalk);
    updateControls();
  };
  toggleTalk.onclick = () => {
    pushToTalk = !pushToTalk;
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
  holdTalk.onkeydown = event => {
    if (event.key === " " || event.key === "Enter") { event.preventDefault(); mic(true); }
  };
  holdTalk.onkeyup = event => {
    if (event.key === " " || event.key === "Enter") { event.preventDefault(); mic(false); }
  };

  function stopVoice(message) {
    if (!liveCall) return;
    const call = liveCall;
    liveCall = undefined;
    pushToTalk = false;
    holdTalk.setAttribute("aria-pressed", "false");
    clearTimeout(call.timer);
    clearTimeout(call.slowTimer);
    captions.hidden = true;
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
  function connectVoiceEvents(call) {
    const channel = call.peer.createDataChannel?.("orchestrator-voice");
    if (!channel) return false;
    channel.onmessage = message => {
      if (liveCall !== call || typeof message.data !== "string" || message.data.length > 24000) return;
      let data;
      try { data = JSON.parse(message.data); } catch { return; }
      if (data?.type !== "orchestrator-voice") return;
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
          captions.hidden = false;
          break;
        }
      }
    };
    return true;
  }
  voice.onclick = async () => {
    if (preview) { showVoice("The microphone starts a call in your published widget."); return; }
    if (liveCall) { stopVoice("Voice call ended."); return; }
    if (voice.disabled) return;
    const call = {};
    liveCall = call;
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
        ...(language.value ? { language: language.value } : {}),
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
    window.addEventListener("message", event => {
      if (event.source !== window.parent || event.origin !== origin || event.data?.type !== "orchestrator-widget-preview") return;
      const { design, name, chat, voice: voiceEnabled, color, welcome, placement, widget_title, widget_subtitle, widget_launcher_text, widget_theme } = event.data;
      if (design !== null && (typeof design?.html !== "string" || typeof design.css !== "string")) return;
      if (!settings && design) history = [
        { from: "user", to: "bot", message: "What can you help me with?" },
        { from: "bot", to: "user", message: "I can answer questions and help you get started." },
      ];
      if (!settings || (mode === "chat" && !chat) || (mode === "talk" && !voiceEnabled)) mode = chat ? "chat" : "talk";
      settings = { chat, voice: voiceEnabled, color, placement, welcome: welcome || "Hi! How can I help?", access: "public", name,
        widget_title, widget_subtitle, widget_launcher_text, widget_theme };
      authenticated = true;
      applyAppearance();
      show("");
      updateControls();
      draw();
      if (design) renderDesign(design);
      else close.hidden = launcher.hidden = true;
    });
    window.parent.postMessage({ type: "orchestrator-widget-preview-ready" }, origin);
  } else void initialize();
})();
`;
