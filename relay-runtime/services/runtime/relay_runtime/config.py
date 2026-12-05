"""Runtime settings, read once from the environment (and `application/.env`).

Provider selection follows ADR-0002: agent definition > explicit env override > profile default.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

from dotenv import load_dotenv

# services/runtime/relay_runtime/config.py -> application/
APP_ROOT = Path(__file__).resolve().parents[3]
RUNTIME_ROOT = Path(__file__).resolve().parents[1]

load_dotenv(APP_ROOT / ".env", override=False)

PROFILE_DEFAULTS: dict[str, dict[str, str]] = {
    "hosted": {"stt": "deepgram", "tts": "cartesia", "llm": "anthropic"},
    "self-hosted": {"stt": "whisper", "tts": "kokoro", "llm": "openai_compatible"},
}


def _env(name: str, default: str | None = None) -> str | None:
    value = os.getenv(name)
    return value if value not in (None, "") else default


@dataclass(frozen=True)
class Settings:
    profile: str
    stt_provider: str
    tts_provider: str
    llm_provider: str

    # Hosted providers
    anthropic_api_key: str | None
    anthropic_model: str
    anthropic_effort: str
    deepgram_api_key: str | None
    cartesia_api_key: str | None
    elevenlabs_api_key: str | None

    # Self-hosted providers
    openai_compatible_base_url: str
    openai_compatible_api_key: str
    openai_compatible_model: str
    whisper_model: str
    whisper_device: str  # auto (GPU if there is one), cpu or cuda
    whisper_compute_type: str  # default, int8 (CPU), float16 (GPU), ...
    whisper_workers: int  # transcriptions that run at once on the shared model
    whisper_threads: int  # cores each transcription uses (0 = the library default, 4)
    whisper_beam_size: int  # 1 = greedy (fast); faster-whisper's own default is 5

    # Browser calls: STUN/TURN servers for WebRTC, as RTCIceServer JSON: [{"urls": "...", "username"?, "credential"?}]
    ice_servers: list[dict[str, Any]]

    # Telephony
    public_base_url: str | None
    twilio_account_sid: str | None
    twilio_auth_token: str | None
    telnyx_api_key: str | None
    plivo_auth_id: str | None
    plivo_auth_token: str | None

    # Platform: tenants, agents and knowledge live in Postgres (managed by services/registry)
    database_url: str
    session_secret: str
    embedding_model: str
    model_cache_dir: Path
    secrets_key: str
    admin_token: str
    metrics_retention_days: int
    widget_dir: Path
    provider_url_policy: str

    # Paths and server
    schema_file: Path
    host: str
    port: int

    def provider_for(self, kind: str, agent_choice: str | None) -> str:
        """Resolve the provider for `kind` (stt, tts, llm): agent choice wins, then env, then profile."""
        if agent_choice:
            return agent_choice
        return {"stt": self.stt_provider, "tts": self.tts_provider, "llm": self.llm_provider}[kind]


def _ice_servers(raw: str) -> list[dict[str, Any]]:
    """RELAY_ICE_SERVERS: a JSON list like the browser's RTCIceServer, or comma-separated STUN URLs."""
    raw = raw.strip()
    if not raw:
        return []
    if raw.startswith("["):
        servers = json.loads(raw)
        if not isinstance(servers, list) or not all(isinstance(s, dict) and s.get("urls") for s in servers):
            raise ValueError('RELAY_ICE_SERVERS must be a JSON list of {"urls": ..., "username"?, "credential"?}')
        return servers
    return [{"urls": url.strip()} for url in raw.split(",") if url.strip()]


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    profile = _env("RELAY_PROFILE", "hosted")
    if profile not in PROFILE_DEFAULTS:
        raise ValueError(f"RELAY_PROFILE must be one of {sorted(PROFILE_DEFAULTS)}, got {profile!r}")
    defaults = PROFILE_DEFAULTS[profile]
    return Settings(
        profile=profile,
        stt_provider=_env("RELAY_STT_PROVIDER", defaults["stt"]),
        tts_provider=_env("RELAY_TTS_PROVIDER", defaults["tts"]),
        llm_provider=_env("RELAY_LLM_PROVIDER", defaults["llm"]),
        anthropic_api_key=_env("ANTHROPIC_API_KEY"),
        # The design doc picks a Haiku-class model for fast voice turns (section 4).
        anthropic_model=_env("RELAY_ANTHROPIC_MODEL", "claude-haiku-5-5"),
        anthropic_effort=_env("RELAY_ANTHROPIC_EFFORT", "low"),
        deepgram_api_key=_env("DEEPGRAM_API_KEY"),
        cartesia_api_key=_env("CARTESIA_API_KEY"),
        elevenlabs_api_key=_env("ELEVENLABS_API_KEY"),
        openai_compatible_base_url=_env("RELAY_OPENAI_BASE_URL", "http://localhost:11434/v1"),
        openai_compatible_api_key=_env("RELAY_OPENAI_API_KEY", "ollama"),
        # A non-thinking instruct model: "thinking" local models (e.g. qwen3) add tens of seconds per voice turn.
        openai_compatible_model=_env("RELAY_OPENAI_MODEL", "qwen2.5:3b"),
        whisper_model=_env("RELAY_WHISPER_MODEL", "mlx-community/whisper-large-v3-turbo"),
        whisper_device=_env("RELAY_WHISPER_DEVICE", "auto"),
        whisper_compute_type=_env("RELAY_WHISPER_COMPUTE_TYPE", "default"),
        whisper_workers=int(_env("RELAY_WHISPER_WORKERS", "2")),
        whisper_threads=int(_env("RELAY_WHISPER_THREADS", "0")),
        whisper_beam_size=int(_env("RELAY_WHISPER_BEAM_SIZE", "1")),
        ice_servers=_ice_servers(_env("RELAY_ICE_SERVERS", "")),
        public_base_url=_env("RELAY_PUBLIC_BASE_URL"),
        twilio_account_sid=_env("TWILIO_ACCOUNT_SID"),
        twilio_auth_token=_env("TWILIO_AUTH_TOKEN"),
        telnyx_api_key=_env("TELNYX_API_KEY"),
        plivo_auth_id=_env("PLIVO_AUTH_ID"),
        plivo_auth_token=_env("PLIVO_AUTH_TOKEN"),
        database_url=_env("RELAY_DATABASE_URL", "postgres://relay_app:relay_app@127.0.0.1:5433/relay"),
        # Signs session tokens (P3-11). Must be a long random secret outside local development.
        session_secret=_env("RELAY_SESSION_SECRET", "dev-session-secret"),
        embedding_model=_env("RELAY_EMBEDDING_MODEL", "BAAI/bge-small-en-v1.5"),
        # Permanent home for models the runtime downloads itself (not the OS temp folder, which gets cleaned).
        model_cache_dir=Path(_env("RELAY_MODEL_CACHE", str(Path.home() / ".cache" / "relay"))).expanduser(),
        # Decrypts tenant secrets (same key as the registry). Empty = fixed development key.
        secrets_key=_env("RELAY_SECRETS_KEY", ""),
        # Staff token (same as the registry's): guards /admin/* (speech and verification tests).
        admin_token=_env("RELAY_ADMIN_TOKEN", "dev-admin-token"),
        # Monitoring: how long per-turn timings are kept (0 = forever).
        metrics_retention_days=int(_env("RELAY_METRICS_RETENTION_DAYS", "30")),
        # The embeddable widget bundle (pnpm --filter @relay/widget build), served at /widget/relay.js.
        widget_dir=Path(_env("RELAY_WIDGET_DIR", str(APP_ROOT / "packages" / "widget" / "dist"))),
        provider_url_policy=_env("RELAY_PROVIDER_URL_POLICY", "public-and-loopback"),
        schema_file=APP_ROOT / "packages" / "agent-schema" / "agent.schema.json",
        host=_env("RELAY_HOST", "127.0.0.1"),
        port=int(_env("RELAY_PORT", "8765")),
    )
