ARG RELAY_RUNTIME_IMAGE=relay-runtime:local
FROM ${RELAY_RUNTIME_IMAGE}
RUN python -c 'from relay_runtime.platform.speech_providers import SPEECH_KINDS; from relay_runtime.providers.registry import TTS_BUILDERS; assert SPEECH_KINDS.get("deepgram_tts") == "tts" and "deepgram_tts" in TTS_BUILDERS, "Relay base image lacks Deepgram Aura support. Use Relay commit 40292b1 or a newer compatible build."'
COPY --chown=relay:relay gateway.py /app/services/runtime/orchestrator_gateway.py
COPY --chown=relay:relay orchestrator_voice_timing.py /app/services/runtime/orchestrator_voice_timing.py
COPY --chown=relay:relay speech_test.py call_notices.py widget_voice_events.py provider-test.wav /app/services/runtime/
CMD ["python", "-m", "uvicorn", "orchestrator_gateway:app", "--host", "0.0.0.0", "--port", "8765"]
