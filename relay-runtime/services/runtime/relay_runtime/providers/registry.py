"""Build speech and language providers by name.

| Kind | Hosted     | Self-hosted                 |
| ---- | ---------- | --------------------------- |
| STT  | deepgram   | whisper (MLX / faster-whisper) |
| TTS  | cartesia, elevenlabs, deepgram_tts | kokoro |
| LLM  | anthropic  | openai_compatible (Ollama, vLLM) |

To add a provider: write a `_stt_<name>` / `_tts_<name>` builder (or an LLM adapter in `relay_runtime/llm/`),
register it in the dict below, and add the name to the enum in `packages/agent-schema/agent.schema.json`.
Pipecat imports stay inside the builders so the agent runtime can be imported (and tested) without them.
"""

from __future__ import annotations

import platform
from collections.abc import Callable
from typing import Any

from relay_runtime.agent.definition import AgentDefinition
from relay_runtime.config import Settings
from relay_runtime.llm.anthropic_client import AnthropicClient
from relay_runtime.llm.base import LLMClient
from relay_runtime.llm.openai_compatible import OpenAICompatibleClient
from relay_runtime.platform.speech_providers import SpeechChoice, platform_choice
from relay_runtime.voice import shared_models
from relay_runtime.voice.pronunciations import tts_transform


class ProviderError(RuntimeError):
    pass


def _require(value: str | None, env_name: str, provider: str) -> str:
    if not value:
        raise ProviderError(
            f"{env_name} is not set, but the '{provider}' provider is selected. Add it to application/.env "
            f"or switch to the self-hosted profile with RELAY_PROFILE=self-hosted."
        )
    return value


# -- LLM ----------------------------------------------------------------------------------------------
def build_llm(settings: Settings, definition: AgentDefinition) -> LLMClient:
    provider = settings.provider_for("llm", definition.models.provider)
    if provider == "anthropic":
        return AnthropicClient(
            api_key=_require(settings.anthropic_api_key, "ANTHROPIC_API_KEY", provider),
            model=definition.models.model or settings.anthropic_model,
            effort=settings.anthropic_effort,
        )
    if provider == "openai_compatible":
        return OpenAICompatibleClient(
            base_url=settings.openai_compatible_base_url,
            api_key=settings.openai_compatible_api_key,
            model=definition.models.model or settings.openai_compatible_model,
        )
    raise ProviderError(f"Unknown LLM provider {provider!r}")


# -- STT ----------------------------------------------------------------------------------------------
# A builder gets the resolved SpeechChoice (platform/speech_providers.py): a tenant speech provider with its own
# key and model, or the platform default with keys from the environment.
DEFAULT_MODELS = {"deepgram": "nova-3-general", "elevenlabs": "eleven_flash_v2_5", "deepgram_tts": "aura-2-thalia-en"}


def _key(choice: SpeechChoice, env_name: str) -> str:
    if choice.label:  # tenant provider: the key comes from its secret
        if not choice.api_key:
            raise ProviderError(f"Speech provider {choice.label} has no API key. Pick a secret in Tenant settings.")
        return choice.api_key
    return _require(choice.api_key, env_name, choice.kind)


def _stt_deepgram(settings: Settings, definition: AgentDefinition, telephony: bool, choice: SpeechChoice) -> Any:
    from pipecat.services.deepgram.stt import DeepgramSTTService

    return DeepgramSTTService(
        api_key=_key(choice, "DEEPGRAM_API_KEY"),
        settings=DeepgramSTTService.Settings(
            model=choice.model or DEFAULT_MODELS["deepgram"],
            language=definition.stt.language,
            keyterm=definition.stt.keywords or None,
            smart_format=True,
        ),
    )


def _stt_whisper(settings: Settings, definition: AgentDefinition, telephony: bool, choice: SpeechChoice) -> Any:
    hotwords = ", ".join(definition.stt.keywords) or None
    model = choice.model or settings.whisper_model
    if platform.system() == "Darwin" and platform.machine() == "arm64":
        from pipecat.services.whisper.stt import WhisperSTTServiceMLX

        if "/" not in model:  # a bare size ("small", "large-v3-turbo") -> the MLX community build
            model = f"mlx-community/whisper-{model}"
        return WhisperSTTServiceMLX(settings=WhisperSTTServiceMLX.Settings(model=model))
    from pipecat.services.whisper.stt import WhisperSTTService

    model = model.removeprefix("mlx-community/whisper-")
    return WhisperSTTService(
        settings=WhisperSTTService.Settings(model=model, hotwords=hotwords),
        device=settings.whisper_device,
        compute_type=settings.whisper_compute_type,
    )


def _stt_openai(settings: Settings, definition: AgentDefinition, telephony: bool, choice: SpeechChoice) -> Any:
    """Custom provider: any OpenAI-compatible transcription API (OpenAI, Groq, Speaches, vLLM, LocalAI, ...)."""
    from pipecat.services.openai.stt import OpenAISTTService
    from pipecat.transcriptions.language import Language

    try:
        language = Language(definition.stt.language)
    except ValueError:
        language = Language.EN
    return OpenAISTTService(
        api_key=choice.api_key or "not-needed",
        base_url=choice.base_url,
        settings=OpenAISTTService.Settings(model=choice.model, language=language),
    )


# -- TTS ----------------------------------------------------------------------------------------------
def _voice(definition: AgentDefinition, provider: str) -> str | None:
    return definition.voice.voices.get(provider)


def _rate(definition: AgentDefinition, low: float, high: float) -> float | None:
    """The agent's speaking rate within what the service accepts; None at the default (1.0)."""
    rate = definition.voice.rate
    return None if rate == 1.0 else min(max(rate, low), high)


def _transforms(definition: AgentDefinition) -> dict[str, Any]:
    transform = tts_transform(definition.voice.pronunciations)
    return {"text_transforms": [("*", transform)]} if transform else {}


def _tts_cartesia(settings: Settings, definition: AgentDefinition, telephony: bool, choice: SpeechChoice) -> Any:
    from pipecat.services.cartesia.tts import CartesiaTTSService, GenerationConfig

    speed = _rate(definition, 0.6, 1.5)
    tts_settings = CartesiaTTSService.Settings(voice=_voice(definition, "cartesia"))
    if choice.model:
        tts_settings.model = choice.model
    if speed is not None:
        tts_settings.generation_config = GenerationConfig(speed=speed)
    return CartesiaTTSService(
        api_key=_key(choice, "CARTESIA_API_KEY"), settings=tts_settings, **_transforms(definition)
    )


def _tts_elevenlabs(settings: Settings, definition: AgentDefinition, telephony: bool, choice: SpeechChoice) -> Any:
    from pipecat.services.elevenlabs.tts import ElevenLabsTTSService

    tts_settings = ElevenLabsTTSService.Settings(
        model=choice.model or DEFAULT_MODELS["elevenlabs"], voice=_voice(definition, "elevenlabs")
    )
    speed = _rate(definition, 0.7, 1.2)
    if speed is not None:
        tts_settings.speed = speed
    return ElevenLabsTTSService(
        api_key=_key(choice, "ELEVENLABS_API_KEY"), settings=tts_settings, **_transforms(definition)
    )


def _tts_deepgram(settings: Settings, definition: AgentDefinition, telephony: bool, choice: SpeechChoice) -> Any:
    """Deepgram Aura voices. The voice is the model (aura-2-thalia-en), so the voice picked on the agent wins."""
    from pipecat.services.deepgram.tts import DeepgramTTSService

    tts_settings = DeepgramTTSService.Settings(
        voice=_voice(definition, "deepgram_tts") or choice.model or DEFAULT_MODELS["deepgram_tts"]
    )
    speed = _rate(definition, 0.7, 1.5)
    if speed is not None:
        tts_settings.speed = speed
    return DeepgramTTSService(
        api_key=_key(choice, "DEEPGRAM_API_KEY"), settings=tts_settings, **_transforms(definition)
    )


def _tts_kokoro(settings: Settings, definition: AgentDefinition, telephony: bool, choice: SpeechChoice) -> Any:
    from pipecat.services.kokoro.tts import KokoroTTSService

    tts_settings = KokoroTTSService.Settings(voice=_voice(definition, "kokoro") or "af_heart")
    tts_settings.speed = _rate(definition, 0.5, 2.0) or 1.0
    return KokoroTTSService(settings=tts_settings, **_transforms(definition))


def _tts_openai(settings: Settings, definition: AgentDefinition, telephony: bool, choice: SpeechChoice) -> Any:
    """Custom provider: any OpenAI-compatible speech API, with any of the server's voices."""
    from relay_runtime.voice.openai_compatible_tts import DEFAULT_VOICE, OpenAICompatibleTTSService

    tts_settings = OpenAICompatibleTTSService.Settings(
        model=choice.model, voice=_voice(definition, "openai_tts") or DEFAULT_VOICE
    )
    speed = _rate(definition, 0.25, 4.0)
    if speed is not None:
        tts_settings.speed = speed
    return OpenAICompatibleTTSService(
        api_key=choice.api_key or "not-needed",
        base_url=choice.base_url,
        sample_rate=24000,
        settings=tts_settings,
        **_transforms(definition),
    )


Builder = Callable[[Settings, AgentDefinition, bool, SpeechChoice], Any]
STT_BUILDERS: dict[str, Builder] = {"deepgram": _stt_deepgram, "whisper": _stt_whisper, "openai_stt": _stt_openai}
TTS_BUILDERS: dict[str, Builder] = {
    "cartesia": _tts_cartesia,
    "elevenlabs": _tts_elevenlabs,
    "deepgram_tts": _tts_deepgram,
    "kokoro": _tts_kokoro,
    "openai_tts": _tts_openai,
}


def build_stt(
    settings: Settings, definition: AgentDefinition, telephony: bool = False, choice: SpeechChoice | None = None
) -> Any:
    choice = choice or platform_choice(settings, "stt", definition.stt.provider, definition.stt.model)
    # One copy of each local model per server, with the server's Whisper speed settings.
    shared_models.install(settings.whisper_workers, settings.whisper_threads, settings.whisper_beam_size)
    if choice.kind not in STT_BUILDERS:
        raise ProviderError(f"Unknown STT provider {choice.kind!r}; known: {sorted(STT_BUILDERS)}")
    return STT_BUILDERS[choice.kind](settings, definition, telephony, choice)


def build_tts(
    settings: Settings, definition: AgentDefinition, telephony: bool = False, choice: SpeechChoice | None = None
) -> Any:
    choice = choice or platform_choice(settings, "tts", definition.voice.provider, definition.voice.model)
    shared_models.install(settings.whisper_workers, settings.whisper_threads, settings.whisper_beam_size)
    if choice.kind not in TTS_BUILDERS:
        raise ProviderError(f"Unknown TTS provider {choice.kind!r}; known: {sorted(TTS_BUILDERS)}")
    return TTS_BUILDERS[choice.kind](settings, definition, telephony, choice)


def speech_label(choice: SpeechChoice | None, fallback: str = "") -> str:
    if choice is None:
        return fallback
    name = choice.label or choice.kind
    return f"{name} ({choice.model})" if choice.model else name


def describe_providers(
    settings: Settings, definition: AgentDefinition, speech: tuple[SpeechChoice, SpeechChoice] | None = None
) -> dict[str, str]:
    """For the Studio panel and /api/config: which provider each stage uses for this agent."""
    llm = settings.provider_for("llm", definition.models.provider)
    model = definition.models.model or (
        settings.anthropic_model if llm == "anthropic" else settings.openai_compatible_model
    )
    stt, tts = speech or (None, None)
    return {
        "profile": settings.profile,
        "stt": speech_label(stt, settings.provider_for("stt", definition.stt.provider)),
        "tts": speech_label(tts, settings.provider_for("tts", definition.voice.provider)),
        "llm": llm,
        "llmModel": model,
    }
