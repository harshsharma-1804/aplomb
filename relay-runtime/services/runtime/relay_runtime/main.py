"""FastAPI app factory and `relay-runtime` entry point."""

from __future__ import annotations

import argparse
import asyncio
from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from loguru import logger

from relay_runtime.api import admin, chat, events, meta, telephony, webrtc
from relay_runtime.config import get_settings
from relay_runtime.platform import db, ingest, metrics
from relay_runtime.providers.warmup import warm_all


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    await db.pool()  # fail fast if Postgres is not reachable (`make up`)
    stop = asyncio.Event()
    background = [
        asyncio.create_task(ingest.worker(stop)),
        # Monitoring: stores per-turn stage timings in the background.
        asyncio.create_task(metrics.writer.run(stop, settings.metrics_retention_days)),
        # Download/load embedding and self-hosted speech models without blocking the server.
        asyncio.create_task(asyncio.to_thread(warm_all, settings)),
    ]
    logger.info(f"Runtime ready: profile {settings.profile}")
    yield
    stop.set()
    for task in background:
        task.cancel()
    await db.close()


def create_app() -> FastAPI:
    app = FastAPI(title="Relay runtime", version="0.2.0", lifespan=lifespan)
    # Widgets run on tenants' own websites, so CORS is open at this layer; each widget key is only honoured
    # from the origins on its channel binding (api/access.py), and events need a signed session token.
    app.add_middleware(CORSMiddleware, allow_origin_regex=".*", allow_methods=["*"], allow_headers=["*"])
    for module in (meta, events, chat, webrtc, telephony, admin):
        app.include_router(module.router)
    return app


def run() -> None:
    parser = argparse.ArgumentParser(prog="relay-runtime")
    parser.add_argument(
        "--warm", action="store_true", help="Download embedding and self-hosted speech models, then exit"
    )
    args = parser.parse_args()
    settings = get_settings()
    if args.warm:
        warm_all(settings)
        return
    uvicorn.run("relay_runtime.main:create_app", factory=True, host=settings.host, port=settings.port)


if __name__ == "__main__":
    run()
