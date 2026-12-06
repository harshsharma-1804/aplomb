// Ending a conversation when the user says goodbye: configured per agent in Behaviour, applied to chat and voice.
// Matching runs in code, before the model, so ending never depends on the model's reply.
import { localizedText, type LocalizedText } from "./agentVoiceSettings.js";
import { autoTranslation } from "./autoTranslate.js";

export type ConversationEnding = {
  chat: boolean;        // end the chat session (the widget closes the conversation)
  voice: boolean;       // hang up the call after the closing message
  common: boolean;      // recognise common goodbyes ("bye", "that's all", "end the call", "no thanks" after "anything else?")
  phrases: string[];    // extra phrases, any language: whole words, anywhere in the message
  goodbye: LocalizedText; // closing message per language; blank uses the built-in one
};

export const defaultEnding: ConversationEnding = { chat: true, voice: true, common: true, phrases: [], goodbye: {} };

const BUILT_IN_GOODBYE: Record<string, string> = {
  en: "Thanks for getting in touch. Goodbye!",
  hi: "संपर्क करने के लिए धन्यवाद। नमस्ते!",
  fr: "Merci de nous avoir contactés. Au revoir !",
  es: "Gracias por contactarnos. ¡Hasta luego!",
};

// The same patterns as Relay (relay_runtime/agent/policy.py), so both platforms end on the same words.
const EXPLICIT = new RegExp(
  String.raw`\b(end|finish|stop|cut|close|disconnect) (the |this |my )?(call|conversation|chat)\b|\bhang ?up\b|`
  + String.raw`\bcall (kaat|kat|band|khatam|khatm)\b|कॉल (काट|बंद|खत्म|ख़त्म)|फ़ोन रख|फोन रख`,
  "iu",
);
const SHORT = new RegExp(
  "^((ok|okay|alright|all right|thanks|thank you|no|yes|great|perfect|cool) )*"
  + "(bye|bye bye|goodbye|good bye|see you|that's all|that is all|nothing else|i'm done|that's it|"
  + "बाय|अलविदा|बस इतना ही|बस|alvida|bas itna hi)"
  + "( (for now|thanks|thank you|so much|then|bye|again))*$",
  "u",
);
const PLAIN_NO = new RegExp(
  "^((ok|okay|no|nope|nah|not really|nothing|nothing else|that's all|that's it|i'm good|i am good|all good|"
  + "i'm fine|no thanks|no thank you|नहीं|नही|बस|nahi|nahin|nhi|bas)( |$))+"
  + "((thanks|thank you|thank|you|so much|for now|that's all|that's it|धन्यवाद|शुक्रिया|जी|dhanyavaad|shukriya)( |$))*$",
  "u",
);
const OFFERS_MORE = /\banything else\b|और कुछ|कुछ और/iu;

/** Lower case, curly apostrophes straightened, punctuation removed (speech-to-text adds it unpredictably). */
export function plainWords(text: string) {
  return text.toLowerCase().replace(/[’‘]/g, "'").replace(/[^\p{L}\p{N}\p{M}\s']/gu, " ").split(/\s+/).filter(Boolean).join(" ");
}

export function parseEndingPhrases(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 50) throw new Error("Add up to 50 phrases that end the conversation.");
  const phrases = value.map(item => {
    if (typeof item !== "string" || item.length > 80 || item.includes("\0")) throw new Error("Each ending phrase must be 80 characters or fewer.");
    return item.trim();
  }).filter(Boolean);
  return [...new Set(phrases)];
}

/** The user wants to finish. `offeredMore`: the agent's previous message asked whether they need anything else. */
export function wantsToEnd(text: string, ending: ConversationEnding, offeredMore = false) {
  const words = plainWords(text);
  if (!words) return false;
  if (ending.common && (EXPLICIT.test(text) || SHORT.test(words) || (offeredMore && PLAIN_NO.test(`${words} `)))) return true;
  const padded = ` ${words} `;
  return ending.phrases.some(phrase => {
    const wanted = plainWords(phrase);
    return Boolean(wanted) && padded.includes(` ${wanted} `);
  });
}

export function offersMore(text: string | undefined) {
  return Boolean(text && OFFERS_MORE.test(text));
}

export function goodbyeMessage(ending: ConversationEnding, language: string, fallback: string) {
  return localizedText(ending.goodbye, language, fallback)
    || BUILT_IN_GOODBYE[language] || BUILT_IN_GOODBYE[language.split("-")[0]!]
    || autoTranslation(BUILT_IN_GOODBYE.en!, language) || BUILT_IN_GOODBYE.en!;
}

/** The goodbye texts to translate when a visitor picks a language (autoTranslate.ts). */
export function goodbyeTexts(ending: ConversationEnding | undefined, fallback: string) {
  return [ending?.goodbye?.[fallback] ?? "", BUILT_IN_GOODBYE.en!].filter(Boolean);
}

/** The ending for a channel, or undefined when that channel keeps going. Agents saved before this setting use the default. */
export function endingFor(behaviour: { ending?: ConversationEnding } | undefined, channel: "chat" | "voice") {
  const ending = behaviour?.ending ?? defaultEnding;
  return ending[channel] && (ending.common || ending.phrases.length) ? ending : undefined;
}
