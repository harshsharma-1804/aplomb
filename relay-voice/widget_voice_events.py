"""Browser call state and captions on the call's WebRTC data channel."""

from pipecat.frames.frames import (
    AggregatedTextFrame,
    BotStartedSpeakingFrame,
    BotStoppedSpeakingFrame,
    InterruptionFrame,
    OutputAudioRawFrame,
    TranscriptionFrame,
    TTSTextFrame,
    UserStartedSpeakingFrame,
)
from pipecat.observers.base_observer import BaseObserver, FramePushed
from pipecat.processors.frame_processor import FrameDirection
from pipecat.transports.base_output import BaseOutputTransport
from relay_runtime.voice.captions import CaptionClock, audio_seconds


class WidgetVoiceEvents(BaseObserver):
    def __init__(self, connection, hide_caller_captions: bool = False):
        super().__init__()
        self.connection = connection
        self.hide_caller_captions = hide_caller_captions
        self.captions = CaptionClock(lambda text: self.send("agent_caption", text))

    def send(self, event: str, text: str = ""):
        self.connection.send_app_message({"type": "orchestrator-voice", "event": event, "text": text[:4000]})

    async def on_push_frame(self, data: FramePushed):
        frame = data.frame
        if isinstance(data.destination, BaseOutputTransport) and data.direction == FrameDirection.DOWNSTREAM:
            if isinstance(frame, OutputAudioRawFrame):
                self.captions.audio(audio_seconds(frame.audio, frame.sample_rate, frame.num_channels))
            elif isinstance(frame, AggregatedTextFrame) and frame.will_be_spoken and not isinstance(frame, TTSTextFrame):
                self.captions.text(frame.text)
        if not data.first_push:
            return
        if isinstance(frame, BotStartedSpeakingFrame):
            self.send("speaking")
        elif isinstance(frame, (BotStoppedSpeakingFrame, UserStartedSpeakingFrame)):
            self.send("listening")
        elif isinstance(frame, TranscriptionFrame) and not self.hide_caller_captions and frame.text.strip():
            self.send("caller_caption", frame.text.strip())
        elif isinstance(frame, InterruptionFrame):
            self.captions.interrupted()
