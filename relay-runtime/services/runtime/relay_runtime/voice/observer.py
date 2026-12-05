"""StudioObserver: turns pipeline frames into session events (live transcript, speaking state, latency) and
feeds the voice stages of the session's turn metrics (monitoring).

`agent_speaking` carries each sentence of the agent's reply as it starts playing (voice/captions.py)."""

from __future__ import annotations

import time

from pipecat.frames.frames import (
    AggregatedTextFrame,
    BotStartedSpeakingFrame,
    BotStoppedSpeakingFrame,
    InterimTranscriptionFrame,
    InterruptionFrame,
    MetricsFrame,
    OutputAudioRawFrame,
    TranscriptionFrame,
    TTSTextFrame,
    UserStartedSpeakingFrame,
    VADUserStartedSpeakingFrame,
    VADUserStoppedSpeakingFrame,
)
from pipecat.metrics.metrics import TTFBMetricsData
from pipecat.observers.base_observer import BaseObserver, FramePushed
from pipecat.processors.frame_processor import FrameDirection
from pipecat.transports.base_output import BaseOutputTransport

from relay_runtime.agent.session import Session
from relay_runtime.voice.captions import CaptionClock, audio_seconds
from relay_runtime.voice.idle import IdleCheckIn


class StudioObserver(BaseObserver):
    def __init__(self, session: Session, idle: IdleCheckIn | None = None) -> None:
        super().__init__()
        self._session = session
        self._idle = idle
        self._speech_end: float | None = None  # wall clock when the caller actually stopped talking
        self._stt_reported = False
        self._bot_speaking = False
        self._captions = CaptionClock(lambda text: session.publish("agent_speaking", {"text": text}))

    async def on_push_frame(self, data: FramePushed) -> None:
        frame, s = data.frame, self._session
        if isinstance(data.destination, BaseOutputTransport) and data.direction == FrameDirection.DOWNSTREAM:
            # What the speech service hands the output: each sentence's text, then its audio.
            if isinstance(frame, OutputAudioRawFrame):
                self._captions.audio(audio_seconds(frame.audio, frame.sample_rate, frame.num_channels))
            elif isinstance(frame, AggregatedTextFrame) and frame.will_be_spoken:
                if not isinstance(frame, TTSTextFrame):  # that one marks text after it was spoken
                    self._captions.text(frame.text)
        if not data.first_push:
            return

        if self._idle is not None:
            if isinstance(frame, (UserStartedSpeakingFrame, VADUserStartedSpeakingFrame, InterimTranscriptionFrame)):
                self._idle.caller_active()
            elif isinstance(frame, VADUserStoppedSpeakingFrame):
                self._idle.caller_paused()

        if isinstance(frame, UserStartedSpeakingFrame):
            # Not a reset: with interruption words this arrives after the transcript (see voice/listening.py).
            s.publish("user_speaking", {"speaking": True})
        elif isinstance(frame, VADUserStoppedSpeakingFrame):
            stop_secs = getattr(frame, "stop_secs", 0.0) or 0.0
            stamp = getattr(frame, "timestamp", None) or time.time()
            self._speech_end = stamp - stop_secs
            self._stt_reported = False
            s.metrics.speech_ended(self._speech_end)
            s.publish("user_speaking", {"speaking": False})
        elif isinstance(frame, InterimTranscriptionFrame):
            s.publish("user_transcript", {"text": frame.text, "final": False})
        elif isinstance(frame, TranscriptionFrame):
            s.metrics.transcribed()
            if self._idle is not None:
                self._idle.transcribed()  # silence counts from here, not from when the caller stopped
            if self._speech_end is not None and not self._stt_reported:
                self._stt_reported = True
                s.publish(
                    "latency",
                    {"stage": "stt_final", "ms": max(0, int((time.time() - self._speech_end) * 1000))},
                )
        elif isinstance(frame, BotStartedSpeakingFrame):
            if self._bot_speaking:
                return  # the transport sends it both ways: once is enough
            self._bot_speaking = True
            if self._idle is not None:
                self._idle.agent_started()
            s.metrics.bot_started()
            s.publish("bot_speaking", {"speaking": True})
            if self._speech_end is not None:
                s.publish("latency", {"stage": "voice_to_voice", "ms": int((time.time() - self._speech_end) * 1000)})
                self._speech_end = None
        elif isinstance(frame, BotStoppedSpeakingFrame):
            if not self._bot_speaking:
                return
            self._bot_speaking = False
            if self._idle is not None:
                self._idle.agent_stopped()
            s.metrics.bot_stopped()
            s.publish("bot_speaking", {"speaking": False})
        elif isinstance(frame, InterruptionFrame):
            self._captions.interrupted()  # cut off: those sentences won't be spoken
            s.metrics.interrupted()
            s.publish("interruption", {})
        elif isinstance(frame, MetricsFrame):
            for item in frame.data:
                # Text-to-speech time to first audio (Pipecat measures it inside the TTS service).
                if isinstance(item, TTFBMetricsData) and "TTS" in (item.processor or "") and item.value:
                    s.metrics.tts_first_audio(int(item.value * 1000))
