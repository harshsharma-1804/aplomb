"""Browser voice over WebRTC (Pipecat SmallWebRTC): peer-to-peer, no media server or third party in the path.

POST  /api/offer  {sdp, type, pc_id?, request_data: {widgetKey}} -> SDP answer + sessionId + sessionToken
PATCH /api/offer  trickle ICE candidates
"""

from __future__ import annotations

import asyncio
import uuid
from typing import Any

from fastapi import APIRouter, Request
from loguru import logger
from pipecat.runner.types import SmallWebRTCRunnerArguments
from pipecat.runner.utils import create_transport
from pipecat.transports.base_transport import TransportParams
from pipecat.transports.smallwebrtc.connection import IceServer, SmallWebRTCConnection
from pipecat.transports.smallwebrtc.request_handler import (
    SmallWebRTCPatchRequest,
    SmallWebRTCRequest,
    SmallWebRTCRequestHandler,
)

from relay_runtime.api.access import resolve_widget
from relay_runtime.config import get_settings
from relay_runtime.platform.security import issue_session_token, request_origin
from relay_runtime.voice.pipeline import run_voice_session

router = APIRouter()
_handler: SmallWebRTCRequestHandler | None = None
_tasks: set[asyncio.Task[None]] = set()


def handler() -> SmallWebRTCRequestHandler:
    """Created on first use, with the STUN/TURN servers from RELAY_ICE_SERVERS: on a cloud server they let the
    runtime learn its public address (STUN) and reach callers behind strict firewalls (TURN)."""
    global _handler
    if _handler is None:
        servers = [
            IceServer(urls=s["urls"], username=s.get("username"), credential=s.get("credential"))
            for s in get_settings().ice_servers
        ]
        _handler = SmallWebRTCRequestHandler(ice_servers=servers or None)
    return _handler


@router.post("/api/offer")
async def offer(request: SmallWebRTCRequest, http: Request) -> dict[str, Any]:
    settings = get_settings()
    data = request.request_data or {}
    resolved = await resolve_widget(data.get("widgetKey"), request_origin(http.headers))
    session_id = uuid.uuid4().hex[:12]

    async def on_connection(connection: SmallWebRTCConnection) -> None:
        runner_args = SmallWebRTCRunnerArguments(webrtc_connection=connection, session_id=session_id)
        transport = await create_transport(
            runner_args, {"webrtc": lambda: TransportParams(audio_in_enabled=True, audio_out_enabled=True)}
        )
        task = asyncio.create_task(_run(run_voice_session(transport, resolved, settings, session_id, "browser_voice")))
        _tasks.add(task)
        task.add_done_callback(_tasks.discard)

    answer = await handler().handle_web_request(request=request, webrtc_connection_callback=on_connection)
    return {
        **(answer or {}),
        "sessionId": session_id,
        "sessionToken": issue_session_token(session_id, resolved.workspace_id),
    }


@router.patch("/api/offer")
async def ice_candidate(request: SmallWebRTCPatchRequest) -> dict[str, str]:
    await handler().handle_patch_request(request)
    return {"status": "ok"}


async def _run(coro: Any) -> None:
    try:
        await coro
    except Exception:
        logger.exception("Voice session crashed")
