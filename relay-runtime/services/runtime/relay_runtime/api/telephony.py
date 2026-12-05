"""Phone calls through carrier media streams (Twilio, Telnyx, Plivo). Built in Phase 1, connected in Phase 2.

Call flow:
1. The carrier calls  POST /telephony/{provider}/incoming  when someone dials a Relay number.
2. We look up which tenant's agent owns the dialled number (a phone channel binding in the registry) and answer
   with the provider's XML, telling it to open a media stream to  WS /telephony/stream/{workspace_id}/{agent_id}.
3. Pipecat detects the provider from the first stream message, picks the right serializer (8 kHz mu-law),
   and the same voice pipeline as the browser runs the call.

Phase 2 adds: webhook signature validation (P2-03), consent before recording, DTMF, silence reprompts.
"""

from __future__ import annotations

from typing import Literal
from xml.sax.saxutils import escape

from fastapi import APIRouter, HTTPException, Request, Response, WebSocket
from loguru import logger
from pipecat.runner.types import WebSocketRunnerArguments
from pipecat.runner.utils import create_transport
from pipecat.transports.websocket.fastapi import FastAPIWebsocketParams

from relay_runtime.config import get_settings
from relay_runtime.platform import tenancy
from relay_runtime.voice.pipeline import run_voice_session

router = APIRouter()
Provider = Literal["twilio", "telnyx", "plivo"]


def stream_url(public_base_url: str, workspace_id: str, agent_id: str) -> str:
    base = public_base_url.rstrip("/").replace("https://", "wss://").replace("http://", "ws://")
    return f"{base}/telephony/stream/{workspace_id}/{agent_id}"


def answer_xml(provider: Provider, url: str) -> str:
    """The XML each carrier expects to start a bidirectional media stream."""
    url = escape(url)
    if provider == "twilio":
        return f'<?xml version="1.0" encoding="UTF-8"?><Response><Connect><Stream url="{url}"/></Connect></Response>'
    if provider == "telnyx":
        return (
            '<?xml version="1.0" encoding="UTF-8"?><Response><Connect>'
            f'<Stream url="{url}" bidirectionalMode="rtp"/></Connect></Response>'
        )
    if provider == "plivo":
        return (
            '<?xml version="1.0" encoding="UTF-8"?><Response>'
            '<Stream bidirectional="true" keepCallAlive="true" contentType="audio/x-mulaw;rate=8000">'
            f"{url}</Stream></Response>"
        )
    raise ValueError(provider)


@router.post("/telephony/{provider}/incoming")
async def incoming_call(provider: Provider, request: Request) -> Response:
    settings = get_settings()
    if not settings.public_base_url:
        raise HTTPException(503, "RELAY_PUBLIC_BASE_URL is not set; the carrier cannot reach the media stream")
    form = await request.form()
    dialled = str(form.get("To") or form.get("to") or "")
    try:
        resolved = await tenancy.by_phone_number(dialled)
    except (tenancy.ChannelNotFound, tenancy.AgentUnavailable) as e:
        raise HTTPException(404, f"No live agent for {dialled}") from e
    logger.info(f"Incoming {provider} call to {dialled} -> agent {resolved.definition.id}")
    xml = answer_xml(provider, stream_url(settings.public_base_url, resolved.workspace_id, resolved.agent_id))
    return Response(content=xml, media_type="application/xml")


@router.websocket("/telephony/stream/{workspace_id}/{agent_id}")
async def media_stream(websocket: WebSocket, workspace_id: str, agent_id: str) -> None:
    await websocket.accept()
    settings = get_settings()
    try:
        resolved = await tenancy.by_ids(workspace_id, agent_id)
    except (tenancy.ChannelNotFound, tenancy.AgentUnavailable, ValueError):
        await websocket.close(code=1008)
        return

    def params() -> FastAPIWebsocketParams:
        return FastAPIWebsocketParams(audio_in_enabled=True, audio_out_enabled=True)

    runner_args = WebSocketRunnerArguments(websocket=websocket)
    transport = await create_transport(runner_args, {"twilio": params, "telnyx": params, "plivo": params})
    caller = runner_args.call_data.from_number if runner_args.call_data else None
    await run_voice_session(transport, resolved, settings, None, "phone", caller=caller)
