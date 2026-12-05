"""Self-hosted LLM adapter for any server with an OpenAI-style chat completions API.

Works with Ollama (default, http://localhost:11434/v1), vLLM, llama.cpp server and LM Studio, so the
self-hosted profile needs no third-party service (ADR-0002). Uses the `openai` client library only as an
HTTP client for these local servers.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any

import openai
from loguru import logger

from relay_runtime.llm.base import LLMError, Message, StreamDone, TextDelta, ToolCall, ToolDefinition
from relay_runtime.llm.text_tool_calls import TextToolCallParser


class OpenAICompatibleClient:
    name = "openai_compatible"

    def __init__(self, base_url: str, api_key: str, model: str) -> None:
        self.model = model
        self.base_url = base_url
        self._client = openai.AsyncOpenAI(base_url=base_url, api_key=api_key)

    async def stream(
        self,
        system: str,
        messages: list[Message],
        tools: list[ToolDefinition],
        temperature: float | None = None,
    ) -> AsyncIterator[TextDelta | StreamDone]:
        params: dict[str, Any] = {
            "model": self.model,
            "messages": [{"role": "system", "content": system}, *to_openai_messages(messages)],
            "stream": True,
        }
        if temperature is not None:
            params["temperature"] = temperature
        if tools:
            params["tools"] = [
                {
                    "type": "function",
                    "function": {"name": t.name, "description": t.description, "parameters": t.input_schema},
                }
                for t in tools
            ]

        text_parts: list[str] = []
        calls: dict[int, dict[str, str]] = {}
        # Small local models sometimes write the tool call as text ("search_knowledge {...}"): run it, never say it.
        written = TextToolCallParser([t.name for t in tools])
        stop_reason = "end_turn"
        in_think = False
        try:
            stream = await self._client.chat.completions.create(**params)
            async for chunk in stream:
                if not chunk.choices:
                    continue
                choice = chunk.choices[0]
                delta = choice.delta
                if delta.content:
                    # Reasoning models served locally (e.g. Qwen3) may emit <think>...</think>; never speak it.
                    visible, in_think = _strip_think(delta.content, in_think)
                    visible = written.feed(visible) if visible else ""
                    if visible:
                        text_parts.append(visible)
                        yield TextDelta(visible)
                for tc in delta.tool_calls or []:
                    slot = calls.setdefault(tc.index, {"id": "", "name": "", "arguments": ""})
                    if tc.id:
                        slot["id"] = tc.id
                    if tc.function and tc.function.name:
                        slot["name"] = tc.function.name
                    if tc.function and tc.function.arguments:
                        slot["arguments"] += tc.function.arguments
                if choice.finish_reason:
                    stop_reason = {"tool_calls": "tool_use", "length": "max_tokens"}.get(
                        choice.finish_reason, "end_turn"
                    )
        except openai.APIConnectionError as e:
            raise LLMError(f"Could not reach the LLM server at {self.base_url}: {e}") from e
        except openai.APIStatusError as e:
            raise LLMError(f"LLM server error {e.status_code}: {e.message}") from e

        tail = written.finish()
        if tail:
            text_parts.append(tail)
            yield TextDelta(tail)

        tool_calls = []
        for index, raw in sorted(calls.items()):
            try:
                arguments = json.loads(raw["arguments"] or "{}")
            except json.JSONDecodeError:
                logger.warning(f"Unparseable tool arguments from local model: {raw['arguments']!r}")
                arguments = {"__invalid_json__": raw["arguments"]}
            tool_calls.append(ToolCall(id=raw["id"] or f"call_{index}", name=raw["name"], arguments=arguments))
        if not tool_calls:
            tool_calls = written.calls
        if tool_calls:
            stop_reason = "tool_use"

        message = Message(role="assistant", content="".join(text_parts).strip(), tool_calls=tool_calls)
        yield StreamDone(message=message, stop_reason=stop_reason)


def _strip_think(text: str, in_think: bool) -> tuple[str, bool]:
    out = []
    while text:
        if in_think:
            end = text.find("</think>")
            if end < 0:
                return "".join(out), True
            text, in_think = text[end + len("</think>") :], False
        else:
            start = text.find("<think>")
            if start < 0:
                out.append(text)
                break
            out.append(text[:start])
            text, in_think = text[start + len("<think>") :], True
    return "".join(out), in_think


def to_openai_messages(messages: list[Message]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for msg in messages:
        if msg.role == "assistant":
            item: dict[str, Any] = {"role": "assistant", "content": msg.content or None}
            if msg.tool_calls:
                item["tool_calls"] = [
                    {
                        "id": c.id,
                        "type": "function",
                        "function": {"name": c.name, "arguments": json.dumps(c.arguments)},
                    }
                    for c in msg.tool_calls
                ]
            out.append(item)
        elif msg.role == "tool":
            out.append({"role": "tool", "tool_call_id": msg.tool_call_id, "content": msg.content})
        else:
            out.append({"role": "user", "content": msg.content})
    return out
