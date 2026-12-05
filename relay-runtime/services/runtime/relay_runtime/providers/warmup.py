"""Download and load models ahead of the first session.

- The embedding model (about 130 MB) is always needed: knowledge ingestion and search use it.
- Self-hosted speech models download on first use: Whisper (about 1.6 GB for large-v3-turbo) and Kokoro
  (about 340 MB). They are warmed when the environment's providers use them (agents can still pick others).

The runtime warms in a background thread at startup; `make models` (or `relay-runtime --warm`) does it
explicitly, e.g. in a Docker build.
"""

from __future__ import annotations

import platform
import time

from loguru import logger

from relay_runtime.config import Settings


def warm_all(settings: Settings) -> None:
    """Blocking: call from a thread."""
    started = time.monotonic()
    logger.info(f"Loading embedding model {settings.embedding_model} (downloads once)...")
    from relay_runtime.platform.embeddings import embed_query_sync

    embed_query_sync("warm up")

    if settings.stt_provider == "whisper":
        logger.info(f"Fetching Whisper model {settings.whisper_model} (first time only)...")
        if platform.system() == "Darwin" and platform.machine() == "arm64":
            from huggingface_hub import snapshot_download

            snapshot_download(settings.whisper_model)
        else:
            from relay_runtime.voice import shared_models

            # Loaded exactly as the calls load it (providers/registry.py), so the first call finds it in memory.
            shared_models.install(settings.whisper_workers, settings.whisper_threads, settings.whisper_beam_size)
            shared_models.shared_whisper_model(
                settings.whisper_model.removeprefix("mlx-community/whisper-"),
                device=settings.whisper_device,
                compute_type=settings.whisper_compute_type,
            )
    if settings.tts_provider == "kokoro":
        logger.info("Fetching Kokoro TTS model (first time only)...")
        from pipecat.services.kokoro.tts import KOKORO_CACHE_DIR, KokoroTTSService

        from relay_runtime.voice import shared_models

        shared_models.install(settings.whisper_workers, settings.whisper_threads, settings.whisper_beam_size)
        try:
            KokoroTTSService(settings=KokoroTTSService.Settings(voice="af_heart"))
        except Exception as e:
            # Pipecat only checks that the files exist; an interrupted download leaves a truncated model.
            logger.warning(f"Kokoro model failed to load ({e}); deleting the cached files and downloading again")
            for file in KOKORO_CACHE_DIR.glob("*"):
                file.unlink()
            shared_models.forget_kokoro()
            KokoroTTSService(settings=KokoroTTSService.Settings(voice="af_heart"))
    logger.info(f"Models ready ({time.monotonic() - started:.0f}s)")
