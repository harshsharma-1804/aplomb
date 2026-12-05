"""Checking in when a voice caller goes quiet (agent `idle`).

After the agent stops speaking, silence starts a timer. When it runs out the agent checks in, in the caller's
language and fitted to where the conversation is:

1. If it is waiting for an answer (the language question, or an intake question), it asks that again:
   "Are you still there? Could you tell me your policy number?". Otherwise: "Is there anything else I can help you
   with?" (and a plain "no" to that ends the call: see the orchestrator).
2. Still nothing: "Are you still there? I'm here if you need anything."
3. After the last check-in: a goodbye, and the call ends (the same path as a caller saying goodbye).

Anything the caller says (or starts to say) stops the timer; a real turn starts the count again.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable

from relay_runtime.agent.language import choice_question
from relay_runtime.agent.language import phrase as builtin_phrase
from relay_runtime.agent.session import Session

PARTIAL_WAIT_S = 3.0  # silence after part of an ID or number before asking for the whole of it
MAX_TRANSCRIBE_S = 20.0  # longest wait for speech-to-text after the caller stops, before counting silence anyway


class IdleCheckIn:
    def __init__(self, session: Session, say: Callable[[str], Awaitable[None]]) -> None:
        self._session = session
        self._say = say
        self._timer: asyncio.Task | None = None
        self._count = 0  # check-ins since the caller last took a turn
        self._agent_speaking = False
        self._caller_speaking = False
        self._answering = False  # a turn is being answered (the reply may not have started playing yet)
        # The caller stopped talking and speech-to-text is still working on it (seconds, on a slow CPU): not
        # silence. Cleared by the transcript, a turn, or MAX_TRANSCRIBE_S (noise that gives no transcript).
        self._transcribing = False
        self._stt_timer: asyncio.Task | None = None

    # -- what is happening on the call (from the voice observer and the brain) ---------------------------
    def agent_started(self) -> None:
        self._agent_speaking = True
        self.disarm()

    def agent_stopped(self) -> None:
        self._agent_speaking = False
        self._arm_if_quiet()

    def caller_active(self) -> None:
        self._caller_speaking = True
        self.disarm()

    def caller_paused(self) -> None:
        """The caller stopped making sound. Their words are being transcribed: wait for that before counting
        silence, or a slow transcription looks like a caller who went quiet."""
        self._caller_speaking = False
        self._transcribing = True
        self.disarm()
        self._cancel_stt_timer()
        self._stt_timer = asyncio.create_task(self._transcription_timeout())

    def transcribed(self) -> None:
        """A transcript arrived: if it becomes a turn, `turn_started` follows; if not, count silence from now."""
        self._stop_transcribing()
        self._arm_if_quiet()

    def turn_started(self) -> None:
        self._answering = True
        self._count = 0
        self._stop_transcribing()
        self.disarm()

    def turn_finished(self) -> None:
        self._answering = False
        self._arm_if_quiet()

    def _arm_if_quiet(self) -> None:
        if not (self._answering or self._agent_speaking or self._caller_speaking or self._transcribing):
            self.arm()

    def _stop_transcribing(self) -> None:
        self._transcribing = False
        self._cancel_stt_timer()

    def _cancel_stt_timer(self) -> None:
        if self._stt_timer is not None and not self._stt_timer.done() and self._stt_timer is not asyncio.current_task():
            self._stt_timer.cancel()
        self._stt_timer = None

    async def _transcription_timeout(self) -> None:
        await asyncio.sleep(MAX_TRANSCRIBE_S)
        self._transcribing = False
        self._stt_timer = None
        self._arm_if_quiet()

    @property
    def _settings(self):
        return self._session.definition.idle

    def arm(self) -> None:
        """The agent stopped speaking (or a noise from the caller ended without a turn): start counting."""
        self.disarm()
        s = self._session
        if s.end_requested or s.channel == "chat":
            return
        if s.intake.pending and s.intake.fragment:  # mid-number: a short wait, whatever the check-in settings
            self._timer = asyncio.create_task(self._wait(PARTIAL_WAIT_S))
            return
        if not self._settings.enabled or self._count > self._settings.check_ins:
            return  # check-ins off, or all done and the call is not to be ended: stay quiet
        self._timer = asyncio.create_task(self._wait())

    def disarm(self) -> None:
        """Someone is speaking, or a turn is being answered."""
        if self._timer is not None and not self._timer.done():
            self._timer.cancel()
        self._timer = None

    def close(self) -> None:
        self.disarm()
        self._cancel_stt_timer()

    async def _wait(self, seconds: float | None = None) -> None:
        await asyncio.sleep(self._settings.after_ms / 1000 if seconds is None else seconds)
        self._timer = None
        text = self.next_line()
        if text:
            await self._say(text)

    def next_line(self) -> str | None:
        """The next check-in (and, after the last one, the goodbye: the session is asked to end)."""
        s, lang = self._session, self._session.language
        if s.intake.pending and s.intake.fragment:  # not a check-in: the caller stopped part-way through a number
            return s.intake.partial_prompt(lang)
        self._count += 1
        if self._count > self._settings.check_ins:
            if not self._settings.end_call:
                return None
            s.request_end("idle")
            return builtin_phrase(lang, "idle_end")
        if self._count > 1:
            return builtin_phrase(lang, "idle_still")
        if s.language_pending:  # still waiting for the language choice: ask it again, in every offered language
            return f"{builtin_phrase(lang, 'idle_there')} {choice_question(s.definition.languages.options)}"
        if s.intake.pending:  # in the middle of the questions: ask the current one again
            return f"{builtin_phrase(lang, 'idle_there')} {s.intake.question.text(lang)}"
        s.offered_more = True
        return builtin_phrase(lang, "idle_more")
