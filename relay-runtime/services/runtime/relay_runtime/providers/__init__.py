"""Provider registry: builds STT, TTS and LLM clients from provider names (ADR-0002)."""

from relay_runtime.providers.registry import (
    ProviderError,
    build_llm,
    build_stt,
    build_tts,
    describe_providers,
)

__all__ = ["ProviderError", "build_llm", "build_stt", "build_tts", "describe_providers"]
