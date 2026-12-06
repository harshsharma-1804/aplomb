"""Schedule speech while Orchestrator works and while a browser caller is quiet."""

from __future__ import annotations

import asyncio
import re
from collections.abc import Awaitable, Callable

from pipecat.frames.frames import (
    BotStartedSpeakingFrame, BotStoppedSpeakingFrame, InterimTranscriptionFrame, InterruptionFrame, TranscriptionFrame,
    UserStartedSpeakingFrame, UserStoppedSpeakingFrame, VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame,
)
from relay_runtime.agent.definition import Idle, Waiting
from relay_runtime.agent.language import phrase as builtin_phrase

LINES = {
    "en": ("Let me look that up.", "Thanks for waiting. I’m still checking.", "Sorry for the delay. I’m still working on it."),
    "fr": ("Je vais vérifier.", "Merci de patienter. Je vérifie encore.", "Désolé pour l’attente. Je poursuis mes recherches."),
    "hi": ("एक पल, अभी देखकर बताते हैं।", "इंतज़ार के लिए धन्यवाद। अभी देखा जा रहा है।", "इंतज़ार के लिए माफ़ कीजिए। जानकारी अभी देखी जा रही है।"),
    "es": ("Voy a comprobarlo.", "Gracias por esperar. Sigo comprobándolo.", "Perdón por la demora. Sigo revisando la información."),
}
HANG_UP_AFTER_S = 1.0  # after the closing message stops playing
CLOSE_BACKSTOP_S = 15.0  # if the end of the closing message is never reported
IDLE_LINES = {
    "fr": ("Puis-je vous aider avec autre chose ?", "Vous êtes toujours là ?", "Je vais mettre fin à l’appel. Merci et au revoir."),
    "es": ("¿Hay algo más en lo que pueda ayudarle?", "¿Sigue ahí?", "Voy a terminar la llamada. Gracias y hasta luego."),
}


def last_question(text: str) -> str | None:
    """The last question in what the agent said: "Thank you. And the mobile number?" -> "And the mobile number?"."""
    questions = re.findall(r"[^.!?।]*[?？]", text)
    return questions[-1].strip() if questions else None


class CallNotices:
    def __init__(self, language: str, waiting: Waiting, idle: Idle, speak: Callable[[str], Awaitable[None]]):
        self.language = language
        self.base_language = language.split("-")[0]
        self.waiting = waiting
        self.idle = idle
        self.speak = speak
        self.on_end: Callable[[], Awaitable[None]] | None = None
        self.tasks: set[asyncio.Task] = set()
        self.hold_timer: asyncio.Task | None = None
        self.idle_timer: asyncio.Task | None = None
        self.holding = asyncio.Event()
        self.holding.set()
        self.thinking = False
        self.caller_speaking = False
        self.agent_speaking = False
        self.ending = False
        self.closing_started = False
        self.closed = False
        self.checks = 0
        # The question the caller is being asked (verification): when they go quiet it is asked again, instead of
        # "Is there anything else I can help you with?".
        self.question: str | None = None

    def set_language(self, language: str):
        """The caller chose another language: holding lines and check-ins follow it."""
        self.language = language
        self.base_language = language.split("-")[0]

    def task(self, work):
        task = asyncio.create_task(work)
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)
        return task

    def reset_idle(self):
        if self.idle_timer:
            self.idle_timer.cancel()
        self.idle_timer = None

    def schedule_idle(self):
        self.reset_idle()
        if not self.idle.enabled or self.thinking or self.caller_speaking or self.agent_speaking or self.ending:
            return
        if self.checks >= self.idle.check_ins and not self.idle.end_call:
            return
        self.idle_timer = self.task(self.after_quiet())

    def frame(self, frame):
        # The caller talking stops the check-in. Voice detection can miss quiet or distant speech that speech-to-text
        # still hears (a turn then starts from the transcript), so the caller's turn and their words count too.
        if isinstance(frame, (VADUserStartedSpeakingFrame, UserStartedSpeakingFrame)):
            self.caller_speaking = True
            self.reset_idle()
        elif isinstance(frame, (VADUserStoppedSpeakingFrame, UserStoppedSpeakingFrame)):
            self.caller_speaking = False
            self.schedule_idle()
        elif isinstance(frame, (InterimTranscriptionFrame, TranscriptionFrame)):
            self.schedule_idle()  # words from the caller: silence counts from here (nothing while they're talking)
        elif isinstance(frame, BotStartedSpeakingFrame):
            self.agent_speaking = True
            self.closing_started = self.closing_started or self.ending
            self.reset_idle()
        elif isinstance(frame, InterruptionFrame):
            self.holding.set()
        elif isinstance(frame, BotStoppedSpeakingFrame):
            self.agent_speaking = False
            self.holding.set()
            if self.ending and self.closing_started:
                self.task(self.finish(HANG_UP_AFTER_S))
            elif not self.ending:
                self.schedule_idle()

    async def after_quiet(self):
        await asyncio.sleep(self.idle.after_ms / 1000)
        self.idle_timer = None
        if self.thinking or self.caller_speaking or self.agent_speaking or self.ending:
            return
        closing = self.checks >= self.idle.check_ins
        index = 2 if closing else min(1, self.checks)
        translated = IDLE_LINES.get(self.base_language)
        line = translated[index] if translated else builtin_phrase(
            self.base_language, ("idle_more", "idle_there", "idle_end")[index]
        )
        if index == 0 and self.question:  # waiting for an answer: "Are you still there? And the mobile number…?"
            there = translated[1] if translated else builtin_phrase(self.base_language, "idle_there")
            line = f"{there} {self.question}"
        self.checks += 1
        if closing:
            self.end_call()
        await self.speak(line)

    def end_call(self):
        """The next thing the agent says is its last: hang up once it has played (or after a backstop)."""
        if self.ending:
            return
        self.ending = True
        self.reset_idle()
        self.task(self.finish(CLOSE_BACKSTOP_S))

    async def finish(self, delay: float):
        await asyncio.sleep(delay)  # the caller's speaker still has a little audio buffered
        if self.closed or not self.on_end:
            return
        self.closed = True
        await self.on_end()

    def begin_turn(self):
        if self.hold_timer:  # the previous turn was cut off by the caller: its holding lines go with it
            self.hold_timer.cancel()
        self.thinking = True
        self.caller_speaking = False
        self.checks = 0
        self.reset_idle()
        if self.waiting.enabled:
            self.hold_timer = self.task(self.hold())

    async def hold(self):
        first, second = self.waiting.first_after_ms / 1000, self.waiting.still_after_ms / 1000
        await asyncio.sleep(first)
        await self.hold_line("first", 0)
        await asyncio.sleep(second - first)
        await self.hold_line("still", 1)
        while self.thinking:
            await asyncio.sleep(self.waiting.apology_every_ms / 1000)
            await self.hold_line("apology", 2)

    async def hold_line(self, name, index):
        if not self.thinking or self.caller_speaking or self.agent_speaking or not self.holding.is_set():
            return
        phrases = getattr(self.waiting.phrases, name)
        custom = phrases.get(self.language) or phrases.get(self.base_language)
        line = custom[0] if custom else LINES.get(self.base_language, LINES["en"])[index]
        self.holding.clear()
        await self.speak(line)

    async def before_reply(self):
        if self.hold_timer:
            self.hold_timer.cancel()
            await asyncio.gather(self.hold_timer, return_exceptions=True)
            self.hold_timer = None
        try:
            await asyncio.wait_for(self.holding.wait(), 6)
        except TimeoutError:
            self.holding.set()
        self.thinking = False

    async def close(self):
        for task in list(self.tasks):
            task.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)
