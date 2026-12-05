"""Build and run one voice session. The same pipeline serves browser WebRTC, carrier media streams and SIP
(ADR-0003): only the transport passed in differs.

    transport.input -> STT -> user aggregator (Silero VAD, turn detection)
        -> AgentBrain (orchestrator) -> TTS -> transport.output -> assistant aggregator
"""

from __future__ import annotations

import asyncio

from loguru import logger
from pipecat.frames.frames import TTSSpeakFrame
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.worker import PipelineParams, PipelineWorker
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import (
    LLMContextAggregatorPair,
    LLMUserAggregatorParams,
)
from pipecat.processors.frame_processor import FrameDirection
from pipecat.transports.base_transport import BaseTransport
from pipecat.workers.runner import WorkerRunner

from relay_runtime.agent.orchestrator import Orchestrator
from relay_runtime.agent.session import Channel
from relay_runtime.api.access import build_session, providers_view
from relay_runtime.config import Settings
from relay_runtime.platform.speech_providers import resolve_speech
from relay_runtime.platform.tenancy import ResolvedAgent
from relay_runtime.providers import build_stt, build_tts
from relay_runtime.providers.registry import speech_label
from relay_runtime.voice.brain import AgentBrain
from relay_runtime.voice.language_switch import base_language, greeting_frames, stt_frame, tts_frame
from relay_runtime.voice.listening import build_vad, mute_strategies, turn_strategies
from relay_runtime.voice.listening import describe as describe_listening
from relay_runtime.voice.observer import StudioObserver

TELEPHONY_SAMPLE_RATE = 8000


async def run_voice_session(
    transport: BaseTransport,
    resolved: ResolvedAgent,
    settings: Settings,
    session_id: str | None,
    channel: Channel,
    caller: str | None = None,
) -> None:
    telephony = channel == "phone"
    definition = resolved.definition
    session = await build_session(resolved, channel, settings, session_id=session_id, caller=caller)
    orchestrator = Orchestrator(session)
    # The agent's Voice tab: a tenant speech provider (key from Secrets) or the platform default.
    speech = await resolve_speech(resolved.workspace_id, definition, settings)
    session.metrics.labels = {"stt": speech_label(speech[0]), "tts": speech_label(speech[1])}
    # Self-hosted services load (and on first use download) models in their constructors: build them in
    # threads so one call starting up never freezes the other sessions on this process.
    stt, tts, vad = await asyncio.gather(
        asyncio.to_thread(build_stt, settings, definition, telephony, speech[0]),
        asyncio.to_thread(build_tts, settings, definition, telephony, speech[1]),
        asyncio.to_thread(build_vad, definition.stt),
    )

    context = LLMContext()
    # Listening settings (agent Voice tab): sensitivity tunes the VAD, and while the agent talks the caller must
    # say `interruptionMinWords` words to interrupt, so background voices don't cut it off.
    strategies = turn_strategies(definition.stt)
    # The agent speaks first: the caller isn't heard until the greeting starts playing (voice/listening.py).
    user_params = LLMUserAggregatorParams(vad_analyzer=vad, user_mute_strategies=mute_strategies())
    if strategies:
        user_params = LLMUserAggregatorParams(
            vad_analyzer=vad, user_turn_strategies=strategies, user_mute_strategies=mute_strategies()
        )
    user_aggregator, assistant_aggregator = LLMContextAggregatorPair(context, user_params=user_params)
    brain = AgentBrain(orchestrator)
    pipeline = Pipeline(
        [
            transport.input(),
            stt,
            user_aggregator,
            brain,
            tts,
            transport.output(),
            assistant_aggregator,
        ]
    )
    params = PipelineParams(enable_metrics=True, enable_usage_metrics=True)
    if telephony:
        params = PipelineParams(
            enable_metrics=True,
            enable_usage_metrics=True,
            audio_in_sample_rate=TELEPHONY_SAMPLE_RATE,
            audio_out_sample_rate=TELEPHONY_SAMPLE_RATE,
        )
    observer = StudioObserver(session, idle=brain.idle)  # speaking events drive the check-ins (voice/idle.py)
    worker = PipelineWorker(pipeline, params=params, observers=[observer], enable_rtvi=False)
    runner = WorkerRunner(handle_sigint=False)
    await runner.add_workers(worker)

    @transport.event_handler("on_client_connected")
    async def on_client_connected(_transport, _client):
        session.started()
        session.publish("providers", providers_view(settings, session, speech))
        session.publish("listening", describe_listening(definition.stt))
        # The greeting is not added to history: the system prompt tells the model it was said, so the
        # conversation sent to the LLM always starts with the caller (required by the Messages API).
        greeting = session.greeting()
        session.publish("agent_text", {"delta": greeting})
        session.publish("agent_turn_done", {"text": greeting, "ms": 0, "greeting": True})
        # Language (agent `languages`): recognise the default language until the caller chooses (Whisper's own
        # language guess is unreliable on a two-word answer; "हिंदी" still comes through as "Hindi"), and say each
        # part of the greeting in its own language's voice. Single-language agents just speak the greeting.
        if session.language_pending or session.language != base_language(definition):
            frames = [stt_frame(session.language)]
            frames += greeting_frames(definition, session.greeting_parts(), speech[1].kind, session.language)
            await worker.queue_frames(frames)
        else:
            await worker.queue_frames([TTSSpeakFrame(greeting)])

    async def on_language(code: str) -> None:
        # Called from the agent's turn (inside the brain), before it says anything in the new language: the voice
        # switch goes straight down to TTS, the recognition switch back up to STT.
        await brain.push_frame(tts_frame(definition, code, speech[1].kind))
        await brain.push_frame(stt_frame(code), FrameDirection.UPSTREAM)

    session.on_language_change(on_language)

    @transport.event_handler("on_client_disconnected")
    async def on_client_disconnected(_transport, _client):
        session.metrics.close()
        session.publish("session_ended", {})
        await runner.cancel()

    logger.info(f"Voice session {session.id} starting on {channel} with {providers_view(settings, session, speech)}")
    await runner.run()
