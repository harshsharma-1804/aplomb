"""In-memory reservations system standing in for SevenRooms / OpenTable until Phase 5.

Deterministic so demos and tests behave the same every time: Friday and Saturday 19:30-20:30 are nearly full,
so a party of 4 or more at 20:00 on a Friday is offered alternatives.
"""

from __future__ import annotations

import hashlib
import random
import string
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from typing import Any

SLOT_MINUTES = 30
COVERS_PER_SLOT = 40
LAST_SEATING_BEFORE_CLOSE = timedelta(minutes=30)
WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]


@dataclass
class Booking:
    reference: str
    date: str
    time: str
    party: int
    name: str
    phone: str | None
    created_at: str


@dataclass
class ReservationBook:
    hours: dict[str, list[tuple[str, str]]]
    bookings: dict[str, Booking] = field(default_factory=dict)  # by reference
    by_idempotency_key: dict[str, str] = field(default_factory=dict)

    # -- helpers -------------------------------------------------------------------------------------
    def _service_for(self, d: date, t: time) -> tuple[time, time] | None:
        for start, end in self.hours.get(WEEKDAYS[d.weekday()], []):
            open_t, close_t = time.fromisoformat(start), time.fromisoformat(end)
            last = (datetime.combine(d, close_t) - LAST_SEATING_BEFORE_CLOSE).time()
            if open_t <= t <= last:
                return open_t, last
        return None

    def _seeded_covers(self, d: date, t: time) -> int:
        """Background demand from other guests."""
        busy_night = d.weekday() in (4, 5)  # Fri, Sat
        if busy_night and time(19, 30) <= t <= time(20, 30):
            return 37
        if busy_night and time(19, 0) <= t <= time(21, 0):
            return 30
        seed = int(hashlib.sha256(f"{d}{t}".encode()).hexdigest(), 16) % 15
        return 10 + seed

    def _free_covers(self, d: date, t: time) -> int:
        booked = sum(
            b.party for b in self.bookings.values() if b.date == d.isoformat() and b.time == t.strftime("%H:%M")
        )
        return COVERS_PER_SLOT - self._seeded_covers(d, t) - booked

    def _slots(self, d: date, open_t: time, last: time) -> list[time]:
        cursor = datetime.combine(d, open_t)
        out = []
        while cursor.time() <= last:
            out.append(cursor.time())
            cursor += timedelta(minutes=SLOT_MINUTES)
        return out

    # -- tools ---------------------------------------------------------------------------------------
    def check_availability(self, date: str, time: str, party: int, **_: Any) -> dict[str, Any]:
        d, t = _parse_date(date), _parse_time(time)
        service = self._service_for(d, t)
        if service is None:
            return {
                "available": False,
                "reason": "outside_opening_hours",
                "alternatives": self._nearest(d, t, party),
            }
        if t.minute % SLOT_MINUTES:
            return {"available": False, "reason": "not_on_slot", "alternatives": self._nearest(d, t, party)}
        if self._free_covers(d, t) >= party:
            return {"available": True, "date": d.isoformat(), "time": t.strftime("%H:%M"), "party": party}
        return {"available": False, "reason": "fully_booked", "alternatives": self._nearest(d, t, party)}

    def _nearest(self, d: date, t: time, party: int, k: int = 3) -> list[str]:
        candidates = []
        for start, end in self.hours.get(WEEKDAYS[d.weekday()], []):
            last = (datetime.combine(d, time.fromisoformat(end)) - LAST_SEATING_BEFORE_CLOSE).time()
            for slot in self._slots(d, time.fromisoformat(start), last):
                if self._free_covers(d, slot) >= party:
                    gap = abs((datetime.combine(d, slot) - datetime.combine(d, t)).total_seconds())
                    candidates.append((gap, slot))
        candidates.sort()
        return sorted(slot.strftime("%H:%M") for _, slot in candidates[:k])

    def create_booking(
        self,
        date: str,
        time: str,
        party: int,
        name: str,
        idempotency_key: str,
        phone: str | None = None,
        **_: Any,
    ) -> dict[str, Any]:
        if idempotency_key in self.by_idempotency_key:
            booking = self.bookings[self.by_idempotency_key[idempotency_key]]
            return {"status": "confirmed", "reference": booking.reference, "duplicate": True}
        check = self.check_availability(date, time, party)
        if not check["available"]:
            return {"status": "unavailable", **check}
        reference = _reference(idempotency_key)
        self.bookings[reference] = Booking(
            reference=reference,
            date=_parse_date(date).isoformat(),
            time=_parse_time(time).strftime("%H:%M"),
            party=party,
            name=name,
            phone=phone,
            created_at=datetime.now().isoformat(timespec="seconds"),
        )
        self.by_idempotency_key[idempotency_key] = reference
        return {"status": "confirmed", "reference": reference, "duplicate": False}


def _parse_date(value: str) -> date:
    return date.fromisoformat(value)


def _parse_time(value: str) -> time:
    return time.fromisoformat(value)


def _reference(seed: str) -> str:
    rng = random.Random(seed)
    return "EO" + "".join(rng.choices(string.digits, k=4))


_BOOKS: dict[str, ReservationBook] = {}


def book_for(business_id: str, hours: dict[str, list[tuple[str, str]]]) -> ReservationBook:
    """One book per business for the life of the process."""
    if business_id not in _BOOKS:
        _BOOKS[business_id] = ReservationBook(hours=hours)
    return _BOOKS[business_id]


def reset() -> None:
    _BOOKS.clear()
