"""Checking a caller's answers against the tenant's verification source (Tenant settings > Verification sources).

  records  the customer list uploaded in the console. Exact fields (IDs, numbers, emails) are matched in Postgres on
           the precomputed `match_keys`; names and dates are compared here, loosely for names, because speech
           recognition rarely spells a name exactly. The caller is verified only when exactly one customer matches.
  api      the tenant's own endpoint: POST {"fields": {...}} with the optional key from Secrets as a Bearer token,
           answered with {"verified": true|false, "customer": {...}}. Relay stores nothing it returns.

Question ids are the field names: a customer list's column "Mobile Number" is `mobile_number`.
"""

from __future__ import annotations

import json
from difflib import SequenceMatcher
from typing import Any

import httpx

from relay_runtime.agent.intake import Verifier, VerifyResult, match_key, parse_date
from relay_runtime.platform import db
from relay_runtime.platform.crypto import decrypt_secret
from relay_runtime.platform.url_policy import UrlNotAllowed, check_provider_url

API_TIMEOUT_S = 5.0
NAME_SIMILARITY = 0.8
SCAN_LIMIT = 5000  # rows compared in Python when nothing exact narrows the list down
LOOSE_TYPES = {"name", "date"}

SOURCE_SQL = """
SELECT v.id::text AS id, v.name, v.kind, v.base_url, v.status, s.ciphertext
  FROM verification_source v LEFT JOIN secret s ON s.id = v.secret_id
 WHERE v.id::text = $1
"""


class VerificationSourceError(RuntimeError):
    pass


def similar_names(a: str, b: str) -> bool:
    """'Asha Rao' ~ 'asha rau' ~ 'Rao Asha'. Compared on letters only, in either word order."""
    ka, kb = match_key(a), match_key(b)
    if not ka or not kb:
        return False
    if ka == kb:
        return True
    sorted_a = "".join(sorted(match_key(w) for w in a.split()))
    sorted_b = "".join(sorted(match_key(w) for w in b.split()))
    return (
        max(SequenceMatcher(None, ka, kb).ratio(), SequenceMatcher(None, sorted_a, sorted_b).ratio()) >= NAME_SIMILARITY
    )


def _loose_match(kind: str, answer: str, stored: Any) -> bool:
    if kind == "date":
        parsed = parse_date(stored)
        return parsed is not None and parsed.isoformat() == answer
    return similar_names(answer, str(stored or ""))


async def check_records(
    workspace_id: str, source_id: str, fields: dict[str, str], types: dict[str, str]
) -> VerifyResult:
    exact = {k: match_key(v) for k, v in fields.items() if types.get(k) not in LOOSE_TYPES}
    loose = {k: v for k, v in fields.items() if types.get(k) in LOOSE_TYPES}
    if not fields:
        return VerifyResult(False, error="No answers to check")
    async with db.tenant(workspace_id) as conn:
        rows = await conn.fetch(
            "SELECT data FROM customer_record WHERE source_id::text = $1 AND match_keys @> $2::jsonb LIMIT $3",
            source_id,
            json.dumps(exact),
            SCAN_LIMIT if not exact else 50,
        )
    matches = []
    for row in rows:
        data = row["data"] if isinstance(row["data"], dict) else json.loads(row["data"])
        if all(_loose_match(types[k], v, data.get(k)) for k, v in loose.items()):
            matches.append(data)
    if len(matches) == 1:
        return VerifyResult(True, customer=matches[0])
    return VerifyResult(False)  # none, or several customers fit the answers (ambiguous: never pick one)


async def check_api(base_url: str, api_key: str | None, fields: dict[str, str]) -> VerifyResult:
    try:
        await check_provider_url(base_url)  # at call time too: DNS can be re-pointed
    except UrlNotAllowed as e:
        return VerifyResult(False, error=str(e), source="api")
    headers = {"content-type": "application/json", "user-agent": "Relay-Verification/1"}
    if api_key:
        headers["authorization"] = f"Bearer {api_key}"
    try:
        async with httpx.AsyncClient(timeout=API_TIMEOUT_S, follow_redirects=False) as client:
            res = await client.post(base_url, json={"fields": fields}, headers=headers)
    except httpx.HTTPError as e:
        return VerifyResult(False, error=f"Could not reach the verification API ({type(e).__name__})", source="api")
    if res.status_code >= 400:
        return VerifyResult(False, error=f"The verification API answered {res.status_code}", source="api")
    try:
        body = res.json()
    except ValueError:
        return VerifyResult(False, error="The verification API did not answer with JSON", source="api")
    if not isinstance(body, dict) or not isinstance(body.get("verified"), bool):
        return VerifyResult(False, error='The verification API must answer {"verified": true|false}', source="api")
    customer = body.get("customer") if isinstance(body.get("customer"), dict) else {}
    return VerifyResult(body["verified"], customer=customer if body["verified"] else {}, source="api")


async def verify(
    workspace_id: str, source_id: str, fields: dict[str, str], types: dict[str, str], allow_inactive: bool = False
) -> VerifyResult:
    async with db.tenant(workspace_id) as conn:
        row = await conn.fetchrow(SOURCE_SQL, source_id)
    if row is None:
        raise VerificationSourceError(f"Verification source {source_id} was not found for this tenant")
    if row["status"] != "active" and not allow_inactive:
        return VerifyResult(False, error=f"Verification source {row['name']} is inactive", source=row["kind"])
    if row["kind"] == "api":
        key = decrypt_secret(row["ciphertext"]) if row["ciphertext"] else None
        return await check_api(row["base_url"], key, fields)
    return await check_records(workspace_id, source_id, fields, types)


def verifier_for(workspace_id: str, source_id: str) -> Verifier:
    async def run(fields: dict[str, str], types: dict[str, str]) -> VerifyResult:
        return await verify(workspace_id, source_id, fields, types)

    return run
