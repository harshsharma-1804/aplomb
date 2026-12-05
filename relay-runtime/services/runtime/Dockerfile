# syntax=docker/dockerfile:1.7
# Relay runtime: voice and chat (Pipecat), with the self-hosted speech models (Whisper via faster-whisper, Kokoro)
# and the embedding model running inside this process. CPU build; models are downloaded into the volume mounted at
# /home/relay/.cache on first start (or with `relay-runtime --warm`), not baked into the image.
#
# Build from application/:  docker build -f services/runtime/Dockerfile -t relay-runtime .

FROM python:3.12-slim-bookworm

COPY --from=ghcr.io/astral-sh/uv:0.13.10 /uv /usr/local/bin/uv

# libgomp: OpenMP for CTranslate2 (Whisper) and ONNX Runtime (Kokoro, embeddings). curl: the health check.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgomp1 curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    PYTHONUNBUFFERED=1

WORKDIR /app/services/runtime

# Dependencies first (cached until the lockfile changes), then the code.
COPY services/runtime/pyproject.toml services/runtime/uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv uv sync --frozen --no-dev --no-install-project
COPY services/runtime/README.md ./
COPY services/runtime/relay_runtime ./relay_runtime
COPY services/runtime/scripts ./scripts
COPY packages/agent-schema/agent.schema.json /app/packages/agent-schema/agent.schema.json
RUN --mount=type=cache,target=/root/.cache/uv uv sync --frozen --no-dev

RUN useradd --create-home --uid 10001 relay \
    && mkdir -p /home/relay/.cache \
    && chown -R relay:relay /home/relay
USER relay

# All model caches under one volume: Relay's own (embeddings), Hugging Face (Whisper), Pipecat's (Kokoro).
ENV PATH=/app/services/runtime/.venv/bin:$PATH \
    HOME=/home/relay \
    RELAY_MODEL_CACHE=/home/relay/.cache/relay \
    HF_HOME=/home/relay/.cache/huggingface \
    RELAY_HOST=127.0.0.1 \
    RELAY_PORT=8765

# Checks the address the runtime listens on (RELAY_HOST; 0.0.0.0 means every address, so 127.0.0.1 works).
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=5 \
    CMD host="${RELAY_HOST:-127.0.0.1}"; [ "$host" = "0.0.0.0" ] && host=127.0.0.1; \
        curl -fsS "http://${host}:${RELAY_PORT}/health" || exit 1

CMD ["relay-runtime"]
