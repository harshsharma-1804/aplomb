"""One copy of each self-hosted speech model per server, shared by every call.

Pipecat's Whisper and Kokoro services load their model in their constructors, and the runtime builds new services
for every call. Left alone, each call holds its own copy (about 0.3-1.6 GB for Whisper, 0.35 GB for Kokoro) and
waits seconds for it to load before the greeting. `install()` points the two services at the caches below, so the
first call (or the start-up warm-up) loads a model and every later call reuses it.

Sharing is safe: faster-whisper (CTranslate2) and Kokoro (ONNX Runtime) both accept calls from several threads.
Whisper gets `RELAY_WHISPER_WORKERS` workers, so that many transcriptions run at once (each worker adds memory);
more callers than that queue for a moment. `RELAY_WHISPER_THREADS` sets the cores each one uses (0 = the library's
default of 4), and `RELAY_WHISPER_BEAM_SIZE` the search width: Pipecat leaves faster-whisper's default of 5
candidates, several times slower than 1 (greedy, what real-time systems use) for a small gain in accuracy.

The cache is keyed by everything that makes models differ (file, device, precision), so different agents can still
use different Whisper sizes.
"""

from __future__ import annotations

import threading
from typing import Any

_lock = threading.Lock()
_whisper: dict[tuple[Any, ...], Any] = {}
_kokoro: dict[tuple[str, str], Any] = {}
_installed = False

WHISPER_WORKERS = 2  # these three are replaced from settings by install()
WHISPER_THREADS = 0
WHISPER_BEAM_SIZE = 1


class _Whisper:
    """A shared WhisperModel whose transcribe() uses the server's beam size unless the caller sets one."""

    def __init__(self, model: Any) -> None:
        self._model = model

    def transcribe(self, *args: Any, **kwargs: Any) -> Any:
        kwargs.setdefault("beam_size", WHISPER_BEAM_SIZE)
        return self._model.transcribe(*args, **kwargs)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._model, name)


def shared_whisper_model(model_size_or_path: str, *args: Any, **kwargs: Any) -> Any:
    """Stands in for faster_whisper.WhisperModel inside Pipecat's Whisper service."""
    from faster_whisper import WhisperModel

    kwargs.setdefault("num_workers", WHISPER_WORKERS)
    if WHISPER_THREADS > 0:
        kwargs.setdefault("cpu_threads", WHISPER_THREADS)
    key = (model_size_or_path, args, tuple(sorted(kwargs.items())))
    with _lock:
        model = _whisper.get(key)
        if model is None:
            model = _Whisper(WhisperModel(model_size_or_path, *args, **kwargs))
            _whisper[key] = model
        return model


def shared_kokoro(model_path: str, voices_path: str, *args: Any, **kwargs: Any) -> Any:
    """Stands in for kokoro_onnx.Kokoro inside Pipecat's Kokoro service."""
    from kokoro_onnx import Kokoro

    key = (model_path, voices_path)
    with _lock:
        model = _kokoro.get(key)
        if model is None:
            model = Kokoro(model_path, voices_path, *args, **kwargs)
            _kokoro[key] = model
        return model


def forget_kokoro() -> None:
    """After a broken download is replaced (providers/warmup.py)."""
    with _lock:
        _kokoro.clear()


def install(whisper_workers: int = 2, whisper_threads: int = 0, whisper_beam_size: int = 1) -> None:
    """Point Pipecat's Whisper and Kokoro services at the shared models (idempotent)."""
    global _installed, WHISPER_WORKERS, WHISPER_THREADS, WHISPER_BEAM_SIZE
    WHISPER_WORKERS = max(1, whisper_workers)
    WHISPER_THREADS = max(0, whisper_threads)
    WHISPER_BEAM_SIZE = max(1, whisper_beam_size)
    if _installed:
        return
    try:
        import pipecat.services.whisper.stt as whisper_stt

        whisper_stt.WhisperModel = shared_whisper_model
    except ImportError:  # Whisper not installed in this environment
        pass
    try:
        import pipecat.services.kokoro.tts as kokoro_tts

        kokoro_tts.Kokoro = shared_kokoro
    except ImportError:
        pass
    _installed = True


def loaded() -> dict[str, int]:
    """For the health endpoint and tests: how many distinct models are in memory."""
    with _lock:
        return {"whisper": len(_whisper), "kokoro": len(_kokoro)}
