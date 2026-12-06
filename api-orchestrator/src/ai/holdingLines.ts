// What the agent says on a call while it looks something up, written for each question (Voice → Call flow →
// Holding messages: "Written by the agent to fit the question"). The call says a quick filler first ("Hang on a
// moment.", from the relay's own list, so there's no wait for it); if the lookup is still running a few seconds later
// it says the "still" line written here ("Still on it, pulling up your claim."), and on a long wait the "long" one.
// The lines are written by the agent's own model while it works on the answer, from the last few messages of the
// call, in the call's language, never repeating a line already said on the call. When they aren't ready in time
// the agent's set holding messages are said instead.

import { chatCompletion, type LlmProviderConfig } from "./llmClient.js";
import { languageName } from "./languageChoice.js";

export type HoldingLines = { still: string; long: string };

const CALLS_KEPT = 2000;  // calls whose spoken lines are remembered (oldest dropped first)
const LINES_KEPT = 12;  // lines remembered per call
const spoken = new Map<string, string[]>();

/** A written line was said on the call: later lines must not repeat it. */
export function rememberHoldingLine(callId: string, line: string) {
  const lines = spoken.get(callId) ?? [];
  if (!spoken.has(callId) && spoken.size >= CALLS_KEPT) spoken.delete(spoken.keys().next().value!);
  spoken.set(callId, [...lines, line].slice(-LINES_KEPT));
}

export function spokenHoldingLines(callId: string) {
  return spoken.get(callId) ?? [];
}

const clean = (value: unknown) => {
  const line = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return line && line.length <= 140 ? line : undefined;
};

/** The "still" and "long" lines for the caller's last message, or null (no answer, an error, a timeout). */
export async function writeHoldingLines(provider: LlmProviderConfig | null | undefined, conversation: { from: string; message: string }[],
  language: string, used: string[], signal: AbortSignal): Promise<HoldingLines | null> {
  if (!provider) return null;
  const transcript = conversation.slice(-6)
    .map(({ from, message }) => `${from === "user" ? "Caller" : "Agent"}: ${message.replace(/\s+/g, " ").slice(0, 300)}`).join("\n");
  try {
    // The call goes inside the instruction: given as the conversation itself, some models answer it instead.
    const response = await chatCompletion(provider, [
      { role: "system", content: "You write the short things a friendly phone agent says to fill a pause while looking something up for "
        + "the caller. Sound like a real person, not a script." },
      { role: "user", content: `The call so far:\n${transcript}\n\nThe agent has just said a quick "one moment" and is looking up the `
        + `answer to the caller's last message. Write two short lines in ${languageName(language, "en")}, each under 12 words, without answering:\n`
        + `"still": said if it is still working after a few seconds, about what is being looked up,\n`
        + `"long": a short apology if it takes much longer.\n`
        + `Vary how they start, the way a person would, for example "Still on it, pulling up your claim now.", "Bear with me, nearly `
        + `there with your renewal details.", "Thanks for waiting, I'm still on it.", "Sorry for the wait, almost done." Don't start with `
        + `"Let me check". Don't mention screens, pages, systems or computers, and don't give a reason for the wait.`
        + (used.length ? ` Don't reuse or closely copy anything already said on this call: ${JSON.stringify(used)}.` : "")
        + `\nReply with only JSON: {"still": "...", "long": "..."}` },
    ], undefined, 10_000, { purpose: "holding_lines", signal });
    const json = (response.content ?? "").match(/\{[\s\S]*\}/)?.[0];
    const lines = json ? JSON.parse(json) as Record<string, unknown> : {};
    const still = clean(lines.still), long = clean(lines.long);
    return still && long ? { still, long } : null;
  } catch { return null; }
}
