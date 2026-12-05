"""Hybrid knowledge search over one business's approved documents (P3-06).

Vector similarity (pgvector, cosine) and full-text search (Postgres tsvector) are fused with reciprocal rank
fusion. A hit is kept only if it is semantically close enough, or a lexical match that is at least loosely
related; otherwise the agent gets nothing and must say it does not know.
Every query runs inside the tenant's context (RLS), and is filtered to the agent's business.
"""

from __future__ import annotations

from relay_runtime.agent.knowledge import TOP_K, Chunk, Hit
from relay_runtime.platform import db
from relay_runtime.platform.embeddings import embed_query

# Calibrated on the restaurant knowledge set with bge-small-en-v1.5 (27 Nov 2026): relevant questions scored
# 0.66-0.90 with keyword matches; off-topic ones ("capital of Mongolia", "tell me a joke", "Hi") stayed <= 0.55.
# Re-check with tests/test_platform.py when changing the embedding model.
MIN_SIMILARITY = 0.72
MIN_SIMILARITY_WITH_KEYWORDS = 0.62
# Broad questions that name a document ("what's on the menu?") score low against any single section (0.52-0.59
# on 30 Nov 2026) but are clearly about that document; off-topic questions never match a title.
MIN_SIMILARITY_TITLE_MATCH = 0.50
# Only near-best hits are returned: a weak extra section next to the right one (e.g. "Children" at 0.60 next to
# "Gift cards" at 0.75 because "visit" matched the "Visiting us" title) made small models answer "not sure".
MAX_GAP_FROM_BEST = 0.12

SEARCH_SQL = """
WITH q AS (
    SELECT $1::vector AS v,
           CASE WHEN plainto_tsquery('english', $2)::text = '' THEN NULL
                ELSE replace(plainto_tsquery('english', $2)::text, '&', '|')::tsquery END AS t
),
docs AS (
    SELECT id, title, safety_critical FROM kb_document
     WHERE business_id = $3 AND approved AND status = 'ready'
),
vec AS (
    SELECT c.id, row_number() OVER (ORDER BY c.embedding <=> q.v) AS r
      FROM kb_chunk c JOIN docs d ON d.id = c.document_id, q
     ORDER BY c.embedding <=> q.v LIMIT 20
),
fts AS (
    -- Keywords match the chunk and its document's title ("menu" finds every chunk of the Menu).
    SELECT c.id, row_number() OVER (ORDER BY ts_rank_cd(c.tsv || to_tsvector('english', d.title), q.t) DESC) AS r
      FROM kb_chunk c JOIN docs d ON d.id = c.document_id, q
     WHERE q.t IS NOT NULL AND (c.tsv || to_tsvector('english', d.title)) @@ q.t
     ORDER BY ts_rank_cd(c.tsv || to_tsvector('english', d.title), q.t) DESC LIMIT 20
)
SELECT d.id AS document_id, d.title, d.safety_critical, c.section, c.text,
       1 - (c.embedding <=> (SELECT v FROM q)) AS similarity,
       fts.id IS NOT NULL AS lexical,
       (SELECT t FROM q) IS NOT NULL AND to_tsvector('english', d.title) @@ (SELECT t FROM q) AS title_match,
       coalesce(1.0 / (60 + vec.r), 0) + coalesce(1.0 / (60 + fts.r), 0) AS score
  FROM kb_chunk c
  JOIN docs d ON d.id = c.document_id
  LEFT JOIN vec ON vec.id = c.id
  LEFT JOIN fts ON fts.id = c.id
 WHERE vec.id IS NOT NULL OR fts.id IS NOT NULL
 ORDER BY score DESC
 LIMIT $4
"""


class PgKnowledgeStore:
    def __init__(self, workspace_id: str, business_id: str) -> None:
        self.workspace_id = workspace_id
        self.business_id = business_id

    async def search(self, query: str, k: int = TOP_K) -> list[Hit]:
        if not query.strip():
            return []
        vector = await embed_query(query)
        async with db.tenant(self.workspace_id) as conn:
            rows = await conn.fetch(SEARCH_SQL, vector, query, self.business_id, k * 3)
        hits = []
        for r in rows:
            sim = float(r["similarity"])
            if (
                sim >= MIN_SIMILARITY
                or (r["lexical"] and sim >= MIN_SIMILARITY_WITH_KEYWORDS)
                or (r["title_match"] and sim >= MIN_SIMILARITY_TITLE_MATCH)
            ):
                chunk = Chunk(str(r["document_id"]), r["title"], r["section"], r["text"], r["safety_critical"])
                hits.append(Hit(chunk, sim))
        if hits:
            best = max(h.score for h in hits)
            hits = [h for h in hits if h.score >= best - MAX_GAP_FROM_BEST]
        return hits[:k]
