"""Shared entry checks: widget key -> tenant's live agent, origin allow-list, and session construction."""

from __future__ import annotations

from fastapi import HTTPException

from relay_runtime.agent.session import Channel, Session
from relay_runtime.config import Settings
from relay_runtime.platform import tenancy
from relay_runtime.platform.knowledge_store import PgKnowledgeStore
from relay_runtime.platform.llm_providers import build_tenant_llm
from relay_runtime.platform.security import origin_allowed
from relay_runtime.platform.speech_providers import SpeechChoice
from relay_runtime.providers import build_llm, describe_providers


async def resolve_widget(widget_key: str | None, origin: str | None) -> tenancy.ResolvedAgent:
    if not widget_key:
        raise HTTPException(401, "A widget key is required")
    try:
        resolved = await tenancy.by_widget_key(widget_key)
    except tenancy.ChannelNotFound:
        raise HTTPException(404, "Unknown widget key") from None
    except tenancy.AgentUnavailable as e:
        raise HTTPException(409, f"This assistant is not available right now ({e})") from None
    if not origin_allowed(origin, list(resolved.allowed_origins)):
        raise HTTPException(403, "This website is not allowed to use this widget key")
    return resolved


async def build_session(
    resolved: tenancy.ResolvedAgent,
    channel: Channel,
    settings: Settings,
    session_id: str | None = None,
    caller: str | None = None,
) -> Session:
    """A session for the tenant's live agent. Its LLM comes from the AI providers bound to the agent (tenant
    settings, keys from Secrets); agents with none bound use the platform default from the environment."""
    session_ref: dict[str, Session] = {}

    def on_fallback(provider: str, error: str) -> None:
        if "s" in session_ref:
            session_ref["s"].publish("provider_fallback", {"failed": provider, "error": error})

    provider_ids = resolved.definition.models.providers
    if provider_ids:
        llm = await build_tenant_llm(resolved.workspace_id, provider_ids, settings, on_fallback)
    else:
        llm = build_llm(settings, resolved.definition)
    session = Session(
        resolved.definition,
        channel,
        llm,
        knowledge=PgKnowledgeStore(resolved.workspace_id, resolved.business_id),
        workspace_id=resolved.workspace_id,
        session_id=session_id,
        caller=caller,
        agent_id=resolved.agent_id,
        agent_version=resolved.version,
    )
    session_ref["s"] = session
    return session


def providers_view(
    settings: Settings, session: Session, speech: tuple[SpeechChoice, SpeechChoice] | None = None
) -> dict[str, str | None]:
    """What the Studio shows: the speech providers in use (tenant or platform default) and the LLM in use."""
    return {
        **describe_providers(settings, session.definition, speech),
        "llm": session.llm.name,
        "llmModel": session.llm.model,
    }
