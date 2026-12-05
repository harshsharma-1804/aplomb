"""Text-to-speech from any OpenAI-compatible speech API (custom speech providers, kind `openai_tts`).

Pipecat's OpenAITTSService only accepts OpenAI's own voice names; self-hosted servers (Kokoro-FastAPI, LocalAI,
openedai-speech, ...) have their own voices (`af_bella`, `hf_alpha`, ...). This subclass sends whatever voice the
agent is set to. The server must answer POST {base_url}/audio/speech with `response_format: "pcm"` as 24 kHz,
16-bit mono PCM, as OpenAI does.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator

from loguru import logger
from pipecat.frames.frames import ErrorFrame, Frame, TTSAudioRawFrame
from pipecat.services.openai.tts import OpenAITTSService
from pipecat.utils.tracing.service_decorators import traced_tts

DEFAULT_VOICE = "alloy"


class OpenAICompatibleTTSService(OpenAITTSService):
    @traced_tts
    async def run_tts(self, text: str, context_id: str) -> AsyncGenerator[Frame, None]:
        voice = self._settings.voice or DEFAULT_VOICE
        params: dict[str, object] = {
            "input": text,
            "model": self._settings.model,
            "voice": voice,
            "response_format": "pcm",
        }
        if self._settings.speed:
            params["speed"] = self._settings.speed
        try:
            async with self._client.audio.speech.with_streaming_response.create(**params) as r:  # type: ignore[arg-type]
                if r.status_code != 200:
                    error = (await r.text())[:300]
                    logger.error(f"{self} speech service answered {r.status_code}: {error}")
                    yield ErrorFrame(error=f"The speech service answered {r.status_code}: {error}")
                    return
                await self.start_tts_usage_metrics(text)
                async for chunk in r.iter_bytes(self.chunk_size):
                    if chunk:
                        await self.stop_ttfb_metrics()
                        yield TTSAudioRawFrame(chunk, self.sample_rate, 1, context_id=context_id)
        except Exception as e:  # noqa: BLE001 - a broken custom server must not crash the call
            logger.error(f"{self} speech service error: {e}")
            yield ErrorFrame(error=f"The speech service could not be reached: {e}")
