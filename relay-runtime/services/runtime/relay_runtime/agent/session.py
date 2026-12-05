"""A conversation session: one caller or chat visitor talking to one agent version."""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import Any, Literal
from zoneinfo import ZoneInfo

from relay_runtime.agent.definition import AgentDefinition
from relay_runtime.agent.intake import IntakeFlow, Verifier
from relay_runtime.agent.knowledge import EmptyStore, KnowledgeStore
from relay_runtime.agent.language import choice_questions
from relay_runtime.agent.language import info as language_info
from relay_runtime.agent.policy import rules_prompt, workflows_prompt
from relay_runtime.agent.skills import SkillEngine
from relay_runtime.agent.text import hours_summary, render, today_text
from relay_runtime.agent.tools import ToolRegistry
from relay_runtime.events import EventBus
from relay_runtime.events import bus as default_bus
from relay_runtime.llm.base import LLMClient, Message
from relay_runtime.platform.metrics import TurnMetrics

Channel = Literal["browser_voice", "phone", "chat"]


class Session:
    """Everything is tenant-scoped through what is passed in: the agent's definition (from the tenant's published
    version), its knowledge store (the tenant's business documents) and the tenant ID used to namespace tools."""

    def __init__(
        self,
        definition: AgentDefinition,
        channel: Channel,
        llm: LLMClient,
        knowledge: KnowledgeStore | None = None,
        workspace_id: str = "local",
        session_id: str | None = None,
        bus: EventBus | None = None,
        clock: Callable[[], datetime] | None = None,
        caller: str | None = None,
        agent_id: str | None = None,
        agent_version: int | None = None,
        verifier: Verifier | None = None,
    ) -> None:
        self.id = session_id or uuid.uuid4().hex[:12]
        self.workspace_id = workspace_id
        self.definition = definition
        self.channel: Channel = channel
        self.llm = llm
        self.caller = caller
        self.bus = bus or default_bus
        tz = ZoneInfo(definition.business.timezone)
        self.clock = clock or (lambda: datetime.now(tz))
        self.history: list[Message] = []
        self.tools = ToolRegistry(definition, namespace=workspace_id)
        self.skills = SkillEngine(definition, self.tools, self.id)
        self.knowledge: KnowledgeStore = knowledge or EmptyStore()
        # Monitoring: per-turn stage timings, stored in turn_metric (platform/metrics.py).
        self.metrics = TurnMetrics(self.id, channel, workspace_id, agent_id, agent_version)
        # Conversation language (agent `languages`): chosen by the caller when the agent asks at the start.
        langs = definition.languages
        self.language: str = langs.default or (langs.options[0] if langs.options else "en")
        self.language_pending: bool = langs.ask_at_start and len(langs.options) > 1
        self._language_listeners: list[Callable[[str], Awaitable[None]]] = []
        # Predefined questions and caller verification (agent `intake`), asked after the language choice.
        source = definition.intake.verification.source_id if definition.intake.verification else None
        if verifier is None and source and workspace_id != "local":
            from relay_runtime.platform.verification import verifier_for

            verifier = verifier_for(workspace_id, source)
        self.intake = IntakeFlow(definition.intake, verifier, self.publish)
        # Set when the conversation should end (the caller said goodbye, or failed verification with onFail "end").
        # Voice calls hang up once the agent's last words have played; the widget ends its side too.
        self.end_requested: str | None = None
        # The agent just asked "anything else?" (a voice check-in): a plain "no" then ends the call.
        self.offered_more = False

    # -- events -------------------------------------------------------------------------------------
    def publish(self, event_type: str, data: dict[str, Any] | None = None) -> None:
        self.bus.publish(self.id, event_type, data)

    def started(self) -> None:
        self.publish(
            "session_started",
            {
                "agent": {"id": self.definition.id, "name": self.definition.persona.name},
                "business": self.definition.business.name,
                "channel": self.channel,
                "llm": {"provider": self.llm.name, "model": self.llm.model},
            },
        )

    # -- prompt -------------------------------------------------------------------------------------
    def template_context(self) -> dict[str, Any]:
        d = self.definition
        return {
            "agent": {"name": d.persona.name},
            # Optional business fields render as empty text rather than leaving {{placeholders}} in prompts.
            "business": {k: ("" if v is None else v) for k, v in d.business.model_dump().items()},
            "hours": {"summary": hours_summary(d.business.hours)},
            "today": today_text(self.clock()),
        }

    def greeting(self) -> str:
        return " ".join(text for _code, text in self.greeting_parts())

    def greeting_parts(self) -> list[tuple[str, str]]:
        """(language, text) pieces of the greeting: the greeting itself, then the language question in each
        offered language when the agent asks for one."""
        text = render(self.definition.persona.greeting, self.template_context())
        if self.channel == "phone" and self.definition.persona.disclosure:
            text = f"{text} {self.definition.persona.disclosure}"
        parts = [(self.language, text)]
        if self.language_pending:
            parts += choice_questions(self.definition.languages.options)
        elif self.intake.pending:
            parts.append((self.language, self.intake.opening(self.language)))
        return parts

    def request_end(self, reason: str) -> None:
        if self.end_requested is None:
            self.end_requested = reason
            self.publish("session_end_requested", {"reason": reason})

    # -- language -----------------------------------------------------------------------------------
    def on_language_change(self, listener: Callable[[str], Awaitable[None]]) -> None:
        """The voice pipeline switches speech-to-text and the voice when the language changes."""
        self._language_listeners.append(listener)

    async def set_language(self, code: str, how: str) -> None:
        changed = code != self.language
        self.language, self.language_pending = code, False
        self.publish("language", {"code": code, "label": language_info(code).label, "how": how})
        if changed or how == "asked":
            for listener in self._language_listeners:
                await listener(code)

    def language_rule(self) -> str | None:
        options = self.definition.languages.options
        if len(options) <= 1 and self.language == "en":
            return None
        return f"Language: {language_info(self.language).reply_rule}"

    def system_prompt(self) -> str:
        d = self.definition
        instructions = render(d.instructions, self.template_context())
        channel_rule = {
            "chat": "This is a text chat. Keep replies short; plain text only.",
            "browser_voice": "This is a voice conversation in a web browser. Every word you write is spoken aloud.",
            "phone": "This is a phone call. Every word you write is spoken aloud.",
        }[self.channel]
        sections = [
            rules_prompt(d),  # tenant guardrail rules come first: highest priority
            instructions,
            workflows_prompt(d),
            self.language_rule(),
            self.intake.prompt_section(),
            f'Channel: {channel_rule}\nYou already greeted the guest with: "{self.greeting()}". Do not greet again.',
        ]
        return "\n\n".join(part for part in sections if part)
