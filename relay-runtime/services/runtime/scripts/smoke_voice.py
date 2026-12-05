"""Headless voice smoke test: a WebRTC client that speaks to the runtime like a browser would.

    uv run python scripts/smoke_voice.py [--url http://127.0.0.1:8765] [--question "Do you have vegan options?"]
    uv run python scripts/smoke_voice.py --background-db 26     # plus a quiet voice "across the room"
    uv run python scripts/smoke_voice.py --question "OK, bye" --expect-hangup   # the agent says goodbye and hangs up

It synthesises the question with macOS `say` (or uses --wav), sends it over WebRTC to /api/offer after a pause for
the greeting, and passes when the runtime transcribes the question, the agent answers, and agent audio comes back.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import aiohttp
import websockets
from aiortc import RTCPeerConnection, RTCSessionDescription
from aiortc.contrib.media import MediaPlayer

LEAD_SILENCE_S = 8  # let the greeting play first
TAIL_SILENCE_S = 25
BACKGROUND = "Did you see the game last night? I think we should leave at six and grab some coffee on the way."
BACKGROUND_AT_S = (2.0, 14.0)  # over the greeting, then over the agent's answer


def say_to_wav(text: str, out: Path) -> Path:
    aiff = out.with_suffix(".aiff")
    subprocess.run(["say", "-o", str(aiff), text], check=True)
    return aiff


def loudness_lufs(path: Path) -> float:
    """Integrated loudness (ITU-R BS.1770), the measure the speech detector's minimum volume uses."""
    import loudness
    import numpy as np
    import soundfile

    data, rate = soundfile.read(str(path), dtype="float32")
    return float(loudness.integrated_loudness(np.asarray(data), rate))


def add_background(caller: Path, attenuation_db: float) -> Path:
    """Mix a second, quieter voice into the caller track: someone talking a few metres behind the caller."""
    tmp = caller.parent
    voice = say_to_wav(BACKGROUND, tmp / "background")
    quiet = tmp / "background.wav"
    subprocess.run(
        ["ffmpeg", "-loglevel", "error", "-y", "-i", str(voice),
         "-af", f"aresample=48000,aformat=channel_layouts=mono,volume=-{attenuation_db}dB", str(quiet)],
        check=True,
    )  # fmt: skip
    delays = [f"[{i + 1}:a]adelay={int(at * 1000)}[b{i}]" for i, at in enumerate(BACKGROUND_AT_S)]
    mix = "".join(f"[b{i}]" for i in range(len(BACKGROUND_AT_S)))
    out = tmp / "caller_with_background.wav"
    graph = ";".join(delays) + f";[0:a]{mix}amix=inputs={len(BACKGROUND_AT_S) + 1}:normalize=0:duration=first"
    inputs = sum([["-i", str(quiet)] for _ in BACKGROUND_AT_S], [])
    subprocess.run(
        ["ffmpeg", "-loglevel", "error", "-y", "-i", str(caller), *inputs, "-filter_complex", graph, str(out)],
        check=True,
    )
    bg, me = loudness_lufs(quiet), loudness_lufs(voice)
    # The speech detector maps -110..-10 LUFS to 0..1 (see relay_runtime/voice/listening.py).
    print(f"  background voice {bg:.1f} LUFS ({(bg + 110) / 100:.2f}); caller {me:.1f} LUFS ({(me + 110) / 100:.2f})")
    return out


def build_wav(question: str, wav: Path | None, lead: float = LEAD_SILENCE_S) -> Path:
    out = Path(tempfile.mkdtemp()) / "caller.wav"
    if wav is None:
        if not shutil.which("say"):
            sys.exit("macOS `say` not found: pass --wav with a recorded question")
        aiff = out.with_suffix(".aiff")
        subprocess.run(["say", "-o", str(aiff), question], check=True)
        wav = aiff
    subprocess.run(
        ["ffmpeg", "-loglevel", "error", "-y",
         "-f", "lavfi", "-t", str(lead), "-i", "anullsrc=r=48000:cl=mono",
         "-i", str(wav),
         "-f", "lavfi", "-t", str(TAIL_SILENCE_S), "-i", "anullsrc=r=48000:cl=mono",
         "-filter_complex", "[1:a]aresample=48000,aformat=channel_layouts=mono[q];[0:a][q][2:a]concat=n=3:v=0:a=1",
         str(out)],
        check=True,
    )  # fmt: skip
    return out


async def main(
    url: str,
    key: str,
    question: str,
    wav: Path | None,
    max_seconds: float,
    background_db: float | None = None,
    expect_hangup: bool = False,
    listen: float = 2,
    lead: float = LEAD_SILENCE_S,
) -> int:
    audio_file = build_wav(question, wav, lead)
    caller_only = audio_file
    if background_db is not None:
        audio_file = add_background(caller_only, background_db)
    pc = RTCPeerConnection()
    player = MediaPlayer(str(audio_file))
    pc.addTransceiver(player.audio, direction="sendrecv")
    pc.addTransceiver("video", direction="sendrecv")

    received = {"frames": 0}
    hung_up = asyncio.Event()

    @pc.on("connectionstatechange")
    async def on_state():
        if pc.connectionState in ("closed", "failed", "disconnected"):
            hung_up.set()

    started_at = time.monotonic()

    def timeline(what: str) -> None:
        """When the agent's words reach us compared with when it speaks them (captions must not run ahead)."""
        print(f"  {time.monotonic() - started_at:6.2f}s  {what}")

    @pc.on("track")
    def on_track(track):
        if track.kind == "audio":

            async def drain():
                while True:
                    try:
                        await track.recv()
                        received["frames"] += 1
                    except Exception:
                        return

            asyncio.ensure_future(drain())

    # aiortc finishes ICE gathering inside setLocalDescription, so the SDP already has every candidate.
    await pc.setLocalDescription(await pc.createOffer())
    body = {
        "sdp": pc.localDescription.sdp,
        "type": "offer",
        "request_data": {"widgetKey": key},
    }
    async with aiohttp.ClientSession() as http:
        async with http.post(f"{url}/api/offer", json=body, headers={"Origin": "http://localhost:5173"}) as res:
            if res.status != 200:
                print("Offer refused:", res.status, await res.text())
                return 1
            answer = await res.json()
    session_id, token = answer["sessionId"], answer["sessionToken"]
    await pc.setRemoteDescription(RTCSessionDescription(sdp=answer["sdp"], type=answer["type"]))
    print(f"[session {session_id}] connected; speaking after {lead}s: {question!r}")

    ws_url = url.replace("http", "ws", 1)
    heard_question = answered = False
    transcripts: list[str] = []
    interruptions = 0  # only ones that cut the agent off while it was speaking
    bot_speaking = False
    latency: dict[str, int] = {}
    deadline = time.monotonic() + max_seconds
    async with websockets.connect(f"{ws_url}/ws/sessions/{session_id}/events?token={token}") as events:
        while time.monotonic() < deadline and not answered:
            try:
                event = json.loads(await asyncio.wait_for(events.recv(), timeout=1))
            except TimeoutError:
                continue
            t, d = event["type"], event["data"]
            if t == "providers":
                print("  providers:", d)
            elif t == "agent_turn_done":
                print(f"  agent: {d['text']}")
                answered = heard_question and not d.get("greeting")
            elif t == "user_transcript" and d.get("final"):
                heard_question = True
                transcripts.append(d["text"])
                print(f"  caller (transcribed): {d['text']}")
            elif t == "bot_speaking":
                bot_speaking = d.get("speaking", False)
                timeline(f"agent {'starts' if bot_speaking else 'stops'} speaking")
            elif t == "agent_speaking":
                timeline(f"caption: {d['text']}")
            elif t == "session_end_requested":
                timeline(f"agent ends the conversation ({d.get('reason')})")
            elif t == "interruption" and bot_speaking:
                interruptions += 1
                print("  agent interrupted")
            elif t == "latency":
                latency[d["stage"]] = d["ms"]
            elif t == "error":
                print("  error:", d)
        # Stay on the line until the answer is actually spoken (local text-to-speech can take seconds), and with a
        # background voice keep listening while it talks over the answer (it must not become a turn).
        settle = time.monotonic() + (8 if background_db is not None else listen)
        speak_deadline = time.monotonic() + 30
        heard_answer = False
        while time.monotonic() < max(settle, speak_deadline if answered and not heard_answer else 0):
            try:
                event = json.loads(await asyncio.wait_for(events.recv(), timeout=0.5))
            except TimeoutError:
                continue
            if event["type"] == "user_transcript" and event["data"].get("final"):
                transcripts.append(event["data"]["text"])
                print(f"  caller (transcribed, late): {event['data']['text']}")
            elif event["type"] == "bot_speaking":
                bot_speaking = event["data"].get("speaking", False)
                heard_answer = heard_answer or bot_speaking
                timeline(f"agent {'starts' if bot_speaking else 'stops'} speaking")
            elif event["type"] == "agent_speaking":
                timeline(f"caption: {event['data']['text']}")
            elif event["type"] == "interruption" and bot_speaking:
                interruptions += 1
                print("  agent interrupted (late)")
            elif event["type"] == "latency":
                latency[event["data"]["stage"]] = event["data"]["ms"]
    hangup_ok = True
    if expect_hangup:
        try:
            await asyncio.wait_for(hung_up.wait(), timeout=15)
            timeline("the runtime hung up")
        except TimeoutError:
            print("  the runtime did not hang up within 15 s")
            hangup_ok = False
    await pc.close()

    print(f"  latency: {latency}")
    print(f"  agent audio frames received: {received['frames']}")
    ok = heard_question and answered and received["frames"] > 0 and hangup_ok
    if background_db is not None:
        leaked = [t for t in transcripts if any(w in t.lower() for w in ("game", "coffee", "six", "leave"))]
        print(f"  background leaked into transcripts: {leaked or 'no'}; interruptions: {interruptions}")
        ok = ok and not leaked and interruptions == 0
    print("PASS" if ok else "FAIL")
    return 0 if ok else 2


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default="http://127.0.0.1:8765")
    parser.add_argument("--key", default="wk_local_ember_olive", help="widget key of the tenant's webchat channel")
    parser.add_argument("--question", default="Hi, do you have vegan options?")
    parser.add_argument("--wav", type=Path, default=None)
    parser.add_argument("--timeout", type=float, default=180)
    parser.add_argument(
        "--background-db", type=float, default=None, help="also play a voice this many dB quieter behind the caller"
    )
    parser.add_argument("--lead", type=float, default=LEAD_SILENCE_S, help="seconds of silence before the caller talks")
    parser.add_argument("--listen", type=float, default=2, help="seconds to stay on the line after the answer")
    parser.add_argument("--expect-hangup", action="store_true", help="the agent should end the call after replying")
    args = parser.parse_args()
    sys.exit(
        asyncio.run(
            main(
                args.url,
                args.key,
                args.question,
                args.wav,
                args.timeout,
                args.background_db,
                args.expect_hangup,
                args.listen,
                args.lead,
            )
        )
    )
