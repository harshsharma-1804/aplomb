"""WS /ws/chat?key=<widget key>: the webchat channel. Same orchestrator, skills and events as voice.

Client -> server: {"type": "user_message", "text": "..."}
Server -> client: {"type": "ready", "sessionId", "sessionToken", "greeting"} once, then per turn
                  {"type": "delta", "text"} ... {"type": "done", "text"}; {"type": "error", "message"} on failure.
"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect
from loguru import logger

from relay_runtime.agent.orchestrator import Orchestrator
from relay_runtime.api.access import build_session, providers_view, resolve_widget
from relay_runtime.config import get_settings
from relay_runtime.platform.security import issue_session_token, request_origin
from relay_runtime.providers import ProviderError

router = APIRouter()


@router.websocket("/ws/chat")
async def chat(websocket: WebSocket, key: str | None = None) -> None:
    await websocket.accept()
    settings = get_settings()
    try:
        resolved = await resolve_widget(key, request_origin(websocket.headers))
        session = await build_session(resolved, "chat", settings)
    except HTTPException as e:
        await websocket.send_json({"type": "error", "message": e.detail})
        await websocket.close(code=4403)
        return
    except ProviderError as e:
        await websocket.send_json({"type": "error", "message": str(e)})
        await websocket.close()
        return

    orchestrator = Orchestrator(session)
    session.started()
    session.publish("providers", {**providers_view(settings, session), "stt": None, "tts": None})
    greeting = session.greeting()
    session.publish("agent_turn_done", {"text": greeting, "ms": 0, "greeting": True})
    await websocket.send_json(
        {
            "type": "ready",
            "sessionId": session.id,
            "sessionToken": issue_session_token(session.id, resolved.workspace_id),
            "greeting": greeting,
        }
    )

    try:
        while True:
            message = await websocket.receive_json()
            if message.get("type") != "user_message" or not str(message.get("text", "")).strip():
                continue
            parts: list[str] = []
            async for chunk in orchestrator.respond(str(message["text"]).strip()):
                parts.append(chunk)
                await websocket.send_json({"type": "delta", "text": chunk})
            await websocket.send_json({"type": "done", "text": "".join(parts).strip()})
    except WebSocketDisconnect:
        pass
    except Exception as e:  # keep the socket from dying silently during a demo
        logger.exception("Chat session failed")
        await websocket.send_json({"type": "error", "message": str(e)})
    finally:
        session.metrics.close()
        session.publish("session_ended", {})
