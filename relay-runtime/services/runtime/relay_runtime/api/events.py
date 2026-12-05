"""WS /ws/sessions/{session_id}/events?token=...: live session events for the Agent Studio panel.

Requires the session token issued when the chat or call started (P3-11), so a session ID alone is not enough."""

from __future__ import annotations

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from relay_runtime.events import bus
from relay_runtime.platform.security import verify_session_token

router = APIRouter()


@router.websocket("/ws/sessions/{session_id}/events")
async def session_events(websocket: WebSocket, session_id: str, token: str | None = None) -> None:
    if not verify_session_token(token, session_id):
        await websocket.close(code=4401)
        return
    await websocket.accept()
    queue = bus.subscribe(session_id)
    try:
        while True:
            await websocket.send_json(await queue.get())
    except WebSocketDisconnect:
        pass
    finally:
        bus.unsubscribe(session_id, queue)
