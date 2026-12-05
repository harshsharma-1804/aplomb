"""Resolve how a session reached us (widget key, phone number) into a tenant's live agent."""

from __future__ import annotations

import json
import time
from dataclasses import dataclass

from relay_runtime.agent.definition import AgentDefinition, check_definition
from relay_runtime.config import get_settings
from relay_runtime.platform import db

CACHE_TTL_S = 5.0  # publish / pause / rollback reach new sessions within seconds


class ChannelNotFound(LookupError):
    pass


class AgentUnavailable(LookupError):
    """Agent exists but is paused, archived or has no published version."""


@dataclass(frozen=True)
class ResolvedAgent:
    workspace_id: str
    agent_id: str
    business_id: str
    version: int
    definition: AgentDefinition
    allowed_origins: tuple[str, ...] = ()


_cache: dict[tuple[str, str], tuple[float, ResolvedAgent]] = {}


async def _load_agent(workspace_id: str, agent_id: str, allowed_origins: tuple[str, ...]) -> ResolvedAgent:
    key = (workspace_id, agent_id)
    hit = _cache.get(key)
    if hit and time.monotonic() - hit[0] < CACHE_TTL_S:
        cached = hit[1]
        return ResolvedAgent(**{**cached.__dict__, "allowed_origins": allowed_origins})

    async with db.tenant(workspace_id) as conn:
        row = await conn.fetchrow(
            """SELECT a.status, a.business_id, v.number, v.definition
                 FROM agent a LEFT JOIN agent_version v ON v.id = a.live_version_id
                WHERE a.id = $1""",
            agent_id,
        )
    if row is None:
        raise ChannelNotFound(agent_id)
    if row["status"] != "live" or row["definition"] is None:
        raise AgentUnavailable(f"agent is {row['status']}")
    data = row["definition"]
    definition = check_definition(json.loads(data) if isinstance(data, str) else data, get_settings().schema_file)
    resolved = ResolvedAgent(
        workspace_id=str(workspace_id),
        agent_id=str(agent_id),
        business_id=str(row["business_id"]),
        version=row["number"],
        definition=definition,
        allowed_origins=allowed_origins,
    )
    _cache[key] = (time.monotonic(), resolved)
    return resolved


async def by_widget_key(widget_key: str) -> ResolvedAgent:
    async with db.no_tenant() as conn:
        row = await conn.fetchrow("SELECT * FROM relay_resolve_widget($1)", widget_key)
    if row is None:
        raise ChannelNotFound(widget_key)
    return await _load_agent(str(row["workspace_id"]), str(row["agent_id"]), tuple(row["allowed_origins"]))


async def by_phone_number(e164: str) -> ResolvedAgent:
    async with db.no_tenant() as conn:
        row = await conn.fetchrow("SELECT * FROM relay_resolve_phone($1)", e164)
    if row is None:
        raise ChannelNotFound(e164)
    return await _load_agent(str(row["workspace_id"]), str(row["agent_id"]), ())


async def by_ids(workspace_id: str, agent_id: str) -> ResolvedAgent:
    return await _load_agent(workspace_id, agent_id, ())
