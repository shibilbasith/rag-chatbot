"""Postgres persistence for research runs, their event timeline, and the
agent's long-term memory (findings embedded with the same local BGE model the
document search uses)."""

import json

from psycopg.types.json import Jsonb

from ..config import settings
from ..db import get_conn
from ..embeddings import embed_passages, embed_query

RUN_COLUMNS = (
    "id::text AS id, topic, depth, use_documents, document_ids, status, stage, plan, sources, notes, "
    "coverage, report_title, report, report_blocks, report_sources, stats, error, created_at, updated_at, completed_at"
)
LIST_COLUMNS = (
    "id::text AS id, topic, depth, status, stage, report_title, error, "
    "jsonb_array_length(sources) AS source_count, stats, created_at, updated_at, completed_at"
)

JSON_FIELDS = {"document_ids", "plan", "sources", "notes", "coverage", "report_blocks", "report_sources", "stats"}


def create_run(run_id: str, topic: str, depth: str, use_documents: bool, document_ids: list[str] | None) -> dict:
    with get_conn() as conn:
        return conn.execute(
            f"INSERT INTO research_runs (id, topic, depth, use_documents, document_ids) "
            f"VALUES (%s,%s,%s,%s,%s) RETURNING {RUN_COLUMNS}",
            [run_id, topic, depth, use_documents, Jsonb(document_ids) if document_ids else None],
        ).fetchone()


def update_run(run_id: str, **fields) -> None:
    if not fields:
        return
    cols = ", ".join(f"{k} = %s" for k in fields) + ", updated_at = now()"
    values = [Jsonb(v) if k in JSON_FIELDS and v is not None else v for k, v in fields.items()]
    if fields.get("status") in ("completed", "failed", "cancelled"):
        cols += ", completed_at = now()"
    with get_conn() as conn:
        conn.execute(f"UPDATE research_runs SET {cols} WHERE id = %s", [*values, run_id])


def get_run(run_id: str) -> dict | None:
    with get_conn() as conn:
        return conn.execute(f"SELECT {RUN_COLUMNS} FROM research_runs WHERE id = %s", [run_id]).fetchone()


def list_runs(limit: int = 100) -> list[dict]:
    with get_conn() as conn:
        return conn.execute(
            f"SELECT {LIST_COLUMNS} FROM research_runs ORDER BY created_at DESC LIMIT %s", [limit]
        ).fetchall()


def delete_run(run_id: str) -> bool:
    with get_conn() as conn:
        return conn.execute("DELETE FROM research_runs WHERE id = %s", [run_id]).rowcount > 0


def mark_interrupted_runs() -> None:
    """Runs that were executing when the server stopped. Their LangGraph state is
    checkpointed, so they can be resumed from the last completed step."""
    with get_conn() as conn:
        conn.execute(
            "UPDATE research_runs SET status='interrupted', "
            "error='Interrupted by a server restart. Resume to continue from the last completed step.' "
            "WHERE status IN ('queued','running')"
        )


# ---------------------------------------------------------------- events


def add_event(run_id: str, seq: int, event: dict) -> None:
    data = {k: v for k, v in event.items() if k not in ("seq", "type")}
    with get_conn() as conn:
        conn.execute(
            "INSERT INTO research_events (run_id, seq, type, data) VALUES (%s,%s,%s,%s)",
            [run_id, seq, event["type"], Jsonb(json.loads(json.dumps(data, default=str)))],
        )


def list_events(run_id: str, after: int = -1, before: int | None = None) -> list[dict]:
    sql = "SELECT seq, type, data FROM research_events WHERE run_id = %s AND seq > %s"
    params: list = [run_id, after]
    if before is not None:
        sql += " AND seq < %s"
        params.append(before)
    with get_conn() as conn:
        rows = conn.execute(sql + " ORDER BY seq", params).fetchall()
    return [{"seq": r["seq"], "type": r["type"], **r["data"]} for r in rows]


def max_event_seq(run_id: str) -> int:
    with get_conn() as conn:
        row = conn.execute("SELECT coalesce(max(seq), -1) AS m FROM research_events WHERE run_id = %s", [run_id]).fetchone()
    return row["m"]


# ---------------------------------------------------------------- long-term memory


def recall_memories(topic: str, exclude_run: str, limit: int = 6) -> list[dict]:
    qvec = embed_query(topic)
    with get_conn() as conn:
        rows = conn.execute(
            """SELECT m.content, m.topic, m.source_title, m.source_url, m.created_at, m.run_id::text AS run_id,
                      1 - (m.embedding <=> %s) AS similarity
               FROM research_memories m
               WHERE m.run_id <> %s
               ORDER BY m.embedding <=> %s
               LIMIT %s""",
            [qvec, exclude_run, qvec, limit],
        ).fetchall()
    return [
        {**r, "similarity": round(float(r["similarity"]), 3), "created_at": r["created_at"].date().isoformat()}
        for r in rows
        if r["similarity"] >= settings.research_memory_min_similarity
    ]


def save_memories(run_id: str, topic: str, items: list[dict]) -> int:
    """items: [{content, source_title, source_url}]"""
    if not items:
        return 0
    vectors = embed_passages([f"{topic}: {i['content']}" for i in items])
    with get_conn() as conn, conn.transaction():
        conn.execute("DELETE FROM research_memories WHERE run_id = %s", [run_id])
        with conn.cursor() as cur:
            cur.executemany(
                "INSERT INTO research_memories (run_id, topic, content, source_title, source_url, embedding) "
                "VALUES (%s,%s,%s,%s,%s,%s)",
                [(run_id, topic, i["content"], i.get("source_title"), i.get("source_url"), v) for i, v in zip(items, vectors)],
            )
    return len(items)
