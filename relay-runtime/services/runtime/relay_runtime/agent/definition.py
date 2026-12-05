"""Load and validate agent definitions against the shared JSON Schema (ADR-0004)."""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

import jsonschema
from pydantic import BaseModel, ConfigDict, Field

SUPPORTED_SCHEMA_MAJOR = "0"


class _Model(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="forbid")


class Business(_Model):
    id: str
    name: str
    description: str | None = None
    timezone: str
    locale: str = "en-US"
    currency: str = "USD"
    phone: str | None = None
    address: str | None = None
    jurisdiction: str | None = None
    hours: dict[str, list[tuple[str, str]]]


class Persona(_Model):
    name: str
    greeting: str
    disclosure: str | None = None
    style: str | None = None


class Pronunciation(_Model):
    word: str
    say_as: str = Field(alias="sayAs")


class Voice(_Model):
    provider: str | None = None
    # A tenant speech provider (Tenant settings > Speech providers); wins over `provider`.
    provider_id: str | None = Field(default=None, alias="providerId")
    model: str | None = None
    language: str
    voices: dict[str, str] = Field(default_factory=dict)
    rate: float = 1.0
    pronunciations: list[Pronunciation] = Field(default_factory=list)


class VadOverrides(_Model):
    min_volume: float | None = Field(default=None, alias="minVolume")
    confidence: float | None = None
    start_secs: float | None = Field(default=None, alias="startSecs")


class IntakeQuestion(_Model):
    id: str
    label: str | None = None
    type: Literal["text", "name", "id", "digits", "phone", "email", "date"] = "text"
    prompt: dict[str, str]
    required: bool = True
    # ID and digits answers: the fewest letters and digits a complete answer has (e.g. 8 for NH-204518).
    min_length: int | None = Field(default=None, alias="minLength")

    def text(self, language: str) -> str:
        return self.prompt.get(language) or self.prompt.get("en") or next(iter(self.prompt.values()), self.id)


class Verification(_Model):
    source_id: str = Field(alias="sourceId")
    match_on: list[str] = Field(alias="matchOn")
    max_attempts: int = Field(default=3, alias="maxAttempts")
    on_fail: Literal["handover", "end", "continue"] = Field(default="handover", alias="onFail")
    share_fields: list[str] = Field(default_factory=list, alias="shareFields")


class Intake(_Model):
    enabled: bool = False
    intro: dict[str, str] = Field(default_factory=dict)
    questions: list[IntakeQuestion] = Field(default_factory=list)
    verification: Verification | None = None

    @property
    def active(self) -> bool:
        return self.enabled and bool(self.questions)


class Languages(_Model):
    options: list[str] = Field(default_factory=lambda: ["en"])
    default: str | None = None
    ask_at_start: bool = Field(default=False, alias="askAtStart")
    voices: dict[str, dict[str, str]] = Field(default_factory=dict)  # language -> TTS kind -> voice


class WaitingPhrases(_Model):
    first: dict[str, list[str]] = Field(default_factory=dict)
    still: dict[str, list[str]] = Field(default_factory=dict)
    apology: dict[str, list[str]] = Field(default_factory=dict)


class Waiting(_Model):
    """Voice calls: what the agent says while it works on an answer, so the caller never sits in silence."""

    enabled: bool = True
    first_after_ms: int = Field(default=1200, alias="firstAfterMs")
    still_after_ms: int = Field(default=8000, alias="stillAfterMs")
    apology_every_ms: int = Field(default=15000, alias="apologyEveryMs")
    phrases: WaitingPhrases = Field(default_factory=WaitingPhrases)


class Idle(_Model):
    """Voice calls: when the caller goes quiet after the agent has spoken, check in, then end the call."""

    enabled: bool = True
    after_ms: int = Field(default=8000, alias="afterMs")
    check_ins: int = Field(default=2, alias="checkIns")
    end_call: bool = Field(default=True, alias="endCall")


class Stt(_Model):
    provider: str | None = None
    provider_id: str | None = Field(default=None, alias="providerId")
    model: str | None = None
    language: str = "en"
    keywords: list[str] = Field(default_factory=list)
    # Listening (agent Voice tab): how easily background sound starts a turn or interrupts the agent.
    sensitivity: Literal["low", "normal", "high"] = "normal"
    vad: VadOverrides = Field(default_factory=VadOverrides)
    interruption_min_words: int = Field(default=2, alias="interruptionMinWords")
    push_to_talk: Literal["off", "optional", "required"] = Field(default="off", alias="pushToTalk")


class Models(_Model):
    provider: str | None = None
    model: str | None = None
    temperature: float | None = None
    # Ordered IDs of the tenant's AI providers (Tenant settings > AI providers); first active wins, next on failure.
    providers: list[str] = Field(default_factory=list)


class KnowledgeSource(_Model):
    id: str
    title: str
    path: str
    safety_critical: bool = Field(default=False, alias="safetyCritical")


class ToolSpec(_Model):
    name: str
    description: str
    side_effect: Literal["read", "write"] = Field(alias="sideEffect")
    impl: str
    input_schema: dict[str, Any] | None = Field(default=None, alias="inputSchema")
    timeout_ms: int = Field(default=5000, alias="timeoutMs")


class SlotSpec(_Model):
    type: Literal["int", "date", "time", "string", "phone"]
    description: str
    required: bool = True
    min: int | None = None
    max: int | None = None
    horizon_days: int | None = Field(default=None, alias="horizonDays")
    within_opening_hours: bool = Field(default=False, alias="withinOpeningHours")


class SkillCheck(_Model):
    tool: str
    clear_on_unavailable: list[str] = Field(default_factory=list, alias="clearOnUnavailable")


class Overflow(_Model):
    slot: str
    above: int
    handover: str
    say: str


class SkillSpec(_Model):
    name: str
    description: str
    slots: dict[str, SlotSpec]
    check: SkillCheck | None = None
    confirm: str
    commit: str
    success: str | None = None
    overflow: list[Overflow] = Field(default_factory=list)


class Guardrails(_Model):
    topics: list[str] = Field(default_factory=list)
    pii: str = "redact"
    cards: str = "block"
    max_tool_calls_per_turn: int = Field(default=3, alias="maxToolCallsPerTurn")
    rules: list[str] = Field(default_factory=list)  # soft rules, top of the instructions
    blocklist: list[str] = Field(default_factory=list)  # hard: matching messages never reach the LLM


class Limits(_Model):
    max_history_messages: int | None = Field(default=None, alias="maxHistoryMessages")
    llm_timeout_ms: int | None = Field(default=None, alias="llmTimeoutMs")
    max_response_words: int | None = Field(default=None, alias="maxResponseWords")
    rate_limit_per_minute: int | None = Field(default=None, alias="rateLimitPerMinute")
    fallback_message: str | None = Field(default=None, alias="fallbackMessage")


class WorkflowTrigger(_Model):
    keywords: list[str] = Field(default_factory=list)
    description: str | None = None


class WorkflowAction(_Model):
    type: Literal["guide", "reply", "skill", "handover"]
    reply: str | None = None
    skill: str | None = None
    handover_target: str | None = Field(default=None, alias="handoverTarget")


class Workflow(_Model):
    id: str
    name: str
    enabled: bool = True
    trigger: WorkflowTrigger
    instructions: str | None = None
    action: WorkflowAction


class Handover(_Model):
    targets: dict[str, str] = Field(default_factory=dict)
    rules: list[str] = Field(default_factory=list)


class Channels(_Model):
    webchat: bool = True
    browser_voice: bool = Field(default=True, alias="browserVoice")
    phone: list[str] = Field(default_factory=list)


class AgentDefinition(_Model):
    schema_version: str = Field(alias="schemaVersion")
    id: str
    name: str
    template: str | None = None
    business: Business
    persona: Persona
    instructions: str
    voice: Voice
    stt: Stt = Field(default_factory=Stt)
    languages: Languages = Field(default_factory=Languages)
    intake: Intake = Field(default_factory=Intake)
    waiting: Waiting = Field(default_factory=Waiting)
    idle: Idle = Field(default_factory=Idle)
    models: Models = Field(default_factory=Models)
    knowledge: list[KnowledgeSource] = Field(default_factory=list)
    tools: list[ToolSpec] = Field(default_factory=list)
    skills: list[SkillSpec] = Field(default_factory=list)
    guardrails: Guardrails = Field(default_factory=Guardrails)
    limits: Limits = Field(default_factory=Limits)
    tool_access: dict[str, Literal["enabled", "disabled"]] = Field(default_factory=dict, alias="toolAccess")
    workflows: list[Workflow] = Field(default_factory=list)
    handover: Handover = Field(default_factory=Handover)
    channels: Channels = Field(default_factory=Channels)

    # Not part of the schema: where the definition was loaded from, for resolving knowledge paths.
    base_dir: Path | None = Field(default=None, exclude=True)

    def tool(self, name: str) -> ToolSpec:
        for tool in self.tools:
            if tool.name == name:
                return tool
        raise KeyError(f"Agent {self.id} has no tool {name!r}")


class DefinitionError(ValueError):
    pass


@lru_cache(maxsize=4)
def _load_schema(schema_file: Path) -> dict[str, Any]:
    return json.loads(schema_file.read_text(encoding="utf-8"))


def validate_definition(data: dict[str, Any], schema_file: Path) -> None:
    """Raise DefinitionError with every schema violation listed."""
    version = str(data.get("schemaVersion", ""))
    if version.split(".")[0] != SUPPORTED_SCHEMA_MAJOR:
        raise DefinitionError(f"Unsupported schemaVersion {version!r}; this runtime supports 0.x")
    validator = jsonschema.Draft202012Validator(_load_schema(schema_file))
    errors = sorted(validator.iter_errors(data), key=lambda e: list(e.path))
    if errors:
        lines = [f"- {'/'.join(map(str, e.path)) or '(root)'}: {e.message}" for e in errors]
        raise DefinitionError("Agent definition is invalid:\n" + "\n".join(lines))


def check_definition(data: dict[str, Any], schema_file: Path) -> AgentDefinition:
    """Validate a definition (from a published agent version or a file) and return the typed model."""
    validate_definition(data, schema_file)
    definition = AgentDefinition.model_validate(data)
    _check_references(definition)
    return definition


def load_definition(path: Path, schema_file: Path) -> AgentDefinition:
    """Load a full definition from a JSON file (tests and offline tools)."""
    definition = check_definition(json.loads(path.read_text(encoding="utf-8")), schema_file)
    definition.base_dir = path.parent
    return definition


def deep_merge(base: Any, override: Any) -> Any:
    """Objects merge key by key; arrays and scalars in `override` replace the base (same as the TS registry)."""
    if isinstance(base, dict) and isinstance(override, dict):
        out = dict(base)
        for key, value in override.items():
            out[key] = deep_merge(out[key], value) if key in out else value
        return out
    return base if override is None else override


def compose_definition(template: dict[str, Any], agent: dict[str, Any], business: dict[str, Any]) -> dict[str, Any]:
    """Template + business + the tenant's overrides -> full definition. Mirrors composeDefinition() in
    packages/agent-schema; both sides are tested against the same tenant seeds."""
    return {
        "schemaVersion": "0.1",
        "id": agent["slug"],
        "name": agent["name"],
        "template": f"{template['id']}@{template['version']}",
        "business": business,
        **deep_merge(template["agent"], agent.get("overrides", {})),
    }


def _check_references(definition: AgentDefinition) -> None:
    """Cross-field checks JSON Schema cannot express."""
    tool_names = {t.name for t in definition.tools}
    for skill in definition.skills:
        if skill.commit not in tool_names:
            raise DefinitionError(f"Skill {skill.name} commits with unknown tool {skill.commit!r}")
        if definition.tool(skill.commit).side_effect != "write":
            raise DefinitionError(f"Skill {skill.name} must commit with a write tool")
        if skill.check and skill.check.tool not in tool_names:
            raise DefinitionError(f"Skill {skill.name} checks with unknown tool {skill.check.tool!r}")
        for rule in skill.overflow:
            if rule.slot not in skill.slots:
                raise DefinitionError(f"Skill {skill.name} overflow refers to unknown slot {rule.slot!r}")
        for used in filter(None, [skill.commit, skill.check.tool if skill.check else None]):
            if definition.tool_access.get(used) == "disabled":
                raise DefinitionError(f"Skill {skill.name} needs tool {used!r}, which is disabled")
    question_ids = [q.id for q in definition.intake.questions]
    dupes = sorted({q for q in question_ids if question_ids.count(q) > 1})
    if dupes:
        raise DefinitionError(f"Intake question id {', '.join(dupes)} is used twice")
    if definition.intake.verification:
        unknown = [f for f in definition.intake.verification.match_on if f not in question_ids]
        if unknown:
            raise DefinitionError(f"Intake verification matches on unknown question(s): {', '.join(unknown)}")
    langs = definition.languages
    if langs.default and langs.default not in langs.options:
        raise DefinitionError(f"Default language {langs.default!r} is not one of the offered languages")
    skill_names = {s.name for s in definition.skills}
    for wf in definition.workflows:
        if wf.action.type == "skill" and wf.action.skill not in skill_names:
            raise DefinitionError(f"Workflow {wf.name} refers to unknown skill {wf.action.skill!r}")
