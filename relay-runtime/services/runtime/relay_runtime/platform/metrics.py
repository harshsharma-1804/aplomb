"""Monitoring: how long each conversation turn took, stage by stage (stored in `turn_metric`).

Every session has a `TurnMetrics`. The orchestrator reports the stages it runs (knowledge search, LLM, tools)
and the voice observer the ones around it (caller stopped talking, transcript, text-to-speech first audio,
agent started speaking). A turn is written once the customer has started getting the reply:

    voice:  caller stops talking ─ STT ─ end of turn ─ knowledge ─ LLM ─ tools ─ TTS ─ agent speaks  = respond_ms
    chat:   message received ─ knowledge ─ LLM ─ tools ─ first text sent                              = respond_ms

Rows go through `MetricsWriter`, a background task that inserts them in batches inside each tenant's context,
so measuring never slows a conversation down; if the database is unavailable rows are dropped, never queued
without limit.
"""

from __future__ import annotations

import asyncio
import time
import uuid
from collections import defaultdict
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from typing import Any

from loguru import logger

from relay_runtime.platform import db

RETENTION_CHECK_S = 24 * 3600


@dataclass
class TurnRecord:
    workspace_id: str
    agent_id: str | None
    agent_version: int | None
    session_id: str
    turn_index: int
    channel: str
    started_at: float  # wall clock (time.time())
    outcome: str = "interrupted"  # until the reply completes
    respond_ms: int | None = None
    complete_ms: int | None = None
    stt_ms: int | None = None
    endpoint_ms: int | None = None
    knowledge_ms: int | None = None
    knowledge_searches: int | None = None
    llm_first_token_ms: int | None = None
    llm_ms: int | None = None
    llm_rounds: int | None = None
    tool_ms: int | None = None
    tool_calls: int | None = None
    tts_first_audio_ms: int | None = None
    llm_provider: str | None = None
    llm_model: str | None = None
    stt_provider: str | None = None
    tts_provider: str | None = None
    # Not stored: collector state
    begun_at: float = field(default=0.0, repr=False)
    reply_done: bool = field(default=False, repr=False)


def _ms(seconds: float) -> int:
    return max(0, int(round(seconds * 1000)))


def _add(current: int | None, value: int) -> int:
    return (current or 0) + value


class TurnMetrics:
    """Per-session collector. All times are wall clock seconds (time.time()), like Pipecat frame timestamps."""

    def __init__(
        self,
        session_id: str,
        channel: str,
        workspace_id: str,
        agent_id: str | None = None,
        agent_version: int | None = None,
        sink: MetricsWriter | None = None,
        clock: Any = time.time,
    ) -> None:
        self.session_id = session_id
        self.channel = channel
        self.workspace_id = workspace_id
        self.agent_id = agent_id
        self.agent_version = agent_version
        self.sink = sink if sink is not None else writer
        self.clock = clock
        self.labels: dict[str, str | None] = {}  # stt_provider / tts_provider set by the voice pipeline
        self.current: TurnRecord | None = None
        self.finished: list[TurnRecord] = []  # kept for tests and the Studio; the writer stores them
        self._index = 0
        self._speech_end: float | None = None  # caller stopped talking (voice), not yet attached to a turn
        self._stt_ms: int | None = None
        self._bot_speaking = False

    # -- voice observer ------------------------------------------------------------------------------------
    # Pipecat may announce "user started speaking" only once the transcript has enough words (interruption
    # words, voice/listening.py), i.e. after the caller already stopped. So the end of speech is never cleared by
    # it: the last end of speech before the turn begins is the one that counts, and begin() consumes it.
    def speech_ended(self, at: float | None = None) -> None:
        self._speech_end = at if at is not None else self.clock()
        self._stt_ms = None

    def transcribed(self) -> None:
        if self._speech_end is not None:
            self._stt_ms = _ms(self.clock() - self._speech_end)

    def tts_first_audio(self, ms: int) -> None:
        t = self.current
        if t is not None and t.tts_first_audio_ms is None:
            t.tts_first_audio_ms = ms

    def bot_started(self) -> None:
        self._bot_speaking = True
        t = self.current
        if t is None or t.respond_ms is not None:
            return
        t.respond_ms = _ms(self.clock() - t.started_at)
        if t.reply_done:
            self._finish()

    def bot_stopped(self) -> None:
        self._bot_speaking = False

    def interrupted(self) -> None:
        """The caller talked over the agent: only counts while the agent is speaking this turn's reply."""
        if self._bot_speaking and self.current is not None:
            self.current.outcome = "interrupted"
            self._finish()

    # -- orchestrator ----------------------------------------------------------------------------------------
    def begin(self, llm_provider: str | None = None, llm_model: str | None = None) -> TurnRecord:
        if self.current is not None:
            self._finish()
        now = self.clock()
        voice = self.channel != "chat"
        started = self._speech_end if voice and self._speech_end is not None else now
        self.current = TurnRecord(
            workspace_id=self.workspace_id,
            agent_id=self.agent_id,
            agent_version=self.agent_version,
            session_id=self.session_id,
            turn_index=self._index,
            channel=self.channel,
            started_at=started,
            stt_ms=self._stt_ms if voice else None,
            endpoint_ms=_ms(now - started) if voice and self._speech_end is not None else None,
            llm_provider=llm_provider,
            llm_model=llm_model,
            stt_provider=self.labels.get("stt") if voice else None,
            tts_provider=self.labels.get("tts") if voice else None,
            begun_at=now,
        )
        self._index += 1
        self._speech_end, self._stt_ms = None, None
        return self.current

    def knowledge(self, ms: int) -> None:
        if t := self.current:
            t.knowledge_ms = _add(t.knowledge_ms, ms)
            t.knowledge_searches = _add(t.knowledge_searches, 1)

    def tool(self, ms: int) -> None:
        if t := self.current:
            t.tool_ms = _add(t.tool_ms, ms)
            t.tool_calls = _add(t.tool_calls, 1)

    def llm_round(self, ms: int, first_token_ms: int | None) -> None:
        if t := self.current:
            t.llm_ms = _add(t.llm_ms, ms)
            t.llm_rounds = _add(t.llm_rounds, 1)
            if t.llm_first_token_ms is None and first_token_ms is not None:
                t.llm_first_token_ms = first_token_ms

    def first_text(self) -> None:
        """Chat: the customer sees the reply now. (Voice waits for the audio: see bot_started.)"""
        t = self.current
        if t and self.channel == "chat" and t.respond_ms is None:
            t.respond_ms = _ms(self.clock() - t.started_at)

    def reply_complete(self, outcome: str, llm_provider: str | None = None, llm_model: str | None = None) -> None:
        t = self.current
        if t is None:
            return
        t.outcome = outcome
        t.complete_ms = _ms(self.clock() - t.started_at)
        t.reply_done = True
        if llm_provider:  # the provider that actually answered (after any fallback)
            t.llm_provider, t.llm_model = llm_provider, llm_model
        if self.channel == "chat" or t.respond_ms is not None:
            self._finish()

    def discard(self) -> None:
        """The turn produced no reply (e.g. the caller paused in the middle of a number): don't store it."""
        self.current = None

    def close(self) -> None:
        """Session ended: store the turn in progress. A voice reply that was written but never started playing
        means the caller hung up first: abandoned."""
        t = self.current
        if t is not None:
            if self.channel != "chat" and t.reply_done and t.respond_ms is None:
                t.outcome = "abandoned"
            self._finish()

    # -- storing -------------------------------------------------------------------------------------------
    def _finish(self) -> None:
        t, self.current = self.current, None
        if t is None:
            return
        self.finished.append(t)
        del self.finished[:-20]
        if self.sink is not None:
            self.sink.record(t)


COLUMNS = [
    "workspace_id", "agent_id", "agent_version", "session_id", "turn_index", "channel", "started_at", "outcome",
    "respond_ms", "complete_ms", "stt_ms", "endpoint_ms", "knowledge_ms", "knowledge_searches",
    "llm_first_token_ms", "llm_ms", "llm_rounds", "tool_ms", "tool_calls", "tts_first_audio_ms",
    "llm_provider", "llm_model", "stt_provider", "tts_provider",
]  # fmt: skip
INSERT_SQL = (
    f"INSERT INTO turn_metric ({', '.join(COLUMNS)}) VALUES ({', '.join(f'${i + 1}' for i in range(len(COLUMNS)))})"
)


def _is_uuid(value: str | None) -> bool:
    try:
        uuid.UUID(str(value))
        return True
    except ValueError:
        return False


class MetricsWriter:
    """Batches turn records into Postgres in the background, per tenant (row-level security)."""

    def __init__(self, max_queue: int = 10_000) -> None:
        self._queue: asyncio.Queue[TurnRecord] | None = None
        self._max_queue = max_queue
        self._dropped = 0
        self.running = False
        self.started = asyncio.Event()  # set once the writer accepts records

    def record(self, turn: TurnRecord) -> None:
        if not self.running or not _is_uuid(turn.workspace_id):
            return  # tests and local sessions without a tenant
        assert self._queue is not None
        try:
            self._queue.put_nowait(turn)
        except asyncio.QueueFull:
            self._dropped += 1
            if self._dropped in (1, 100, 1000):
                logger.warning(f"Monitoring queue full: dropped {self._dropped} turn records")

    async def run(self, stop: asyncio.Event, retention_days: int) -> None:
        self._queue = asyncio.Queue(self._max_queue)
        self.running = True
        self.started.set()
        last_prune = 0.0
        try:
            while not stop.is_set():
                batch = [await self._next(stop)]
                if batch[0] is None:
                    continue
                while not self._queue.empty() and len(batch) < 500:
                    batch.append(self._queue.get_nowait())
                await self._write([t for t in batch if t is not None])
                if retention_days > 0 and time.time() - last_prune > RETENTION_CHECK_S:
                    last_prune = time.time()
                    await self._prune(retention_days)
        finally:
            self.running = False
            # Flush what is left when the runtime stops.
            rest = []
            while self._queue is not None and not self._queue.empty():
                rest.append(self._queue.get_nowait())
            if rest:
                await self._write(rest)

    async def _next(self, stop: asyncio.Event) -> TurnRecord | None:
        assert self._queue is not None
        try:
            return await asyncio.wait_for(self._queue.get(), timeout=1.0)
        except TimeoutError:
            return None

    async def _write(self, turns: list[TurnRecord]) -> None:
        by_tenant: dict[str, list[TurnRecord]] = defaultdict(list)
        for t in turns:
            by_tenant[t.workspace_id].append(t)
        for workspace_id, rows in by_tenant.items():
            try:
                async with db.tenant(workspace_id) as conn:
                    await conn.executemany(INSERT_SQL, [_row(t) for t in rows])
            except Exception as e:  # noqa: BLE001 - monitoring must never break a conversation
                logger.warning(f"Could not store {len(rows)} turn metrics for {workspace_id}: {e}")

    async def _prune(self, days: int) -> None:
        try:
            async with db.no_tenant() as conn:
                removed = await conn.fetchval("SELECT relay_prune_turn_metrics($1)", days)
            if removed:
                logger.info(f"Monitoring: removed {removed} turn records older than {days} days")
        except Exception as e:  # noqa: BLE001
            logger.warning(f"Could not prune turn metrics: {e}")


def _row(t: TurnRecord) -> list[Any]:
    data = asdict(t)
    data["started_at"] = datetime.fromtimestamp(t.started_at, UTC)
    data["agent_id"] = t.agent_id if _is_uuid(t.agent_id) else None
    return [data[c] for c in COLUMNS]


writer = MetricsWriter()
