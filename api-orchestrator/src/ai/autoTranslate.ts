// Agent texts in the visitor's language when the agent has no translation for it. When a visitor can choose a
// language (see languageChoice.ts), the texts the agent will say from its settings (disclosures, greeting, intake
// questions, goodbye) and the built-in lines are translated by the agent's own model, a few texts per request in
// parallel, and kept here. `localizedText` then finds them, so every configured text has a version in the chosen
// language. A text that can't be translated (no model, an error, a timeout) is said in the default language.

import { chatCompletion, type LlmProviderConfig } from "./llmClient.js";

const LIMIT = 4000;  // translations kept (oldest dropped first)
const BATCH = 4;  // texts per request: small requests in parallel finish sooner than one long one
const cache = new Map<string, string>();
const pending = new Map<string, Promise<void>>();  // translations under way, so a text is only requested once
const key = (text: string, language: string) => `${language.toLowerCase()}\u0000${text}`;
const base = (code: string) => code.split("-")[0]!.toLowerCase();

/** The translation of `text` into `language`, if one has been made. */
export function autoTranslation(text: string, language: string) {
  return cache.get(key(text, language));
}

function languageLabel(code: string) {
  try { return new Intl.DisplayNames(["en"], { type: "language" }).of(code) ?? code; } catch { return code; }
}

/** Translate whichever of `texts` (in `from`) have no translation into `to` yet, and wait for them (including
 * ones another request already started). Never throws. */
export async function prepareTranslations(texts: string[], from: string, to: string, provider: LlmProviderConfig | null | undefined) {
  if (base(from) === base(to) || !provider) return;
  const wanted = [...new Set(texts.map(text => text?.trim()).filter((text): text is string => Boolean(text)))];
  const todo = wanted.filter(text => !cache.has(key(text, to)) && !pending.has(key(text, to)));
  for (let start = 0; start < todo.length; start += BATCH) {
    const batch = todo.slice(start, start + BATCH);
    const job = translate(batch, from, to, provider).finally(() => batch.forEach(text => pending.delete(key(text, to))));
    batch.forEach(text => pending.set(key(text, to), job));
  }
  await Promise.all(new Set(wanted.map(text => pending.get(key(text, to))).filter(Boolean)));
}

async function translate(missing: string[], from: string, to: string, provider: LlmProviderConfig) {
  try {
    const response = await chatCompletion(provider, [
      { role: "system", content: `Translate each string in the JSON array from ${languageLabel(from)} into ${languageLabel(to)}, `
        + "as a customer service assistant would say it. Keep names, numbers, codes, letters spelled out (such as \"N H\") "
        + "and the meaning exactly. Reply with only a JSON array of the translated strings, in the same order." },
      { role: "user", content: JSON.stringify(missing) },
    ], undefined, 30_000, { purpose: "translation" });
    const json = (response.content ?? "").match(/\[[\s\S]*\]/)?.[0];
    const translated: unknown = json ? JSON.parse(json) : undefined;
    if (!Array.isArray(translated) || translated.length !== missing.length) return;
    missing.forEach((text, index) => {
      const value = translated[index];
      if (typeof value !== "string" || !value.trim() || value.length > 2000) return;
      if (cache.size >= LIMIT) cache.delete(cache.keys().next().value!);
      cache.set(key(text, to), value.trim());
    });
  } catch { /* said in the default language instead */ }
}

/** For tests. */
export function clearTranslations() {
  cache.clear();
  pending.clear();
}
