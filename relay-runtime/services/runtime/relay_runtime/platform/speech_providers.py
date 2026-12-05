"""Which speech-to-text and text-to-speech service an agent uses (agent Voice tab, P4-04).

An agent that picks one of its tenant's speech providers (`stt.providerId` / `voice.providerId`) gets that
provider's kind, model and API key (decrypted from Secrets, in memory only). Otherwise it uses the platform
default: the agent's `provider` name, then `RELAY_STT_PROVIDER` / `RELAY_TTS_PROVIDER`, then the profile,
with keys from the environment.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from relay_runtime.agent.definition import AgentDefinition
from relay_runtime.config import Settings
from relay_runtime.platform import db
from relay_runtime.platform.crypto import decrypt_secret
from relay_runtime.platform.url_policy import UrlNotAllowed, check_provider_url

Service = Literal["stt", "tts"]
SPEECH_KINDS: dict[str, Service] = {
    "deepgram": "stt",
    "whisper": "stt",
    "cartesia": "tts",
    "elevenlabs": "tts",
    "deepgram_tts": "tts",  # Deepgram Aura voices (same Deepgram key as speech-to-text)
    "kokoro": "tts",
    "openai_stt": "stt",  # custom: any OpenAI-compatible speech API at the tenant's base URL
    "openai_tts": "tts",
}
LOCAL_KINDS = {"whisper", "kokoro"}
CUSTOM_KINDS = {"openai_stt", "openai_tts"}

SQL = """
SELECT p.id::text AS id, p.name, p.kind, p.model, p.base_url, p.status, s.ciphertext
  FROM speech_provider p LEFT JOIN secret s ON s.id = p.secret_id
 WHERE p.id::text = $1
"""


class SpeechProviderError(RuntimeError):
    pass


@dataclass(frozen=True)
class SpeechChoice:
    """Everything a builder needs: the service kind, an optional model and API key, and a label for the Studio."""

    kind: str
    model: str | None = None
    api_key: str | None = None
    label: str | None = None  # tenant provider name; None = platform default
    provider_id: str | None = None
    base_url: str | None = None  # custom providers (OpenAI-compatible)


def env_key(settings: Settings, kind: str) -> str | None:
    return {
        "deepgram": settings.deepgram_api_key,
        "deepgram_tts": settings.deepgram_api_key,
        "cartesia": settings.cartesia_api_key,
        "elevenlabs": settings.elevenlabs_api_key,
    }.get(kind)


def platform_choice(settings: Settings, service: Service, agent_choice: str | None, model: str | None) -> SpeechChoice:
    kind = settings.provider_for(service, agent_choice)
    return SpeechChoice(kind=kind, model=model, api_key=env_key(settings, kind))


async def tenant_choice(
    workspace_id: str, provider_id: str, service: Service | None, allow_inactive: bool = False
) -> SpeechChoice:
    """The tenant's provider (read in the tenant's RLS context, so other tenants' IDs are simply not found).
    `service` checks it does that job; None skips the check (staff test)."""
    async with db.tenant(workspace_id) as conn:
        row = await conn.fetchrow(SQL, provider_id)
    if row is None:
        raise SpeechProviderError(f"Speech provider {provider_id} was not found for this tenant")
    if row["status"] != "active" and not allow_inactive:
        raise SpeechProviderError(f"Speech provider {row['name']} is inactive. Activate it or pick another one.")
    if service and SPEECH_KINDS.get(row["kind"]) != service:
        raise SpeechProviderError(f"Speech provider {row['name']} ({row['kind']}) can't do {service}")
    if row["base_url"]:
        try:
            await check_provider_url(row["base_url"])  # again at connect time: DNS can be re-pointed (rebinding)
        except UrlNotAllowed as e:
            raise SpeechProviderError(f"Speech provider {row['name']}: {e}") from None
    key = decrypt_secret(row["ciphertext"]) if row["ciphertext"] else None
    return SpeechChoice(
        kind=row["kind"],
        model=row["model"],
        api_key=key,
        label=row["name"],
        provider_id=row["id"],
        base_url=row["base_url"],
    )


async def resolve_speech(
    workspace_id: str | None, definition: AgentDefinition, settings: Settings
) -> tuple[SpeechChoice, SpeechChoice]:
    """(speech-to-text, text-to-speech) for this agent. The agent's own `model` field wins over the provider's."""
    stt, voice = definition.stt, definition.voice
    if stt.provider_id and workspace_id:
        stt_choice = await tenant_choice(workspace_id, stt.provider_id, "stt")
    else:
        stt_choice = platform_choice(settings, "stt", stt.provider, None)
    if voice.provider_id and workspace_id:
        tts_choice = await tenant_choice(workspace_id, voice.provider_id, "tts")
    else:
        tts_choice = platform_choice(settings, "tts", voice.provider, None)
    if stt.model:
        stt_choice = SpeechChoice(**{**stt_choice.__dict__, "model": stt.model})
    if voice.model:
        tts_choice = SpeechChoice(**{**tts_choice.__dict__, "model": voice.model})
    return stt_choice, tts_choice
