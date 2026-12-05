"""Neutral message and streaming types shared by every LLM adapter.

The orchestrator only speaks these types. Each adapter converts them to and from its API. Adapters may keep
their own native representation of an assistant turn in `Message.native` (for example Anthropic content
blocks, which must be replayed unchanged), keyed by adapter name.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol


@dataclass
class ToolCall:
    id: str
    name: str
    arguments: dict[str, Any]


@dataclass
class Message:
    role: Literal["user", "assistant", "tool"]
    content: str = ""
    tool_calls: list[ToolCall] = field(default_factory=list)
    # role == "tool"
    tool_call_id: str | None = None
    tool_name: str | None = None
    is_error: bool = False
    # Adapter-native form of this message, e.g. {"anthropic": [...content blocks...]}
    native: dict[str, Any] = field(default_factory=dict)


@dataclass
class ToolDefinition:
    name: str
    description: str
    input_schema: dict[str, Any]


@dataclass
class TextDelta:
    text: str


@dataclass
class StreamDone:
    """End of one model response. `message` is the assistant turn to append to history."""

    message: Message
    stop_reason: str
    usage: dict[str, int] = field(default_factory=dict)


class LLMError(RuntimeError):
    """A provider failure the orchestrator should turn into a graceful spoken fallback."""


class LLMClient(Protocol):
    name: str
    model: str

    def stream(
        self,
        system: str,
        messages: list[Message],
        tools: list[ToolDefinition],
        temperature: float | None = None,
    ) -> AsyncIterator[TextDelta | StreamDone]:
        """Stream one response. Yields TextDelta for spoken text, then exactly one StreamDone."""
        ...
