"""Session tokens and origin checks (P3-11).

- A widget key is public (it sits in the tenant's website), so it is only honoured from the origins listed on
  its channel binding.
- Starting a chat or call returns a short-lived signed session token. Reading a session's live events
  requires that token, so knowing a session ID alone is not enough.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from collections.abc import Mapping
from urllib.parse import urlsplit

from relay_runtime.config import get_settings

TOKEN_TTL_S = 2 * 60 * 60


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def issue_session_token(session_id: str, workspace_id: str, ttl_s: int = TOKEN_TTL_S) -> str:
    payload = _b64(json.dumps({"s": session_id, "w": str(workspace_id), "e": int(time.time()) + ttl_s}).encode())
    sig = hmac.new(get_settings().session_secret.encode(), payload.encode(), hashlib.sha256).digest()
    return f"{payload}.{_b64(sig)}"


def verify_session_token(token: str | None, session_id: str) -> bool:
    if not token or "." not in token:
        return False
    payload, sig = token.rsplit(".", 1)
    expected = hmac.new(get_settings().session_secret.encode(), payload.encode(), hashlib.sha256).digest()
    if not hmac.compare_digest(expected, _unb64(sig)):
        return False
    try:
        data = json.loads(_unb64(payload))
    except ValueError:
        return False
    return data.get("s") == session_id and data.get("e", 0) > time.time()


def request_origin(headers: Mapping[str, str]) -> str | None:
    """The website a browser request comes from. Browsers send Origin on cross-site requests, WebSockets and POSTs,
    but not on a same-site GET (a page served from the runtime's own domain, as on a server behind one domain):
    then the Referer's scheme and host say the same thing."""
    origin = headers.get("origin")
    if origin and origin != "null":
        return origin
    referer = headers.get("referer")
    if referer:
        parts = urlsplit(referer)
        if parts.scheme in ("http", "https") and parts.netloc:
            return f"{parts.scheme}://{parts.netloc}"
    return None


def origin_allowed(origin: str | None, allowed: list[str]) -> bool:
    """Browsers always send Origin on WebSocket and cross-origin requests. Server-side tools (no Origin) are
    allowed only when the binding lists "*" (local testing)."""
    if "*" in allowed:
        return True
    return origin is not None and origin.rstrip("/") in {a.rstrip("/") for a in allowed}
