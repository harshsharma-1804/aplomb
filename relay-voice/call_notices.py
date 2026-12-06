"""Schedule speech while Orchestrator works and while a browser caller is quiet."""

from __future__ import annotations

import asyncio
import random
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
# The quick first line when the agent writes its holding lines (see hold): a person's "one moment", never the same
# twice running on a call. Languages without a list say the agent's first holding message.
FILLERS = {
    "en": ("Hang on a moment.", "I'm on it.", "Sure, one sec.", "Bear with me a moment.", "Okay, just a moment.",
           "Give me a second.", "Alright, one moment.", "Sure, hold on a sec."),
    "hi": ("एक पल रुकिए।", "जी, बस एक सेकंड।", "ज़रा रुकिए।", "बस एक मिनट।", "जी, थोड़ा सा रुकिए।", "ठीक है, एक पल।"),
    "bn": ("এক মুহূর্ত অপেক্ষা করুন।", "একটু দাঁড়ান।", "এক সেকেন্ড।", "ঠিক আছে, একটু অপেক্ষা করুন।", "এক মিনিট।"),
    "fr": ("Un instant, s'il vous plaît.", "Je m'en occupe.", "Une seconde.", "Un petit moment.", "D'accord, un instant.",
           "Très bien, une seconde."),
    "es": ("Un momento, por favor.", "Enseguida.", "Un segundo.", "Deme un momento.", "Claro, un momento.", "Ahora mismo lo veo."),
    "de": ("Einen Moment bitte.", "Ich kümmere mich darum.", "Eine Sekunde.", "Kleinen Moment.", "Gut, einen Augenblick."),
    "pt": ("Um momento, por favor.", "Já vou ver.", "Só um segundo.", "Um instante.", "Certo, um momento."),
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
        # Asks Orchestrator about a slow answer: stage "first" -> {"say": a lookup is under way, "adaptive": the agent
        # writes its holding lines}; "still" / "long" -> {"message": the line it wrote, or None}. See hold.
        self.ask_holding: Callable[[str], Awaitable[dict]] | None = None
        self.fillers_said: list[str] = []
        self.last_line: str | None = None
        self.tasks: set[asyncio.Task] = set()
        self.hold_timer: asyncio.Task | None = None
        self.idle_timer: asyncio.Task | None = None
        self.holding = asyncio.Event()
        self.holding.set()
        self.thinking = False
        self.agent_turn = False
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

    def begin_turn(self, agent_turn=False):
        """A slow answer gets holding lines. `agent_turn`: the agent is answering a question (not an intake answer or
        the language choice), so the first line depends on what it is doing (see hold)."""
        if self.hold_timer:  # the previous turn was cut off by the caller: its holding lines go with it
            self.hold_timer.cancel()
        self.agent_turn = agent_turn
        self.last_line = None  # the set messages may come again next turn (the fillers rotate on their own)
        self.thinking = True
        self.caller_speaking = False
        self.checks = 0
        self.reset_idle()
        if self.waiting.enabled:
            self.hold_timer = self.task(self.hold())

    async def hold(self):
        loop = asyncio.get_running_loop()
        started = loop.time()
        first, second = self.waiting.first_after_ms / 1000, self.waiting.still_after_ms / 1000
        await asyncio.sleep(first)
        # An agent answer: the first line only if it is looking something up. When the agent writes its holding
        # lines, that is a quick filler, then the lines it wrote for this question; its set messages stand in for any
        # that aren't ready. Otherwise (and if Orchestrator can't say) the set messages, as always.
        say, adaptive = True, False
        if self.ask_holding and self.agent_turn:
            try:
                holding = await asyncio.wait_for(self.ask_holding("first"), 6)
                say, adaptive = holding.get("say") is not False, holding.get("adaptive") is True
            except Exception:
                pass
        if say:
            await self.hold_line("first", 0, self.filler() if adaptive else None)
        await asyncio.sleep(max(0.0, second - (loop.time() - started)))
        await self.hold_line("still", 1, await self.written("still") if adaptive else None)
        repeat = 0
        while self.thinking:  # a long wait: the apology, then the still-working line, in turn
            await asyncio.sleep(self.waiting.apology_every_ms / 1000)
            line = await self.written("long") if adaptive and repeat == 0 else None
            await self.hold_line("still" if repeat % 2 else "apology", 1 if repeat % 2 else 2, line)
            repeat += 1

    def filler(self):
        options = FILLERS.get(self.base_language)
        if not options:
            return None
        fresh = [line for line in options if line not in self.fillers_said] or [line for line in options if line != self.last_line]
        line = random.choice(fresh)
        self.fillers_said = [*self.fillers_said, line][-(len(options) // 2):]  # recent ones wait their turn; the order stays random
        return line

    async def written(self, stage):
        try:
            message = (await asyncio.wait_for(self.ask_holding(stage), 3)).get("message")
            return message if isinstance(message, str) else None
        except Exception:
            return None

    async def hold_line(self, name, index, line=None):
        if not self.thinking or self.caller_speaking or self.agent_speaking or not self.holding.is_set():
            return
        phrases = getattr(self.waiting.phrases, name)
        custom = phrases.get(self.language) or phrases.get(self.base_language)
        line = (line or "").strip() or (custom[0] if custom else LINES.get(self.base_language, LINES["en"])[index])
        if line == self.last_line:  # never the same line twice running
            return
        self.last_line = line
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
