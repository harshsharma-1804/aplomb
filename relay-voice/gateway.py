"""WebRTC entry point for the Relay runtime when Orchestrator owns agent configuration."""

from __future__ import annotations

import asyncio
import os
import secrets
from collections.abc import Awaitable, Callable
from contextlib import asynccontextmanager, suppress
from typing import Literal

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException, Response
from loguru import logger
from pipecat.frames.frames import (
    Frame,
    LLMContextFrame,
    LLMFullResponseEndFrame,
    LLMFullResponseStartFrame,
    LLMTextFrame,
    ManuallySwitchServiceFrame,
    TTSSpeakFrame,
)
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.service_switcher import ServiceSwitcher
from pipecat.pipeline.worker import PipelineParams, PipelineWorker
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import LLMContextAggregatorPair, LLMUserAggregatorParams
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.runner.types import SmallWebRTCRunnerArguments
from pipecat.runner.utils import create_transport
from pipecat.transports.base_transport import TransportParams
from pipecat.transports.smallwebrtc.connection import SmallWebRTCConnection
from pipecat.transports.smallwebrtc.request_handler import SmallWebRTCRequest
from pipecat.turns.user_stop import SpeechTimeoutUserTurnStopStrategy
from pipecat.turns.user_turn_strategies import UserTurnStrategies, default_user_turn_stop_strategies
from pipecat.workers.runner import WorkerRunner
from pydantic import BaseModel, Field, SecretStr

from call_notices import CallNotices, last_question
from orchestrator_voice_timing import VoiceTimingObserver
from speech_test import test_provider
from widget_voice_events import WidgetVoiceEvents

from relay_runtime.agent.definition import AgentDefinition, Idle, Waiting
from relay_runtime.api.webrtc import handler
from relay_runtime.config import get_settings
from relay_runtime.platform import speech_admin
from relay_runtime.platform.speech_providers import SpeechChoice
from relay_runtime.providers import build_stt, build_tts
from relay_runtime.voice.listening import build_vad, mute_strategies, turn_strategies

TOKEN = os.environ.get("ORCH_RELAY_TOKEN", "")
GATEWAY = os.environ.get("ORCH_GATEWAY_URL", "http://127.0.0.1:3002").rstrip("/")
active: dict[str, SmallWebRTCConnection] = {}
tasks: set[asyncio.Task] = set()


class SpeechProvider(BaseModel):
    kind: str
    model: str
    label: str
    base_url: str | None = None
    api_key: SecretStr | None = None

    def choice(self) -> SpeechChoice:
        return SpeechChoice(
            kind=self.kind, model=self.model, label=self.label, base_url=self.base_url,
            api_key=self.api_key.get_secret_value() if self.api_key else None,
        )


class SpeechSettings(BaseModel):
    stt: SpeechProvider
    tts: SpeechProvider
    voice: str
    language: str = "en"
    recognition_locale: str | None = None
    keywords: list[str] = Field(default_factory=list, max_length=100)
    rate: float = Field(default=1, ge=0.5, le=2)
    listening: dict = Field(default_factory=dict)
    waiting: Waiting = Field(default_factory=lambda: Waiting(enabled=False))
    idle: Idle = Field(default_factory=lambda: Idle(enabled=False))
    pronunciations: list[dict[str, str]] = Field(default_factory=list, max_length=100)


class SpeechPreview(BaseModel):
    provider: SpeechProvider
    text: str = Field(min_length=1, max_length=500)
    voice: str = Field(min_length=1, max_length=150)
    language: str = Field(default="en", max_length=24)
    rate: float = Field(default=1, ge=0.5, le=2)
    pronunciations: list[dict[str, str]] = Field(default_factory=list, max_length=100)


class SpeechTest(BaseModel):
    service: Literal["stt", "tts"]
    provider: SpeechProvider
    voice: str | None = Field(default=None, max_length=150)


class Offer(BaseModel):
    session_id: str = Field(pattern=r"^[\w-]{32}$")
    type: str
    sdp: str = Field(min_length=10, max_length=75000)
    welcome: str = Field(max_length=1500)
    name: str = Field(max_length=100)
    speech: SpeechSettings
    widget_events: bool = False
    intake: bool = False
    # The agent asks which language to continue in (the opening ends with the question): the speech settings of
    # each language it can speak, so the call can switch to the caller's choice.
    ask_language: bool = False
    languages: dict[str, SpeechSettings] = Field(default_factory=dict, max_length=15)


DEFAULT_PAUSE_S = 1.2  # how long a caller may pause between sentences and still be in the same turn
# While the caller answers verification questions: policy and phone numbers are read out in groups ("99 88 … 77 66"),
# with longer breaks between them than between sentences.
VERIFICATION_PAUSE_S = 2.0


class CallerPause(SpeechTimeoutUserTurnStopStrategy):
    """Pipecat's speech-timeout stop strategy, with a pause that lengthens while verification questions are asked.
    Pipecat reads the pause each time the caller stops talking, so a change applies from their next pause."""

    def __init__(self, pause_s: float):
        super().__init__(user_speech_timeout=pause_s)
        self.normal_s = pause_s

    def verifying(self, active: bool) -> None:
        self._user_speech_timeout = max(self.normal_s, VERIFICATION_PAUSE_S) if active else self.normal_s


def caller_turns(stt, pause_ms: object) -> tuple[UserTurnStrategies, CallerPause]:
    """When the caller's turn ends: once the smart-turn model hears a finished thought *and* the caller has been
    silent for the pause (Listening → Wait after the caller pauses). Talking again inside it clears both, so
    sentences said with short pauses between them reach the agent as one message, not the first one alone."""
    pause_s = min(max(pause_ms / 1000, 0.3), 5.0) if isinstance(pause_ms, (int, float)) else DEFAULT_PAUSE_S
    pause = CallerPause(pause_s)
    stop = [*default_user_turn_stop_strategies(), pause]
    interruption = turn_strategies(stt)  # the agent's interruption rule: how a turn starts while it talks
    strategies = UserTurnStrategies(start=interruption.start, stop=stop) if interruption else UserTurnStrategies(stop=stop)
    return strategies, pause


def authenticate(authorization: str = Header(default="")):
    if len(TOKEN) < 32 or not secrets.compare_digest(authorization.encode(), f"Bearer {TOKEN}".encode()):
        raise HTTPException(401, "Orchestrator authentication required")


class GatewayBrain(FrameProcessor):
    """The gateway owns model, knowledge and tools. This processor handles the live media turns."""

    def __init__(
        self, client: httpx.AsyncClient, session_id: str, timing: VoiceTimingObserver,
        speech: SpeechSettings, widget: WidgetVoiceEvents | None, intake: bool, pause: CallerPause, welcome: str = "",
        ask_language: bool = False,
    ):
        super().__init__()
        self.pause = pause
        pause.verifying(intake)
        self.client = client
        self.path = f"/__ai/agents/internal/voice/{session_id}/turn"
        self.timing = timing
        self.widget = widget
        self.intake_pending = intake
        self.notices = CallNotices(speech.language, speech.waiting, speech.idle, self.notice)
        self.notices.ask_holding = self.holding_line
        # The caller's first answer is to the language question, when the agent asks one (see choose_language).
        self.language_pending = ask_language
        self.switch_language: Callable[[str], Awaitable[None]] | None = None
        if intake or ask_language:  # the opening ends with a question: asked again if the caller goes quiet
            self.notices.question = last_question(welcome)

    async def notice(self, text: str):
        await self.push_frame(TTSSpeakFrame(text, append_to_context=False))

    async def holding_line(self, stage: str) -> dict:
        """What Orchestrator says about the slow answer under way, for a holding line (see CallNotices.hold)."""
        response = await self.client.post(self.path.removesuffix("/turn") + "/holding", json={"stage": stage})
        response.raise_for_status()
        return response.json()

    async def choose_language(self, frame: LLMContextFrame, answer: str) -> bool:
        """The caller answered the language question: switch the call to the language Orchestrator recognised and say
        the opening in it ("Great, let's continue in Bengali." with the disclosures, greeting and first intake
        question). False when what they said still needs an answer (a question instead of a choice): it is then
        answered as a turn, after the opening."""
        self.language_pending = False
        self.notices.begin_turn()
        if self.widget:
            self.widget.send("thinking")
        message, then_answer = None, False
        try:
            response = await self.client.post(self.path.removesuffix("/turn") + "/language", json={"answer": answer})
            response.raise_for_status()
            result = response.json()
            if self.switch_language:
                await self.switch_language(result["language"])
            message = result.get("message")
            then_answer = result.get("answer") is True
        except (httpx.HTTPError, ValueError, KeyError):
            pass
        self.notices.question = last_question(message) if message and self.intake_pending else None
        if not message:
            return False
        if not then_answer:
            frame.context.set_messages([])  # the choice isn't part of the conversation the model sees
        await self.notices.before_reply()
        await self.notice(message)
        return not then_answer

    async def collect_intake_answer(self, frame: LLMContextFrame, answer: str):
        frame.context.set_messages([])
        self.timing.begin()
        self.notices.begin_turn()
        if self.widget:
            self.widget.send("thinking")
        try:
            response = await self.client.post(self.path.removesuffix("/turn") + "/intake", json={"answer": answer})
            response.raise_for_status()
            result = response.json()
            if result["status"] != "pending":
                self.pause.verifying(False)
            if result["status"] == "complete":
                self.intake_pending = False
                if self.widget:
                    self.widget.hide_caller_captions = False
            if result["status"] != "pending":
                self.notices.question = None
            elif result["message"]:
                self.notices.question = last_question(result["message"]) or self.notices.question
            if not result["message"] and result["status"] == "pending":
                # The caller paused partway through a number: say nothing and keep listening for the rest.
                await self.notices.before_reply()
                if self.widget:
                    self.widget.send("listening")
                self.notices.schedule_idle()
                return
            reply = result["message"] or "Please start a new call to complete verification."
            # The caller said goodbye, or verification failed for good: nothing more can happen on this call.
            ending = result.get("ended") is True or result["status"] == "ended"
        except (httpx.HTTPError, ValueError, KeyError):
            reply = "I couldn’t complete intake. Please start a new call."
            ending = False
        await self.notices.before_reply()
        if ending:
            self.notices.end_call()
        await self.notice(reply)

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if not isinstance(frame, LLMContextFrame):
            await self.push_frame(frame, direction)
            return
        if frame.speculation:
            return

        messages = []
        for item in frame.context.get_messages()[-28:]:
            if not isinstance(item, dict) or item.get("role") not in {"user", "assistant"}:
                continue
            content = item.get("content")
            if isinstance(content, list):
                content = " ".join(part.get("text", "") for part in content if isinstance(part, dict))
            if isinstance(content, str) and content.strip():
                messages.append({"from": "user" if item["role"] == "user" else "bot", "message": content[:5000]})
        if not messages or messages[-1]["from"] != "user" or self.notices.ending:
            return  # nothing to answer, or the call is closing
        if self.language_pending and await self.choose_language(frame, messages[-1]["message"]):
            return
        if self.intake_pending:
            await self.collect_intake_answer(frame, messages[-1]["message"])
            return

        turn, media = self.timing.begin()
        self.notices.begin_turn(agent_turn=True)
        if self.widget:
            self.widget.send("thinking")
        turn_id = None
        ending = False
        try:
            response = await self.client.post(self.path, json={"messages": messages, "media": media})
            code = response.json().get("code") if response.status_code == 409 else None
            if code == "TURN_SUPERSEDED":
                # The caller went on talking: their newer turn, which includes this one, is being answered.
                return
            if code in {"INTAKE_REQUIRED", "INTAKE_EXPIRED"}:
                # The caller's check isn't valid any more (it expired, or the service restarted): this call can't
                # go on, so say so and hang up instead of answering every turn with a wait.
                reply = "Sorry, I need to check your details again. Please start a new call."
                ending = True
            elif response.status_code == 409:
                reply = "I’m still working on your previous request. Give me a moment."
            elif response.status_code in {401, 404, 429}:
                reply = "This voice session is no longer available."
            else:
                response.raise_for_status()
                result = response.json()
                reply = result["message"]
                turn_id = result.get("turn_id")
                ending = result.get("ended") is True  # the caller said goodbye (Behaviour → Ending the conversation)
        except (httpx.HTTPError, ValueError, KeyError):
            reply = "I couldn’t complete that request. Please try again."
        await self.notices.before_reply()
        if ending:
            self.notices.end_call()
        if reply:
            if turn_id:
                self.timing.expect_output(turn, turn_id)
            await self.push_frame(LLMFullResponseStartFrame())
            await self.push_frame(LLMTextFrame(reply))
            await self.push_frame(LLMFullResponseEndFrame())
        else:
            self.notices.schedule_idle()


def speech_definition(offer: Offer, speech: SpeechSettings, listening: dict) -> AgentDefinition:
    """The runtime agent definition the speech services are built from, for one language's speech settings."""
    return AgentDefinition.model_validate({
        "schemaVersion": "0.1.0", "id": offer.session_id, "name": offer.name,
        "business": {"id": offer.session_id, "name": offer.name, "timezone": "UTC", "hours": {}},
        "persona": {"name": offer.name, "greeting": offer.welcome},
        "instructions": "",
        "voice": {"language": speech.language, "voices": {speech.tts.kind: speech.voice},
                  "rate": speech.rate, "pronunciations": speech.pronunciations},
        "stt": {**listening, "language": speech.recognition_locale or speech.language, "keywords": speech.keywords},
    })


async def build_speech(settings, definition: AgentDefinition, speech: SpeechSettings):
    return await asyncio.gather(
        asyncio.to_thread(build_stt, settings, definition, False, speech.stt.choice()),
        asyncio.to_thread(build_tts, settings, definition, False, speech.tts.choice()),
    )


async def run_call(connection: SmallWebRTCConnection, offer: Offer):
    arguments = SmallWebRTCRunnerArguments(webrtc_connection=connection, session_id=offer.session_id)
    transport = await create_transport(
        arguments, {"webrtc": lambda: TransportParams(audio_in_enabled=True, audio_out_enabled=True)}
    )
    listening = dict(offer.speech.listening)
    pause_ms = listening.pop("pauseMs", None)  # read here, not by the runtime's agent definition
    definition = speech_definition(offer, offer.speech, listening)
    settings = get_settings()
    # Asking for the language: every language's recognition and voice is ready, and the call switches between them.
    choices = offer.languages if offer.ask_language and len(offer.languages) > 1 else {}
    order = [offer.speech.language, *(code for code in choices if code != offer.speech.language)] if choices else []
    services = await asyncio.gather(*(
        build_speech(settings, speech_definition(offer, choices.get(code, offer.speech), listening), choices.get(code, offer.speech))
        for code in order or [offer.speech.language]
    ))
    vad = await asyncio.to_thread(build_vad, definition.stt)
    stt_by_language = {code: built[0] for code, built in zip(order, services)}
    tts_by_language = {code: built[1] for code, built in zip(order, services)}
    stt = ServiceSwitcher(services=list(stt_by_language.values())) if choices else services[0][0]
    tts = ServiceSwitcher(services=list(tts_by_language.values())) if choices else services[0][1]
    strategies, pause = caller_turns(definition.stt, pause_ms)
    connected = asyncio.Event()
    async with httpx.AsyncClient(base_url=GATEWAY, headers={"Authorization": f"Bearer {TOKEN}"}, timeout=75) as client:
        user, assistant = LLMContextAggregatorPair(
            LLMContext(),
            user_params=LLMUserAggregatorParams(
                vad_analyzer=vad, user_turn_strategies=strategies,
                user_mute_strategies=mute_strategies() if offer.welcome else [],
            ),
        )
        timing = VoiceTimingObserver(client, offer.session_id)
        widget = WidgetVoiceEvents(connection, offer.intake) if offer.widget_events else None
        brain = GatewayBrain(client, offer.session_id, timing, offer.speech, widget, offer.intake, pause, offer.welcome,
                             ask_language=bool(choices))

        async def switch_language(code: str) -> None:
            # Recognition (upstream of the brain) and the voice (downstream) move to the caller's language.
            if code in stt_by_language:
                await brain.push_frame(ManuallySwitchServiceFrame(service=stt_by_language[code]), FrameDirection.UPSTREAM)
                await brain.push_frame(ManuallySwitchServiceFrame(service=tts_by_language[code]))
                brain.notices.set_language(choices[code].language)

        brain.switch_language = switch_language
        timing.on_event = brain.notices.frame
        pipeline = Pipeline([
            transport.input(), stt, user, brain, tts, transport.output(), assistant,
        ])
        observers = [timing, widget] if widget else [timing]
        worker = PipelineWorker(pipeline, params=PipelineParams(), observers=observers, enable_rtvi=False)
        runner = WorkerRunner(handle_sigint=False)
        async def hang_up():
            if widget:
                widget.send("ended")  # the widget closes its side at once instead of waiting for the connection to drop
                await asyncio.sleep(0.3)
            await runner.cancel()

        brain.notices.on_end = hang_up
        await runner.add_workers(worker)
        path = f"/__ai/agents/internal/voice/{offer.session_id}/heartbeat"

        async def allowed():
            try:
                return (await client.post(path, timeout=5)).status_code == 204
            except httpx.HTTPError:
                return False

        @transport.event_handler("on_client_connected")
        async def on_client_connected(_transport, _client):
            if not await allowed():
                await runner.cancel()
                return
            connected.set()
            if widget:
                widget.send("starting" if offer.welcome else "listening")
            if offer.welcome:
                await worker.queue_frames([TTSSpeakFrame(offer.welcome, append_to_context=False)])
            else:
                brain.notices.schedule_idle()

        @transport.event_handler("on_client_disconnected")
        async def on_client_disconnected(_transport, _client):
            await runner.cancel()

        async def monitor():
            try:
                await asyncio.wait_for(connected.wait(), timeout=30)
                while True:
                    await asyncio.sleep(5)
                    if not await allowed():
                        break
            except TimeoutError:
                pass
            await runner.cancel()

        watchdog = asyncio.create_task(monitor())
        try:
            await runner.run()
        finally:
            watchdog.cancel()
            with suppress(asyncio.CancelledError):
                await watchdog
            await brain.notices.close()
            await timing.close()
            if widget:
                widget.captions.interrupted()


async def serve_call(connection: SmallWebRTCConnection, offer: Offer):
    try:
        await run_call(connection, offer)
    except Exception:
        logger.error("Relay voice session {} failed", offer.session_id)
    finally:
        active.pop(offer.session_id, None)
        await connection.disconnect()


@asynccontextmanager
async def lifespan(_app):
    if len(TOKEN) < 32:
        raise RuntimeError("ORCH_RELAY_TOKEN must be at least 32 characters")
    try:
        yield
    finally:
        await handler().close()
        remaining = list(tasks)
        for task in remaining:
            task.cancel()
        if remaining:
            await asyncio.gather(*remaining, return_exceptions=True)


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.post("/orchestrator/speech/voices", dependencies=[Depends(authenticate)])
async def speech_voices(provider: SpeechProvider):
    try:
        return {"voices": await speech_admin.voices(provider.choice())}
    except (speech_admin.SpeechAdminError, httpx.HTTPError):
        raise HTTPException(502, "Voice catalog unavailable") from None


@app.post("/orchestrator/speech/preview", dependencies=[Depends(authenticate)])
async def speech_preview(data: SpeechPreview):
    try:
        audio, content_type = await speech_admin.preview(
            data.provider.choice(), data.text, data.voice, data.rate, data.language, data.pronunciations,
        )
        if not content_type.startswith("audio/") or not audio or len(audio) > 8_000_000:
            raise HTTPException(502, "Voice preview audio unavailable")
        return Response(audio, media_type=content_type, headers={"Cache-Control": "no-store"})
    except (speech_admin.SpeechAdminError, httpx.HTTPError):
        raise HTTPException(502, "Check the voice provider, model, and voice") from None


@app.post("/orchestrator/speech/test", dependencies=[Depends(authenticate)])
async def speech_test(data: SpeechTest):
    return await test_provider(data.provider.choice(), data.service, data.voice)


@app.post("/orchestrator/offer", dependencies=[Depends(authenticate)])
async def offer(data: Offer):
    if data.type != "offer" or data.session_id in active:
        raise HTTPException(400, "Invalid WebRTC offer")
    if len(active) >= 100:
        raise HTTPException(503, "Voice capacity reached")

    async def on_connection(connection: SmallWebRTCConnection):
        active[data.session_id] = connection
        task = asyncio.create_task(serve_call(connection, data))
        tasks.add(task)
        task.add_done_callback(tasks.discard)

    return await handler().handle_web_request(
        SmallWebRTCRequest(sdp=data.sdp, type=data.type), on_connection,
    )


@app.delete("/orchestrator/session/{session_id}", status_code=204, dependencies=[Depends(authenticate)])
async def stop(session_id: str):
    connection = active.get(session_id)
    if connection:
        await connection.disconnect()
