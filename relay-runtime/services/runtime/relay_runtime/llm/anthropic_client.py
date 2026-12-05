"""Claude adapter (hosted profile), using the official Anthropic Python SDK.

Notes for maintainers:
- Default model is `claude-haiku-5-5` (design doc: Haiku-class for fast voice turns), effort `low` to keep
  time-to-first-token short. Both are env-configurable (RELAY_ANTHROPIC_MODEL, RELAY_ANTHROPIC_EFFORT).
- Claude Haiku 5.5 rejects non-default sampling parameters, so `temperature` is not sent.
- Assistant turns are replayed with their original content blocks (`Message.native["anthropic"]`), which
  keeps any thinking blocks intact as the API requires. History is append-only.
- Tool inputs stream eagerly; the orchestrator validates every input against its schema before running it.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Any

import anthropic
from loguru import logger

from relay_runtime.llm.base import LLMError, Message, StreamDone, TextDelta, ToolCall, ToolDefinition

MAX_TOKENS = 16000
JSON_RETRIES = 1


class AnthropicClient:
    name = "anthropic"

    def __init__(self, api_key: str | None, model: str, effort: str = "low", base_url: str | None = None) -> None:
        if not api_key:
            raise LLMError("ANTHROPIC_API_KEY is not set (needed for the 'anthropic' LLM provider)")
        self.model = model
        self.effort = effort
        # base_url lets a tenant route Claude through a gateway (e.g. LiteLLM); None = Anthropic's API.
        self._client = anthropic.AsyncAnthropic(api_key=api_key, base_url=base_url or None)

    async def stream(
        self,
        system: str,
        messages: list[Message],
        tools: list[ToolDefinition],
        temperature: float | None = None,  # not sent: see module docstring
    ) -> AsyncIterator[TextDelta | StreamDone]:
        params: dict[str, Any] = {
            "model": self.model,
            "max_tokens": MAX_TOKENS,
            "system": system,
            "messages": to_anthropic_messages(messages),
            "output_config": {"effort": self.effort},
        }
        if tools:
            params["tools"] = [
                {
                    "name": t.name,
                    "description": t.description,
                    "input_schema": t.input_schema,
                    "eager_input_streaming": True,
                }
                for t in tools
            ]

        for attempt in range(JSON_RETRIES + 1):
            emitted = False
            try:
                async with self._client.messages.stream(**params) as stream:
                    async for event in stream:
                        if event.type == "text" and event.text:
                            emitted = True
                            yield TextDelta(event.text)
                    final = await stream.get_final_message()
                break
            except ValueError:
                # Tool input JSON the SDK could not parse at all. Nothing was executed; re-issue once,
                # unless text already reached the caller (re-issuing would repeat it).
                if attempt >= JSON_RETRIES or emitted:
                    raise LLMError("Claude returned an unparseable tool input") from None
                logger.warning("Unparseable tool input from Claude; retrying the turn")
            except anthropic.RateLimitError as e:
                raise LLMError(f"Claude rate limited: {e}") from e
            except anthropic.APIStatusError as e:
                raise LLMError(f"Claude API error {e.status_code}: {e.message}") from e
            except anthropic.APIConnectionError as e:
                raise LLMError(f"Could not reach the Claude API: {e}") from e

        text = "".join(b.text for b in final.content if b.type == "text")
        tool_calls = [
            ToolCall(id=b.id, name=b.name, arguments=b.input if isinstance(b.input, dict) else {})
            for b in final.content
            if b.type == "tool_use"
        ]
        stop_reason = final.stop_reason or "end_turn"
        if stop_reason == "refusal":
            details = getattr(final, "stop_details", None)
            logger.warning(f"Claude declined the turn: {getattr(details, 'category', None)}")
        message = Message(
            role="assistant",
            content=text,
            tool_calls=tool_calls,
            native={"anthropic": final.content},
        )
        usage = {
            "input_tokens": final.usage.input_tokens,
            "output_tokens": final.usage.output_tokens,
        }
        yield StreamDone(message=message, stop_reason=stop_reason, usage=usage)


def to_anthropic_messages(messages: list[Message]) -> list[dict[str, Any]]:
    """Convert neutral history to Messages API turns. Consecutive tool results share one user turn."""
    out: list[dict[str, Any]] = []
    for msg in messages:
        if msg.role == "assistant":
            content = msg.native.get("anthropic")
            if content is None:
                content = []
                if msg.content:
                    content.append({"type": "text", "text": msg.content})
                content += [
                    {"type": "tool_use", "id": c.id, "name": c.name, "input": c.arguments} for c in msg.tool_calls
                ]
            out.append({"role": "assistant", "content": content})
            continue

        if msg.role == "tool":
            block: dict[str, Any] = {
                "type": "tool_result",
                "tool_use_id": msg.tool_call_id,
                "content": msg.content,
            }
            if msg.is_error:
                block["is_error"] = True
        else:
            block = {"type": "text", "text": msg.content}

        if out and out[-1]["role"] == "user":
            out[-1]["content"].append(block)
        else:
            out.append({"role": "user", "content": [block]})
    return out
