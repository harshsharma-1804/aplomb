"""Staff-only endpoints, called by the registry for the console: speech (Tenant settings > Speech providers and
the agent's Voice tab) and verification sources (Tenant settings > Verification sources).
Authenticated with the staff token (`RELAY_ADMIN_TOKEN`), same as the registry."""

from __future__ import annotations

import hmac
import time

from fastapi import APIRouter, Header, HTTPException, Response
from pydantic import BaseModel, Field

from relay_runtime.agent.definition import IntakeQuestion
from relay_runtime.agent.intake import mask, parse_answer
from relay_runtime.config import get_settings
from relay_runtime.platform import speech_admin, verification
from relay_runtime.platform.speech_providers import (
    SPEECH_KINDS,
    Service,
    SpeechChoice,
    SpeechProviderError,
    env_key,
    tenant_choice,
)

router = APIRouter(prefix="/admin")


def _staff(authorization: str | None) -> None:
    expected = f"Bearer {get_settings().admin_token}"
    if not authorization or not hmac.compare_digest(authorization, expected):
        raise HTTPException(401, "Missing or invalid staff token")


class Target(BaseModel):
    workspace_id: str = Field(alias="workspaceId")
    provider_id: str | None = Field(default=None, alias="providerId")
    kind: str | None = None
    model: str | None = None


class PreviewRequest(Target):
    text: str = Field(min_length=1, max_length=500)
    voice: str | None = None
    rate: float = Field(default=1.0, ge=0.5, le=2.0)
    language: str | None = None
    pronunciations: list[dict[str, str]] = Field(default_factory=list)


async def _choice(t: Target, service: Service | None) -> SpeechChoice:
    """A tenant provider (by ID, in the tenant's own context) or a platform-default kind with the env key.
    Staff can test and preview providers before switching them on, so inactive ones are allowed here."""
    try:
        if t.provider_id:
            choice = await tenant_choice(t.workspace_id, t.provider_id, service, allow_inactive=True)
        else:
            settings = get_settings()
            kind = t.kind or settings.provider_for("tts", None)
            if kind not in SPEECH_KINDS:
                raise SpeechProviderError(f"Unknown speech provider kind {kind!r}")
            choice = SpeechChoice(kind=kind, api_key=env_key(settings, kind))
    except SpeechProviderError as e:
        raise HTTPException(400, str(e)) from None
    if t.model:
        choice = SpeechChoice(**{**choice.__dict__, "model": t.model})
    return choice


@router.post("/speech/test")
async def test(t: Target, authorization: str | None = Header(default=None)) -> dict:
    _staff(authorization)
    return await speech_admin.test(await _choice(t, None))


@router.post("/speech/voices")
async def voices(t: Target, authorization: str | None = Header(default=None)) -> dict:
    _staff(authorization)
    choice = await _choice(t, "tts")
    try:
        return {"kind": choice.kind, "voices": await speech_admin.voices(choice)}
    except speech_admin.SpeechAdminError as e:
        raise HTTPException(400, str(e)) from None


@router.post("/speech/preview")
async def preview(req: PreviewRequest, authorization: str | None = Header(default=None)) -> Response:
    _staff(authorization)
    choice = await _choice(req, "tts")
    try:
        audio, media_type = await speech_admin.preview(
            choice, req.text, req.voice, req.rate, req.language, req.pronunciations
        )
    except speech_admin.SpeechAdminError as e:
        raise HTTPException(400, str(e)) from None
    return Response(audio, media_type=media_type, headers={"Cache-Control": "no-store"})


class VerificationTest(BaseModel):
    workspace_id: str = Field(alias="workspaceId")
    source_id: str = Field(alias="sourceId")
    fields: dict[str, str]
    types: dict[str, str] = Field(default_factory=dict)


@router.post("/verification/test")
async def verification_test(req: VerificationTest, authorization: str | None = Header(default=None)) -> dict:
    """Check sample answers exactly as a live call would: each is first read like a caller's answer of its type."""
    _staff(authorization)
    parsed: dict[str, str] = {}
    unreadable: list[str] = []
    for key, raw in req.fields.items():
        kind = req.types.get(key, "text")
        if kind not in ("text", "name", "id", "digits", "phone", "email", "date"):
            raise HTTPException(400, f"Unknown answer type {kind!r}")
        value = parse_answer(IntakeQuestion(id="x", type=kind, prompt={"en": "?"}), raw)
        if value is None:
            unreadable.append(key)
        else:
            parsed[key] = value
    if unreadable:
        return {"verified": False, "error": f"Not a valid answer for: {', '.join(unreadable)}", "parsed": parsed}
    started = time.perf_counter()
    try:
        result = await verification.verify(req.workspace_id, req.source_id, parsed, req.types, allow_inactive=True)
    except verification.VerificationSourceError as e:
        raise HTTPException(404, str(e)) from None
    return {
        "verified": result.verified,
        "error": result.error,
        "ms": int((time.perf_counter() - started) * 1000),
        "parsed": parsed,
        # Which fields the source returned, values masked: enough to choose what to share with the agent.
        "customer": {k: mask(str(v)) for k, v in result.customer.items()},
    }
