"""Ingestion worker: turns uploaded documents into searchable chunks (P3-06).

Claims `pending` documents across tenants (SECURITY DEFINER queue function), then processes each one inside its
own tenant context: chunk (heading-aware) -> embed (self-hosted) -> replace the document's chunks -> `ready`.
Failures are recorded on the document so staff see them in the console.
"""

from __future__ import annotations

import asyncio

from loguru import logger

from relay_runtime.agent.knowledge import chunk_markdown
from relay_runtime.platform import db
from relay_runtime.platform.embeddings import embed_passages

POLL_SECONDS = 2.0
BATCH = 5


def embedding_text(chunk) -> str:
    return f"{chunk.source_title} > {chunk.section}\n{chunk.text}"


async def process_document(document_id: str, workspace_id: str) -> int:
    async with db.tenant(workspace_id) as conn:
        doc = await conn.fetchrow(
            "SELECT id, title, content, safety_critical FROM kb_document WHERE id = $1", document_id
        )
    if doc is None:
        return 0
    chunks = chunk_markdown(str(doc["id"]), doc["title"], doc["content"], doc["safety_critical"])
    if not chunks:
        raise ValueError("The document has no text to index")
    # The document title is part of what is embedded, so broad questions ("what's on the menu?") find chunks whose
    # own text never says "menu". Changing this text means re-indexing (see migration 004).
    vectors = await embed_passages([embedding_text(c) for c in chunks])
    async with db.tenant(workspace_id) as conn:
        await conn.execute("DELETE FROM kb_chunk WHERE document_id = $1", document_id)
        await conn.executemany(
            """INSERT INTO kb_chunk (workspace_id, document_id, ord, section, text, embedding)
               VALUES ($1, $2, $3, $4, $5, $6)""",
            [
                (workspace_id, document_id, i, c.section, c.text, v)
                for i, (c, v) in enumerate(zip(chunks, vectors, strict=True))
            ],
        )
        await conn.execute(
            "UPDATE kb_document SET status = 'ready', error = NULL, updated_at = now() WHERE id = $1", document_id
        )
    return len(chunks)


async def run_once() -> int:
    async with db.no_tenant() as conn:
        claimed = await conn.fetch("SELECT * FROM relay_claim_documents($1)", BATCH)
    for row in claimed:
        doc_id, ws = str(row["id"]), str(row["workspace_id"])
        try:
            n = await process_document(doc_id, ws)
            logger.info(f"Ingested document {doc_id} ({n} chunks)")
        except Exception as e:  # keep the worker alive; surface the error on the document
            logger.exception(f"Ingestion failed for {doc_id}")
            async with db.tenant(ws) as conn:
                await conn.execute(
                    "UPDATE kb_document SET status = 'failed', error = $2, updated_at = now() WHERE id = $1",
                    doc_id,
                    str(e)[:500],
                )
    return len(claimed)


async def worker(stop: asyncio.Event) -> None:
    logger.info("Knowledge ingestion worker started")
    while not stop.is_set():
        try:
            if await run_once():
                continue  # more may be waiting
        except Exception:
            logger.exception("Ingestion worker error; retrying")
        try:
            await asyncio.wait_for(stop.wait(), timeout=POLL_SECONDS)
        except TimeoutError:
            pass
