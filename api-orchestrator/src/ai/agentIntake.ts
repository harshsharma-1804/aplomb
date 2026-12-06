import { createHash, randomBytes } from "node:crypto";
import { languageCode, localizedText, type LocalizedText } from "./agentVoiceSettings.js";
import { autoTranslation } from "./autoTranslate.js";

/** Built-in intake lines (English, with a Hindi version); other languages get them translated (autoTranslate.ts). */
const BUILT_IN = {
  unreadable: ["I couldn’t read that answer.", "मैं आपका जवाब समझ नहीं पाई।"],
  failed: ["I couldn’t verify your details. Contact support or start a new conversation.", "आपकी पुष्टि नहीं हो सकी। सहायता टीम से संपर्क करें या नई बातचीत शुरू करें।"],
  retry: ["Those details didn’t match. Let’s try again.", "ये जानकारी मेल नहीं खाती। फिर से कोशिश करें।"],
  handoff: ["How can I help you today?", "आज मैं आपकी कैसे मदद कर सकती हूँ?"],
  verified: ["Thank you. You’re verified.", "धन्यवाद। आपकी पुष्टि हो गई है।"],
} as const;

/** Every text intake may say, in the default language: translated together when a visitor picks another language. */
export function intakeTexts(intake: AgentIntake, fallback: string) {
  return [intake.intro, intake.retry, intake.failure, intake.handoff, ...intake.questions.map(question => question.prompt)]
    .map(phrases => phrases?.[fallback] ?? "").concat(Object.values(BUILT_IN).map(([english]) => english)).filter(Boolean);
}

export interface IntakeQuestion {
  id: string;
  label?: string;
  kind: "text" | "reference" | "phone" | "code" | "email" | "number" | "boolean" | "date";
  prompt: LocalizedText;
}

export interface IntakeVerification {
  endpoint_id: string;
  inputs: { argument: string; question_id: string }[];
  verified_field: string;
  resource_field: string | null;
}

export interface AgentIntake {
  enabled: boolean;
  intro: LocalizedText;
  handoff: LocalizedText;
  retry?: LocalizedText;
  failure?: LocalizedText;
  questions: IntakeQuestion[];
  verify_record: boolean;
  max_attempts: number;
  verification?: IntakeVerification;
}

export const defaultIntake: AgentIntake = {
  enabled: false, intro: {}, handoff: {}, questions: [], verify_record: false, max_attempts: 3,
};

function phrases(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).length > 24) throw new Error("Enter valid localized intake messages.");
  const result: LocalizedText = {};
  for (const [key, text] of Object.entries(raw)) {
    const language = languageCode(key);
    if (!language || typeof text !== "string" || text.length > 280) throw new Error("Keep intake messages to 280 characters.");
    if (text.trim()) result[language] = text.trim();
  }
  return result;
}

export function parseIntake(raw: AgentIntake, defaultLanguage: string): AgentIntake {
  if (!raw || typeof raw.enabled !== "boolean" || typeof raw.verify_record !== "boolean"
    || !Number.isInteger(raw.max_attempts) || raw.max_attempts < 1 || raw.max_attempts > 5
    || !Array.isArray(raw.questions) || raw.questions.length > 8) throw new Error("Configure up to eight questions and one to five verification attempts.");
  const ids = new Set();
  const questions = raw.questions.map(question => {
    if (!question || typeof question.id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(question.id)
      || ids.has(question.id) || !["text", "reference", "phone", "code", "email", "number", "boolean", "date"].includes(question.kind)) throw new Error("Each intake question needs a unique identifier and an answer type.");
    ids.add(question.id);
    if (question.label !== undefined && (typeof question.label !== "string" || question.label.length > 80)) throw new Error("Keep intake field names to 80 characters.");
    const prompt = phrases(question.prompt);
    if (!localizedText(prompt, defaultLanguage)) throw new Error("Enter every question in the agent’s default language.");
    return { id: question.id, label: question.label?.trim() || undefined, kind: question.kind, prompt };
  });
  if (raw.enabled && !questions.length) throw new Error("Add at least one intake question.");
  if (raw.enabled && raw.verify_record && !raw.verification && (questions.filter(question => question.kind === "reference").length !== 1
    || questions.filter(question => question.kind === "phone" || question.kind === "code").length !== 1)) {
    throw new Error("Select a verification source and map its inputs to the questions.");
  }
  let verification: IntakeVerification | undefined;
  if (raw.verification !== undefined) {
    const { endpoint_id, inputs, verified_field, resource_field } = raw.verification ?? {};
    const safeField = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 150
      && !value.split(".").some(part => ["__proto__", "prototype", "constructor"].includes(part));
    if (!safeField(endpoint_id) || !safeField(verified_field) || (resource_field !== null && !safeField(resource_field))
      || !Array.isArray(inputs) || inputs.length > 32 || inputs.some(input => !input || !safeField(input.argument) || !ids.has(input.question_id))
      || new Set(inputs.map(item => item.argument)).size !== inputs.length) throw new Error("Select a verification source and map its fields.");
    verification = { endpoint_id, verified_field, resource_field, inputs: inputs.map(({ argument, question_id }) => ({ argument, question_id })) };
  }
  return { enabled: raw.enabled, intro: phrases(raw.intro), handoff: phrases(raw.handoff),
    retry: raw.retry === undefined ? undefined : phrases(raw.retry),
    failure: raw.failure === undefined ? undefined : phrases(raw.failure),
    questions, verify_record: raw.verify_record, max_attempts: raw.max_attempts, verification };
}

export function intakeOpening(intake: AgentIntake, language: string, fallback: string) {
  return [localizedText(intake.intro, language, fallback), localizedText(intake.questions[0]?.prompt, language, fallback)].filter(Boolean);
}

type Scope = { deployment: string; origin: string; subject: string; verifier: string | null; channel: "chat" | "voice" };
export type IntakeValue = string | number | boolean;
type IntakeSession = {
  id: string; key: string; expires: number; index: number; failures: number; busy: boolean;
  answers: Map<string, IntakeValue>; resource?: string; status: "pending" | "complete" | "ended";
  /** On a call, the start of a number the caller is still reading out (see answerIntake). */
  partial?: string;
};

const sessions = new Map<string, IntakeSession>();
const keyFor = (scope: Scope, intake: AgentIntake) => createHash("sha256").update(JSON.stringify([scope, intake])).digest("base64url");
const life = 20 * 60_000;

function expireIntakeSessions(now: number) {
  for (const [token, state] of sessions) if (state.expires <= now && !state.busy) sessions.delete(token);
}

setInterval(() => expireIntakeSessions(Date.now()), 60_000).unref();

export function intakeSession(id: unknown, scope: Scope, intake: AgentIntake) {
  if (typeof id !== "string") return;
  const state = sessions.get(id);
  if (state && state.expires > Date.now() && state.key === keyFor(scope, intake)) return state;
}

export function beginIntake(scope: Scope, intake: AgentIntake, id = randomBytes(24).toString("base64url")) {
  const now = Date.now();
  expireIntakeSessions(now);
  if (sessions.size >= 5000) return;
  const state: IntakeSession = { id, key: keyFor(scope, intake), expires: now + life, index: 0, failures: 0, busy: false, status: "pending", answers: new Map() };
  sessions.set(id, state);
  return state;
}

export function finishIntake(id: string) { sessions.delete(id); }

// Numbers as people say them: "99887 76655", "nine nine eight…", "ninety-nine eighty-eight…", "double nine",
// "oh" for zero, in English and Hindi digits.
const digitWords = new Map<string, string>([
  ...["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"]
    .map((word, digit) => [word, String(digit)] as const),
  ...["शून्य", "एक", "दो", "तीन", "चार", "पाँच", "छह", "सात", "आठ", "नौ"]
    .map((word, digit) => [word, String(digit)] as const),
  ["पांच", "5"], ["छः", "6"],
]);
const teenWords = new Map(["ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"]
  .map((word, index) => [word, String(10 + index)] as const));
const tenWords = new Map(["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]
  .map((word, index) => [word, String(index + 2)] as const));
const repeatWords = new Map([["double", 2], ["triple", 3]]);
// Words said around an answer that are not part of it ("yeah, it's NH 390627", "my mobile number is …").
const fillerWords = new Set(["yes", "yeah", "yep", "ya", "okay", "ok", "sure", "so", "um", "umm", "uh", "er", "hmm", "well",
  "alright", "it's", "its", "it", "is", "that's", "that", "this", "my", "the", "number", "policy", "record", "reference",
  "mobile", "phone", "cell", "code", "verification", "i", "think", "here", "and", "please"]);

const spokenDigit = (word: string | undefined) =>
  word === undefined ? undefined : digitWords.get(word) ?? (/^\d$/.test(word) ? word : undefined) ?? (word === "oh" || word === "o" ? "0" : undefined);
const numeric = (word: string | undefined) =>
  word !== undefined && (/\d/.test(word) || digitWords.has(word) || teenWords.has(word) || tenWords.has(word) || repeatWords.has(word));

/** The answer as words, with spoken numbers written as digits. */
function spokenTokens(answer: string) {
  const words = answer.replace(/[०-९]/g, digit => String("०१२३४५६७८९".indexOf(digit))).toLowerCase()
    .replace(/(\p{L})-(?=\p{L})/gu, "$1 ")  // "ninety-nine"
    .split(/[\s,;:!?]+|\.(?=\s|$)/u).filter(Boolean);
  const tokens: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!, next = words[i + 1];
    const times = repeatWords.get(word), repeated = spokenDigit(next);
    if (times && repeated !== undefined) { tokens.push(repeated.repeat(times)); i++; continue; }
    const tens = tenWords.get(word);
    if (tens) {
      const unit = next === undefined ? undefined : digitWords.get(next);
      if (unit && unit !== "0") { tokens.push(tens + unit); i++; } else tokens.push(tens + "0");
      continue;
    }
    const value = teenWords.get(word) ?? digitWords.get(word)
      ?? ((word === "oh" || word === "o") && (numeric(words[i - 1]) || numeric(next)) ? "0" : undefined);
    tokens.push(value ?? word);
  }
  return tokens;
}

const digitsIn = (answer: string) => spokenTokens(answer).join("").replace(/\D/g, "");
const fewestDigits: Partial<Record<IntakeQuestion["kind"], number>> = { phone: 7, code: 4 };

export function answerValue(kind: IntakeQuestion["kind"], value: string): IntakeValue | undefined {
  const answer = value.trim();
  if (!answer || answer.length > 280) return;
  if (kind === "text") return answer;
  if (kind === "email") {
    const trimmed = answer.replace(/[,.!?]+$/, "");
    const email = trimmed.includes("@") ? trimmed : trimmed.replace(/\s+(at|dot)\s+/gi, (_, word: string) => word.toLowerCase() === "at" ? "@" : ".");
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : undefined;
  }
  if (kind === "boolean") {
    const normalized = answer.toLowerCase().replace(/[.!?]+$/, "");
    if (["yes", "true", "हाँ", "हां"].includes(normalized)) return true;
    if (["no", "false", "नहीं"].includes(normalized)) return false;
    return;
  }
  if (kind === "date") {
    const date = answer.replace(/[,.!?]+$/, "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    const timestamp = Date.parse(date);
    return Number.isFinite(timestamp) && new Date(timestamp).toISOString().startsWith(date) ? date : undefined;
  }
  if (kind === "phone") {
    const phone = digitsIn(answer);  // every digit said, whatever words came around them
    return /^\d{7,15}$/.test(phone) ? phone : undefined;
  }
  if (kind === "code") {
    const code = digitsIn(answer);
    return /^\d{4,12}$/.test(code) ? code : undefined;
  }
  const words = spokenTokens(answer).filter(word => !fillerWords.has(word));
  if (kind === "number") {
    const number = words.join("").replace(/,/g, "");
    return /^-?\d+(?:\.\d+)?$/.test(number) && Number.isFinite(Number(number)) ? Number(number) : undefined;
  }
  // reference: the parts with digits, and letters said as letters: "N H" or "NH" (speech-to-text writes letters it
  // heard spelled out in capitals). Other words are dropped, not glued in: spoken letters often come back as a
  // made-up word ("Anitch 390627"), and a record system that knows its prefix still finds "390627".
  const spelled = new Set(answer.match(/\b[A-Z]{1,4}\b/g)?.map(letters => letters.toLowerCase()));
  const reference = words.filter(word => /\d/.test(word) || word.length <= 2 || spelled.has(word)).join("")
    .replace(/[^\p{L}\p{N}-]/gu, "").toUpperCase();
  return /^(?=.*\d)[A-Z0-9-]{3,40}$/.test(reference) ? reference : undefined;
}

export async function answerIntake(state: IntakeSession, intake: AgentIntake, answer: string, language: string,
  fallback: string, verify: (answers: ReadonlyMap<string, IntakeValue>) => Promise<{ resource?: string } | undefined>,
  pieces = false) {
  const done = () => ({ session_id: state.id, status: state.status });
  if (state.status !== "pending") return { ...done(), message: "" };
  const say = (line: keyof typeof BUILT_IN) => {
    const [english, hindi] = BUILT_IN[line];
    return language.split("-")[0] === "hi" ? hindi : autoTranslation(english, language) ?? english;
  };
  const prompt = () => localizedText(intake.questions[state.index]?.prompt, language, fallback);
  const question = intake.questions[state.index]!;
  // On a call, a number read out in groups can arrive in pieces when the caller pauses: a piece with too few digits
  // to be the answer is kept, nothing is said, and the next piece is added to it.
  const heard = state.partial ? `${state.partial} ${answer}` : answer;
  const value = answerValue(question.kind, heard);
  const needed = fewestDigits[question.kind];
  if (value === undefined && pieces && needed && heard.length <= 280) {
    const count = digitsIn(heard).length;
    if (digitsIn(answer).length > 0 && count < needed) {  // only pieces of the number: anything else gets an answer
      state.partial = heard;
      return { ...done(), message: "" };
    }
  }
  state.partial = undefined;
  if (value === undefined) return { ...done(), message: `${say("unreadable")} ${prompt()}` };
  const mapped = intake.verification ? intake.verification.inputs.some(input => input.question_id === question.id) : question.kind !== "text";
  if (intake.verify_record && mapped) state.answers.set(question.id, value);
  state.index++;
  if (state.index < intake.questions.length) return { ...done(), message: prompt() };
  if (intake.verify_record) {
    const result = await verify(state.answers);
    state.answers.clear();
    state.resource = result?.resource;
    if (!result) {
      if (++state.failures >= intake.max_attempts) {
        state.status = "ended";
        return { ...done(), message: localizedText(intake.failure, language, fallback)
          || say("failed") };
      }
      state.index = 0;
      const retry = localizedText(intake.retry, language, fallback)
        || say("retry");
      return { ...done(), message: [retry, prompt()].filter(Boolean).join(" ") };
    }
  }
  state.status = "complete";
  const handoff = localizedText(intake.handoff, language, fallback) || say("handoff");
  return { ...done(), message: (intake.verify_record ? `${say("verified")} ` : "") + handoff };
}
