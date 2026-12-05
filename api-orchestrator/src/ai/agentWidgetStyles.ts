export const defaultWidgetStyles = `
  :host {
    --widget-bg: #11151b;
    --widget-surface: #191f28;
    --widget-line: #313948;
    --widget-text: #f3f5fa;
    --widget-muted: #aeb8ca;
    --widget-focus: #a1b8ff;
    --on-accent: #fff;
  }
  :host([data-widget-theme="light"]) {
    --widget-bg: #f8f9fd;
    --widget-surface: #fff;
    --widget-line: #d7deec;
    --widget-text: #172139;
    --widget-muted: #4e5c73;
    --widget-focus: #254bb5;
  }
  @media (prefers-color-scheme: light) {
    :host([data-widget-theme="auto"]) {
      --widget-bg: #f8f9fd;
      --widget-surface: #fff;
      --widget-line: #d7deec;
      --widget-text: #172139;
      --widget-muted: #4e5c73;
      --widget-focus: #254bb5;
    }
  }
  .shell:not(.inline):not(.custom-layout) { width: min(410px, calc(100% - 40px)); gap: 10px; }
  .launcher.standard-launcher {
    max-width: 100%; overflow-wrap: anywhere; border-radius: 999px;
    padding: 11px 18px; color: var(--on-accent); font-weight: 650;
  }
  .standard {
    display: flex; flex-direction: column;
    height: clamp(300px, 64dvh, 470px);
    background: var(--widget-bg); color: var(--widget-text);
    border: 1px solid var(--widget-line); border-radius: 17px;
  }
  .shell:not(.inline) .standard { max-height: calc(100dvh - 95px); }
  .standard[data-theme="dark"] { color-scheme: dark; }
  .standard[data-theme="light"] { color-scheme: light; }
  .standard[data-theme="auto"] { color-scheme: light dark; }
  .standard button:focus-visible, .standard a:focus-visible,
  .standard input:focus-visible, .standard select:focus-visible, .launcher:focus-visible {
    outline: 2px solid var(--widget-focus); outline-offset: 2px;
  }
  .standard .widget-header :is(button,a):focus-visible { outline-color: var(--on-accent); }
  .standard .widget-header {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
    padding: 13px 15px; gap: 8px 12px; border: 0;
    color: var(--on-accent); background: var(--accent);
  }
  .standard .identity { flex: 1 1 116px; min-width: 0; overflow-wrap: anywhere; }
  .standard .identity strong { display: block; font-size: 17px; line-height: 1.25; }
  .standard .subtitle { display: block; font-size: 12px; margin-top: 3px; opacity: .94; }
  .standard .header-actions { display: flex; align-items: center; gap: 8px; }
  .standard .mode-switch {
    display: flex; gap: 2px; padding: 2px; border-radius: 999px;
    background: color-mix(in srgb, var(--on-accent) 19%, transparent);
  }
  .standard .mode-switch button, .standard .close-widget {
    border: 0; background: transparent; color: inherit; border-radius: 999px;
    font-size: 13px; font-weight: 600;
  }
  .standard .mode-switch button { min-width: 47px; padding: 4px 10px; }
  .standard .mode-switch [aria-selected="true"] { background: var(--on-accent); color: var(--accent); }
  .standard .close-widget { font-size: 22px; min-width: 30px; padding: 0 5px; line-height: 1.35; }
  .standard .widget-body { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: auto; }
  .standard .chat-area { display: flex; flex: 1; flex-direction: column; min-height: 155px; }
  .standard .messages { height: auto; flex: 1; padding: 14px; }
  .standard .messages p {
    background: var(--widget-surface); border: 1px solid var(--widget-line);
    padding: 9px 12px; max-width: 88%; border-radius: 13px 13px 13px 4px;
  }
  .standard .messages .user {
    background: var(--accent); border-color: transparent; color: var(--on-accent);
    border-radius: 13px 13px 4px 13px;
  }
  .standard .chat-footer { background: var(--widget-surface); border-top: 1px solid var(--widget-line); }
  .standard .composer { padding: 10px; gap: 8px; flex-wrap: nowrap; }
  .standard :is(input,select) {
    min-width: 0; padding: 7px 10px;
    border: 1px solid var(--widget-line); border-radius: 9px;
    background: var(--widget-bg); color: var(--widget-text);
  }
  .standard .composer input { flex: 1; border-radius: 999px; padding-inline: 12px; }
  .standard input::placeholder { color: var(--widget-muted); opacity: 1; }
  .standard .send { border-radius: 999px; padding-inline: 14px; color: var(--on-accent); font-weight: 650; }
  .standard .reset-chat { margin: 0 10px 8px; padding: 2px 4px; background: none; border: 0; color: var(--widget-muted); font-size: 12px; }
  .standard .reset-chat:hover { color: var(--widget-text); text-decoration: underline; }
  .standard .access-controls, .standard .verify-form, .standard .voice-actions { padding: 8px 12px; gap: 8px; }
  .standard .access-controls a { color: var(--widget-focus); }
  .standard :is(.access-controls, .verify-form, .voice-actions) button {
    color: var(--widget-text); background: var(--widget-surface); border-color: var(--widget-line); font-size: 13px;
  }
  .standard .voice-actions [aria-pressed="true"] { border-color: var(--widget-focus); }
  .standard .status { padding: 6px 12px 0; color: var(--widget-muted); font-size: 13px; overflow-wrap: anywhere; }
  .standard .language-row { padding: 8px 12px; font-size: 13px; }
  .standard .language-row select { max-width: 60%; }
  .standard .talk-area {
    flex: 1; display: grid; align-content: center; justify-items: center;
    gap: 12px; padding: 23px 12px 18px; text-align: center; min-height: min-content;
  }
  .standard .voice-orb {
    display: grid; place-items: center; width: clamp(76px, 24dvh, 116px); aspect-ratio: 1;
    padding: 0; border: 0; border-radius: 50%; color: var(--on-accent); background: var(--accent);
    box-shadow: 0 0 0 8px color-mix(in srgb, var(--accent) 23%, transparent);
  }
  .standard .voice-orb:disabled { cursor: not-allowed; }
  .standard .voice-orb:hover:not(:disabled) { filter: brightness(1.12); }
  .standard .voice-orb[data-live="true"] { background: #bb364b; color: #fff; box-shadow: 0 0 0 8px #bb364b33; }
  .standard .voice-orb[data-live="true"] .mic-glyph { width: 19px; height: 19px; background: currentColor; border: 0; border-radius: 4px; }
  .standard .voice-orb[data-live="true"] .mic-glyph::before,
  .standard .voice-orb[data-live="true"] .mic-glyph::after { display: none; }
  .standard .mic-glyph { display: block; position: relative; width: 23px; height: 21px; border: 2px solid currentColor; border-top: 0; border-radius: 0 0 15px 15px; }
  .standard .mic-glyph::before {
    position: absolute; content: ""; width: 10px; height: 19px; top: -7px; left: 50%; transform: translateX(-50%);
    background: currentColor; border-radius: 999px;
  }
  .standard .mic-glyph::after {
    position: absolute; content: ""; width: 12px; height: 8px; top: 100%; left: 50%; transform: translateX(-50%);
    background: linear-gradient(currentColor,currentColor) center top/2px 100% no-repeat, linear-gradient(currentColor,currentColor) center bottom/100% 2px no-repeat;
  }
  .standard .call-status { margin: 5px 0 0; font-weight: 650; overflow-wrap: anywhere; }
  .standard .call-hint { margin: 0; color: var(--widget-muted); font-size: 12px; }
  .standard .voice-captions {
    width: min(100%, 36ch); max-height: 8em; overflow: auto;
    font-size: 13px; text-align: start; overflow-wrap: anywhere;
  }
  .standard .voice-captions p { margin: 0 0 4px; }
  .standard .voice-captions .caller-caption { color: var(--widget-muted); }
  .standard .voice-actions { justify-content: center; padding: 0; }
  .standard .widget-footer {
    text-align: center; padding: 6px 10px; background: var(--widget-surface);
    border-top: 1px solid var(--widget-line); color: var(--widget-muted); font-size: 11px;
  }
`;
