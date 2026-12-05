"""Health, the embeddable widget (relay.js) and its public bootstrap."""

from __future__ import annotations

import json

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, Response

from relay_runtime.agent.language import info as language_info
from relay_runtime.api.access import resolve_widget
from relay_runtime.config import get_settings
from relay_runtime.platform import db
from relay_runtime.platform.llm_providers import describe_bound_llm
from relay_runtime.platform.security import request_origin
from relay_runtime.platform.speech_providers import SpeechProviderError, resolve_speech
from relay_runtime.providers import describe_providers

router = APIRouter()


@router.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@router.get("/api/widget/{widget_key}")
async def widget_bootstrap(widget_key: str, request: Request) -> dict[str, object]:
    """What a widget on the tenant's website needs before starting: who it is talking to. Public, but only
    from the origins on the widget key's binding."""
    resolved = await resolve_widget(widget_key, request_origin(request.headers))
    d = resolved.definition
    settings = get_settings()
    try:
        speech = await resolve_speech(resolved.workspace_id, d, settings)
    except SpeechProviderError:
        speech = None  # shown as the platform default; the call itself reports the problem
    return {
        "agent": {"id": d.id, "name": d.name, "persona": d.persona.name, "version": resolved.version},
        "business": {"name": d.business.name, "address": d.business.address},
        "skills": [s.name for s in d.skills],
        # Appearance set for this widget key in the console (relay.js); empty = the widget's defaults.
        "widget": await widget_settings(resolved.workspace_id, widget_key),
        # The widget turns push-to-talk on (required) or offers it (optional).
        "listening": {"pushToTalk": d.stt.push_to_talk},
        # STUN/TURN servers for the browser's side of the call (RELAY_ICE_SERVERS); empty = direct only.
        "iceServers": settings.ice_servers,
        "languages": [
            {"code": c, "label": language_info(c).label, "native": language_info(c).native} for c in d.languages.options
        ],
        "providers": {
            **describe_providers(settings, d, speech),
            **(await describe_bound_llm(resolved.workspace_id, d.models.providers) or {}),
        },
    }


async def widget_settings(workspace_id: str, widget_key: str) -> dict[str, object]:
    async with db.tenant(workspace_id) as conn:
        value = await conn.fetchval("SELECT settings FROM channel_binding WHERE widget_key = $1", widget_key)
    if isinstance(value, str):  # asyncpg returns jsonb as text (no codec is registered)
        value = json.loads(value)
    return value or {}


WIDGET_FILES = {"relay.js": "text/javascript; charset=utf-8", "relay.js.map": "application/json"}


@router.get("/widget/{name}")
async def widget_file(name: str) -> Response:
    """The embeddable widget: <script src="https://RUNTIME/widget/relay.js"></script>. Public and cacheable;
    it only works with a widget key from the websites registered for that key."""
    if name not in WIDGET_FILES:
        return Response(status_code=404)
    path = get_settings().widget_dir / name
    if not path.is_file():
        return Response(
            "// relay.js is not built yet: run `pnpm --filter @relay/widget build` (make dev does it)\n",
            status_code=404,
            media_type="text/javascript",
        )
    # no-cache = revalidate each time (cheap: 304 when unchanged), so a new widget reaches websites at once.
    return FileResponse(path, media_type=WIDGET_FILES[name], headers={"Cache-Control": "no-cache"})
