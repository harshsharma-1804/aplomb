"""Tool registry with the write-tool policy from FR-2: read tools are callable by the LLM, write tools only
by a skill commit. Every call has a timeout. Phase 5 moves execution behind the tool gateway service.
"""

from __future__ import annotations

import asyncio
import inspect
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Literal

from relay_runtime.agent.definition import AgentDefinition, ToolSpec
from relay_runtime.integrations import mock_reservations

Caller = Literal["llm", "skill"]


class ToolPolicyError(PermissionError):
    pass


@dataclass
class ToolResult:
    name: str
    ok: bool
    data: dict[str, Any]
    duration_ms: int
    side_effect: str


def _resolve_impl(impl: str, definition: AgentDefinition, namespace: str) -> Callable[..., Any]:
    kind, _, target = impl.partition(":")
    if kind == "mock" and target.startswith("reservations."):
        # Keyed by tenant + business: two tenants' businesses never share a reservations book.
        book = mock_reservations.book_for(f"{namespace}:{definition.business.id}", definition.business.hours)
        return getattr(book, target.split(".", 1)[1])
    raise ValueError(f"Unsupported tool implementation {impl!r} (Phase 5 adds http, openapi and mcp)")


class ToolRegistry:
    def __init__(self, definition: AgentDefinition, namespace: str = "local") -> None:
        self.definition = definition
        # Tools switched off in the agent's Bindings are not available at all (not shown to the model either).
        self._specs: dict[str, ToolSpec] = {
            t.name: t for t in definition.tools if definition.tool_access.get(t.name) != "disabled"
        }
        self._impls: dict[str, Callable[..., Any]] = {
            t.name: _resolve_impl(t.impl, definition, namespace) for t in self._specs.values()
        }

    def spec(self, name: str) -> ToolSpec:
        return self._specs[name]

    def read_tools(self) -> list[ToolSpec]:
        return [t for t in self._specs.values() if t.side_effect == "read"]

    async def call(self, name: str, args: dict[str, Any], caller: Caller) -> ToolResult:
        spec = self._specs.get(name)
        if spec is None:
            raise KeyError(f"Unknown tool {name!r}")
        if spec.side_effect == "write" and caller != "skill":
            raise ToolPolicyError(f"Write tool {name!r} can only be called by a skill after confirmation")

        impl = self._impls[name]
        started = time.perf_counter()
        try:
            result = impl(**args)
            if inspect.isawaitable(result):
                result = await asyncio.wait_for(result, timeout=spec.timeout_ms / 1000)
            ok = True
        except TimeoutError:
            result, ok = {"error": "timeout"}, False
        except (TypeError, ValueError) as e:
            result, ok = {"error": str(e)}, False
        duration = int((time.perf_counter() - started) * 1000)
        return ToolResult(name=name, ok=ok, data=result, duration_ms=duration, side_effect=spec.side_effect)
