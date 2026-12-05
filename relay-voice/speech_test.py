"""Provider probes initiated by Orchestrator with the current form values."""

from __future__ import annotations

import asyncio
import io
from pathlib import Path

import httpx

from relay_runtime.config import get_settings
from relay_runtime.platform import speech_admin
from relay_runtime.platform.speech_providers import SPEECH_KINDS, SpeechChoice
from relay_runtime.voice.shared_models import shared_whisper_model

TEST_TEXT = "Provider connection test."
TEST_AUDIO = Path(__file__).with_name("provider-test.wav")


def _whisper(choice: SpeechChoice, audio: bytes) -> str:
    settings = get_settings()
    model = shared_whisper_model(
        choice.model.removeprefix("mlx-community/whisper-"),
        device=settings.whisper_device,
        compute_type=settings.whisper_compute_type,
    )
    segments, _ = model.transcribe(io.BytesIO(audio), language="en")
    return " ".join(segment.text for segment in segments).strip()


async def _transcribe(choice: SpeechChoice) -> str:
    audio = TEST_AUDIO.read_bytes()
    if choice.kind == "whisper":
        return await asyncio.to_thread(_whisper, choice, audio)
    async with httpx.AsyncClient(timeout=httpx.Timeout(15, connect=7)) as client:
        if choice.kind == "deepgram":
            response = await client.post(
                f"{speech_admin.DEEPGRAM}/v1/listen",
                params={"model": choice.model},
                headers={"Authorization": f"Token {choice.api_key}", "Content-Type": "audio/wav"},
                content=audio,
            )
        else:
            response = await client.post(
                f"{choice.base_url.rstrip('/')}/audio/transcriptions",
                headers={"Authorization": f"Bearer {choice.api_key}"} if choice.api_key else {},
                data={"model": choice.model},
                files={"file": ("provider-test.wav", audio, "audio/wav")},
            )
        response.raise_for_status()
        payload = response.json()
        if choice.kind == "deepgram":
            return payload["results"]["channels"][0]["alternatives"][0]["transcript"]
        return payload["text"]


async def test_provider(choice: SpeechChoice, service: str, voice: str | None) -> dict:
    supported_service = SPEECH_KINDS.get(choice.kind)
    if supported_service is None:
        return {"ok": False, "message": "This Relay runtime does not support the selected speech driver. Update the Relay image."}
    if supported_service != service:
        return {"ok": False, "message": "The driver does not match the speech provider type."}
    try:
        async with asyncio.timeout(30):
            if service == "stt":
                transcript = await _transcribe(choice)
                if isinstance(transcript, str) and transcript.strip():
                    return {"ok": True, "message": "The configured model transcribed the sample."}
                return {"ok": False, "message": "The model returned no words for the test audio."}
            if choice.kind == "deepgram_tts":
                voice = voice or choice.model
            if not voice and choice.kind in ("cartesia", "elevenlabs"):
                return {"ok": False, "message": "Enter a test voice ID for this provider."}
            audio, media_type = await speech_admin.preview(choice, TEST_TEXT, voice)
            if not media_type.startswith("audio/") or len(audio) < 44:
                return {"ok": False, "message": "The configured model did not return usable audio."}
            return {"ok": True, "message": "The configured voice synthesized the sample."}
    except httpx.HTTPStatusError as error:
        status = error.response.status_code
        return {"ok": False, "message": f"The speech provider returned HTTP {status}."}
    except (TimeoutError, httpx.TimeoutException):
        return {"ok": False, "message": "The speech provider test timed out."}
    except speech_admin.SpeechAdminError:
        return {"ok": False, "message": "Synthesis failed. Check the provider credentials, model, and voice."}
    except Exception:
        return {"ok": False, "message": "Speech test failed. Check the provider settings and model availability."}
