"""Pronunciation list (agent Voice tab): words the voice should say differently, e.g. "Ember" -> "Em-ber".

Applied to the text just before it is spoken (the transcript and the LLM keep the original spelling). Matching
is whole-word and case-insensitive, longest words first so "Ember & Olive" wins over "Ember".
"""

from __future__ import annotations

import re
from collections.abc import Awaitable, Callable, Sequence
from typing import Any

Rules = tuple[re.Pattern[str], dict[str, str]] | None


def compile_rules(pronunciations: Sequence[Any]) -> Rules:
    """Accepts `Pronunciation` models or {"word", "sayAs"} dicts. One combined pattern, so text that was
    just replaced is never matched again (e.g. "Ember & Olive" -> "Ember and Olive" keeps its "Ember")."""
    table: dict[str, str] = {}
    for p in pronunciations:
        word = (p["word"] if isinstance(p, dict) else p.word).strip()
        say_as = (p["sayAs"] if isinstance(p, dict) else p.say_as).strip()
        if word and say_as:
            table.setdefault(word.lower(), say_as)
    if not table:
        return None
    alternatives = "|".join(re.escape(w) for w in sorted(table, key=len, reverse=True))
    return re.compile(rf"(?<!\w)(?:{alternatives})(?!\w)", re.IGNORECASE), table


def apply_rules(text: str, rules: Rules) -> str:
    if rules is None:
        return text
    pattern, table = rules
    return pattern.sub(lambda m: table[m.group(0).lower()], text)


def tts_transform(pronunciations: Sequence[Any]) -> Callable[[str, Any], Awaitable[str]] | None:
    """A Pipecat `text_transforms` callable, or None when the list is empty."""
    rules = compile_rules(pronunciations)
    if rules is None:
        return None

    async def transform(text: str, _text_type: Any) -> str:
        return apply_rules(text, rules)

    return transform
