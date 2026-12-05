"""In-memory session event bus that feeds the Agent Studio panel (and, later, tracing and analytics).

Event types: session_started, session_ended, user_transcript, agent_text, agent_turn_done,
skill_state, tool_call, knowledge_hit, latency, error.

Phase 3 replaces this with Redis pub/sub so any runtime pod can serve any subscriber.
"""

from __future__ import annotations

import asyncio
import time
from collections import defaultdict, deque
from typing import Any

BACKLOG = 500


class EventBus:
    def __init__(self) -> None:
        self._subscribers: dict[str, set[asyncio.Queue[dict[str, Any]]]] = defaultdict(set)
        self._backlog: dict[str, deque[dict[str, Any]]] = defaultdict(lambda: deque(maxlen=BACKLOG))

    def publish(self, session_id: str, event_type: str, data: dict[str, Any] | None = None) -> dict[str, Any]:
        event = {"type": event_type, "sessionId": session_id, "ts": time.time(), "data": data or {}}
        self._backlog[session_id].append(event)
        for queue in list(self._subscribers.get(session_id, ())):
            queue.put_nowait(event)
        return event

    def subscribe(self, session_id: str) -> asyncio.Queue[dict[str, Any]]:
        """Subscribe and receive the backlog first, so late subscribers see the whole session."""
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        for event in self._backlog.get(session_id, ()):
            queue.put_nowait(event)
        self._subscribers[session_id].add(queue)
        return queue

    def unsubscribe(self, session_id: str, queue: asyncio.Queue[dict[str, Any]]) -> None:
        self._subscribers.get(session_id, set()).discard(queue)

    def history(self, session_id: str) -> list[dict[str, Any]]:
        return list(self._backlog.get(session_id, ()))


bus = EventBus()
