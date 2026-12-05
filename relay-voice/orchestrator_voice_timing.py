"""Measure voice stages from Pipecat frames and report offsets for one gateway turn."""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass

import httpx
from pipecat.frames.frames import (
    BotStoppedSpeakingFrame,
    InterruptionFrame,
    OutputAudioRawFrame,
    TranscriptionFrame,
    VADUserStartedSpeakingFrame,
    VADUserStoppedSpeakingFrame,
)
from pipecat.observers.base_observer import BaseObserver, FramePushed
from pipecat.processors.frame_processor import FrameDirection
from pipecat.transports.base_output import BaseOutputTransport


def elapsed(start: float, end: float) -> int:
    return max(0, round((end - start) * 1000))


@dataclass
class VoiceTurn:
    started: float
    speech_end: float | None
    submitted: float
    received: float | None = None
    output_started: float | None = None
    id: str | None = None

    def span(self, stage: str, start: float, end: float) -> dict:
        return {
            "stage": stage, "start_ms": elapsed(self.started, start),
            "duration_ms": elapsed(self.started, end) - elapsed(self.started, start),
        }


class VoiceTimingObserver(BaseObserver):
    def __init__(self, client: httpx.AsyncClient, session_id: str):
        super().__init__()
        self.client = client
        self.path = f"/__ai/agents/internal/voice/{session_id}/timing"
        self.speech_start: float | None = None
        self.speech_end: float | None = None
        self.transcript_at: float | None = None
        self.output: VoiceTurn | None = None
        self.reports: set[asyncio.Task] = set()
        self.on_event = None

    def begin(self) -> tuple[VoiceTurn, dict]:
        self.finish("interrupted")
        now = time.monotonic()
        start = min(x for x in (self.speech_start, self.speech_end, self.transcript_at, now) if x is not None)
        turn = VoiceTurn(start, self.speech_end, now)
        spans = []
        if self.speech_start is not None and self.speech_end is not None and self.speech_end >= self.speech_start:
            spans.append(turn.span("speech", self.speech_start, self.speech_end))
        if self.transcript_at is not None:
            if self.speech_end is not None and self.transcript_at >= self.speech_end:
                spans.append(turn.span("stt", self.speech_end, self.transcript_at))
            wait_start = max(self.transcript_at, self.speech_end or self.transcript_at)
            if wait_start <= now:
                spans.append(turn.span("turn_detection", wait_start, now))
        self.speech_start = self.speech_end = self.transcript_at = None
        return turn, {"elapsed_ms": elapsed(start, now), "spans": spans}

    def expect_output(self, turn: VoiceTurn, turn_id: str):
        turn.id = turn_id
        turn.received = time.monotonic()
        self.output = turn

    def finish(self, outcome: str):
        turn, self.output = self.output, None
        if turn is None or turn.id is None or turn.received is None:
            return
        now = time.monotonic()
        if outcome == "completed" and turn.output_started is None:
            return
        spans = [turn.span("relay_round_trip", turn.submitted, turn.received)]
        if turn.output_started is not None:
            spans += [
                turn.span("tts", turn.received, turn.output_started),
                turn.span("audio_output", turn.output_started, now),
            ]
        response_ms = None
        if turn.output_started is not None and turn.speech_end is not None:
            response_ms = elapsed(turn.speech_end, turn.output_started)
        payload = {"elapsed_ms": elapsed(turn.started, now), "response_ms": response_ms, "spans": spans, "outcome": outcome}
        report = asyncio.create_task(self.report(turn.id, payload))
        self.reports.add(report)
        report.add_done_callback(self.reports.discard)

    async def report(self, turn_id: str, payload: dict):
        try:
            await self.client.post(f"{self.path}/{turn_id}", json=payload, timeout=5)
        except httpx.HTTPError:
            pass  # The gateway trace remains available if the media report cannot be delivered.

    async def close(self):
        self.finish("abandoned")
        if self.reports:
            await asyncio.gather(*self.reports, return_exceptions=True)

    async def on_push_frame(self, data: FramePushed):
        frame = data.frame
        now = time.monotonic()
        if (self.output is not None and self.output.output_started is None
            and isinstance(frame, OutputAudioRawFrame) and isinstance(data.destination, BaseOutputTransport)
            and data.direction == FrameDirection.DOWNSTREAM and frame.audio):
            self.output.output_started = now
        if not data.first_push:
            return
        if self.on_event is not None:
            self.on_event(frame)
        if isinstance(frame, VADUserStartedSpeakingFrame):
            if self.speech_start is None:
                delay = max(0, min(5, getattr(frame, "start_secs", 0) or 0))
                self.speech_start = now - delay - max(0, min(1, time.time() - frame.timestamp))
        elif isinstance(frame, VADUserStoppedSpeakingFrame):
            delay = max(0, min(5, getattr(frame, "stop_secs", 0) or 0))
            end = now - delay - max(0, min(1, time.time() - frame.timestamp))
            self.speech_end = max(self.speech_start or end, end)
        elif isinstance(frame, TranscriptionFrame) and frame.text.strip():
            self.transcript_at = now
        elif isinstance(frame, InterruptionFrame):
            self.finish("interrupted")
        elif isinstance(frame, BotStoppedSpeakingFrame) and self.output and self.output.output_started is not None:
            self.finish("completed")
