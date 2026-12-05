"""Conversation language (agent `languages`): ask the caller at the start, then keep to their choice.

Recognising the choice is done in code, not by the LLM: "Hindi", "हिंदी", "hindi mein", "two" or "दूसरा" pick a
language; if the first message is something else, the script it is written or transcribed in decides (Devanagari →
Hindi, Latin → English), so a caller who just asks their question gets an answer in that language straight away.

Adding a language: add an entry to LANGUAGES, with its phrases and holding lines (and to the `languageCode` enum in
agent.schema.json).
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field


@dataclass(frozen=True)
class LanguageInfo:
    code: str
    label: str  # in English
    native: str  # in the language itself
    aliases: tuple[str, ...]
    ask: str  # "Would you like to continue in {options}?" in this language
    confirm: str
    reply_rule: str  # system prompt instruction
    kokoro_voice: str  # default local voice
    # Built-in replies. Hindi first-person verbs are gendered, so these are worded to suit any persona.
    phrases: dict[str, str] = field(default_factory=dict)
    ordinals: tuple[tuple[str, ...], ...] = ()
    # Holding lines while the agent works on an answer (agent `waiting`): first, still working, apology.
    holds: dict[str, tuple[str, ...]] = field(default_factory=dict)


LANGUAGES: dict[str, LanguageInfo] = {
    "en": LanguageInfo(
        code="en",
        label="English",
        native="English",
        aliases=("english", "angrezi", "angreji", "inglish", "अंग्रेज़ी", "अंग्रेजी", "इंग्लिश"),
        ask="Would you like to continue in {options}?",
        confirm="Great, let's continue in English. How can I help?",
        reply_rule="Reply only in English.",
        kokoro_voice="af_heart",
        phrases={
            "blocked": "Sorry, I can't help with that here. Is there something else I can do for you?",
            "busy": "Sorry, we're receiving a lot of messages right now. Please try again in a minute.",
            "fallback": "Sorry, I didn't catch that. Could you say it again?",
            "handover": "I'll pass you to the team, and someone will get back to you shortly.",
            "error": "Sorry, I'm having trouble on my side. Could you try again in a moment?",
            "goodbye": "Thanks for getting in touch. Goodbye!",
            "idle_more": "Is there anything else I can help you with?",
            "idle_there": "Are you still there?",
            "idle_still": "Are you still there? I'm here if you need anything.",
            "idle_end": "I haven't heard from you, so I'll end the call now. Thanks for getting in touch. Goodbye!",
            "language_set": "Great, let's continue in English.",
            "how_help": "How can I help?",
            "intake_intro": "Before we start, I need to confirm a few details.",
            "intake_invalid": "Sorry, I didn't quite get that.",
            "intake_partial": "Sorry, I only caught part of that.",
            "intake_unclear": "Sorry, I couldn't understand that answer.",
            "intake_done": "Thank you.",
            "verified": "Thank you, your details are confirmed.",
            "verify_retry": "Sorry, I couldn't find a match for those details. Let's try once more.",
            "verify_unavailable": "Sorry, I can't check your details right now.",
            "verify_failed_continue": "I couldn't confirm your details, but I can still help with general questions.",
            "verify_failed_end": "I couldn't confirm your details, so I can't continue here. Please contact us again "
            "with your details to hand. Goodbye.",
        },
        ordinals=(("1", "one", "first"), ("2", "two", "second")),
        holds={
            "first": (
                "Let me check that for you.",
                "One moment, let me look that up.",
                "Sure, give me a second to check.",
                "Let me find that for you.",
                "Good question, let me check.",
            ),
            "still": (
                "Thanks for waiting, I'm still checking.",
                "Still looking, just a moment more.",
                "Bear with me, I'm almost there.",
            ),
            "apology": (
                "Sorry for the wait, this is taking a little longer than usual. Please hang on.",
                "I apologise for the delay, I'm still working on it. Thanks for your patience.",
                "Sorry this is taking a while. I'm still on it, please stay with me.",
            ),
        },
    ),
    "hi": LanguageInfo(
        code="hi",
        label="Hindi",
        native="हिन्दी",
        aliases=("hindi", "hindee", "हिंदी", "हिन्दी"),
        ask="क्या आप {options} में बात करना चाहेंगे?",
        confirm="ठीक है, हम हिंदी में बात करेंगे। बताइए, मैं आपकी क्या मदद करूँ?",
        reply_rule=(
            "Reply only in Hindi, in Devanagari script, in simple everyday spoken Hindi (common English words such as "
            "'booking' or 'menu' are fine). Tool results and documents may be in English: always say their content in "
            "Hindi. When you call search_knowledge, write the query in English."
        ),
        kokoro_voice="hf_alpha",
        phrases={
            "blocked": "माफ़ कीजिए, इसमें यहाँ मदद नहीं हो पाएगी। क्या किसी और चीज़ में आपकी मदद करूँ?",
            "busy": "माफ़ कीजिए, अभी बहुत सारे संदेश आ रहे हैं। कृपया एक मिनट बाद फिर कोशिश करें।",
            "fallback": "माफ़ कीजिए, बात ठीक से समझ नहीं आई। क्या आप फिर से बता सकते हैं?",
            "handover": "आपको हमारी टीम से जोड़ा जा रहा है, कोई जल्द ही आपसे संपर्क करेगा।",
            "error": "माफ़ कीजिए, अभी कुछ तकनीकी दिक्कत आ रही है। कृपया थोड़ी देर बाद फिर कोशिश करें।",
            "goodbye": "संपर्क करने के लिए धन्यवाद। नमस्ते!",
            "idle_more": "क्या किसी और चीज़ में आपकी मदद की जा सकती है?",
            "idle_there": "क्या आप लाइन पर हैं?",
            "idle_still": "क्या आप लाइन पर हैं? कोई भी ज़रूरत हो तो बताइए।",
            "idle_end": "आपकी ओर से कोई जवाब नहीं आया, इसलिए अब कॉल समाप्त की जा रही है। संपर्क करने के लिए धन्यवाद। नमस्ते!",
            "language_set": "ठीक है, हम हिंदी में बात करेंगे।",
            "how_help": "बताइए, मैं आपकी क्या मदद करूँ?",
            "intake_intro": "शुरू करने से पहले, कुछ जानकारी की पुष्टि करनी होगी।",
            "intake_invalid": "माफ़ कीजिए, यह ठीक से समझ नहीं आया।",
            "intake_partial": "माफ़ कीजिए, पूरा सुनाई नहीं दिया।",
            "intake_unclear": "माफ़ कीजिए, यह जवाब समझ नहीं आया।",
            "intake_done": "धन्यवाद।",
            "verified": "धन्यवाद, आपकी जानकारी की पुष्टि हो गई है।",
            "verify_retry": "माफ़ कीजिए, इस जानकारी से कोई रिकॉर्ड नहीं मिला। चलिए, एक बार फिर कोशिश करते हैं।",
            "verify_unavailable": "माफ़ कीजिए, अभी आपकी जानकारी जाँची नहीं जा सकती।",
            "verify_failed_continue": "आपकी जानकारी की पुष्टि नहीं हो पाई, लेकिन सामान्य सवालों में मदद की जा सकती है।",
            "verify_failed_end": "आपकी जानकारी की पुष्टि नहीं हो पाई, इसलिए यह बातचीत आगे नहीं बढ़ सकती। कृपया अपनी "
            "जानकारी के साथ दोबारा संपर्क करें। धन्यवाद।",
        },
        ordinals=(("एक", "पहला", "पहली"), ("दो", "दूसरा", "दूसरी")),
        holds={
            "first": (
                "एक पल, अभी देखकर बताते हैं।",
                "ज़रा रुकिए, यह जानकारी देखी जा रही है।",
                "ठीक है, एक सेकंड में चेक करके बताते हैं।",
            ),
            "still": (
                "इंतज़ार के लिए धन्यवाद, अभी देखा जा रहा है।",
                "बस थोड़ा सा और समय लगेगा।",
            ),
            "apology": (
                "इंतज़ार के लिए माफ़ कीजिए, इसमें थोड़ा ज़्यादा समय लग रहा है। कृपया लाइन पर बने रहिए।",
                "देरी के लिए माफ़ी चाहते हैं, जानकारी अभी देखी जा रही है। आपके धैर्य के लिए धन्यवाद।",
            ),
        },
    ),
}

DEVANAGARI = re.compile(r"[ऀ-ॿ]")
LATIN = re.compile(r"[A-Za-z]")


def info(code: str) -> LanguageInfo:
    return LANGUAGES.get(code, LANGUAGES["en"])


def phrase(code: str, key: str) -> str:
    """A built-in reply in the conversation's language (English if it has none)."""
    return info(code).phrases.get(key) or LANGUAGES["en"].phrases[key]


def holds(code: str, kind: str) -> tuple[str, ...]:
    """Built-in holding lines ("first", "still", "apology") in the conversation's language. Every language in
    LANGUAGES has all three (tests check it), so a caller only ever hears the language they chose."""
    return info(code).holds[kind]


def _join(names: list[str], word: str) -> str:
    return names[0] if len(names) == 1 else f"{', '.join(names[:-1])} {word} {names[-1]}"


def choice_question(options: list[str]) -> str:
    """The language question, asked once in each offered language: 'Would you like to continue in English or
    Hindi? क्या आप अंग्रेज़ी या हिन्दी में बात करना चाहेंगे?'"""
    return " ".join(text for _code, text in choice_questions(options))


def choice_questions(options: list[str]) -> list[tuple[str, str]]:
    """The same question as (language, text) pairs, so voice can say each part in that language's voice."""
    parts: list[tuple[str, str]] = []
    for code in options:
        lang = info(code)
        if code == "en":
            names = [info(c).label for c in options]
            parts.append((code, lang.ask.format(options=_join(names, "or"))))
        else:
            names = [("अंग्रेज़ी" if c == "en" else info(c).native) for c in options]
            parts.append((code, lang.ask.format(options=_join(names, "या"))))
    return parts


def _normalise(text: str) -> str:
    return unicodedata.normalize("NFC", text).casefold()


def _has_word(text: str, word: str) -> bool:
    return re.search(rf"(?<![\wऀ-ॿ]){re.escape(word.casefold())}(?![\wऀ-ॿ])", text) is not None


def detect_choice(text: str, options: list[str]) -> str | None:
    """The language the caller asked for by name or by number, if any."""
    t = _normalise(text)
    named = [code for code in options if any(_has_word(t, a) for a in info(code).aliases)]
    if len(named) == 1:
        return named[0]
    if len(named) > 1:  # "not English, Hindi please": the last one mentioned wins
        return max(named, key=lambda c: max(t.rfind(a.casefold()) for a in info(c).aliases))
    words = t.strip(" .!?।").split()
    if len(words) <= 3:  # "two", "the second one", "दूसरा"
        for index, code in enumerate(options):
            for lang in LANGUAGES.values():
                if index < len(lang.ordinals) and any(w in lang.ordinals[index] for w in words):
                    return code
    return None


def detect_script(text: str, options: list[str]) -> str | None:
    """The language suggested by the writing system: Devanagari → Hindi, Latin → English."""
    devanagari, latin = len(DEVANAGARI.findall(text)), len(LATIN.findall(text))
    if devanagari > latin and "hi" in options:
        return "hi"
    if latin > devanagari and "en" in options:
        return "en"
    return None
