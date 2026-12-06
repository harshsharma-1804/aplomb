// The conversation language is asked by the agent, not picked in the widget. When an agent offers more than one
// language, its opening ends with "Which language would you like to continue in: English or বাংলা?", and the
// visitor's first message answers it. The answer is recognised in code, not by the model: a language named in any
// of the offered languages ("Bengali", "বাংলা", "bangla please") or by position ("the second one", "2"). A first
// message that is something else (a question asked straight away) is answered in the language it is written in,
// or else the default language.

import { autoTranslation } from "./autoTranslate.js";

type Phrases = { ask: string; or: string; confirm: string; help: string };

// Built-in wording for common languages. Another configured language is still offered, recognised and answered
// (by the model, in that language); only these fixed lines fall back to the default language.
const PHRASES: Record<string, Phrases> = {
  en: { ask: "Which language would you like to continue in: {options}?", or: "or", confirm: "Great, let’s continue in English.", help: "How can I help?" },
  hi: { ask: "आप किस भाषा में बात करना चाहेंगे: {options}?", or: "या", confirm: "ठीक है, हम हिंदी में बात करेंगे।", help: "बताइए, मैं आपकी क्या मदद करूँ?" },
  bn: { ask: "আপনি কোন ভাষায় কথা বলতে চান: {options}?", or: "অথবা", confirm: "ঠিক আছে, আমরা বাংলায় কথা বলব।", help: "বলুন, কীভাবে সাহায্য করতে পারি?" },
  fr: { ask: "Dans quelle langue souhaitez-vous continuer : {options} ?", or: "ou", confirm: "Très bien, continuons en français.", help: "Comment puis-je vous aider ?" },
  es: { ask: "¿En qué idioma desea continuar: {options}?", or: "o", confirm: "Perfecto, sigamos en español.", help: "¿En qué puedo ayudarle?" },
  de: { ask: "In welcher Sprache möchten Sie fortfahren: {options}?", or: "oder", confirm: "Gut, machen wir auf Deutsch weiter.", help: "Wie kann ich Ihnen helfen?" },
  pt: { ask: "Em que idioma deseja continuar: {options}?", or: "ou", confirm: "Ótimo, vamos continuar em português.", help: "Como posso ajudar?" },
};
// "The second one": an ordinal beats a number word ("one" there isn't a choice).
const ORDINALS = [
  ["first", "पहला", "पहली", "প্রথম", "premier", "première", "primero", "primera", "erste", "ersten", "primeiro"],
  ["second", "दूसरा", "दूसरी", "দ্বিতীয়", "deuxième", "segundo", "segunda", "zweite", "zweiten"],
  ["third", "तीसरा", "तीसरी", "তৃতীয়", "troisième", "tercero", "tercera", "dritte", "dritten", "terceiro"],
];
const NUMBERS = [["1", "one", "एक", "এক", "un", "uno", "eins", "um"], ["2", "two", "दो", "দুই", "deux", "dos", "zwei", "dois"], ["3", "three", "तीन", "তিন", "trois", "tres", "drei", "três"]];
// Common spellings the browser's own language names miss ("Bengali" is "Bangla" there, "हिंदी" is "हिन्दी").
const EXTRA_NAMES: Record<string, string[]> = {
  en: ["english", "angrezi", "angreji", "अंग्रेज़ी", "अंग्रेजी", "इंग्लिश", "ইংরেজি", "ইংলিশ"],
  hi: ["hindi", "हिंदी", "हिन्दी", "হিন্দি"],
  bn: ["bengali", "bangla", "বাংলা", "বাঙলা", "बंगाली", "बांग्ला"],
};

const base = (code: string) => code.split("-")[0]!.toLowerCase();
const phrases = (code: string) => PHRASES[base(code)];

function displayName(code: string, inLanguage: string) {
  try {
    const name = new Intl.DisplayNames([inLanguage], { type: "language" }).of(code);
    return name && name !== code ? name : undefined;
  } catch { return undefined; }
}

/** A language's name in itself, as a label ("Français canadien"), or as written in a sentence in `inLanguage`
 * ("anglais ou français canadien"). */
export function languageName(code: string, inLanguage = code, label = inLanguage === code) {
  const name = displayName(code, inLanguage) ?? displayName(code, "en") ?? code;
  return label ? name.charAt(0).toLocaleUpperCase(inLanguage) + name.slice(1) : name;
}

function join(names: string[], or: string) {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} ${or} ${names.at(-1)}`;
}

/** The question in one language: "Which language would you like to continue in: English or Bengali?". */
function questionIn(language: string, options: string[], nativeNames: boolean) {
  const wording = phrases(language) ?? PHRASES.en!;
  const names = options.map(code => languageName(code, nativeNames ? code : language, nativeNames));
  return wording.ask.replace("{options}", join(names, wording.or));
}

/**
 * The language question for the opening. In chat it is asked once in each offered language that has wording, the
 * names written in their own language; on a call, once, in the language the call starts in (its voice could not say
 * the others), with the names in that language.
 */
export function languageQuestion(options: string[], start: string, channel: "chat" | "voice") {
  if (channel === "voice") return questionIn(start, options, false);
  const languages = [start, ...options.filter(code => code !== start)].filter((code, index, all) =>
    phrases(code) && all.findIndex(other => base(other) === base(code)) === index);
  return (languages.length ? languages : [start]).map(code => questionIn(code, options, true)).join(" ");
}

function aliases(code: string, options: string[]) {
  const names = new Set<string>();
  for (const language of new Set(["en", code, ...options])) {
    for (const name of [displayName(code, language), displayName(base(code), language)]) {
      if (!name) continue;
      names.add(name.toLocaleLowerCase(language));
      const plain = name.replace(/\s*\(.*\)$/, "");  // "English (India)" -> "english"
      names.add(plain.toLocaleLowerCase(language));
    }
  }
  for (const name of EXTRA_NAMES[base(code)] ?? []) names.add(name);
  return [...names].filter(name => name.length > 1);
}

// Accents dropped on Latin letters, so "francais" (as speech-to-text often writes it) finds "français".
const plain = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC").toLocaleLowerCase();
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordAt = (text: string, word: string) => {
  const match = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escape(word)}(?![\\p{L}\\p{M}\\p{N}])`, "giu");
  let last = -1;
  for (const found of text.matchAll(match)) last = found.index ?? last;
  return last;
};

/** The language the visitor asked for by name or by position, if any. */
export function detectLanguageChoice(text: string, options: string[]) {
  const said = plain(text);
  // "Not English, Bengali please": the language mentioned last wins.
  const named = options.map(code => ({ code, at: Math.max(-1, ...aliases(code, options).map(alias => wordAt(said, plain(alias)))) }))
    .filter(option => option.at >= 0).sort((a, b) => b.at - a.at);
  if (named.length) return named[0]!.code;
  const words = said.replace(/[.!?।,]/g, " ").trim().split(/\s+/);
  if (words.length > 3) return undefined;
  for (const groups of [ORDINALS, NUMBERS]) {
    const index = groups.findIndex(group => words.some(word => group.includes(word)));
    if (index >= 0) return options[index];
  }
  return undefined;
}

function scriptOf(code: string) {
  try { return new Intl.Locale(code).maximize().script; } catch { return undefined; }
}

/** The offered language suggested by the writing system of a message (Bengali script → Bengali), if any. */
export function detectLanguageScript(text: string, options: string[], prefer?: string) {
  const counts = new Map<string, number>();
  for (const code of options) {
    const script = scriptOf(code);
    if (!script || counts.has(script)) continue;
    try { counts.set(script, text.match(new RegExp(`\\p{Script=${script}}`, "gu"))?.length ?? 0); } catch { counts.set(script, 0); }
  }
  const [script, count] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [];
  if (!script || !count) return undefined;
  const candidates = options.filter(code => scriptOf(code) === script);
  return candidates.find(code => code === prefer) ?? candidates[0];
}

/**
 * The visitor's answer to the language question. `asked` is true when they chose a language; otherwise their
 * message was something else and `language` is the one it is written in (or `fallback`).
 */
export function chooseLanguage(answer: string, options: string[], fallback: string) {
  const chosen = detectLanguageChoice(answer, options);
  if (chosen) return { language: chosen, asked: true };
  return { language: detectLanguageScript(answer, options, fallback) ?? fallback, asked: false };
}

const confirmationSource = (language: string) => `Great, let’s continue in ${languageName(language, "en", false)}.`;

/** "Great, let's continue in English." with what comes next, or undefined when there's no wording for it. Languages
 * without built-in wording use the automatic translation (autoTranslate.ts), once it has been made. */
export function languageConfirmation(language: string, next?: string) {
  const wording = phrases(language);
  const confirm = wording?.confirm ?? autoTranslation(confirmationSource(language), language);
  if (!confirm) return undefined;
  return `${confirm} ${next || wording?.help || autoTranslation("How can I help?", language) || ""}`.trim();
}

/** The confirmation lines to translate for a language without built-in wording. */
export function confirmationTexts(language: string) {
  return phrases(language) ? [] : [confirmationSource(language), "How can I help?"];
}
