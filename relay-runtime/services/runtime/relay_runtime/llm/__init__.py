"""Provider-neutral LLM interface (ADR-0002). Adapters: Anthropic (hosted) and OpenAI-compatible (self-hosted)."""

from relay_runtime.llm.base import (
    LLMClient,
    LLMError,
    Message,
    StreamDone,
    TextDelta,
    ToolCall,
    ToolDefinition,
)

__all__ = [
    "LLMClient",
    "LLMError",
    "Message",
    "StreamDone",
    "TextDelta",
    "ToolCall",
    "ToolDefinition",
]
