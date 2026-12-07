"""Staff tools for speech providers: check a provider works, list its voices, speak a preview.

Hosted services are called over HTTPS with the provider's key; Kokoro runs here, on this machine. Used by the
console (through the registry) on Tenant settings > Speech providers and the agent's Voice tab.
"""

from __future__ import annotations

import asyncio
import io
import time
import wave
from pathlib import Path
from typing import Any

import httpx

from relay_runtime.platform.speech_providers import CUSTOM_KINDS, LOCAL_KINDS, SPEECH_KINDS, SpeechChoice
from relay_runtime.voice.pronunciations import apply_rules, compile_rules

CARTESIA = "https://api.cartesia.ai"
CARTESIA_VERSION = "2025-04-16"
ELEVENLABS = "https://api.elevenlabs.io"
DEEPGRAM = "https://api.deepgram.com"
CARTESIA_VOICES_VERSION = "2026-08-14"  # the voice list with gender, accents and a tagline
TIMEOUT = httpx.Timeout(20.0, connect=8.0)
MAX_VOICES = 1000

KOKORO_DIR = Path.home() / ".cache" / "pipecat" / "kokoro-onnx"
KOKORO_LANGUAGES = {
    "a": "en-us",
    "b": "en-gb",
    "e": "es",
    "f": "fr-fr",
    "h": "hi",
    "i": "it",
    "j": "ja",
    "p": "pt-br",
    "z": "cmn",
}
KOKORO_ACCENTS = {
    "a": "American",
    "b": "British",
    "e": "Spanish",
    "f": "French",
    "h": "Hindi",
    "i": "Italian",
    "j": "Japanese",
    "p": "Portuguese",
    "z": "Mandarin",
}


class SpeechAdminError(RuntimeError):
    """A problem to show the user (bad key, unknown voice, service down)."""


def _need_key(choice: SpeechChoice) -> str:
    if not choice.api_key:
        where = "its secret in Tenant settings" if choice.label else f"the {choice.kind.upper()}_API_KEY in .env"
        raise SpeechAdminError(f"No API key for {choice.label or choice.kind}: set {where}")
    return choice.api_key


def _http_error(service: str, r: httpx.Response) -> SpeechAdminError:
    detail = r.text[:200].strip()
    if r.status_code in (401, 403):
        return SpeechAdminError(f"{service} rejected the API key ({r.status_code})")
    return SpeechAdminError(f"{service} answered {r.status_code}: {detail}")


# -- Kokoro (local) ---------------------------------------------------------------------------------------
def _kokoro_files() -> tuple[Path, Path]:
    return KOKORO_DIR / "kokoro-v1.0.onnx", KOKORO_DIR / "voices-v1.0.bin"


# -- Voice details ---------------------------------------------------------------------------------------
# Every provider's voices come back in one shape, so the console can filter them the same way:
# {id, name, tagline, description, gender (female | male | neutral | ""), languages (codes), accents, tags, owned}
GENDERS = {
    "female": "female",
    "feminine": "female",
    "woman": "female",
    "male": "male",
    "masculine": "male",
    "man": "male",
    "neutral": "neutral",
    "gender_neutral": "neutral",
    "non-binary": "neutral",
    "nonbinary": "neutral",
}


def _label(value: Any) -> str:
    """'general-american' -> 'General American'."""
    text = str(value or "").replace("_", " ").replace("-", " ").strip()
    return " ".join(w if w.isupper() else w.capitalize() for w in text.split())


def _language(code: Any) -> str:
    base = str(code or "").strip().replace("_", "-").split("-")[0].lower()
    return {"cmn": "zh"}.get(base, base)


def _unique(values: Any) -> list[str]:
    seen: dict[str, None] = {}
    for v in values:
        if v:
            seen.setdefault(str(v), None)
    return list(seen)


def _voice(
    voice_id: Any,
    name: Any = None,
    *,
    tagline: Any = "",
    description: Any = "",
    gender: Any = "",
    languages: Any = (),
    accents: Any = (),
    tags: Any = (),
    owned: bool = False,
) -> dict[str, Any]:
    return {
        "id": str(voice_id),
        "name": str(name or voice_id),
        "tagline": str(tagline or "").strip()[:1].upper() + str(tagline or "").strip()[1:],
        "description": str(description or "").strip(),
        "gender": GENDERS.get(str(gender or "").strip().lower(), ""),
        "languages": _unique(_language(c) for c in languages),
        "accents": _unique(_label(a) for a in accents),
        "tags": _unique(_label(t) for t in tags),
        "owned": owned,
    }


def kokoro_voice_names() -> list[str]:
    import numpy as np

    _, voices = _kokoro_files()
    if not voices.exists():
        raise SpeechAdminError("Kokoro isn't downloaded yet: run `make models` (about 340 MB)")
    with np.load(voices) as data:
        return sorted(data.files)


def _kokoro() -> Any:
    """The same Kokoro the calls use (voice/shared_models.py): previews don't load a second copy."""
    from relay_runtime.voice.shared_models import shared_kokoro

    model, voices = _kokoro_files()
    if not model.exists() or not voices.exists():
        raise SpeechAdminError("Kokoro isn't downloaded yet: run `make models` (about 340 MB)")
    return shared_kokoro(str(model), str(voices))


def _kokoro_wav(text: str, voice: str, speed: float) -> bytes:
    import numpy as np

    kokoro = _kokoro()
    if voice not in kokoro.get_voices():
        raise SpeechAdminError(f"Kokoro has no voice {voice!r}")
    samples, rate = kokoro.create(text, voice=voice, speed=speed, lang=KOKORO_LANGUAGES.get(voice[:1], "en-us"))
    pcm = (np.clip(samples, -1, 1) * 32767).astype(np.int16).tobytes()
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm)
    return out.getvalue()


# -- Custom (OpenAI-compatible) ----------------------------------------------------------------------------
# OpenAI's standard voices; many compatible servers accept them too. Servers that list their own voices at
# GET {base}/audio/voices (Kokoro-FastAPI, openedai-speech, ...) are asked first.
OPENAI_VOICES = ["alloy", "ash", "ballad", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer", "verse"]


def _custom_headers(choice: SpeechChoice) -> dict[str, str]:
    return {"Authorization": f"Bearer {choice.api_key}"} if choice.api_key else {}


def _custom_url(choice: SpeechChoice, path: str) -> str:
    if not choice.base_url:
        raise SpeechAdminError("This custom provider has no base URL")
    return f"{choice.base_url.rstrip('/')}/{path.lstrip('/')}"


async def _custom_test(choice: SpeechChoice, http: httpx.AsyncClient) -> str:
    r = await http.get(_custom_url(choice, "models"), headers=_custom_headers(choice))
    if r.status_code == 404:
        return "The server answers (it doesn't list models; check the model name with a preview)"
    if r.status_code >= 400:
        raise _http_error(choice.label or "The server", r)
    try:
        ids = [m.get("id") for m in r.json().get("data", []) if isinstance(m, dict)]
    except ValueError:
        ids = []
    if ids and choice.model and choice.model not in ids:
        return f"Reachable, but model {choice.model!r} isn't in its list ({', '.join(map(str, ids[:5]))}…)"
    return f"Reachable; model {choice.model} is available" if ids else "Reachable"


async def _custom_voices(choice: SpeechChoice) -> list[dict[str, Any]]:
    async with httpx.AsyncClient(timeout=TIMEOUT) as http:
        try:
            r = await http.get(_custom_url(choice, "audio/voices"), headers=_custom_headers(choice))
            if r.status_code < 400:
                body = r.json()
                items = body.get("voices", body.get("data", [])) if isinstance(body, dict) else body
                found = [
                    _voice(v, v)
                    if isinstance(v, str)
                    else _voice(
                        v.get("id") or v.get("voice_id") or v.get("name"),
                        v.get("name") or v.get("id"),
                        description=v.get("description"),
                        gender=v.get("gender"),
                        languages=v.get("languages") or [v.get("language")],
                        accents=[v.get("accent")],
                        tags=v.get("tags") or [],
                    )
                    for v in items or []
                    if isinstance(v, str) or v.get("id") or v.get("voice_id") or v.get("name")
                ]
                if found:
                    return found
        except (httpx.HTTPError, ValueError):
            pass
    return [_voice(v, v.capitalize(), description="OpenAI standard voice") for v in OPENAI_VOICES]


async def _custom_preview(choice: SpeechChoice, text: str, voice: str | None, rate: float) -> tuple[bytes, str]:
    async with httpx.AsyncClient(timeout=TIMEOUT) as http:
        r = await http.post(
            _custom_url(choice, "audio/speech"),
            json={
                "model": choice.model,
                "input": text,
                "voice": voice or "alloy",
                "response_format": "wav",
                "speed": min(max(rate, 0.25), 4.0),
            },
            headers=_custom_headers(choice),
        )
    if r.status_code >= 400:
        raise _http_error(choice.label or "The speech server", r)
    return r.content, r.headers.get("content-type", "audio/wav").split(";")[0]


# -- Test ------------------------------------------------------------------------------------------------
async def test(choice: SpeechChoice) -> dict[str, Any]:
    started = time.monotonic()

    def done(**extra: Any) -> dict[str, Any]:
        return {"ok": True, "latencyMs": int((time.monotonic() - started) * 1000), **extra}

    try:
        if choice.kind == "kokoro":
            names = await asyncio.to_thread(kokoro_voice_names)
            return done(note=f"Runs on the voice runtime: {len(names)} voices available")
        if choice.kind == "whisper":
            return done(note="Runs on the voice runtime; the model downloads on first use (make models)")
        if choice.kind in CUSTOM_KINDS:
            async with httpx.AsyncClient(timeout=TIMEOUT) as http:
                return done(note=await _custom_test(choice, http))
        key = _need_key(choice)
        async with httpx.AsyncClient(timeout=TIMEOUT) as http:
            if choice.kind in ("deepgram", "deepgram_tts"):
                r = await http.get(f"{DEEPGRAM}/v1/projects", headers={"Authorization": f"Token {key}"})
                service = "Deepgram"
            elif choice.kind == "cartesia":
                r = await http.get(
                    f"{CARTESIA}/voices",
                    params={"limit": 1},
                    headers={"X-API-Key": key, "Cartesia-Version": CARTESIA_VERSION},
                )
                service = "Cartesia"
            else:
                r = await http.get(f"{ELEVENLABS}/v1/voices", headers={"xi-api-key": key})
                service = "ElevenLabs"
        if r.status_code >= 400:
            raise _http_error(service, r)
        return done(note=f"{service} accepted the key")
    except SpeechAdminError as e:
        return {"ok": False, "latencyMs": int((time.monotonic() - started) * 1000), "error": str(e)}
    except httpx.HTTPError as e:
        return {
            "ok": False,
            "latencyMs": int((time.monotonic() - started) * 1000),
            "error": f"Could not reach the service: {e}",
        }


# -- Deepgram Aura ----------------------------------------------------------------------------------------
# Used when Deepgram's model list can't be read; the voice id is also the model (aura-2-<name>-<language>).
DEEPGRAM_VOICES = [
    ("aura-2-thalia-en", "Thalia", "American English, feminine"),
    ("aura-2-andromeda-en", "Andromeda", "American English, feminine"),
    ("aura-2-helena-en", "Helena", "American English, feminine"),
    ("aura-2-asteria-en", "Asteria", "American English, feminine"),
    ("aura-2-luna-en", "Luna", "American English, feminine"),
    ("aura-2-apollo-en", "Apollo", "American English, masculine"),
    ("aura-2-arcas-en", "Arcas", "American English, masculine"),
    ("aura-2-orion-en", "Orion", "American English, masculine"),
    ("aura-2-draco-en", "Draco", "British English, masculine"),
    ("aura-2-pandora-en", "Pandora", "British English, feminine"),
    ("aura-2-celeste-es", "Celeste", "Spanish, feminine"),
    ("aura-2-nestor-es", "Nestor", "Spanish, masculine"),
]


async def _deepgram_voices(key: str, http: httpx.AsyncClient) -> list[dict[str, Any]]:
    r = await http.get(f"{DEEPGRAM}/v1/models", headers={"Authorization": f"Token {key}"})
    if r.status_code in (401, 403):
        raise _http_error("Deepgram", r)
    found: list[dict[str, Any]] = []
    if r.status_code < 400:
        try:
            for m in r.json().get("tts", []):
                voice_id = m.get("canonical_name")
                if not voice_id or not str(m.get("architecture", "")).startswith("aura"):
                    continue
                meta = m.get("metadata") or {}
                tags = [str(t) for t in meta.get("tags") or []]
                gender = next((t for t in tags if t in ("feminine", "masculine")), "")
                found.append(
                    _voice(
                        voice_id,
                        str(m.get("name", voice_id)).capitalize(),
                        gender=gender,
                        languages=m.get("languages") or [],
                        accents=[meta.get("accent")],
                        tags=[meta.get("age"), *(t for t in tags if t != gender), *(meta.get("use_cases") or [])],
                    )
                )
        except (ValueError, AttributeError, TypeError):
            found = []
    if found:
        unique: dict[str, dict[str, Any]] = {}
        for v in found:  # Deepgram lists each voice once per version: keep the first
            unique.setdefault(v["id"], v)
        return sorted(unique.values(), key=lambda v: (not v["id"].startswith("aura-2"), v["id"]))
    voices = []
    for voice_id, name, description in DEEPGRAM_VOICES:
        language, gender = description.split(", ")
        accent = language.removesuffix(" English") if language.endswith(" English") else ""
        voices.append(_voice(voice_id, name, gender=gender, languages=[voice_id.rsplit("-", 1)[-1]], accents=[accent]))
    return voices


def _cartesia_voice(v: dict[str, Any]) -> dict[str, Any]:
    accents = [a for a in v.get("accents") or [] if isinstance(a, dict)]
    return _voice(
        v["id"],
        v.get("name"),
        tagline=v.get("tagline"),
        description=v.get("description"),
        gender=v.get("gender"),
        languages=[*(a.get("locale") for a in accents), v.get("language")],
        accents=[a.get("accent") for a in accents],
        tags=["Pro"] if v.get("is_pro") else [],
        owned=bool(v.get("is_owner")),
    )


async def _cartesia_voices(key: str, http: httpx.AsyncClient) -> list[dict[str, Any]]:
    """Every voice the key can use, a page of 100 at a time. Falls back to the older, single-page list."""
    found: list[dict[str, Any]] = []
    params: dict[str, Any] = {"limit": 100}
    headers = {"Authorization": f"Bearer {key}", "Cartesia-Version": CARTESIA_VOICES_VERSION}
    try:
        while len(found) < MAX_VOICES:
            r = await http.get(f"{CARTESIA}/voices", params=params, headers=headers)
            if r.status_code >= 400:  # on the first page, the older request below reports a bad key
                break
            body = r.json()
            items = [v for v in body.get("data") or [] if isinstance(v, dict) and v.get("id")]
            found.extend(_cartesia_voice(v) for v in items)
            if not body.get("has_more") or not items:
                break
            params = {"limit": 100, "starting_after": items[-1]["id"]}
    except (httpx.HTTPError, ValueError, AttributeError):
        pass  # keep the pages already read
    if found:
        return found[:MAX_VOICES]
    r = await http.get(
        f"{CARTESIA}/voices",
        params={"limit": 100},
        headers={"X-API-Key": key, "Cartesia-Version": CARTESIA_VERSION},
    )
    if r.status_code >= 400:
        raise _http_error("Cartesia", r)
    body = r.json()
    items = body.get("data", []) if isinstance(body, dict) else body
    return [_cartesia_voice(v) for v in items if isinstance(v, dict) and v.get("id")]


def _elevenlabs_voice(v: dict[str, Any]) -> dict[str, Any]:
    labels = v.get("labels") or {}
    verified = [x for x in v.get("verified_languages") or [] if isinstance(x, dict)]
    return _voice(
        v["voice_id"],
        v.get("name"),
        tagline=labels.get("description") or labels.get("descriptive"),
        description=v.get("description"),
        gender=labels.get("gender"),
        languages=[*(x.get("language") for x in verified), labels.get("language")],
        accents=[labels.get("accent"), *(x.get("accent") for x in verified)],
        tags=[labels.get("age"), labels.get("use_case"), v.get("category") if v.get("category") != "premade" else None],
        owned=v.get("category") in ("cloned", "generated", "professional"),
    )


# -- Voices ----------------------------------------------------------------------------------------------
async def voices(choice: SpeechChoice) -> list[dict[str, Any]]:
    if SPEECH_KINDS.get(choice.kind) != "tts":
        raise SpeechAdminError(f"{choice.kind} is speech-to-text: it has no voices")
    if choice.kind in CUSTOM_KINDS:
        return await _custom_voices(choice)
    if choice.kind == "kokoro":
        names = await asyncio.to_thread(kokoro_voice_names)
        return [
            _voice(
                n,
                n.split("_", 1)[-1].capitalize(),
                gender="female" if n[1:2] == "f" else "male",
                languages=[KOKORO_LANGUAGES.get(n[:1], "")],
                accents=[KOKORO_ACCENTS.get(n[:1], "")],
            )
            for n in names
        ]
    key = _need_key(choice)
    async with httpx.AsyncClient(timeout=TIMEOUT) as http:
        if choice.kind == "deepgram_tts":
            return await _deepgram_voices(key, http)
        if choice.kind == "cartesia":
            return await _cartesia_voices(key, http)
        r = await http.get(f"{ELEVENLABS}/v1/voices", headers={"xi-api-key": key})
        if r.status_code >= 400:
            raise _http_error("ElevenLabs", r)
        return [_elevenlabs_voice(v) for v in r.json().get("voices", []) if isinstance(v, dict) and v.get("voice_id")]


# -- Preview ---------------------------------------------------------------------------------------------
async def preview(
    choice: SpeechChoice,
    text: str,
    voice: str | None,
    rate: float = 1.0,
    language: str | None = None,
    pronunciations: list[dict[str, str]] | None = None,
) -> tuple[bytes, str]:
    """Speak `text` with this voice; returns (audio, content type)."""
    if SPEECH_KINDS.get(choice.kind) != "tts":
        raise SpeechAdminError(f"{choice.kind} is speech-to-text: it can't speak")
    text = apply_rules(text, compile_rules(pronunciations or []))
    if choice.kind == "kokoro":
        audio = await asyncio.to_thread(_kokoro_wav, text, voice or "af_heart", min(max(rate, 0.5), 2.0))
        return audio, "audio/wav"
    if choice.kind in CUSTOM_KINDS:
        return await _custom_preview(choice, text, voice, rate)
    if not voice:
        raise SpeechAdminError("Choose a voice first")
    key = _need_key(choice)
    async with httpx.AsyncClient(timeout=TIMEOUT) as http:
        if choice.kind == "cartesia":
            body: dict[str, Any] = {
                "model_id": choice.model or "sonic-3.6",
                "transcript": text,
                "voice": {"mode": "id", "id": voice},
                "output_format": {"container": "wav", "encoding": "pcm_s16le", "sample_rate": 24000},
                "language": (language or "en")[:2],
            }
            if rate != 1.0:
                body["generation_config"] = {"speed": min(max(rate, 0.6), 1.5)}
            r = await http.post(
                f"{CARTESIA}/tts/bytes", json=body, headers={"X-API-Key": key, "Cartesia-Version": CARTESIA_VERSION}
            )
            if r.status_code >= 400:
                raise _http_error("Cartesia", r)
            return r.content, "audio/wav"
        if choice.kind == "deepgram_tts":
            params: dict[str, Any] = {"model": voice, "encoding": "linear16", "container": "wav", "sample_rate": 24000}
            if rate != 1.0:
                params["speed"] = min(max(rate, 0.7), 1.5)
            r = await http.post(
                f"{DEEPGRAM}/v1/speak", params=params, json={"text": text}, headers={"Authorization": f"Token {key}"}
            )
            if r.status_code >= 400:
                raise _http_error("Deepgram", r)
            return r.content, "audio/wav"
        r = await http.post(
            f"{ELEVENLABS}/v1/text-to-speech/{voice}",
            params={"output_format": "mp3_44100_128"},
            json={
                "text": text,
                "model_id": choice.model or "eleven_flash_v2_5",
                "voice_settings": {"speed": min(max(rate, 0.7), 1.2)},
            },
            headers={"xi-api-key": key},
        )
        if r.status_code >= 400:
            raise _http_error("ElevenLabs", r)
        return r.content, "audio/mpeg"


__all__ = ["LOCAL_KINDS", "SpeechAdminError", "preview", "test", "voices"]
