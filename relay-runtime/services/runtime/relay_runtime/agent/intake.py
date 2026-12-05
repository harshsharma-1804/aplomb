"""Predefined questions and caller verification (agent `intake`).

The agent asks its questions one by one at the start of the conversation (after the language choice, if any). The
answers are understood and checked here in code, not by the LLM: spoken digits become digits ("nine eight double
seven" -> "9877"), phone numbers keep their last 10 digits, emails are rebuilt from "name at mail dot com", dates
are read in day-month order. An answer that doesn't fit the question is asked again. With a verification source,
the answers are then checked against the tenant's customer list or API (relay_runtime/platform/verification.py);
the LLM only ever sees the fields the tenant chose to share, and only once the caller is verified.
"""

from __future__ import annotations

import re
import time
import unicodedata
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Literal

from relay_runtime.agent.definition import Intake, IntakeQuestion
from relay_runtime.agent.language import phrase

MAX_INVALID_PER_QUESTION = 3

# -- normalising (must match matchKey in services/registry/src/routes/verification.ts) ------------------------------


def match_key(value: Any) -> str:
    """Lower-case letters and digits only; phone-like values (10-15 digits) reduced to their last 10 digits."""
    v = unicodedata.normalize("NFKC", str(value if value is not None else "")).lower().strip()
    compact = re.sub(r"[\s\-().+_/]", "", v)
    if re.fullmatch(r"\d{10,15}", compact):
        return compact[-10:]
    return "".join(ch for ch in v if ch.isalnum())


# -- understanding answers -------------------------------------------------------------------------------------------

_DIGIT_WORDS = {
    "zero": "0",
    "oh": "0",
    "o": "0",
    "nil": "0",
    "one": "1",
    "two": "2",
    "three": "3",
    "four": "4",
    "five": "5",
    "six": "6",
    "seven": "7",
    "eight": "8",
    "nine": "9",
    # Hindi, in Devanagari and as written in Latin letters
    "शून्य": "0",
    "ज़ीरो": "0",
    "जीरो": "0",
    "एक": "1",
    "दो": "2",
    "तीन": "3",
    "चार": "4",
    "पांच": "5",
    "पाँच": "5",
    "छह": "6",
    "छः": "6",
    "छे": "6",
    "सात": "7",
    "आठ": "8",
    "नौ": "9",
    "shunya": "0",
    "ek": "1",
    "do": "2",
    "teen": "3",
    "char": "4",
    "chaar": "4",
    "paanch": "5",
    "panch": "5",
    "chhe": "6",
    "chhah": "6",
    "saat": "7",
    "aath": "8",
    "nau": "9",
}
# English letters as heard in Hindi ("ए बी 1234" -> AB1234). जी is left out: it is far more often the polite "ji".
_HINDI_LETTERS = {
    "ए": "a", "बी": "b", "सी": "c", "डी": "d", "ई": "e", "एफ": "f", "एच": "h", "आई": "i", "जे": "j", "के": "k",
    "एल": "l", "एम": "m", "एन": "n", "ओ": "o", "पी": "p", "क्यू": "q", "आर": "r", "एस": "s", "टी": "t", "यू": "u",
    "वी": "v", "डब्ल्यू": "w", "एक्स": "x", "वाई": "y", "ज़ेड": "z", "जेड": "z",
}  # fmt: skip
_REPEAT = {"double": 2, "triple": 3, "डबल": 2, "ट्रिपल": 3}
_DEVANAGARI_DIGITS = str.maketrans("०१२३४५६७८९", "0123456789")
_SKIP = re.compile(
    r"\b(skip|pass|none|no|nope|don'?t have|do not have|not sure|nahi|nahin|nhi)\b|नहीं|नही|पता नहीं", re.IGNORECASE
)
_FILLER = {
    "my",
    "it",
    "it's",
    "its",
    "is",
    "the",
    "a",
    "an",
    "and",
    "uh",
    "um",
    "er",
    "yes",
    "yeah",
    "sure",
    "okay",
    "ok",
    "number",
    "no.",
    "id",
    "code",
    "please",
    "customer",
    "account",
    "policy",
    "member",
    "membership",
    "reference",
    "ref",
    "card",
    "user",
    "here",
    "you",
    "go",
    "thanks",
    "thank",
    "that's",
    "thats",
    "mera",
    "meri",
    "mere",
    "hai",
    "h",
    "ye",
    "yeh",
    "मेरा",
    "मेरी",
    "है",
    "यह",
    "ये",
    "नंबर",
    "आईडी",
    "जी",
    "हाँ",
    "हां",
}
_NAME_INTRO = re.compile(
    r"^\s*(?:(?:hi|hello|yes|yeah|okay|ok|sure)[,.!]?\s+)*(?:my name is|my name's|this is|i am|i'm|it's|its|name is|"
    r"mera naam|naam)\s+|^\s*(?:मेरा नाम|नाम)\s+",
    re.IGNORECASE,
)
_NAME_TAIL = re.compile(r"\s+(?:hai|h|है|हूँ|हूं|here|speaking)\s*[.!।]*\s*$", re.IGNORECASE)
_MONTHS = {
    "jan": 1,
    "january": 1,
    "feb": 2,
    "february": 2,
    "mar": 3,
    "march": 3,
    "apr": 4,
    "april": 4,
    "may": 5,
    "jun": 6,
    "june": 6,
    "jul": 7,
    "july": 7,
    "aug": 8,
    "august": 8,
    "sep": 9,
    "sept": 9,
    "september": 9,
    "oct": 10,
    "october": 10,
    "nov": 11,
    "november": 11,
    "dec": 12,
    "december": 12,
    "जनवरी": 1,
    "फ़रवरी": 2,
    "फरवरी": 2,
    "मार्च": 3,
    "अप्रैल": 4,
    "मई": 5,
    "जून": 6,
    "जुलाई": 7,
    "अगस्त": 8,
    "सितंबर": 9,
    "सितम्बर": 9,
    "अक्टूबर": 10,
    "अक्तूबर": 10,
    "नवंबर": 11,
    "नवम्बर": 11,
    "दिसंबर": 12,
    "दिसम्बर": 12,
}


def _tokens(text: str) -> list[str]:
    t = unicodedata.normalize("NFC", text).translate(_DEVANAGARI_DIGITS).lower()
    return re.findall(r"[\w\u0900-\u097F'@.+-]+", t)  # Devanagari vowel signs are not \w


def spoken_digits(text: str, letters: bool = False) -> str:
    """'nine eight double seven 6' -> '98776'. With letters=True, single letters and letter groups are kept too
    ('A B one two three' -> 'ab123'), so IDs like AB-1234 can be spelt out."""
    out: list[str] = []
    repeat = 1
    for tok in _tokens(text):
        tok = tok.strip(".,!?'")
        if not tok:
            continue
        if tok in _REPEAT:
            repeat = _REPEAT[tok]
            continue
        if tok in _DIGIT_WORDS and not (letters and tok == "o"):  # in IDs a lone "o" is more often the letter
            out.append(_DIGIT_WORDS[tok] * repeat)
        elif re.fullmatch(r"[\d\-]+", tok):
            digits = tok.replace("-", "")
            out.append(digits[0] * (repeat - 1) + digits if digits else "")
        elif letters and tok in _HINDI_LETTERS:
            out.append(_HINDI_LETTERS[tok] * repeat)
        elif letters and (len(tok) == 1 or (tok not in _FILLER and (any(ch.isdigit() for ch in tok) or len(tok) <= 4))):
            # Letter groups ("AB", "XYZ1") belong to the ID; longer words are talk around it.
            out.append(re.sub(r"[^\w]", "", tok) * (repeat if len(tok) == 1 else 1))
        repeat = 1
    return "".join(out)


def _parse_date(text: str) -> date | None:
    t = unicodedata.normalize("NFC", text).translate(_DEVANAGARI_DIGITS).lower()
    t = re.sub(r"(\d)(st|nd|rd|th)\b", r"\1", t)
    iso = re.search(r"\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b", t)
    if iso:
        y, m, d = (int(g) for g in iso.groups())
    else:
        numeric = re.search(r"\b(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2,4})\b", t)
        if numeric:  # day first (India, UK)
            d, m, y = (int(g) for g in numeric.groups())
        else:
            words = re.findall(r"[^\W\d_]+|\d+", t)
            month = next((_MONTHS[w] for w in words if w in _MONTHS), None)
            numbers = [int(w) for w in words if w.isdigit()]
            year = next((n for n in numbers if n >= 1000), None)
            day = next((n for n in numbers if 1 <= n <= 31), None)
            if month is None or year is None or day is None:
                return None
            d, m, y = day, month, year
    if y < 100:
        y += 1900 if y > date.today().year % 100 else 2000
    try:
        return date(y, m, d)
    except ValueError:
        return None


def parse_date(value: Any) -> date | None:
    """A date as stored in a customer list or said by a caller ('14/05/1990', '1990-05-14', '14th May 1990')."""
    return _parse_date(str(value or ""))


def parse_answer(question: IntakeQuestion, text: str) -> str | None:
    """The answer in a canonical form, or None if it doesn't fit the question."""
    raw = " ".join(text.split()).strip()
    if not raw:
        return None
    kind = question.type
    if kind == "phone":
        digits = spoken_digits(raw)
        return digits[-10:] if 10 <= len(digits) <= 15 else None
    if kind == "digits":
        digits = spoken_digits(raw)
        return digits if len(digits) >= max(3, question.min_length or 0) else None
    if kind == "id":
        value = spoken_digits(raw, letters=True).upper()
        enough = len(value) >= max(3, question.min_length or 0)
        return value if enough and any(ch.isdigit() for ch in value) else None
    if kind == "email":
        t = raw.lower()
        t = re.sub(r"\s+(at the rate|at)\s+", "@", t)
        t = re.sub(r"\s+(dot|point)\s+", ".", t)
        t = re.sub(r"\s+(underscore)\s+", "_", t)
        t = re.sub(r"\s+(dash|hyphen)\s+", "-", t)
        candidates = re.findall(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+", t.replace(" ", "") if "@" in t else t)
        return candidates[0].strip(".") if candidates else None
    if kind == "date":
        parsed = _parse_date(raw)
        return parsed.isoformat() if parsed else None
    if kind == "name":
        name = _NAME_TAIL.sub("", _NAME_INTRO.sub("", raw)).strip(" .,!?।")
        letters = sum(ch.isalpha() for ch in name)
        return name if letters >= 2 and len(name.split()) <= 6 and not any(ch.isdigit() for ch in name) else None
    return raw[:200]


MAX_FRAGMENTS = 4  # pieces of one answer joined together before giving up on it


def looks_unfinished(question: IntakeQuestion, text: str) -> bool:
    """A piece of an ID or number, not a wrong answer: the caller paused in the middle ("N H ... 3 9 0 ... 6 2 7"),
    and speech detection took the pause for the end of their turn."""
    if question.type == "phone":
        return 0 < len(spoken_digits(text)) < 10
    if question.type == "digits":
        digits = spoken_digits(text)
        return bool(digits) and len(digits) < max(3, question.min_length or 0)
    if question.type == "id":
        value = spoken_digits(text, letters=True)
        if not value:
            return False
        return not any(ch.isdigit() for ch in value) or len(value) < max(3, question.min_length or 0)
    return False


def is_skip(text: str) -> bool:
    return bool(_SKIP.search(text)) and len(text.split()) <= 5


def mask(value: str) -> str:
    """For events: enough to recognise an answer in the Studio, not the answer itself."""
    if len(value) <= 4:
        return "•" * len(value)
    return f"{value[:2]}{'•' * min(len(value) - 4, 8)}{value[-2:]}"


# -- verification ----------------------------------------------------------------------------------------------------


@dataclass
class VerifyResult:
    verified: bool
    customer: dict[str, Any] = field(default_factory=dict)
    error: str | None = None  # the source could not be checked (not the caller's fault)
    source: str = "records"


Verifier = Callable[[dict[str, str], dict[str, str]], Awaitable[VerifyResult]]
"""(answers by question id, question types by id) -> result."""


# -- the dialogue ----------------------------------------------------------------------------------------------------

Outcome = Literal["collected", "verified", "failed"]


@dataclass
class IntakeStep:
    reply: str
    done: bool = False
    waiting: bool = False  # part of an answer: say nothing, the caller is still speaking it
    outcome: Outcome | None = None
    action: Literal["handover", "end", "continue"] | None = None
    verify_ms: int | None = None


class IntakeFlow:
    """State of the questions for one conversation. `pending` stays True until the caller is through them."""

    def __init__(self, intake: Intake, verifier: Verifier | None, publish: Callable[[str, dict], None]) -> None:
        self.intake = intake
        self.verifier = verifier
        self.publish = publish
        self.pending = intake.active
        self.index = 0
        self.answers: dict[str, str] = {}
        self.invalid = 0
        self.failed_checks = 0
        self.verified: bool | None = None
        self.customer: dict[str, Any] = {}
        self.deferred: str | None = None  # a question the caller asked before the intake started
        self.ended = False
        # Pieces of the current answer heard so far (voice): joined with the next piece before reading it.
        self.fragment = ""
        self._fragments = 0
        self._announced: set[tuple[int, int, int]] = set()

    @property
    def question(self) -> IntakeQuestion:
        return self.intake.questions[self.index]

    def _ask(self, language: str) -> str:
        q = self.question
        key = (self.index, self.failed_checks, self.invalid)
        if key not in self._announced:  # the greeting is rendered more than once; announce each question once
            self._announced.add(key)
            self.publish("intake_question", {"id": q.id, "index": self.index, "of": len(self.intake.questions)})
        return q.text(language)

    def opening(self, language: str) -> str:
        intro = self.intake.intro.get(language) or self.intake.intro.get("en") or phrase(language, "intake_intro")
        return f"{intro} {self._ask(language)}"

    async def answer(self, text: str, language: str, wait_for_more: bool = False) -> IntakeStep:
        """Read the caller's answer. With `wait_for_more` (voice), a piece of an ID or number is kept and joined with
        what they say next, instead of being taken as the whole answer or asked again."""
        q = self.question
        if self.fragment:
            text = f"{self.fragment} {text}"
        value = parse_answer(q, text)
        if value is None and wait_for_more and self._fragments < MAX_FRAGMENTS and looks_unfinished(q, text):
            self.fragment, self._fragments = text, self._fragments + 1
            self.publish("intake_partial", {"id": q.id, "pieces": self._fragments})
            return IntakeStep("", waiting=True)
        self.fragment, self._fragments = "", 0
        if value is None and not q.required and is_skip(text):
            self.publish("intake_answer", {"id": q.id, "skipped": True})
            return await self._next(language)
        if value is None:
            self.invalid += 1
            self.publish("intake_answer", {"id": q.id, "valid": False, "attempt": self.invalid})
            if self.invalid >= MAX_INVALID_PER_QUESTION:
                return self._give_up(language, phrase(language, "intake_unclear"))
            return IntakeStep(f"{phrase(language, 'intake_invalid')} {q.text(language)}")
        self.publish("intake_answer", {"id": q.id, "valid": True, "value": mask(value)})
        self.answers[q.id] = value
        return await self._next(language)

    def partial_prompt(self, language: str) -> str:
        """The caller stopped part-way through an answer: ask for the whole of it again."""
        self.fragment, self._fragments = "", 0
        return f"{phrase(language, 'intake_partial')} {self.question.text(language)}"

    async def _next(self, language: str) -> IntakeStep:
        self.invalid = 0
        self.index += 1
        if self.index < len(self.intake.questions):
            return IntakeStep(self._ask(language))
        return await self._finish(language)

    async def _finish(self, language: str) -> IntakeStep:
        v = self.intake.verification
        if v is None or self.verifier is None:
            self.pending = False
            return IntakeStep(phrase(language, "intake_done"), done=True, outcome="collected")
        fields = {k: self.answers[k] for k in v.match_on if k in self.answers}
        types = {q.id: q.type for q in self.intake.questions}
        started = time.perf_counter()
        try:
            result = await self.verifier(fields, types)
        except Exception as e:  # a broken source must not break the conversation
            result = VerifyResult(False, error=str(e) or type(e).__name__)
        ms = int((time.perf_counter() - started) * 1000)
        self.publish(
            "verification",
            {
                "verified": result.verified,
                "attempt": self.failed_checks + 1,
                "ms": ms,
                "source": result.source,
                "fields": sorted(fields),
                **({"error": result.error} if result.error else {}),
            },
        )
        if result.verified:
            self.pending, self.verified = False, True
            self.customer = {k: result.customer[k] for k in v.share_fields if result.customer.get(k) not in (None, "")}
            return IntakeStep(phrase(language, "verified"), done=True, outcome="verified", verify_ms=ms)
        self.failed_checks += 1
        if result.error is None and self.failed_checks < v.max_attempts:
            self.index, self.answers = 0, {}
            return IntakeStep(f"{phrase(language, 'verify_retry')} {self._ask(language)}", verify_ms=ms)
        lead = phrase(language, "verify_unavailable") if result.error else None
        step = self._give_up(language, lead)
        step.verify_ms = ms
        return step

    def _give_up(self, language: str, lead: str | None) -> IntakeStep:
        """Out of attempts: what the agent's `onFail` says (hand over, end, or carry on as a guest)."""
        self.pending, self.verified = False, False
        action = self.intake.verification.on_fail if self.intake.verification else "continue"
        key = {"handover": "handover", "end": "verify_failed_end", "continue": "verify_failed_continue"}[action]
        if action == "handover":
            self.publish("handover", {"reason": "verification_failed", "target": "default"})
        if action == "end":
            self.ended = True  # the orchestrator ends the session (Session.request_end)
        reply = " ".join(part for part in (lead, phrase(language, key)) if part)
        return IntakeStep(reply, done=True, outcome="failed", action=action)

    def turn_hint(self) -> str | None:
        """Attached to each message once verified: small models use details next to the question far more reliably
        than details in the system prompt."""
        if not self.verified or not self.customer:
            return None
        details = "; ".join(f"{k.replace('_', ' ')}: {v}" for k, v in self.customer.items())
        return (
            f"[The caller is verified. Their account details: {details}. Answer questions about their own account "
            "from these details directly, without searching.]"
        )

    def prompt_section(self) -> str | None:
        """What the LLM may know about the caller."""
        if not self.intake.active or self.pending:
            return None
        if self.verified:
            if not self.customer:
                return "Caller: verified."
            details = "; ".join(f"{k.replace('_', ' ')}: {v}" for k, v in self.customer.items())
            return (
                f"Caller: verified. Their details: {details}. Use these only to help them; don't read them out "
                "unless asked."
            )
        if self.verified is False:
            return (
                "Caller: NOT verified. Do not share or change anything about a customer account; help only with "
                "general questions."
            )
        given = "; ".join(f"{k.replace('_', ' ')}: {v}" for k, v in self.answers.items())
        return f"Caller details they gave: {given}." if given else None
