#!/usr/bin/env python3
"""Set up the Nilgiri Health Insurance demo in Aplomb: business, knowledge, the agent Isha and a website deployment.

Uses the gateway's own admin API (the same calls as the dashboard), so every value passes the normal checks.
Safe to run again: it updates what already exists, found by name. Python 3.9+, no packages needed.

    APLOMB_USERNAME=admin python3 demo-site/seed_nilgiri.py          # asks for the password

Environment (all optional):
    APLOMB_URL                gateway, default http://localhost:3004
    APLOMB_USERNAME / APLOMB_PASSWORD   an admin account (the password is asked for when not set)
    DEMO_SITE_ORIGINS         websites allowed to embed the agent, default http://localhost:3005,http://127.0.0.1:3005
    NILGIRI_MODEL_PROVIDER    AI provider name, default "Litellm" (else the first active one)
    NILGIRI_VOICE             Deepgram Aura voice, default aura-2-thalia-en
    NILGIRI_POLICY_API        the policy API as the gateway reaches it, default http://host.docker.internal:3006
    APLOMB_PUBLIC_URL         the gateway as website visitors reach it (written to config.js), default APLOMB_URL
    DEMO_CONFIG_PATH          where to write config.js, default demo-site/site/config.js

  Providers, created only when none with that name or driver exists yet (the console can change them afterwards):
    NILGIRI_LLM_BASE_URL, NILGIRI_LLM_MODEL, NILGIRI_LLM_API_KEY
                              an OpenAI-compatible model provider named NILGIRI_MODEL_PROVIDER (key optional)
    DEEPGRAM_API_KEY          the Deepgram (speech to text) and Deepgram Aura (voices) providers, for calls
    SEED_VOICE_WAIT_S         seconds to wait for the voice service to be ready, default 0

Like Relay's Nilgiri demo, callers confirm their policy number and registered mobile first (intake, checked by the
policy API's /verify), and Isha then answers about their own policy from /policy as a Verified record tool.
"""

from __future__ import annotations

import getpass
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
GATEWAY = os.environ.get("APLOMB_URL", "http://localhost:3004").rstrip("/")
ORIGINS = [o.strip() for o in os.environ.get("DEMO_SITE_ORIGINS", "http://localhost:3005,http://127.0.0.1:3005").split(",") if o.strip()]
MODEL = os.environ.get("NILGIRI_MODEL_PROVIDER", "Litellm")
VOICE = os.environ.get("NILGIRI_VOICE", "aura-2-thalia-en")
# Recognition keywords reach Deepgram as `keyterm`, which only Nova-3 accepts: with a Nova-2 model Deepgram refuses
# the connection and the caller is never heard. So Isha's profile uses Nova-3 whatever the provider's default is.
STT_MODEL = os.environ.get("NILGIRI_STT_MODEL", "nova-3-general")

POLICY_API = os.environ.get("NILGIRI_POLICY_API", "http://host.docker.internal:3006").rstrip("/")
PUBLIC_GATEWAY = (os.environ.get("APLOMB_PUBLIC_URL") or GATEWAY).rstrip("/")
CONFIG_PATH = Path(os.environ.get("DEMO_CONFIG_PATH") or HERE / "site" / "config.js")
LLM_BASE_URL = os.environ.get("NILGIRI_LLM_BASE_URL", "").strip()
LLM_MODEL = os.environ.get("NILGIRI_LLM_MODEL", "").strip()
LLM_API_KEY = os.environ.get("NILGIRI_LLM_API_KEY", "").strip()
DEEPGRAM_API_KEY = os.environ.get("DEEPGRAM_API_KEY", "").strip()
VOICE_WAIT_S = int(os.environ.get("SEED_VOICE_WAIT_S") or 0)
POLICY_APP = "Nilgiri Policy API"
POLICY_BASE = "/api/nilgiri/v1"

BUSINESS = "Nilgiri Health Insurance"
AGENT = "Isha · Nilgiri Health Insurance"
DEPLOYMENT = "Isha · Nilgiri Health Insurance"  # shown in the widget header
# Short: on calls Aplomb speaks the AI disclosure, this greeting and the first verification question as one opening.
WELCOME = "Hello, I'm Isha from Nilgiri Health Insurance."

PERSONA = (
    "You are Isha, the support assistant on Nilgiri Health Insurance's website. Nilgiri is a health insurer in India "
    "selling the Nilgiri Care Silver, Gold and Platinum plans, with cashless treatment at over 6,500 network hospitals. "
    "Every caller has already confirmed their policy number and registered mobile before the conversation reaches you, "
    "so you never ask for them. You answer about their own policy, covered members, claims, benefits used and waiting "
    "periods with the policy lookup tool, which already knows their policy, and general questions (plans, how to claim, "
    "network hospitals, renewals, contact details) from the Nilgiri knowledge."
)
RULES = [
    "Answer only from the Nilgiri knowledge. If it doesn't cover something, say so and give the helpline 1800 210 4400 (Monday to Saturday, 8 am to 8 pm).",
    "For anything about the caller's own policy (plan, sum insured and balance, members, claims, benefits used, waiting periods, premium, nominee) call the policy tool straight away and answer from what it returns. It needs no input: the caller is already verified, so never ask for their policy number, mobile number or other details again.",
    "Only discuss the verified caller's own policy and the members on it. Changes to a policy, new claims and complaints go to the helpline 1800 210 4400 or the Nilgiri app.",
    "Never mention document titles or sources (no text in brackets naming where an answer came from); just answer in plain words.",
    "Never promise that a particular treatment or claim will be approved; explain what the plan says and that the claims team decides.",
    "Give amounts in rupees as the knowledge states them (lakh, crore), and mention waiting periods or co-payments when they affect the answer.",
    "Don't give medical advice. In an emergency, tell them to go to the nearest hospital and that cashless pre-authorisation can be requested within 24 hours of admission.",
    "Don't ask for or repeat sensitive details such as Aadhaar, PAN, bank account or card numbers.",
]
BEHAVIOUR = {
    "style": "Calm, clear and reassuring, like an experienced insurance support specialist. Short answers; plain words, no jargon without explaining it.",
    "instructions": "Keep replies under 90 words. On voice calls keep each reply to two or three short sentences and offer more detail rather than reading out long lists. "
    "When comparing plans, name the plan for each point. Read policy and claim numbers clearly.",
    "greeting": {"en": WELCOME},
    "ai_disclosure": {"en": "I'm an AI assistant, so for decisions on your own policy or claim our team has the final word."},
    "recording_disclosure": {},
    # End chat and calls when the caller says goodbye (Behaviour → Ending the conversation).
    "ending": {"chat": True, "voice": True, "common": True, "phrases": ["talk to you later"],
               "goodbye": {"en": "Thank you for contacting Nilgiri Health Insurance. Take care, goodbye!"}},
}
KEYWORDS = ["Nilgiri", "Nilgiri Care", "cashless", "reimbursement", "pre-authorisation", "co-payment", "AYUSH",
            "OPD", "floater", "sum insured", "no-claim bonus", "TPA", "Silver", "Gold", "Platinum"]


class Api:
    """The admin API with the session cookie kept by hand: a production gateway marks it Secure, and the seed may talk
    to it over plain HTTP inside Docker, where a cookie jar would never send it back."""
    def __init__(self) -> None:
        self.cookies: dict[str, str] = {}

    def call(self, method: str, path: str, body: object = None) -> object:
        data = None if body is None else json.dumps(body).encode()
        headers = {"Content-Type": "application/json"}
        if self.cookies:
            headers["Cookie"] = "; ".join(f"{k}={v}" for k, v in self.cookies.items())
        request = urllib.request.Request(GATEWAY + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                raw = response.read()
                for cookie in response.headers.get_all("Set-Cookie") or []:
                    name, _, value = cookie.split(";", 1)[0].partition("=")
                    self.cookies[name.strip()] = value.strip()
        except urllib.error.HTTPError as error:
            detail = error.read().decode(errors="replace")[:400]
            sys.exit(f"{method} {path} failed ({error.code}): {detail}")
        except urllib.error.URLError as error:
            sys.exit(f"Could not reach {GATEWAY}: {error.reason}")
        return json.loads(raw) if raw else None


def rows(value: object) -> list[dict]:
    if isinstance(value, list):
        return value
    if isinstance(value, dict):
        return next((v for v in value.values() if isinstance(v, list)), [])
    return []


def main() -> None:
    api = Api()
    username = os.environ.get("APLOMB_USERNAME") or input("Aplomb admin username: ")
    password = os.environ.get("APLOMB_PASSWORD") or getpass.getpass("Password: ")
    api.call("POST", "/auth/login", {"username": username, "password": password})
    ensure_providers(api)  # before the license check: providers don't need one

    gateway = api.call("GET", "/__config/admin/agents/gateway")
    if not gateway.get("publish_chat"):
        sys.exit("The license doesn't allow publishing chat agents. Import one with agent_chat in Tenant Settings → License & usage, "
                 "then run the seed again.")

    # Business and its knowledge (public: website visitors may see it).
    business = next((b for b in rows(api.call("GET", "/__config/admin/agents/businesses")) if b["name"] == BUSINESS), None)
    business = business or api.call("POST", "/__config/admin/agents/businesses", {"name": BUSINESS})
    existing = {d["title"]: d["id"] for d in rows(api.call("GET", f"/__config/admin/agents/knowledge?business_id={business['id']}&summary=1"))}
    for file in sorted((HERE / "knowledge" / "nilgiri").glob("*.md")):
        content = file.read_text()
        title = content.splitlines()[0].lstrip("# ").strip()
        doc = {"business_id": business["id"], "title": title, "content": content, "visibility": "public"}
        if title in existing:
            saved = api.call("PUT", f"/__config/admin/agents/knowledge/{existing.pop(title)}", doc)
        else:
            saved = api.call("POST", "/__config/admin/agents/knowledge", doc)
        if not saved["approved_for_agents"]:
            api.call("PUT", f"/__config/admin/agents/knowledge/{saved['id']}/approval", {"approved_for_agents": True})
        print(f"  knowledge: {title}")
    for title, doc_id in existing.items():  # documents whose file was renamed or removed
        api.call("DELETE", f"/__config/admin/agents/knowledge/{doc_id}")
        print(f"  knowledge removed: {title}")

    # Model and speech providers (Tenant Settings).
    providers = [p for p in rows(api.call("GET", "/__config/admin/ai/providers")) if p.get("is_active")]
    model = next((p for p in providers if p["name"] == MODEL), providers[0] if providers else None)
    if not model:
        sys.exit("Add an AI provider in Tenant Settings → AI Providers first.")
    speech = [p for p in rows(api.call("GET", "/__config/admin/agents/speech-providers")) if p.get("is_active")]
    stt = next((p for p in speech if p["kind"] == "stt" and p.get("driver") == "deepgram"), None)
    tts = next((p for p in speech if p["kind"] == "tts" and p.get("driver") == "deepgram_tts"), None)
    for _ in range(VOICE_WAIT_S // 5):  # the voice service may still be starting
        if not (stt and tts and gateway.get("publish_voice")) or gateway.get("voice_runtime_ready"):
            break
        time.sleep(5)
        gateway = api.call("GET", "/__config/admin/agents/gateway")
    voice_ok = bool(stt and tts and gateway.get("publish_voice") and gateway.get("voice_runtime_ready"))
    if not voice_ok:
        print("  voice: skipped (needs active Deepgram STT and Deepgram Aura providers, a browser_voice license and relay-voice)")

    # The insurer's policy API as an AI-enabled app: /verify checks callers (intake), /policy is Isha's lookup tool.
    policy_app = next((a for a in rows(api.call("GET", "/__config/apps")) if a["name"] == POLICY_APP), None)
    app_fields = {"name": POLICY_APP, "base_path": POLICY_BASE, "status": "active", "ai_expose": True, "auth_required": False,
                  "description": "Nilgiri Health Insurance policy records (fictional demo data)."}
    if policy_app:
        policy_app = api.call("PUT", f"/__config/apps/{policy_app['id']}", app_fields)
    else:
        policy_app = api.call("POST", "/__config/apps", app_fields)
    verify_ep = save_endpoint(api, policy_app["id"], "Verify policyholder", "/verify",
        "Checks that a policy number and mobile number belong to the same policyholder.",
        [("policy_number", "Policy number, e.g. NH-204518"), ("mobile", "Mobile number registered on the policy")],
        [("verified", "boolean", "True when both match"), ("policy_number", "string", "The verified policy number")])
    policy_ep = save_endpoint(api, policy_app["id"], "Get my policy", "/policy",
        "Looks up the caller's own policy (they are already verified, so call it without asking for anything): plan, "
        "sum insured and balance, no-claim bonus, status and dates, premium, covered members, waiting periods, "
        "claims with their status and amounts, benefits used and nominee.",
        [("policy_number", "The verified caller's policy number")],
        [("found", "boolean", "True when the policy exists"), ("policy_number", "string", "")]
        + [(field, "string", "") for field in POLICY_FIELDS])
    print(f"  app: {POLICY_APP} ({POLICY_BASE}) -> {POLICY_API}")

    # The agent.
    agent = next((a for a in rows(api.call("GET", "/__config/admin/ai/bots")) if a["name"] == AGENT), None)
    agent = agent or api.call("POST", "/__config/admin/ai/bots", {"name": AGENT})
    agent_id = agent["id"]
    api.call("PUT", f"/__config/admin/ai/bots/{agent_id}", {"allowed_provider_ids": [model["id"]]})
    api.call("PUT", f"/__config/admin/ai/bots/{agent_id}", {"app_permissions": {policy_app["id"]: {"read": True, "write": True}}})
    api.call("PUT", f"/__config/admin/agents/{agent_id}/behaviour", {"persona": PERSONA, "rules": RULES, "behaviour": BEHAVIOUR})
    voice = None
    if voice_ok:
        voice = {
            "profiles": {"en": {
                "stt": {"provider_id": stt["id"], "model": STT_MODEL, "locale": "en-IN", "keywords": KEYWORDS},
                "tts": {"provider_id": tts["id"], "model": "", "voice": VOICE, "rate": 1},
            }},
            "default_language": "en",
            "listening": {"sensitivity": "normal", "interruptionMinWords": 2, "pushToTalk": "optional", "vad": {}},
            "waiting": {"enabled": True, "firstAfterMs": 1200, "stillAfterMs": 8000, "apologyEveryMs": 15000,
                        "phrases": {"first": {"en": "Let me check that for you."}, "still": {"en": "Still checking, one moment."},
                                    "apology": {"en": "Sorry this is taking a while. Thanks for waiting."}}},
            "idle": {"enabled": True, "afterMs": 8000, "checkIns": 2, "endCall": True},
            "pronunciations": [{"word": "Nilgiri", "sayAs": "Neel-giri"}],
        }
    settings = {
        "business_id": business["id"], "shared_knowledge": False, "all_business_knowledge": False,
        "additional_knowledge": [], "chat": True,
        "tools": [{"endpoint_id": policy_ep["id"], "access": "verified", "resource_arg": "policy_number"}], "languages": {"options": ["en"], "default": "en"},
        "voice": voice,
    }
    api.call("PUT", f"/__config/admin/agents/{agent_id}/settings", settings)
    api.call("PUT", f"/__config/admin/agents/{agent_id}/intake", {
        "enabled": True, "verify_record": True, "max_attempts": 3,
        "intro": {"en": "Before I look at your policy, I need to confirm who I'm speaking with."},
        "retry": {"en": "Those details don't match our records. Let's try again."},
        "failure": {"en": "I couldn't confirm those details, so I can't discuss the policy. Please call 1800 210 4400 and our team will help."},
        "handoff": {"en": "How can I help with your policy today?"},
        "questions": [
            {"id": "policy_number", "label": "Policy number", "kind": "reference",
             "prompt": {"en": "Could you tell me your policy number? It starts with N H."}},
            {"id": "mobile", "label": "Mobile number", "kind": "phone",
             "prompt": {"en": "And the mobile number registered on the policy?"}},
        ],
        "verification": {"endpoint_id": verify_ep["id"], "verified_field": "verified", "resource_field": "policy_number",
                         "inputs": [{"argument": "policy_number", "question_id": "policy_number"},
                                    {"argument": "mobile", "question_id": "mobile"}]},
    })

    # The website deployment.
    deployment = {
        "name": DEPLOYMENT, "origins": ORIGINS, "access": "public", "auth_app_id": None, "login_url": None,
        "active": True, "chat": True, "voice": voice_ok, "welcome": WELCOME, "color": "#0f6e5a", "placement": "right",
        "verifier_endpoint_id": None, "challenge_endpoint_id": None,
    }
    found = next((d for d in rows(api.call("GET", f"/__config/admin/agents/{agent_id}/deployments")) if d["name"] in (DEPLOYMENT, "Nilgiri website")), None)
    if found:
        row = api.call("PUT", f"/__config/admin/agents/{agent_id}/deployments/{found['id']}", deployment)
    else:
        row = api.call("POST", f"/__config/admin/agents/{agent_id}/deployments", deployment)

    widget_config = {"gateway": PUBLIC_GATEWAY, "deployments": {"nilgiri": row["id"]}}
    CONFIG_PATH.write_text("window.DEMO_CONFIG = " + json.dumps(widget_config, indent=2) + ";\n")
    print(f"\nAgent {AGENT} ({agent_id}) with model {model['name']}; voice {'on' if voice_ok else 'off'}.")
    print(f"Deployment {row['id']} allows {', '.join(ORIGINS)}; written to {CONFIG_PATH}.")


def secret_id(api: Api, name: str, value: str) -> str:
    """The vault secret with this name, created with the value when missing (an existing one is left as it is)."""
    found = next((s for s in rows(api.call("GET", "/__config/admin/secrets")) if s["name"] == name), None)
    return (found or api.call("POST", "/__config/admin/secrets", {"name": name, "value": value,
                                                                  "description": "Added by the Nilgiri seed"}))["id"]


def ensure_providers(api: Api) -> None:
    """Create the model and Deepgram providers from the environment, when they don't exist yet."""
    if LLM_BASE_URL and LLM_MODEL:
        if not any(p["name"] == MODEL for p in rows(api.call("GET", "/__config/admin/ai/providers"))):
            fields = {"name": MODEL, "model": LLM_MODEL, "base_url": LLM_BASE_URL, "is_active": True}
            if LLM_API_KEY:
                fields["secret_id"] = secret_id(api, f"{MODEL} API key", LLM_API_KEY)
            else:
                fields["no_auth"] = True
            api.call("POST", "/__config/admin/ai/providers", fields)
            print(f"  AI provider: {MODEL} ({LLM_MODEL})")
    if DEEPGRAM_API_KEY:
        speech = rows(api.call("GET", "/__config/admin/agents/speech-providers"))
        wanted = [("stt", "deepgram", "Deepgram", STT_MODEL), ("tts", "deepgram_tts", "Deepgram Aura", VOICE)]
        for kind, driver, name, model in wanted:
            if any(p["kind"] == kind and p.get("driver") == driver for p in speech):
                continue
            body = {"name": name, "kind": kind, "driver": driver, "model": model,
                    "secret_id": secret_id(api, "Deepgram API key", DEEPGRAM_API_KEY)}
            api.call("POST", "/__config/admin/agents/speech-providers", body)
            print(f"  speech provider: {name} ({model})")


POLICY_FIELDS = ["name", "member_id", "city", "plan", "policy_type", "sum_insured", "balance_sum_insured",
                 "no_claim_bonus", "policy_status", "policy_start", "policy_end", "annual_premium", "premium_status",
                 "covered_members", "waiting_periods", "claims", "benefits_used", "nominee"]


def save_endpoint(api: Api, app_id: str, name: str, path: str, description: str,
                  inputs: list[tuple[str, str]], outputs: list[tuple[str, str, str]]) -> dict:
    """A POST endpoint that sends its JSON inputs to the policy API and returns the listed fields."""
    def field(i: int, kind: str, name: str, type_: str, text: str) -> dict:
        return {"id": f"{kind}_{path.strip('/')}_{i}", "field_path": name, "type": type_, "nullable": False,
                "description": text, "sort_order": i}
    output_schema = [field(i, "out", n, t, d) for i, (n, t, d) in enumerate(outputs)]
    body = {
        "name": name, "description": description, "method": "POST", "path": path, "is_active": True, "script_mode": "none",
        "path_params": [], "query_params": [], "identity_args": [],
        "request": {"content_type": "application/json", "validation": "strict", "max_body_bytes": 16384,
                    "input_schema": [field(i, "in", n, "string", d) for i, (n, d) in enumerate(inputs)]},
        "upstream": {"url": POLICY_API + path, "method": "POST", "auth_type": "none", "auth_config": {"secret_ref": None},
                     "body_content_type": "application/json", "body_passthrough": False, "forward_cookies": False,
                     "forward_all_headers": False, "static_headers": [], "forwarded_headers": [],
                     "form_encoding": {"nested": "bracket", "array": "repeat", "boolean": "true_false", "null": "omit"},
                     "body_mappings": [{"upstream_path": n, "mapping_type": "direct", "source": "input", "input_path": f"$.{n}"}
                                       for n, _ in inputs]},
        "output_schema": output_schema,
        "field_mappings": [{"schema_field_id": f["id"], "mapping_type": "direct", "upstream_path": f"$.{f['field_path']}"}
                           for f in output_schema],
        "output_array_mode": False,
    }
    found = next((e for e in rows(api.call("GET", f"/__config/apps/{app_id}/endpoints"))
                  if e["method"] == "POST" and e["path"] == path), None)
    if found:
        return api.call("PUT", f"/__config/apps/{app_id}/endpoints/{found['id']}", body)
    return api.call("POST", f"/__config/apps/{app_id}/endpoints", body)


if __name__ == "__main__":
    main()
