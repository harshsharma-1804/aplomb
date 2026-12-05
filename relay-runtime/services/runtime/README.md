# Relay runtime (`services/runtime`)

Python service that runs each tenant's live agent on every channel: browser voice (WebRTC), phone (Twilio, Telnyx, Plivo media streams; native SIP later) and webchat. It reads published agent versions and knowledge from Postgres inside the tenant's context, and runs the knowledge ingestion worker. See [ADR-0001](../../docs/adr/0001-python-voice-runtime-typescript-apps.md) (why Python) and [ADR-0005](../../docs/adr/0005-multi-tenancy-and-isolation.md) (tenancy).

## Layout

```
relay_runtime/
  main.py              FastAPI app factory, `relay-runtime` entry point
  config.py            Settings from env; provider profiles (hosted / self-hosted)
  events.py            Session event bus (feeds the Agent Studio panel)
  platform/            Multi-tenant data plane
    db.py                Postgres pool; tenant(workspace_id) sets the row-level-security context
    tenancy.py           Widget key / phone number -> tenant's live agent version
    security.py          Allowed origins, signed session tokens
    knowledge_store.py   Hybrid search (pgvector + full text) over a business's approved documents
    ingest.py            Worker: pending documents -> chunks -> embeddings -> ready
    embeddings.py        Self-hosted embeddings (fastembed, bge-small-en-v1.5)
  agent/               Channel-agnostic agent runtime (no Pipecat imports here)
    definition.py        Validate definitions against packages/agent-schema; compose template + overrides
    session.py           One conversation: history, tools, skills, knowledge, prompt
    orchestrator.py      LLM tool loop: knowledge, read tools, skills, handover
    skills.py            Deterministic skill state machine (slots, validation, read-back, idempotent commit)
    knowledge.py         KnowledgeStore interface, heading-aware chunking, in-memory BM25 (tests)
    tools.py             Tool registry and the write-tool policy
    text.py              Templates and spoken formatting of dates, times, references
  llm/                 Provider-neutral LLM interface
    anthropic_client.py  Claude (hosted)
    openai_compatible.py Ollama / vLLM / llama.cpp (self-hosted)
  providers/registry.py  STT / TTS / LLM builders by provider name
  voice/               Pipecat pipeline
    pipeline.py          transport -> STT -> turn detection -> AgentBrain -> TTS -> transport
    brain.py             Runs the orchestrator inside the pipeline; barge-in handling
    observer.py          Frames -> Studio events (transcripts, speaking state, latency)
  api/                 One module per entry point
    access.py            Widget key + origin checks, session construction
    webrtc.py            POST/PATCH /api/offer (browser voice, by widget key)
    chat.py              WS /ws/chat?key=
    events.py            WS /ws/sessions/{id}/events?token=
    telephony.py         POST /telephony/{provider}/incoming, WS /telephony/stream/{workspace}/{agent}
    meta.py              GET /health, GET /api/widget/{key}
  integrations/        Tool implementations (mock reservations in Phase 1)
tests/                 pytest suite: unit tests (scripted LLM) + database tests (skipped without `make up`)
scripts/               smoke_chat.py, smoke_voice.py (run against a live runtime)
```

## Run

From `application/`: `make setup`, `make up`, then `make runtime` (or `make dev` for everything).

Directly: `uv run relay-runtime` (listens on `RELAY_HOST:RELAY_PORT`, default `127.0.0.1:8765`).

## Test

`uv run pytest`
