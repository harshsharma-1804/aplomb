"""Smoke test against a running runtime: a scripted chat that asks a menu question and books a table.

    uv run python scripts/smoke_chat.py [--url ws://127.0.0.1:8765] [--key wk_local_ember_olive]

Exits non-zero if the booking skill does not reach `committed`.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
import time

import websockets

SCRIPT = [
    "Hi, do you have vegan options?",
    "Great. Can I book a table for 2 this coming Friday at 6pm?",
    "The name is Marco.",
    "Yes, that's right, please book it.",
]


ORIGIN = "http://localhost:5173"  # must be on the widget key's allowed origins


async def main(url: str, key: str) -> int:
    async with websockets.connect(f"{url}/ws/chat?key={key}", origin=ORIGIN) as chat:
        ready = json.loads(await chat.recv())
        if ready.get("type") != "ready":
            print("Runtime error:", ready)
            return 1
        session_id, token = ready["sessionId"], ready["sessionToken"]
        print(f"[session {session_id}] Olive: {ready['greeting']}")
        for line in SCRIPT:
            print(f"Guest: {line}")
            await chat.send(json.dumps({"type": "user_message", "text": line}))
            started = time.perf_counter()
            while True:
                msg = json.loads(await chat.recv())
                if msg["type"] == "done":
                    print(f"Olive ({time.perf_counter() - started:.1f}s): {msg['text']}")
                    break
                if msg["type"] == "error":
                    print("Error:", msg["message"])
                    return 1

    async with websockets.connect(f"{url}/ws/sessions/{session_id}/events?token={token}") as events:
        states = []
        try:
            while True:
                event = json.loads(await asyncio.wait_for(events.recv(), timeout=0.5))
                if event["type"] == "skill_state":
                    states.append(event["data"]["status"])
                if event["type"] == "tool_call":
                    print(f"  tool {event['data']['name']} ok={event['data']['ok']} ({event['data']['ms']} ms)")
        except TimeoutError:
            pass
    print("Skill states:", " -> ".join(states))
    return 0 if states and states[-1] == "committed" else 2


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default="ws://127.0.0.1:8765")
    parser.add_argument("--key", default="wk_local_ember_olive", help="widget key of the tenant's webchat channel")
    args = parser.parse_args()
    sys.exit(asyncio.run(main(args.url, args.key)))
