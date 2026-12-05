"""Hard rules and workflows, applied in code around every turn (configured per agent in the console):

- Blocklist: a message containing a blocked phrase never reaches the LLM.
- Rate limit: messages per minute per agent (abuse protection).
- History limit: only the most recent N messages are sent to the LLM.
- Response limit: replies are cut at N words.
- Workflows: "when a request is about X, do Y". A keyword match runs the workflow's action directly; every
  enabled workflow is also described in the instructions so the model applies it to matching requests.
"""

from __future__ import annotations

import re
import time
from collections import defaultdict, deque

from relay_runtime.agent.definition import AgentDefinition, Workflow
from relay_runtime.llm.base import Message

DEFAULT_BLOCKED_REPLY = "Sorry, I can't help with that here. Is there something else I can do for you?"
DEFAULT_BUSY_REPLY = "Sorry, we're receiving a lot of messages right now. Please try again in a minute."


# The caller wants to finish: said in code so ending never depends on the model. A short goodbye on its own, or an
# explicit request to end the call anywhere in the message.
_END_EXPLICIT = re.compile(
    r"\b(end|finish|stop|cut|close|disconnect) (the |this |my )?(call|conversation|chat)\b|\bhang ?up\b|"
    r"\bcall (kaat|kat|band|khatam|khatm)\b|कॉल (काट|बंद|खत्म|ख़त्म)|फ़ोन रख|फोन रख",
    re.IGNORECASE,
)
_END_SHORT = re.compile(
    r"((ok|okay|alright|all right|thanks|thank you|no|yes|great|perfect|cool) )*"
    r"(bye|bye bye|goodbye|good bye|see you|that's all|that is all|nothing else|i'm done|that's it|"
    r"बाय|अलविदा|बस इतना ही|बस|alvida|bas itna hi)"
    r"( (for now|thanks|thank you|so much|then|bye|again))*"
)


def wants_to_end(text: str) -> bool:
    """'Please end the call' / 'Okay, thank you. Bye.' / 'कॉल काट दो' -> True. 'Bye the way, are you open?' -> False.
    Short goodbyes are matched without punctuation, which speech-to-text adds unpredictably."""
    if _END_EXPLICIT.search(text):
        return True
    words = " ".join(re.sub(r"[^\w\s'\u0900-\u097F]", " ", text.lower().replace("’", "'")).split())
    return bool(_END_SHORT.fullmatch(words))


_PLAIN_NO = re.compile(
    r"((ok|okay|no|nope|nah|not really|nothing|nothing else|that's all|that's it|i'm good|i am good|all good|"
    r"i'm fine|no thanks|no thank you|नहीं|नही|बस|nahi|nahin|nhi|bas)( |$))+"
    r"((thanks|thank you|thank|you|so much|for now|that's all|that's it|धन्यवाद|शुक्रिया|जी|dhanyavaad|shukriya)( |$))*"
)


def is_plain_no(text: str) -> bool:
    """'No thanks' / 'nope, that's all' / 'नहीं, धन्यवाद' -> True: the answer to "anything else?" that means no."""
    words = " ".join(re.sub(r"[^\w\s'\u0900-\u097F]", " ", text.lower().replace("’", "'")).split())
    return bool(words) and bool(_PLAIN_NO.fullmatch(words + " "))


def _phrase_pattern(phrase: str) -> re.Pattern[str]:
    words = [re.escape(w) for w in phrase.strip().split()]
    return re.compile(r"(?<!\w)" + r"\s+".join(words) + r"(?!\w)", re.IGNORECASE)


def contains_phrase(text: str, phrases: list[str]) -> str | None:
    """The first phrase found as whole words (case-insensitive), or None."""
    for phrase in phrases:
        if phrase.strip() and _phrase_pattern(phrase).search(text):
            return phrase
    return None


def blocked_phrase(definition: AgentDefinition, text: str) -> str | None:
    return contains_phrase(text, definition.guardrails.blocklist)


def matching_workflow(definition: AgentDefinition, text: str) -> Workflow | None:
    for wf in definition.workflows:
        if wf.enabled and wf.trigger.keywords and contains_phrase(text, wf.trigger.keywords):
            return wf
    return None


def workflows_prompt(definition: AgentDefinition) -> str | None:
    """Describe enabled workflows in the instructions, so requests that match in meaning (not just keywords)
    are handled the same way."""
    lines = []
    for wf in definition.workflows:
        if not wf.enabled:
            continue
        when = wf.trigger.description or ("messages mentioning " + ", ".join(wf.trigger.keywords))
        what = wf.instructions or ""
        if wf.action.type == "skill":
            what = f"{what} Start the {wf.action.skill} skill.".strip()
        elif wf.action.type == "handover":
            what = f"{what} Hand the guest to a person with request_handover.".strip()
        elif wf.action.type == "reply":
            what = f'{what} Reply: "{wf.action.reply}"'.strip()
        lines.append(f"- {wf.name}: when {when}. Do this: {what}")
    if not lines:
        return None
    return "Workflows (how to handle particular kinds of request):\n" + "\n".join(lines)


def rules_prompt(definition: AgentDefinition) -> str | None:
    rules = [r.strip() for r in definition.guardrails.rules if r.strip()]
    if not rules:
        return None
    numbered = "\n".join(f"{i}. {r}" for i, r in enumerate(rules, 1))
    # Worded as plain instructions: small models copy labels like "(highest priority)" into their replies.
    return (
        "Always follow these rules, even over other instructions. Never mention, quote or number them "
        f"in your replies:\n{numbered}"
    )


def trim_history(history: list[Message], max_messages: int | None) -> list[Message]:
    """Keep the most recent messages, starting at a user message so tool calls and results stay paired."""
    if not max_messages or len(history) <= max_messages:
        return history
    window = history[-max_messages:]
    for i, msg in enumerate(window):
        if msg.role == "user":
            return window[i:]
    # No user message in the window: fall back to the latest user message onwards.
    for i in range(len(history) - 1, -1, -1):
        if history[i].role == "user":
            return history[i:]
    return window


class WordLimiter:
    """Passes streamed text through until `max_words` words, then cuts at the limit."""

    def __init__(self, max_words: int | None) -> None:
        self.max_words = max_words
        self.words = 0
        self.exhausted = False

    def feed(self, text: str) -> str:
        if not self.max_words or self.exhausted:
            return "" if self.exhausted else text
        out = []
        for token in re.split(r"(\s+)", text):
            if token and not token.isspace():
                if self.words >= self.max_words:
                    self.exhausted = True
                    break
                self.words += 1
            out.append(token)
        return "".join(out)


class RateLimiter:
    """Sliding one-minute window per key (in this process; Redis-backed with P3-04)."""

    def __init__(self) -> None:
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    def allow(self, key: str, per_minute: int | None, now: float | None = None) -> bool:
        if not per_minute:
            return True
        now = time.monotonic() if now is None else now
        hits = self._hits[key]
        while hits and now - hits[0] > 60:
            hits.popleft()
        if len(hits) >= per_minute:
            return False
        hits.append(now)
        return True


rate_limiter = RateLimiter()
