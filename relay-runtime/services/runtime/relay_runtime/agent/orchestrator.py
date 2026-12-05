"""The orchestrator decides each turn: answer, search knowledge, call a read tool, drive a skill, or hand over.

It is channel-agnostic: the voice pipeline (voice/brain.py) and the chat socket (api/chat.py) both call
`respond()` and consume the same stream of text chunks. Everything it does is published as session events.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import random
import re
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass
from typing import Any

import jsonschema
from loguru import logger

from relay_runtime.agent.language import detect_choice, detect_script, holds
from relay_runtime.agent.language import info as language_info
from relay_runtime.agent.language import phrase as builtin_phrase
from relay_runtime.agent.policy import (
    WordLimiter,
    blocked_phrase,
    is_plain_no,
    matching_workflow,
    rate_limiter,
    trim_history,
    wants_to_end,
)
from relay_runtime.agent.session import Session
from relay_runtime.agent.tools import ToolPolicyError
from relay_runtime.llm.base import LLMError, Message, StreamDone, TextDelta, ToolCall, ToolDefinition

NON_LATIN = re.compile(r"[\u0900-\u097F]")  # Devanagari (Hindi); add other scripts with their languages
SEARCH_TRANSLATE_TIMEOUT_S = 6
SEARCH_TRANSLATE_PROMPT = (
    "Rewrite the user's message as a short English search query (a few keywords) for a business's information "
    "documents. Output only the query, nothing else."
)
FALLBACK_REPLY = "Sorry, I didn't catch that. Could you say it again?"
HANDOVER_REPLY = "I'll pass you to the team, and someone will get back to you shortly."
DEFAULT_LLM_TIMEOUT_MS = 60000
ERROR_REPLY = "Sorry, I'm having trouble on my side. Could you try again in a moment?"
GROUNDING_HITS = 2

Handler = Callable[[dict[str, Any]], Awaitable[dict[str, Any]]]
SENTENCE_END = re.compile(r"[.!?।…]['\"”’)]*\s*$")
_DONE = object()


class HoldPhrase(str):
    """A holding line ("Let me check that for you") said while the answer is being worked out. Voice speaks it
    at once instead of waiting for the reply's next sentence; it is not part of the conversation history."""


@dataclass
class _Tool:
    definition: ToolDefinition
    handler: Handler
    kind: str  # knowledge, read_tool, skill, handover


_YES = re.compile(
    r"^\W*(yes|yeah|yep|yup|ya|sure|correct|right|perfect|great|lovely|ok|okay|absolutely|definitely|please do|"
    r"go ahead|sounds good|that'?s right|that is right|that'?s correct|that works|book it|confirm)\b",
    re.IGNORECASE,
)
_CHANGE = re.compile(r"\b(but|actually|change|instead|not|no|wait|different|except|make it|rather)\b|\d", re.IGNORECASE)


def is_plain_yes(text: str) -> bool:
    """'Yes please, book it' -> True. 'Yes but make it 3 people' / 'No' / 'Yes, at 8 instead' -> False."""
    return bool(_YES.search(text)) and not _CHANGE.search(text)


def llm_safe_name(name: str) -> str:
    """Tool names must match ^[a-zA-Z0-9_-]{1,64}$ for most APIs; definition names may contain dots."""
    return name.replace(".", "__")


class Orchestrator:
    def __init__(self, session: Session) -> None:
        self.session = session
        self.tools = self._build_tools()
        self._last_hold: str | None = None

    # -- tool surface -------------------------------------------------------------------------------
    def _build_tools(self) -> dict[str, _Tool]:
        s = self.session
        tools: dict[str, _Tool] = {}

        async def search_knowledge(args: dict[str, Any]) -> dict[str, Any]:
            hits = await s.knowledge.search(await self._search_query(str(args["query"])))
            s.publish("knowledge_hit", {"query": args["query"], "hits": [h.as_dict() for h in hits]})
            if not hits:
                # Stated as a fact, not an instruction: small models read instructions in tool results aloud.
                # The template's instructions already say what to do when nothing is found.
                return {"results": [], "found": False}
            results = [h.as_dict() for h in hits]
            if any(h.chunk.safety_critical for h in hits):
                return {
                    "results": results,
                    "note": "Safety-critical: answer close to the text and suggest telling the server.",
                }
            return {"results": results}

        tools["search_knowledge"] = _Tool(
            ToolDefinition(
                "search_knowledge",
                "Search the business's approved documents (menu, dietary guide, visiting info, policies). "
                "Use before answering any factual question.",
                {
                    "type": "object",
                    "properties": {"query": {"type": "string", "description": "The question in a few words"}},
                    "required": ["query"],
                    "additionalProperties": False,
                },
            ),
            search_knowledge,
            "knowledge",
        )

        # Read tools a skill uses for its own checks (e.g. availability) are reached through the skill only.
        # Exposing them too lets the model check availability and then forget to start the booking.
        skill_checks = {skill.check.tool for skill in s.definition.skills if skill.check}
        for spec in s.tools.read_tools():
            if spec.name in skill_checks:
                continue

            async def call_read(args: dict[str, Any], _name: str = spec.name) -> dict[str, Any]:
                result = await s.tools.call(_name, args, caller="llm")
                return result.data

            tools[llm_safe_name(spec.name)] = _Tool(
                ToolDefinition(
                    llm_safe_name(spec.name),
                    spec.description,
                    spec.input_schema or {"type": "object", "properties": {}},
                ),
                call_read,
                "read_tool",
            )

        for skill in s.definition.skills:
            properties = {
                name: {
                    "type": "integer" if slot.type == "int" else "string",
                    "description": slot.description,
                }
                for name, slot in skill.slots.items()
            }

            async def update(args: dict[str, Any], _skill: str = skill.name) -> dict[str, Any]:
                return await s.skills.update(_skill, args, s.clock().date())

            async def confirm(args: dict[str, Any], _skill: str = skill.name) -> dict[str, Any]:
                return await s.skills.confirm(_skill, bool(args.get("confirmed")), s.clock().date())

            async def cancel(args: dict[str, Any], _skill: str = skill.name) -> dict[str, Any]:
                return await s.skills.cancel(_skill)

            tools[f"{skill.name}_update"] = _Tool(
                ToolDefinition(
                    f"{skill.name}_update",
                    f"{skill.description} This also checks availability. Returns what is still missing "
                    "(ask only for those), alternatives if unavailable, or a readback to confirm.",
                    {"type": "object", "properties": properties, "additionalProperties": False},
                ),
                update,
                "skill",
            )
            tools[f"{skill.name}_confirm"] = _Tool(
                ToolDefinition(
                    f"{skill.name}_confirm",
                    f"Commit {skill.name} after the guest explicitly agreed to the readback "
                    "(confirmed=true), or reopen it if they want a change (confirmed=false).",
                    {
                        "type": "object",
                        "properties": {"confirmed": {"type": "boolean"}},
                        "required": ["confirmed"],
                        "additionalProperties": False,
                    },
                ),
                confirm,
                "skill",
            )
            tools[f"{skill.name}_cancel"] = _Tool(
                ToolDefinition(
                    f"{skill.name}_cancel",
                    f"Abandon {skill.name} when the guest no longer wants it.",
                    {"type": "object", "properties": {}, "additionalProperties": False},
                ),
                cancel,
                "skill",
            )

        async def request_handover(args: dict[str, Any]) -> dict[str, Any]:
            target = args.get("target") or "default"
            s.publish("handover", {"reason": args.get("reason"), "target": target})
            # Live transfer arrives in Phase 6. Until then a callback request is recorded.
            return {
                "status": "callback_requested",
                "say": "I've passed this to the team and someone will call you back shortly.",
            }

        tools["request_handover"] = _Tool(
            ToolDefinition(
                "request_handover",
                "Hand the guest to a person: when they ask for one, are frustrated, or a skill says handover.",
                {
                    "type": "object",
                    "properties": {
                        "reason": {"type": "string"},
                        "target": {"type": "string", "description": "Handover target name, e.g. events"},
                    },
                    "required": ["reason"],
                    "additionalProperties": False,
                },
            ),
            request_handover,
            "handover",
        )
        return tools

    # -- turn ---------------------------------------------------------------------------------------
    async def respond(self, user_text: str, note: str | None = None) -> AsyncIterator[str]:
        """Run one user turn and stream the reply text. On voice calls, while nothing is being said (the model is
        thinking, searching or calling tools), holding lines fill the silence (agent `waiting`)."""
        waiting = self.session.definition.waiting
        if self.session.channel == "chat" or not waiting.enabled:
            async for chunk in self._turn(user_text, note):
                yield chunk
            return

        queue: asyncio.Queue[Any] = asyncio.Queue()

        async def produce() -> None:
            try:
                async for chunk in self._turn(user_text, note):
                    await queue.put(chunk)
            except Exception as e:  # surfaced to the consumer below, after the queue drains
                await queue.put(e)
            finally:
                await queue.put(_DONE)

        worker = asyncio.create_task(produce())
        started = time.perf_counter()
        last = started  # when something was last said (reply text or a holding line)
        said = ""  # the reply so far: holding lines go only between sentences, never mid-sentence
        held = 0
        try:
            while True:
                deadline = self._next_hold_at(last, held) if SENTENCE_END.search(said) or not said else None
                timeout = None if deadline is None else max(0.0, deadline - time.perf_counter())
                try:
                    item = await asyncio.wait_for(queue.get(), timeout)
                except TimeoutError:
                    line = self._hold_line(held)
                    held += 1
                    last = time.perf_counter()
                    self.session.publish("agent_hold", {"text": line, "afterMs": int((last - started) * 1000)})
                    yield HoldPhrase(line + " ")
                    continue
                if item is _DONE:
                    break
                if isinstance(item, Exception):
                    raise item
                said += item
                last = time.perf_counter()
                yield item
        finally:
            if not worker.done():
                worker.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await worker

    def _next_hold_at(self, last: float, held: int) -> float:
        """When the next holding line is due, counted from the last thing said (so lines never bunch up): the first
        after `firstAfterMs`, "still working" at `stillAfterMs` from the start, then an apology every so often."""
        w = self.session.definition.waiting
        if held == 0:
            return last + w.first_after_ms / 1000
        if held == 1:
            return last + max(w.still_after_ms - w.first_after_ms, w.first_after_ms) / 1000
        return last + w.apology_every_ms / 1000

    def _hold_line(self, held: int) -> str:
        s = self.session
        kind = "first" if held == 0 else "still" if held == 1 else "apology"
        custom = getattr(s.definition.waiting.phrases, kind)
        # Only ever in the conversation's language (the one the caller chose): the tenant's own lines for it,
        # else the built-in ones for it. Never another language's lines.
        options = list(custom.get(s.language) or holds(s.language, kind))
        if len(options) > 1 and self._last_hold in options:
            options.remove(self._last_hold)  # never the same line twice in a row
        self._last_hold = random.choice(options)
        return self._last_hold

    async def _turn(self, user_text: str, note: str | None = None) -> AsyncIterator[str]:
        """One user turn: the reply text as it streams."""
        s = self.session
        d = s.definition
        limits = d.limits
        self._repair_history()
        s.publish("user_transcript", {"text": user_text, "final": True})
        started = time.perf_counter()
        metrics = s.metrics
        metrics.begin(s.llm.name, s.llm.model)

        # Language choice (agent `languages`): the first reply after the greeting's question.
        if s.language_pending:
            options = d.languages.options
            chosen = detect_choice(user_text, options)
            if chosen:
                await s.set_language(chosen, "asked")
                reply = language_info(chosen).confirm
                if s.intake.pending:  # the questions come straight after the language choice
                    reply = f"{builtin_phrase(chosen, 'language_set')} {s.intake.opening(chosen)}"
                async for chunk in self._say_fixed(user_text, reply, started):
                    yield chunk
                return
            # Not an answer to the question: go with the language they used, and answer them.
            await s.set_language(detect_script(user_text, options) or s.language, "detected")
            if s.intake.pending:
                # They asked something straight away: ask the questions first, then answer it.
                s.intake.deferred = user_text
                async for chunk in self._say_fixed(user_text, s.intake.opening(s.language), started):
                    yield chunk
                return

        offered_more, s.offered_more = s.offered_more, False
        if wants_to_end(user_text) or (offered_more and is_plain_no(user_text)):
            # The caller is finishing (or said no to "anything else?"): say goodbye and end; voice calls hang up.
            s.request_end("caller")
            async for chunk in self._say_fixed(user_text, builtin_phrase(s.language, "goodbye"), started):
                yield chunk
            return

        if s.intake.ended:  # verification failed and the agent is set to end the conversation
            async for chunk in self._say_fixed(user_text, builtin_phrase(s.language, "verify_failed_end"), started):
                yield chunk
            return

        # Hard rules first: these never reach the LLM.
        if not rate_limiter.allow(f"{s.workspace_id}:{d.id}", limits.rate_limit_per_minute):
            s.publish("policy", {"rule": "rate_limit", "perMinute": limits.rate_limit_per_minute})
            async for chunk in self._say_fixed(
                user_text, limits.fallback_message or builtin_phrase(s.language, "busy"), started
            ):
                yield chunk
            return
        # Predefined questions (agent `intake`): answered and checked in code, never by the LLM.
        if s.intake.pending:
            step = await s.intake.answer(user_text, s.language, wait_for_more=s.channel != "chat")
            if step.waiting:
                # Only part of an ID or number so far: stay quiet while the caller finishes it (voice/idle.py asks
                # for the whole of it if they stop). The turn produced no reply, so it isn't stored either.
                metrics.discard()
                return
            if step.verify_ms is not None:
                metrics.tool(step.verify_ms)
            if step.action == "end":
                s.request_end("verification_failed")
            if not step.done or step.action in ("handover", "end"):
                async for chunk in self._say_fixed(user_text, step.reply, started):
                    yield chunk
                return
            # Through the questions (verified, collected, or carrying on unverified). Answer what they asked
            # before, if anything; otherwise offer help.
            deferred, s.intake.deferred = s.intake.deferred, None
            if not deferred:
                reply = f"{step.reply} {builtin_phrase(s.language, 'how_help')}"
                async for chunk in self._say_fixed(user_text, reply, started):
                    yield chunk
                return
            s.history.append(Message(role="user", content=user_text))
            s.history.append(Message(role="assistant", content=step.reply))
            s.publish("agent_text", {"delta": step.reply + " "})
            metrics.first_text()
            yield step.reply + " "
            user_text = deferred
            note = "The caller asked this before answering the verification questions; answer it now"

        phrase = blocked_phrase(d, user_text)
        if phrase:
            s.publish("policy", {"rule": "blocklist", "phrase": phrase})
            async for chunk in self._say_fixed(
                user_text, limits.fallback_message or builtin_phrase(s.language, "blocked"), started
            ):
                yield chunk
            return

        # Workflows: a keyword match runs the workflow's action.
        workflow_hint = None
        workflow = matching_workflow(d, user_text)
        if workflow:
            s.publish("workflow", {"id": workflow.id, "name": workflow.name, "action": workflow.action.type})
            if workflow.action.type == "reply":
                async for chunk in self._say_fixed(
                    user_text, workflow.action.reply or builtin_phrase(s.language, "fallback"), started
                ):
                    yield chunk
                return
            if workflow.action.type == "handover":
                target = workflow.action.handover_target or "default"
                s.publish("handover", {"reason": f"workflow:{workflow.name}", "target": target})
                reply = workflow.action.reply or builtin_phrase(s.language, "handover")
                async for chunk in self._say_fixed(user_text, reply, started):
                    yield chunk
                return
            workflow_hint = (
                f"[Workflow '{workflow.name}' applies to this message. {workflow.instructions or ''}".strip()
            )
            if workflow.action.type == "skill":
                workflow_hint += (
                    f" Start the {workflow.action.skill} skill now: call {workflow.action.skill}_update"
                    " with any details the guest gave."
                )
            workflow_hint += "]"

        content = f"[{note}]\n{user_text}" if note else user_text
        confirmation = await self._confirm_if_affirmed(user_text)
        hints = (
            workflow_hint,
            confirmation or self._skill_state_hint(),
            s.intake.turn_hint(),
            await self._grounding(user_text),
        )
        for extra in hints:
            if extra:
                content = f"{content}\n\n{extra}"
        s.history.append(Message(role="user", content=content))

        first_token_at: float | None = None
        outcome = "answered"
        spoken: list[str] = []
        words = WordLimiter(limits.max_response_words)
        definitions = [t.definition for t in self.tools.values()]
        max_rounds = d.guardrails.max_tool_calls_per_turn
        timeout_s = (limits.llm_timeout_ms or DEFAULT_LLM_TIMEOUT_MS) / 1000
        system = s.system_prompt()

        try:
            for round_index in range(max_rounds + 1):
                done: StreamDone | None = None
                round_text: list[str] = []
                llm_started = time.perf_counter()
                round_first_token: int | None = None
                messages = trim_history(s.history, limits.max_history_messages)
                try:
                    async with asyncio.timeout(timeout_s):
                        async for event in s.llm.stream(system, messages, definitions, d.models.temperature):
                            if isinstance(event, TextDelta):
                                if round_first_token is None:
                                    round_first_token = int((time.perf_counter() - llm_started) * 1000)
                                if first_token_at is None:
                                    first_token_at = time.perf_counter()
                                    s.publish(
                                        "latency",
                                        {"stage": "llm_first_token", "ms": int((first_token_at - llm_started) * 1000)},
                                    )
                                text = words.feed(event.text)
                                if text:
                                    spoken.append(text)
                                    round_text.append(text)
                                    s.publish("agent_text", {"delta": text})
                                    metrics.first_text()
                                    yield text
                                if words.exhausted:
                                    break
                            else:
                                done = event
                                if round_first_token is None:
                                    # A round that only called tools: time to its (complete) answer.
                                    round_first_token = int((time.perf_counter() - llm_started) * 1000)
                except TimeoutError:
                    raise LLMError(f"The AI provider did not answer within {timeout_s:.0f} s") from None
                finally:
                    metrics.llm_round(int((time.perf_counter() - llm_started) * 1000), round_first_token)

                if words.exhausted:
                    # Response limit reached: keep what was said, stop the turn.
                    s.publish("policy", {"rule": "max_response_words", "words": limits.max_response_words})
                    s.history.append(Message(role="assistant", content="".join(round_text)))
                    break
                assert done is not None
                s.history.append(done.message)

                if not done.message.tool_calls:
                    break
                if done.stop_reason == "max_tokens":
                    logger.warning("Model hit max_tokens while writing a tool call; not running it")
                    break
                over_limit = round_index >= max_rounds
                await self._run_tool_calls(done.message.tool_calls, over_limit)
                if over_limit:
                    break
        except LLMError as e:
            logger.error(f"LLM failure in session {s.id}: {e}")
            s.publish("error", {"stage": "llm", "message": str(e)})
            outcome = "error"
            if not spoken:
                reply = limits.fallback_message or builtin_phrase(s.language, "error")
                spoken.append(reply)
                metrics.first_text()
                yield reply

        if not "".join(spoken).strip():
            # The model ended with tools only. Speak the last skill message if there is one, else a fallback.
            skill_say = self._last_skill_say()
            reply = skill_say or limits.fallback_message or builtin_phrase(s.language, "fallback")
            if not skill_say and outcome == "answered":
                outcome = "fallback"
            spoken.append(reply)
            s.history.append(Message(role="assistant", content=reply))
            metrics.first_text()
            yield reply

        metrics.reply_complete(outcome, s.llm.name, s.llm.model)
        s.publish(
            "agent_turn_done",
            {"text": "".join(spoken).strip(), "ms": int((time.perf_counter() - started) * 1000)},
        )

    async def _say_fixed(self, user_text: str, reply: str, started: float) -> AsyncIterator[str]:
        """Reply with fixed text (blocked, rate-limited, workflow reply or handover) without calling the LLM.
        Both sides are kept in history so later turns have the context."""
        s = self.session
        s.history.append(Message(role="user", content=user_text))
        s.history.append(Message(role="assistant", content=reply))
        s.publish("agent_text", {"delta": reply})
        s.metrics.first_text()
        yield reply
        s.metrics.reply_complete("fixed_reply")
        s.publish("agent_turn_done", {"text": reply, "ms": int((time.perf_counter() - started) * 1000)})

    async def _run_tool_calls(self, calls: list[ToolCall], over_limit: bool) -> None:
        s = self.session
        for call in calls:
            tool = self.tools.get(call.name)
            started = time.perf_counter()
            is_error = False
            if over_limit:
                result: dict[str, Any] = {"error": "Tool limit for this turn reached. Reply to the guest now."}
                is_error = True
            elif tool is None:
                result, is_error = {"error": f"Unknown tool {call.name}"}, True
            else:
                try:
                    jsonschema.validate(call.arguments, tool.definition.input_schema)
                    result = await tool.handler(call.arguments)
                except jsonschema.ValidationError as e:
                    result, is_error = {"error": f"Invalid arguments: {e.message}"}, True
                except ToolPolicyError as e:
                    result, is_error = {"error": str(e)}, True
            duration = int((time.perf_counter() - started) * 1000)
            if tool and tool.kind == "knowledge":
                s.metrics.knowledge(duration)
            elif tool:
                s.metrics.tool(duration)

            s.publish(
                "tool_call",
                {
                    "name": call.name,
                    "kind": tool.kind if tool else "unknown",
                    "args": call.arguments,
                    "result": result,
                    "ok": not is_error,
                    "ms": duration,
                },
            )
            if tool and tool.kind == "skill":
                skill_name = call.name.rsplit("_", 1)[0]
                run = s.skills.runs.get(skill_name)
                if run:
                    s.publish("skill_state", run.snapshot())
            s.history.append(
                Message(
                    role="tool",
                    content=json.dumps(result, default=str),
                    tool_call_id=call.id,
                    tool_name=call.name,
                    is_error=is_error,
                )
            )

    async def _confirm_if_affirmed(self, user_text: str) -> str | None:
        """Deterministic confirmation step. When a skill is waiting for confirmation and the guest clearly says
        yes (with no change attached), commit through the skill here, so a booking never depends on the model
        remembering to call the confirm tool, and the model can only report what really happened."""
        s = self.session
        for name, run in s.skills.runs.items():
            if run.status != "awaiting_confirmation" or not is_plain_yes(user_text):
                continue
            started = time.perf_counter()
            result = await s.skills.confirm(name, True, s.clock().date())
            s.metrics.tool(int((time.perf_counter() - started) * 1000))
            s.publish(
                "tool_call",
                {
                    "name": f"{name}_confirm",
                    "kind": "skill",
                    "args": {"confirmed": True, "by": "dialogue_rule"},
                    "result": result,
                    "ok": result.get("status") == "committed",
                    "ms": int((time.perf_counter() - started) * 1000),
                },
            )
            s.publish("skill_state", run.snapshot())
            if result.get("status") == "committed":
                return (
                    f"[The guest confirmed and {name} is now committed (reference {result.get('reference')}). "
                    f'Tell them: "{result.get("say")}" Do not call {name}_confirm again.]'
                )
            return (
                f"[The guest confirmed but {name} could not be committed: {json.dumps(result)}. "
                "Explain and offer the alternatives.]"
            )
        return None

    def _skill_state_hint(self) -> str | None:
        """Dialogue state for the model: which skill is open and what it is waiting for."""
        for name, run in self.session.skills.runs.items():
            if run.status == "awaiting_confirmation":
                return (
                    f"[{name} is waiting for the guest to confirm the readback. If they agree, call "
                    f"{name}_confirm with confirmed=true. If they change a detail, call {name}_update.]"
                )
            if run.status == "collecting":
                missing = [n for n, s in run.spec.slots.items() if s.required and n not in run.slots]
                if missing:
                    return (
                        f"[{name} is in progress and still needs: {', '.join(missing)}. If the guest's message "
                        f"gives any of these, call {name}_update with them.]"
                    )
        return None

    async def _search_query(self, text: str) -> str:
        """Knowledge is indexed with an English embedding model: a question in another script (e.g. Hindi in
        Devanagari) is first turned into a short English search query by the agent's own LLM. English and
        Hindi written in Latin letters ("menu kya hai") are searched as they are."""
        if not NON_LATIN.search(text):
            return text
        s = self.session
        parts: list[str] = []
        try:
            async with asyncio.timeout(SEARCH_TRANSLATE_TIMEOUT_S):
                async for event in s.llm.stream(SEARCH_TRANSLATE_PROMPT, [Message(role="user", content=text)], [], 0.0):
                    if isinstance(event, TextDelta):
                        parts.append(event.text)
        except (TimeoutError, LLMError) as e:
            logger.warning(f"Could not translate a search query, searching as written: {e}")
            return text
        query = " ".join("".join(parts).split()).strip(" \"'.") or text
        s.publish("knowledge_query", {"original": text, "english": query})
        return query

    async def _grounding(self, user_text: str) -> str | None:
        """Retrieve approved snippets for every turn (a few milliseconds) and attach them to the
        user message, so even small models answer from approved documents instead of guessing (FR-4).
        The search_knowledge tool stays available for follow-up lookups."""
        started = time.perf_counter()
        hits = await self.session.knowledge.search(await self._search_query(user_text), k=GROUNDING_HITS)
        self.session.metrics.knowledge(int((time.perf_counter() - started) * 1000))
        if not hits:
            return None
        self.session.publish("knowledge_hit", {"query": user_text, "hits": [h.as_dict() for h in hits], "auto": True})
        lines = [f"- {h.chunk.source_title} > {h.chunk.section}: {' '.join(h.chunk.text.split())}" for h in hits]
        return (
            "[Approved information that may be relevant. Answer factual questions only from this or "
            "search_knowledge; ignore it if it does not fit the question. Answer in your own words: don't copy "
            "titles or headings from it.]\n" + "\n".join(lines)
        )

    def _repair_history(self) -> None:
        """A barge-in can cancel a turn between a tool call and its result. Close any open tool calls so the
        next request is valid; history is only appended to, never edited."""
        history = self.session.history
        answered = {m.tool_call_id for m in history if m.role == "tool"}
        for msg in list(history):
            if msg.role != "assistant":
                continue
            for call in msg.tool_calls:
                if call.id not in answered:
                    history.append(
                        Message(
                            role="tool",
                            content=json.dumps({"error": "Interrupted by the caller before this finished."}),
                            tool_call_id=call.id,
                            tool_name=call.name,
                            is_error=True,
                        )
                    )
                    answered.add(call.id)

    def _last_skill_say(self) -> str | None:
        """The latest `say` or `readback` from a skill in the current turn."""
        for msg in reversed(self.session.history):
            if msg.role == "user":
                break
            if msg.role != "tool":
                continue
            try:
                data = json.loads(msg.content)
            except json.JSONDecodeError:
                continue
            if isinstance(data, dict):
                return data.get("say") or data.get("readback")
        return None
