"""Provider fallback chain: an agent's AI providers in order; if one fails before it has said anything, the next
one answers. Once text has reached the caller, switching would repeat or contradict it, so the error is raised."""

from __future__ import annotations

from collections.abc import AsyncIterator, Callable

from loguru import logger

from relay_runtime.llm.base import LLMClient, LLMError, Message, StreamDone, TextDelta, ToolDefinition


class FallbackLLM:
    def __init__(self, clients: list[tuple[str, LLMClient]], on_fallback: Callable[[str, str], None] | None = None):
        if not clients:
            raise ValueError("FallbackLLM needs at least one client")
        self._clients = clients
        self._active = 0
        self._on_fallback = on_fallback

    @property
    def name(self) -> str:
        return self._clients[self._active][0]

    @property
    def model(self) -> str:
        return self._clients[self._active][1].model

    async def stream(
        self,
        system: str,
        messages: list[Message],
        tools: list[ToolDefinition],
        temperature: float | None = None,
    ) -> AsyncIterator[TextDelta | StreamDone]:
        last_error: LLMError | None = None
        for index, (label, client) in enumerate(self._clients):
            emitted = False
            try:
                async for event in client.stream(system, messages, tools, temperature):
                    if isinstance(event, TextDelta):
                        emitted = True
                    yield event
                self._active = index
                return
            except LLMError as e:
                if emitted:
                    raise
                last_error = e
                logger.warning(f"AI provider {label!r} failed ({e}); trying the next one")
                if self._on_fallback and index + 1 < len(self._clients):
                    self._on_fallback(label, str(e))
        raise LLMError(f"All AI providers failed. Last error: {last_error}")
