"""Self-hosted text embeddings (fastembed, ONNX on CPU). Default: BAAI/bge-small-en-v1.5, 384 dimensions,
matching kb_chunk.embedding. Changing the model means changing the column size and re-ingesting."""

from __future__ import annotations

import asyncio
from functools import lru_cache

import numpy as np

from relay_runtime.config import get_settings

DIMENSIONS = 384


@lru_cache(maxsize=1)
def _model():
    from fastembed import TextEmbedding

    settings = get_settings()
    cache_dir = settings.model_cache_dir / "fastembed"
    cache_dir.mkdir(parents=True, exist_ok=True)
    return TextEmbedding(settings.embedding_model, cache_dir=str(cache_dir))


def embed_passages_sync(texts: list[str]) -> list[np.ndarray]:
    return list(_model().passage_embed(texts))


def embed_query_sync(text: str) -> np.ndarray:
    return next(iter(_model().query_embed(text)))


async def embed_passages(texts: list[str]) -> list[np.ndarray]:
    return await asyncio.to_thread(embed_passages_sync, texts)


async def embed_query(text: str) -> np.ndarray:
    return await asyncio.to_thread(embed_query_sync, text)
