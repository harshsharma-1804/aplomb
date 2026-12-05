"""Skill engine: a deterministic state machine for transactions (FR-3).

The LLM only extracts slot values and relays what the skill says. Validation, availability checks, the
read-back and the idempotent commit all happen here in code, so a weak or confused model cannot create a
booking the guest did not confirm.

States: collecting -> awaiting_confirmation -> committed
                 \\-> handover (overflow rule)       \\-> collecting (guest changes something)
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from typing import Any, Literal

from relay_runtime.agent.definition import AgentDefinition, SkillSpec, SlotSpec
from relay_runtime.agent.text import WEEKDAY_NAMES, WEEKDAYS, render, spoken_time
from relay_runtime.agent.tools import ToolRegistry

Status = Literal["collecting", "awaiting_confirmation", "committed", "handover", "cancelled"]
LAST_SEATING_BEFORE_CLOSE = timedelta(minutes=30)


@dataclass
class SkillRun:
    spec: SkillSpec
    status: Status = "collecting"
    slots: dict[str, Any] = field(default_factory=dict)
    errors: dict[str, str] = field(default_factory=dict)
    alternatives: list[str] = field(default_factory=list)
    result: dict[str, Any] | None = None
    commits: int = 0

    def snapshot(self) -> dict[str, Any]:
        """What the Studio panel shows."""
        return {
            "skill": self.spec.name,
            "status": self.status,
            "slots": {
                name: {"value": self.slots.get(name), "required": s.required, "error": self.errors.get(name)}
                for name, s in self.spec.slots.items()
            },
            "alternatives": self.alternatives,
            "result": self.result,
        }


class SkillEngine:
    def __init__(self, definition: AgentDefinition, tools: ToolRegistry, session_id: str) -> None:
        self.definition = definition
        self.tools = tools
        self.session_id = session_id
        self.runs: dict[str, SkillRun] = {}

    def run_for(self, name: str) -> SkillRun:
        if name not in self.runs or self.runs[name].status in ("committed", "cancelled", "handover"):
            spec = next(s for s in self.definition.skills if s.name == name)
            self.runs[name] = SkillRun(spec=spec)
        return self.runs[name]

    # -- actions exposed to the LLM -----------------------------------------------------------------
    async def update(self, name: str, values: dict[str, Any], today: date) -> dict[str, Any]:
        run = self.run_for(name)
        changed = False
        for slot_name, raw in values.items():
            if slot_name not in run.spec.slots or raw in (None, ""):
                continue
            # Overflow rules (e.g. party above 8 goes to the events team) win over normal validation.
            for rule in run.spec.overflow:
                if rule.slot == slot_name and _as_int(raw) is not None and _as_int(raw) > rule.above:
                    run.status = "handover"
                    run.slots[slot_name] = _as_int(raw)
                    return {
                        "status": "handover",
                        "handover_target": rule.handover,
                        "say": rule.say,
                    }
            value, error = self._validate(run.spec.slots[slot_name], raw, run.slots, today)
            if error:
                run.errors[slot_name] = error
                run.slots.pop(slot_name, None)
            else:
                run.errors.pop(slot_name, None)
                if run.slots.get(slot_name) != value:
                    changed = True
                run.slots[slot_name] = value

        # A changed date can invalidate a time that was fine before.
        time_spec = run.spec.slots.get("time")
        if "time" in run.slots and time_spec is not None and time_spec.within_opening_hours:
            _, error = self._validate(time_spec, run.slots["time"], run.slots, today)
            if error:
                run.errors["time"] = error
                run.slots.pop("time")

        if changed and run.status == "awaiting_confirmation":
            run.status = "collecting"
        return await self._advance(run, today)

    async def confirm(self, name: str, confirmed: bool, today: date) -> dict[str, Any]:
        run = self.runs.get(name)
        if run is None or run.status != "awaiting_confirmation":
            missing = [n for n, s in run.spec.slots.items() if s.required and n not in run.slots] if run else []
            return {
                "status": run.status if run else "not_started",
                "error": f"Nothing to confirm yet. Call {name}_update with the details first.",
                "missing": missing,
            }
        if not confirmed:
            run.status = "collecting"
            return {"status": "collecting", "say": "No problem. What would you like to change?"}

        args = {k: v for k, v in run.slots.items() if v is not None}
        args["idempotency_key"] = self._idempotency_key(run)
        result = await self.tools.call(run.spec.commit, args, caller="skill")
        run.commits += 1
        if not result.ok or result.data.get("status") != "confirmed":
            run.status = "collecting"
            run.alternatives = list(result.data.get("alternatives", []))
            run.slots.pop("time", None)
            return {
                "status": "collecting",
                "error": "That time was taken while we were talking.",
                "alternatives": _spoken_times(run.alternatives),
            }
        run.status = "committed"
        run.result = result.data
        say = render(run.spec.success or "Done.", {**run.slots, "result": result.data}, today)
        return {"status": "committed", "reference": result.data.get("reference"), "say": say}

    async def cancel(self, name: str) -> dict[str, Any]:
        run = self.runs.get(name)
        if run and run.status not in ("committed",):
            run.status = "cancelled"
        return {"status": "cancelled"}

    # -- internals ----------------------------------------------------------------------------------
    async def _advance(self, run: SkillRun, today: date) -> dict[str, Any]:
        missing = [n for n, s in run.spec.slots.items() if s.required and n not in run.slots]
        response: dict[str, Any] = {"status": run.status, "filled": dict(run.slots), "missing": missing}
        if run.errors:
            response["errors"] = dict(run.errors)
        if missing:
            run.status = "collecting"
            response["status"] = "collecting"
            response["ask_next"] = run.spec.slots[missing[0]].description
            return response

        if run.spec.check:
            tool_args = {k: run.slots[k] for k in ("date", "time", "party") if k in run.slots}
            check = await self.tools.call(run.spec.check.tool, tool_args, caller="skill")
            if not check.ok or not check.data.get("available"):
                for slot_name in run.spec.check.clear_on_unavailable:
                    run.slots.pop(slot_name, None)
                run.alternatives = list(check.data.get("alternatives", []))
                run.status = "collecting"
                return {
                    "status": "collecting",
                    "filled": dict(run.slots),
                    "unavailable": True,
                    "reason": check.data.get("reason", "unavailable"),
                    "alternatives": _spoken_times(run.alternatives),
                    "ask_next": "Offer the alternatives and ask which time works.",
                }

        run.alternatives = []
        run.status = "awaiting_confirmation"
        readback = render(run.spec.confirm, dict(run.slots), today)
        return {
            "status": "awaiting_confirmation",
            "filled": dict(run.slots),
            "readback": readback,
            "instruction": "Say the readback and wait for the guest to agree before calling confirm.",
        }

    def _idempotency_key(self, run: SkillRun) -> str:
        payload = json.dumps({"s": self.session_id, "k": run.spec.name, "v": run.slots}, sort_keys=True)
        return hashlib.sha256(payload.encode()).hexdigest()[:24]

    def _validate(self, spec: SlotSpec, raw: Any, slots: dict[str, Any], today: date) -> tuple[Any, str | None]:
        if spec.type == "int":
            value = _as_int(raw)
            if value is None:
                return None, "Expected a number"
            if spec.min is not None and value < spec.min:
                return None, f"Must be at least {spec.min}"
            if spec.max is not None and value > spec.max:
                return None, f"Must be at most {spec.max}"
            return value, None

        if spec.type == "date":
            d = parse_date_phrase(str(raw), today)
            if d is None:
                return None, "Ask the guest which day they would like"
            if d < today:
                return None, "That date is in the past"
            if spec.horizon_days is not None and d > today + timedelta(days=spec.horizon_days):
                return None, f"Bookings open {spec.horizon_days} days ahead"
            if not self.definition.business.hours.get(WEEKDAYS[d.weekday()]):
                return None, f"We are closed on {WEEKDAY_NAMES[d.weekday()]}s"
            return d.isoformat(), None

        if spec.type == "time":
            parsed = _parse_time(str(raw))
            if parsed is None:
                return None, "Ask the guest what time they would like"
            t, has_meridiem = parsed
            if spec.within_opening_hours and "date" in slots:
                d = date.fromisoformat(slots["date"])
                ranges = self.definition.business.hours.get(WEEKDAYS[d.weekday()], [])
                # "six" for dinner means 18:00: prefer the afternoon reading when only it is open.
                if not has_meridiem and t.hour < 12 and not _within_hours(ranges, d, t):
                    afternoon = time(t.hour + 12, t.minute)
                    if _within_hours(ranges, d, afternoon):
                        t = afternoon
                if not _within_hours(ranges, d, t):
                    return None, "Outside opening hours (last seating is 30 minutes before closing)"
            return t.strftime("%H:%M"), None

        if spec.type == "phone":
            digits = re.sub(r"\D", "", str(raw))
            if not 7 <= len(digits) <= 15:
                return None, "That does not look like a phone number"
            return ("+" if str(raw).strip().startswith("+") else "") + digits, None

        text = str(raw).strip()
        return (text, None) if text else (None, "Required")


def _as_int(raw: Any) -> int | None:
    try:
        return int(str(raw).strip())
    except ValueError:
        return None


MONTHS = {
    name: i
    for i, names in enumerate(
        [
            ("jan", "january"),
            ("feb", "february"),
            ("mar", "march"),
            ("apr", "april"),
            ("may",),
            ("jun", "june"),
            ("jul", "july"),
            ("aug", "august"),
            ("sep", "sept", "september"),
            ("oct", "october"),
            ("nov", "november"),
            ("dec", "december"),
        ],
        start=1,
    )
    for name in names
}
WEEKDAY_WORDS = {name.lower(): i for i, name in enumerate(WEEKDAY_NAMES)} | {key: i for i, key in enumerate(WEEKDAYS)}


def parse_date_phrase(raw: str, today: date) -> date | None:
    """Resolve what a guest says ('Friday', 'this Friday', 'tomorrow', 'December 4th', 'the 4th', ISO) to a date.

    Done in code so even a small local model only has to pass the guest's words through.
    """
    text = raw.strip().lower().replace(",", " ")
    try:
        return date.fromisoformat(text)
    except ValueError:
        pass
    words = [w for w in re.split(r"\s+", text) if w not in ("this", "coming", "on", "the", "of", "for")]
    if not words:
        return None
    if words[0] in ("today", "tonight"):
        return today
    if words[0] == "tomorrow":
        return today + timedelta(days=1)

    next_week = words[0] == "next"
    words = words[1:] if next_week else words
    if words and words[0] in WEEKDAY_WORDS:
        ahead = (WEEKDAY_WORDS[words[0]] - today.weekday()) % 7
        if next_week and ahead == 0:
            ahead = 7
        return today + timedelta(days=ahead)

    month = next((MONTHS[w] for w in words if w in MONTHS), None)
    day = next((int(m.group(1)) for w in words if (m := re.fullmatch(r"(\d{1,2})(st|nd|rd|th)?", w))), None)
    if day is None:
        return None
    try:
        if month is None:
            candidate = today.replace(day=day)
            if candidate < today:  # "the 4th" after the 4th means next month
                candidate = (candidate.replace(day=1) + timedelta(days=32)).replace(day=day)
            return candidate
        candidate = date(today.year, month, day)
        return candidate if candidate >= today else date(today.year + 1, month, day)
    except ValueError:
        return None


def _parse_time(raw: str) -> tuple[time, bool] | None:
    """Parse '19:30', '7:30 pm', '7pm', '7'. Returns the time and whether am/pm was given."""
    raw = raw.strip().lower().replace(".", "").replace("o'clock", "").strip()
    m = re.fullmatch(r"(\d{1,2})(?:[:h](\d{2}))?\s*(am|pm)?", raw)
    if not m:
        return None
    hour, minute, meridiem = int(m.group(1)), int(m.group(2) or 0), m.group(3)
    if meridiem == "pm" and hour < 12:
        hour += 12
    if meridiem == "am" and hour == 12:
        hour = 0
    if not (0 <= hour < 24 and 0 <= minute < 60):
        return None
    return time(hour, minute), meridiem is not None


def _within_hours(ranges: list[tuple[str, str]], d: date, t: time) -> bool:
    for start, end in ranges:
        last = (datetime.combine(d, time.fromisoformat(end)) - LAST_SEATING_BEFORE_CLOSE).time()
        if time.fromisoformat(start) <= t <= last:
            return True
    return False


def _spoken_times(values: list[str]) -> list[str]:
    return [f"{v} ({spoken_time(v)})" for v in values]
