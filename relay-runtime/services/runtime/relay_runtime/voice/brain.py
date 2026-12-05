"""AgentBrain: the Pipecat processor that sits where an LLM service normally sits and runs our orchestrator.

Why not a stock Pipecat LLM service? The orchestrator (skills, tool policy, knowledge, events) is shared with
the chat channel and must not depend on Pipecat. This processor adapts it:

- The user aggregator (VAD + turn detection) emits an LLMContextFrame when the caller finishes a turn.
- We take the newest user text from that context and stream the orchestrator's reply as LLMTextFrames
  between LLMFullResponseStart/EndFrame, exactly like an LLM service, so TTS and the assistant aggregator
  work unchanged.
- Barge-in: Pipecat cancels this processor's in-flight work when an InterruptionFrame arrives. The assistant
  aggregator records only what was actually spoken. On the next turn we compare that with what we generated
  and tell the model what the caller really heard (history stays append-only).
- Check-ins: when the caller goes quiet, the agent checks in and eventually ends the call (voice/idle.py).
- Ending: when the session asks to end (the caller said goodbye, or failed verification with onFail "end"), we
  wait for the agent's last words to finish playing, give the caller's speaker a moment, then end the pipeline,
  which hangs up the call on every transport.
"""

from __future__ import annotations

import asyncio
from typing import Any

from loguru import logger
from pipecat.frames.frames import (
    BotStartedSpeakingFrame,
    BotStoppedSpeakingFrame,
    EndWorkerFrame,
    Frame,
    LLMContextFrame,
    LLMFullResponseEndFrame,
    LLMFullResponseStartFrame,
    LLMTextFrame,
    TTSSpeakFrame,
)
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor

from relay_runtime.agent.orchestrator import HoldPhrase, Orchestrator
from relay_runtime.voice.idle import IdleCheckIn

HANG_UP_AFTER_S = 1.0


def _text_of(message: Any) -> str:
    content = message.get("content") if isinstance(message, dict) else getattr(message, "content", None)
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return " ".join(part.get("text", "") for part in content if isinstance(part, dict))
    return ""


def _role_of(message: Any) -> str | None:
    return message.get("role") if isinstance(message, dict) else getattr(message, "role", None)


class AgentBrain(FrameProcessor):
    def __init__(self, orchestrator: Orchestrator, **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self._orchestrator = orchestrator
        self._last_generated = ""
        self._goodbye_playing = False
        self._ending: asyncio.Task | None = None
        self.idle = IdleCheckIn(orchestrator.session, self._check_in)

    async def _check_in(self, text: str) -> None:
        """The caller went quiet: "Is there anything else I can help you with?" (voice/idle.py)."""
        s = self._orchestrator.session
        s.publish("idle_check_in", {"text": text, "ending": bool(s.end_requested)})
        s.publish("agent_text", {"delta": text})
        s.publish("agent_turn_done", {"text": text, "ms": 0, "checkIn": True})
        await self.push_frame(TTSSpeakFrame(text))

    async def cleanup(self) -> None:
        self.idle.close()
        await super().cleanup()

    async def process_frame(self, frame: Frame, direction: FrameDirection) -> None:
        await super().process_frame(frame, direction)
        if self._orchestrator.session.end_requested and self._ending is None:
            # Speaking frames travel upstream from the output transport: the goodbye has started, then finished.
            if isinstance(frame, BotStartedSpeakingFrame):
                self._goodbye_playing = True
            elif isinstance(frame, BotStoppedSpeakingFrame) and self._goodbye_playing:
                self._ending = asyncio.create_task(self._end_call())
        if isinstance(frame, LLMContextFrame):
            if frame.speculation:
                return  # provisional turn; only confirmed turns reach the agent
            await self._respond(frame)
            return
        await self.push_frame(frame, direction)

    async def _end_call(self) -> None:
        await asyncio.sleep(HANG_UP_AFTER_S)  # the caller's speaker still has a little audio buffered
        logger.info(f"Ending session {self._orchestrator.session.id}: {self._orchestrator.session.end_requested}")
        await self.push_frame(EndWorkerFrame(reason=self._orchestrator.session.end_requested))

    async def _respond(self, frame: LLMContextFrame) -> None:
        messages = list(frame.context.get_messages())
        user_text = next((_text_of(m) for m in reversed(messages) if _role_of(m) == "user"), "").strip()
        if not user_text:
            return

        note = None
        if self._last_generated:
            heard = next((_text_of(m) for m in reversed(messages) if _role_of(m) == "assistant"), "")
            if len(heard.strip()) < 0.9 * len(self._last_generated.strip()):
                note = f'The caller interrupted your previous reply. They only heard: "{heard.strip() or "(nothing)"}"'

        generated: list[str] = []
        self.idle.turn_started()
        await self.push_frame(LLMFullResponseStartFrame())
        try:
            async for chunk in self._orchestrator.respond(user_text, note=note):
                if isinstance(chunk, HoldPhrase):
                    # "Let me check that for you": spoken now, not held back until the reply's next sentence.
                    await self.push_frame(TTSSpeakFrame(chunk.strip()))
                    continue
                generated.append(chunk)
                await self.push_frame(LLMTextFrame(chunk))
        except Exception:
            logger.exception("Agent turn failed")
            raise
        finally:
            self._last_generated = "".join(generated)
            await self.push_frame(LLMFullResponseEndFrame())
            self.idle.turn_finished()
