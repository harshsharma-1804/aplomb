"""Catch tool calls that a model writes as text instead of making them.

Small local models (e.g. qwen2.5:3b through Ollama) sometimes answer with the call spelled out:

    Search_knowledge {"query": "menu"}
    search_knowledge({"query": "menu"})
    <tool_call>{"name": "search_knowledge", "arguments": {"query": "menu"}}</tool_call>
    {"name": "search_knowledge", "arguments": {"query": "menu"}}

Spoken or shown to a caller that is nonsense, and nothing gets looked up. This parser sits on the text stream:
it holds back only a word that could be the start of a tool name, turns a recognised call into a real
`ToolCall`, and lets everything else through unchanged (so speech still starts as soon as the model talks).
"""

from __future__ import annotations

import json
import re
from typing import Any

from loguru import logger

from relay_runtime.llm.base import ToolCall

_WORD = re.compile(r"[A-Za-z_][\w.]*")
# A tool name (any case) followed by optional "(" or ":" and the opening brace of its JSON arguments.
_CALL = re.compile(r"(?<![\w.])([A-Za-z_][\w.]*)\s*[(:]?\s*\{")
_WRAPPERS = ("<tool_call>", "```json", "```")


class TextToolCallParser:
    def __init__(self, tool_names: list[str]) -> None:
        self._names = {n.lower(): n for n in tool_names}
        self._buf = ""
        self._json_start: int | None = None  # index in _buf of the "{" being captured
        self._json_name: str | None = None  # tool name for "name {args}" forms; None = {"name": ...} object
        self._started = False  # any visible text emitted yet
        self.calls: list[ToolCall] = []

    # -- public ------------------------------------------------------------------------------------------
    def feed(self, text: str) -> str:
        """Add streamed text; returns the part that is safe to show or speak now."""
        if not self._names:
            return text
        self._buf += text
        return self._drain()

    def finish(self) -> str:
        """End of the response: anything still held back is either a (possibly unclosed) call or plain text."""
        if self._json_start is not None:
            raw = self._buf[self._json_start :]
            self._buf = ""
            self._json_start = None
            if not self._take_call(raw, closed=False):
                logger.warning(f"Dropped an unfinished tool call written as text: {raw[:120]!r}")
            return ""
        out, self._buf = self._buf, ""
        return out

    # -- internals ---------------------------------------------------------------------------------------
    def _drain(self) -> str:
        out: list[str] = []
        while True:
            if self._json_start is not None:
                end = _json_end(self._buf, self._json_start)
                if end is None:
                    break  # need more text
                raw = self._buf[self._json_start : end]
                rest = self._buf[end:]
                if not self._take_call(raw, closed=True) and self._json_name is None:
                    out.append(raw)  # a JSON object that isn't a call: plain text after all
                self._buf = _strip_closers(rest)
                self._json_start = None
                continue

            # A response that opens with a JSON object or a <tool_call> wrapper.
            if not self._started:
                lead = self._buf.lstrip()
                if not lead:
                    break
                if any(w.startswith(lead) for w in _WRAPPERS) and len(lead) < 12:
                    break  # could still become a wrapper
                stripped = lead
                for w in _WRAPPERS:
                    if stripped.startswith(w):
                        stripped = stripped[len(w) :].lstrip()
                        break
                if stripped.startswith("{"):
                    self._buf = stripped
                    self._json_start, self._json_name = 0, None
                    continue
                if not stripped:
                    break  # only a wrapper so far

            match = next((m for m in _CALL.finditer(self._buf) if m.group(1).lower() in self._names), None)
            if match:
                out.append(self._buf[: match.start()])
                self._json_name = self._names[match.group(1).lower()]
                self._json_start = match.end() - 1  # capture from the opening brace
                self._mark_started(out)
                continue

            hold = self._holdback()
            out.append(self._buf[: len(self._buf) - hold])
            self._buf = self._buf[len(self._buf) - hold :]
            self._mark_started(out)
            break
        return "".join(out)

    def _holdback(self) -> int:
        """How many trailing characters might still turn into a tool call."""
        tail = re.search(r"(?<![\w.])([A-Za-z_][\w.]*)(\s*[(:]?\s*)$", self._buf)
        if not tail:
            return 0
        word, gap = tail.group(1).lower(), tail.group(2)
        if word in self._names:
            return len(self._buf) - tail.start()
        if not gap and any(n.startswith(word) for n in self._names):
            return len(self._buf) - tail.start()
        return 0

    def _mark_started(self, out: list[str]) -> None:
        if not self._started and "".join(out).strip():
            self._started = True

    def _take_call(self, raw: str, closed: bool) -> bool:
        try:
            data: Any = json.loads(raw if closed else _close_json(raw))
        except json.JSONDecodeError:
            if self._json_name:
                self._add(self._json_name, {"__invalid_json__": raw})
                return True
            return False
        if self._json_name:
            self._add(self._json_name, data if isinstance(data, dict) else {"value": data})
            return True
        if isinstance(data, dict):
            fn = data.get("function") if isinstance(data.get("function"), dict) else data
            name = str(fn.get("name", "")).lower()
            if name in self._names:
                args = fn.get("arguments", fn.get("parameters", {}))
                if isinstance(args, str):
                    try:
                        args = json.loads(args)
                    except json.JSONDecodeError:
                        args = {"__invalid_json__": args}
                self._add(self._names[name], args if isinstance(args, dict) else {})
                return True
        return False

    def _add(self, name: str, arguments: dict[str, Any]) -> None:
        self.calls.append(ToolCall(id=f"text_call_{len(self.calls)}", name=name, arguments=arguments))
        logger.info(f"Model wrote a {name} call as text; running it as a tool call")


def _json_end(text: str, start: int) -> int | None:
    """Index just past the JSON value starting at text[start] ("{"), or None if it isn't closed yet."""
    depth, in_str, escape = 0, False, False
    for i in range(start, len(text)):
        c = text[i]
        if in_str:
            if escape:
                escape = False
            elif c == "\\":
                escape = True
            elif c == '"':
                in_str = False
        elif c == '"':
            in_str = True
        elif c in "{[":
            depth += 1
        elif c in "}]":
            depth -= 1
            if depth == 0:
                return i + 1
    return None


def _close_json(raw: str) -> str:
    depth = raw.count("{") - raw.count("}")
    return raw + "}" * max(depth, 0)


def _strip_closers(rest: str) -> str:
    stripped = rest.lstrip()
    for closer in ("</tool_call>", "```", ")"):
        if stripped.startswith(closer):
            return stripped[len(closer) :]
    return rest
