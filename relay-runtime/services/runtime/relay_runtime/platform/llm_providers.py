"""Build an agent's LLM from the tenant's AI providers (Tenant settings > AI providers, bound in the agent's
Bindings). Keys are decrypted in memory only. Agents with no providers bound use the platform default from
the environment (`.env`), which is meant for local development."""

from __future__ import annotations

from collections.abc import Callable

from relay_runtime.config import Settings
from relay_runtime.llm.anthropic_client import AnthropicClient
from relay_runtime.llm.base import LLMClient, LLMError
from relay_runtime.llm.fallback import FallbackLLM
from relay_runtime.llm.openai_compatible import OpenAICompatibleClient
from relay_runtime.platform import db
from relay_runtime.platform.crypto import decrypt_secret
from relay_runtime.platform.url_policy import UrlNotAllowed, check_provider_url
from relay_runtime.providers import ProviderError

PROVIDERS_SQL = """
SELECT p.id::text AS id, p.name, p.kind, p.base_url, p.model, p.status, s.ciphertext
  FROM llm_provider p LEFT JOIN secret s ON s.id = p.secret_id
 WHERE p.id::text = ANY($1::text[])
"""


async def provider_rows(workspace_id: str, provider_ids: list[str]) -> list[dict]:
    """The agent's providers in its order (rows the tenant can't see simply don't come back)."""
    async with db.tenant(workspace_id) as conn:
        rows = {r["id"]: dict(r) for r in await conn.fetch(PROVIDERS_SQL, provider_ids)}
    return [rows[pid] for pid in provider_ids if pid in rows]


async def build_tenant_llm(
    workspace_id: str,
    provider_ids: list[str],
    settings: Settings,
    on_fallback: Callable[[str, str], None] | None = None,
) -> LLMClient:
    clients: list[tuple[str, LLMClient]] = []
    problems: list[str] = []
    for row in await provider_rows(workspace_id, provider_ids):
        if row["status"] != "active":
            continue
        try:
            if row["base_url"]:
                await check_provider_url(row["base_url"])
            key = decrypt_secret(row["ciphertext"]) if row["ciphertext"] else None
            if row["kind"] == "anthropic":
                client: LLMClient = AnthropicClient(
                    api_key=key, model=row["model"], effort=settings.anthropic_effort, base_url=row["base_url"]
                )
            else:
                client = OpenAICompatibleClient(
                    base_url=row["base_url"], api_key=key or "not-needed", model=row["model"]
                )
            clients.append((row["name"], client))
        except (UrlNotAllowed, LLMError, ValueError) as e:
            problems.append(f"{row['name']}: {e}")
    if not clients:
        detail = f" ({'; '.join(problems)})" if problems else ""
        raise ProviderError(f"This agent has no usable AI provider{detail}. Check its Bindings and Tenant settings.")
    return FallbackLLM(clients, on_fallback)


async def describe_bound_llm(workspace_id: str, provider_ids: list[str]) -> dict[str, str] | None:
    """For the Studio and widget bootstrap: which provider and model an agent will use first."""
    if not provider_ids:
        return None
    for row in await provider_rows(workspace_id, provider_ids):
        if row["status"] == "active":
            return {"llm": row["name"], "llmModel": row["model"]}
    return {"llm": "none active", "llmModel": "-"}
