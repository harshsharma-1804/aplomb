"""Captions in step with the voice: each sentence of the agent's reply is published (`agent_speaking`) when its
audio starts playing, not when the LLM writes it (`agent_text`, often seconds ahead of the voice).

The text-to-speech service sends each sentence's text into the output transport just ahead of that sentence's audio.
The output transport plays the audio it is given in order, in real time. So the clock below adds up the audio handed
to the output: a sentence starts playing when the audio before it has finished. This holds for every speech service
(sentence-at-a-time or streaming), whatever the gaps while a long sentence is still being synthesised.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable


class CaptionClock:
    def __init__(self, publish: Callable[[str], None], clock: Callable[[], float] = time.monotonic) -> None:
        self._publish = publish
        self._clock = clock
        self._play_end = 0.0  # when the audio handed to the output so far finishes playing
        self._waiting: str | None = None  # a sentence whose audio hasn't arrived yet
        self._scheduled: list[asyncio.TimerHandle] = []

    def text(self, sentence: str) -> None:
        """A sentence is about to be spoken: its audio comes next."""
        sentence = sentence.strip()
        if sentence:
            self._waiting = f"{self._waiting} {sentence}" if self._waiting else sentence

    def audio(self, seconds: float) -> None:
        """Audio handed to the output transport. The first chunk after a sentence is when that sentence starts."""
        now = self._clock()
        starts = max(now, self._play_end)
        self._play_end = starts + seconds
        if self._waiting is None:
            return
        sentence, self._waiting = self._waiting, None
        delay = starts - now
        if delay <= 0.01:
            self._publish(sentence)
        else:
            self._scheduled = [h for h in self._scheduled if not h.cancelled()]
            self._scheduled.append(asyncio.get_running_loop().call_later(delay, self._publish, sentence))

    def interrupted(self) -> None:
        """The caller cut in: queued audio is dropped, so are the captions still to come."""
        for handle in self._scheduled:
            handle.cancel()
        self._scheduled = []
        self._waiting = None
        self._play_end = self._clock()


def audio_seconds(audio: bytes, sample_rate: int, num_channels: int) -> float:
    return len(audio) / (2 * sample_rate * max(1, num_channels)) if sample_rate else 0.0
