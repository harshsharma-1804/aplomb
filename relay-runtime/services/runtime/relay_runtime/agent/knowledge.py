"""Knowledge interface, chunking, and an in-memory BM25 store.

Production agents use `platform.knowledge_store.PgKnowledgeStore` (Postgres hybrid search over the tenant's
approved documents). The in-memory `BM25Store` keeps unit tests and offline tools free of a database. Both
satisfy `KnowledgeStore`. Below the relevance threshold nothing is returned and the agent must say it does
not know (FR-4).
"""

from __future__ import annotations

import math
import re
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

STOPWORDS = set(
    """a an and are as at be but by can do does for from have how i if in is it me my of on or our please
    so that the their there this to us we what when where which who will with you your any got tell about
    there's what's do you have is there are there could would like know""".split()
)

MIN_SCORE = 1.2
TOP_K = 3
MAX_CHUNK_CHARS = 1200


@dataclass
class Chunk:
    source_id: str
    source_title: str
    section: str
    text: str
    safety_critical: bool


@dataclass
class Hit:
    chunk: Chunk
    score: float

    def as_dict(self) -> dict[str, object]:
        return {
            "source": self.chunk.source_title,
            "section": self.chunk.section,
            "text": self.chunk.text,
            "score": round(self.score, 2),
            "safetyCritical": self.chunk.safety_critical,
        }


class KnowledgeStore(Protocol):
    async def search(self, query: str, k: int = TOP_K) -> list[Hit]: ...


class EmptyStore:
    """For agents whose business has no approved documents yet."""

    async def search(self, query: str, k: int = TOP_K) -> list[Hit]:
        return []


def tokenize(text: str) -> list[str]:
    words = re.findall(r"[a-z0-9]+", text.lower())
    out = []
    for w in words:
        if w in STOPWORDS:
            continue
        if len(w) > 3 and w.endswith("s") and not w.endswith("ss"):
            w = w[:-1]
        out.append(w)
    return out


def chunk_markdown(source_id: str, title: str, markdown: str, safety_critical: bool) -> list[Chunk]:
    """Heading-aware chunks: one per `##` section (the intro before the first `##` is its own chunk). Long
    sections, and plain text without headings, are split on paragraph boundaries into ~MAX_CHUNK_CHARS pieces."""
    chunks: list[Chunk] = []
    section, lines = "Overview", []

    def flush() -> None:
        body = "\n".join(lines).strip()
        for piece in _split_paragraphs(body):
            chunks.append(Chunk(source_id, title, section, piece, safety_critical))

    for line in markdown.splitlines():
        if line.startswith("# "):
            continue
        if line.startswith("## "):
            flush()
            section, lines = line[3:].strip(), []
        else:
            lines.append(line)
    flush()
    return chunks


def _split_paragraphs(text: str) -> list[str]:
    if not text:
        return []
    if len(text) <= MAX_CHUNK_CHARS:
        return [text]
    pieces, current = [], ""
    for para in re.split(r"\n\s*\n", text):
        if current and len(current) + len(para) > MAX_CHUNK_CHARS:
            pieces.append(current.strip())
            current = ""
        current += para + "\n\n"
    if current.strip():
        pieces.append(current.strip())
    return pieces


class BM25Store:
    def __init__(self, chunks: list[Chunk], k1: float = 1.5, b: float = 0.75) -> None:
        self.chunks = chunks
        self.k1, self.b = k1, b
        # Section headings count twice: they are short, precise descriptions of the chunk.
        self._docs = [tokenize(f"{c.section} {c.section} {c.text}") for c in chunks]
        self._tf = [Counter(d) for d in self._docs]
        self._avgdl = sum(map(len, self._docs)) / max(len(self._docs), 1)
        df: Counter[str] = Counter()
        for doc in self._docs:
            df.update(set(doc))
        n = len(self._docs)
        self._idf = {t: math.log(1 + (n - f + 0.5) / (f + 0.5)) for t, f in df.items()}

    async def search(self, query: str, k: int = TOP_K) -> list[Hit]:
        return self.search_sync(query, k)

    def search_sync(self, query: str, k: int = TOP_K) -> list[Hit]:
        terms = tokenize(query)
        if not terms:
            return []
        scored = []
        for i, tf in enumerate(self._tf):
            dl = len(self._docs[i])
            score = 0.0
            for t in terms:
                if t not in tf:
                    continue
                f = tf[t]
                score += self._idf[t] * f * (self.k1 + 1) / (f + self.k1 * (1 - self.b + self.b * dl / self._avgdl))
            if score >= MIN_SCORE:
                scored.append(Hit(self.chunks[i], score))
        scored.sort(key=lambda h: h.score, reverse=True)
        return scored[:k]


def store_from_files(files: list[tuple[Path, str, bool]]) -> BM25Store:
    """Build an in-memory store from (path, title, safety_critical) tuples."""
    chunks: list[Chunk] = []
    for path, title, safety_critical in files:
        chunks += chunk_markdown(path.stem, title, path.read_text(encoding="utf-8"), safety_critical)
    return BM25Store(chunks)
