"""Hybrid retrieval: semantic (pgvector) + keyword (Postgres full-text),
merged with Reciprocal Rank Fusion (RRF).

Why both?
  * Vector search understands meaning: "time off" finds "vacation days".
  * Keyword search nails exact tokens the embedding blurs: policy numbers,
    names, acronyms, error codes.
RRF merges the two ranked lists without needing their scores to be
comparable: score(chunk) = sum over lists of 1 / (k + rank).
"""

import re
from dataclasses import asdict, dataclass, field

from .config import settings
from .db import get_conn
from .embeddings import embed_query


@dataclass
class RetrievedChunk:
    chunk_id: int
    document_id: str
    filename: str
    page: int
    chunk_index: int
    text: str
    score: float = 0.0  # fused RRF score
    similarity: float | None = None  # cosine similarity, if found by vector search
    vector_rank: int | None = None
    keyword_rank: int | None = None
    matched_by: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return asdict(self)


_BASE_SELECT = """
    SELECT c.id AS chunk_id, c.document_id::text AS document_id, d.filename,
           c.page, c.chunk_index, c.text {extra}
    FROM chunks c JOIN documents d ON d.id = c.document_id
    WHERE d.status = 'ready' {doc_filter}
"""


def _doc_filter(document_ids: list[str] | None) -> tuple[str, list]:
    if document_ids:
        return "AND c.document_id = ANY(%s::uuid[])", [document_ids]
    return "", []


def vector_search(query: str, document_ids: list[str] | None, limit: int) -> list[dict]:
    qvec = embed_query(query)
    where, params = _doc_filter(document_ids)
    sql = (
        _BASE_SELECT.format(extra=", 1 - (c.embedding <=> %s) AS similarity", doc_filter=where)
        + " ORDER BY c.embedding <=> %s LIMIT %s"
    )
    with get_conn() as conn:
        return conn.execute(sql, [qvec, *params, qvec, limit]).fetchall()


def _to_or_tsquery(query: str) -> str | None:
    # OR the words together: natural questions rarely contain *every* word of
    # the answer, so AND (plainto_tsquery) is far too strict. to_tsquery
    # stems the words and drops stop words.
    words = [w for w in re.findall(r"[A-Za-z0-9]+", query) if len(w) > 1]
    return " | ".join(words) if words else None


def keyword_search(query: str, document_ids: list[str] | None, limit: int) -> list[dict]:
    tsq = _to_or_tsquery(query)
    if not tsq:
        return []
    where, params = _doc_filter(document_ids)
    sql = (
        "WITH q AS (SELECT to_tsquery('english', %s) AS query) "
        + _BASE_SELECT.format(extra=", ts_rank_cd(c.tsv, q.query) AS rank", doc_filter=where)
        .replace("FROM chunks c", "FROM q, chunks c")
        + " AND c.tsv @@ q.query ORDER BY rank DESC LIMIT %s"
    )
    with get_conn() as conn:
        return conn.execute(sql, [tsq, *params, limit]).fetchall()


def hybrid_search(
    query: str,
    document_ids: list[str] | None = None,
    top_k: int | None = None,
) -> list[RetrievedChunk]:
    top_k = top_k or settings.retrieval_top_k
    n = settings.retrieval_candidates
    k = settings.rrf_k

    fused: dict[int, RetrievedChunk] = {}

    def entry(row: dict) -> RetrievedChunk:
        cid = row["chunk_id"]
        if cid not in fused:
            fused[cid] = RetrievedChunk(
                chunk_id=cid,
                document_id=row["document_id"],
                filename=row["filename"],
                page=row["page"],
                chunk_index=row["chunk_index"],
                text=row["text"],
            )
        return fused[cid]

    for rank, row in enumerate(vector_search(query, document_ids, n), start=1):
        e = entry(row)
        e.similarity = round(float(row["similarity"]), 4)
        e.vector_rank = rank
        e.score += 1.0 / (k + rank)
        e.matched_by.append("semantic")

    for rank, row in enumerate(keyword_search(query, document_ids, n), start=1):
        e = entry(row)
        e.keyword_rank = rank
        e.score += 1.0 / (k + rank)
        e.matched_by.append("keyword")

    ranked = sorted(fused.values(), key=lambda c: c.score, reverse=True)[:top_k]
    for c in ranked:
        c.score = round(c.score, 5)
    return ranked
