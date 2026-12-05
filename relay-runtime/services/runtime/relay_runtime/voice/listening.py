"""Listening settings (agent Voice tab): keep background voices from starting turns or interrupting the agent.

Two layers, both per agent:

1. **Sensitivity** sets the speech detector (Silero VAD): how loud audio must be, how sure the detector must be
   that it is a voice, and for how long, before a turn starts. Loudness is ITU-R BS.1770 mapped to 0-1
   (-110 LUFS = 0, -10 LUFS = 1), so 0.65 = -45 LUFS. A person talking into a laptop mic is typically around
   -30 to -20 LUFS (0.8-0.9); someone a few metres behind them, without the browser boosting them, is below
   -45. The browser widget turns automatic gain control off so that difference survives.
2. **Interruption words**: while the agent is talking, the caller must say at least N words before it stops.
   Coughs, "mm", or a phrase from across the room no longer cut the agent off. With 1, any detected speech
   interrupts at once. Counting words needs a transcript while the caller is still talking, which streaming
   speech-to-text (Deepgram) gives and segment-based Whisper does not (it transcribes once the caller stops). So
   the caller also interrupts by talking without pause for about the time N words take (`SustainedSpeech...`),
   which works with every speech-to-text service.
3. **The agent speaks first**: the caller is not heard until the greeting has started playing. Its audio takes a
   moment to make, and anything said in that moment would otherwise cancel the greeting before it began.
"""

from __future__ import annotations

import time
from typing import Any

from pipecat.frames.frames import (
    BotStartedSpeakingFrame,
    BotStoppedSpeakingFrame,
    Frame,
    VADUserStartedSpeakingFrame,
    VADUserStoppedSpeakingFrame,
)
from pipecat.turns.user_mute.base_user_mute_strategy import BaseUserMuteStrategy
from pipecat.turns.user_start.base_user_turn_start_strategy import BaseUserTurnStartStrategy

from relay_runtime.agent.definition import Stt

# Silero VAD presets, calibrated with scripts/smoke_voice.py-style audio (caller about -20 LUFS): "normal" ignores a
# voice 26 dB quieter than the caller, "low" one 18 dB quieter, and both still hear a caller speaking 10 dB softer.
# "high" is Pipecat's default (0.7 / 0.2 s / 0.6 = -50 LUFS), for quiet microphones in quiet rooms.
PRESETS: dict[str, dict[str, float]] = {
    "high": {"confidence": 0.7, "start_secs": 0.2, "min_volume": 0.6},
    "normal": {"confidence": 0.8, "start_secs": 0.3, "min_volume": 0.68},
    "low": {"confidence": 0.85, "start_secs": 0.35, "min_volume": 0.75},
}
STOP_SECS = 0.2  # end-of-turn timing is decided by the turn analyzer, not this
SECS_PER_WORD = 0.35  # roughly how long a spoken word takes: N interruption words ~ N x this of steady talking
GREETING_WAIT_MAX_S = 12  # never keep the caller muted longer than this if the greeting doesn't play


class SustainedSpeechUserTurnStartStrategy(BaseUserTurnStartStrategy):
    """The caller's turn starts from voice activity: at once while the agent is quiet, and while it talks only
    once the caller has kept talking (no pause) for `extra_secs` beyond the speech detector's own start time."""

    def __init__(self, *, extra_secs: float, **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self._extra_secs = extra_secs
        self._bot_speaking = False
        self._timer: Any = None

    async def handle_user_turn_started(self) -> None:
        await self._cancel()

    async def process_frame(self, frame: Frame) -> None:
        if isinstance(frame, BotStartedSpeakingFrame):
            self._bot_speaking = True
        elif isinstance(frame, BotStoppedSpeakingFrame):
            self._bot_speaking = False
        elif isinstance(frame, VADUserStartedSpeakingFrame):
            if not self._bot_speaking or self._extra_secs <= 0:
                await self.report_user_turn_started()
            else:
                await self._cancel()
                self._timer = self.create_task(self._after_steady_speech(), "sustained-speech")
        elif isinstance(frame, VADUserStoppedSpeakingFrame):
            await self._cancel()  # a pause: a cough or "mm", not someone taking the floor

    async def _after_steady_speech(self) -> None:
        import asyncio

        await asyncio.sleep(self._extra_secs)
        self._timer = None
        await self.report_user_turn_started()

    async def _cancel(self) -> None:
        if self._timer is not None:
            timer, self._timer = self._timer, None
            await self.cancel_task(timer)

    async def cleanup(self) -> None:
        await self._cancel()
        await super().cleanup()


class UntilGreetingStartsUserMuteStrategy(BaseUserMuteStrategy):
    """Mutes the caller until the agent's first words play, so the greeting can't be cancelled before it starts.
    Once it plays, the caller can talk over it as usual."""

    def __init__(self) -> None:
        super().__init__()
        self._done = False
        self._since: float | None = None

    async def process_frame(self, frame: Frame) -> bool:
        await super().process_frame(frame)
        if self._done:
            return False
        if self._since is None:
            self._since = time.monotonic()
        if isinstance(frame, BotStartedSpeakingFrame) or time.monotonic() - self._since > GREETING_WAIT_MAX_S:
            self._done = True
            return False
        return True


def vad_settings(stt: Stt) -> dict[str, float]:
    """The preset for the agent's sensitivity, with any advanced overrides applied."""
    values = dict(PRESETS.get(stt.sensitivity, PRESETS["normal"]))
    if stt.vad.confidence is not None:
        values["confidence"] = stt.vad.confidence
    if stt.vad.start_secs is not None:
        values["start_secs"] = stt.vad.start_secs
    if stt.vad.min_volume is not None:
        values["min_volume"] = stt.vad.min_volume
    return {**values, "stop_secs": STOP_SECS}


def build_vad(stt: Stt) -> Any:
    from pipecat.audio.vad.silero import SileroVADAnalyzer
    from pipecat.audio.vad.vad_analyzer import VADParams

    return SileroVADAnalyzer(params=VADParams(**vad_settings(stt)))


def turn_strategies(stt: Stt) -> Any | None:
    """User turn strategies for the agent's interruption rule; None keeps Pipecat's defaults (VAD interrupts).

    With N > 1, while the agent is talking the caller interrupts by saying N words (streaming transcripts) or by
    talking steadily for about as long as N words take (any speech-to-text). Short fragments are dropped.
    """
    if stt.interruption_min_words <= 1:
        return None
    from pipecat.turns.user_start import MinWordsUserTurnStartStrategy
    from pipecat.turns.user_turn_strategies import UserTurnStrategies

    extra = max(0.0, SECS_PER_WORD * stt.interruption_min_words - vad_settings(stt)["start_secs"])
    return UserTurnStrategies(
        start=[
            SustainedSpeechUserTurnStartStrategy(extra_secs=extra),
            MinWordsUserTurnStartStrategy(min_words=stt.interruption_min_words),
        ]
    )


def mute_strategies() -> list[Any]:
    return [UntilGreetingStartsUserMuteStrategy()]


def describe(stt: Stt) -> dict[str, Any]:
    """For the Studio and the widget bootstrap."""
    return {
        "sensitivity": stt.sensitivity,
        "vad": vad_settings(stt),
        "interruptionMinWords": stt.interruption_min_words,
        "pushToTalk": stt.push_to_talk,
    }
