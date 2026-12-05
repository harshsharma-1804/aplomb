"""Template rendering and "written for the ear" formatting of dates, times and references.

Templates use `{{path}}` or `{{path|filter}}`, e.g. `{{date|spoken}}`, `{{result.reference|spelled}}`.
"""

from __future__ import annotations

import re
from datetime import date, datetime, time
from typing import Any

_PLACEHOLDER = re.compile(r"\{\{\s*([a-zA-Z0-9_.]+)(?:\s*\|\s*([a-z]+))?\s*\}\}")

WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


def ordinal(n: int) -> str:
    suffix = "th" if 10 <= n % 100 <= 20 else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return f"{n}{suffix}"


def spoken_date(value: date | str, today: date | None = None) -> str:
    d = date.fromisoformat(value) if isinstance(value, str) else value
    if today is not None:
        if d == today:
            return "today"
        if (d - today).days == 1:
            return "tomorrow"
    text = f"{WEEKDAY_NAMES[d.weekday()]} the {ordinal(d.day)}"
    if today is not None and (d.month != today.month or (d - today).days > 27):
        text += f" of {d.strftime('%B')}"
    return text


def spoken_time(value: time | str) -> str:
    t = time.fromisoformat(value) if isinstance(value, str) else value
    hour12 = t.hour % 12 or 12
    suffix = "am" if t.hour < 12 else "pm"
    if t.minute == 0:
        return f"{hour12} {suffix}"
    return f"{hour12}:{t.minute:02d} {suffix}"


def spelled(value: str) -> str:
    """Group a reference for reading aloud: 'EO4821' -> 'E-O, 48, 21'."""
    letters = "-".join(ch for ch in value if ch.isalpha())
    digits = "".join(ch for ch in value if ch.isdigit())
    groups = [digits[i : i + 2] for i in range(0, len(digits), 2)]
    return ", ".join(part for part in [letters, *groups] if part)


def _lookup(context: dict[str, Any], path: str) -> Any:
    value: Any = context
    for part in path.split("."):
        if isinstance(value, dict) and part in value:
            value = value[part]
        else:
            value = getattr(value, part, None)
        if value is None:
            return None
    return value


def render(template: str, context: dict[str, Any], today: date | None = None) -> str:
    """Replace placeholders. Unknown placeholders are left visible so mistakes show up in tests."""

    def replace(match: re.Match[str]) -> str:
        path, filt = match.group(1), match.group(2)
        value = _lookup(context, path)
        if value is None:
            return match.group(0)
        if filt == "spoken":
            if isinstance(value, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
                return spoken_date(value, today)
            if isinstance(value, str) and re.fullmatch(r"\d{2}:\d{2}", value):
                return spoken_time(value)
        if filt == "spelled":
            return spelled(str(value))
        return str(value)

    return _PLACEHOLDER.sub(replace, template)


def hours_summary(hours: dict[str, list[tuple[str, str]]]) -> str:
    """'Monday: closed. Tuesday: 12:00-15:00 and 17:30-22:30. ...'"""
    parts = []
    for key, name in zip(WEEKDAYS, WEEKDAY_NAMES, strict=True):
        ranges = hours.get(key, [])
        parts.append(f"{name}: " + (" and ".join(f"{a}-{b}" for a, b in ranges) if ranges else "closed"))
    return ". ".join(parts) + "."


def today_text(now: datetime) -> str:
    return f"{WEEKDAY_NAMES[now.weekday()]} {now.date().isoformat()}, local time {now.strftime('%H:%M')}"
