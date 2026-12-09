"""Background ingestion: PDF -> pages -> chunks -> embeddings -> Postgres."""

import logging
import threading
import time

from psycopg.types.json import Jsonb

from . import llm
from .chunking import chunk_pages, extract_pages
from .config import settings
from .db import get_conn, load_pdf
from .embeddings import embed_passages

log = logging.getLogger(__name__)

# Embedding is CPU-bound; process one document at a time.
_ingest_lock = threading.Lock()


def _set(doc_id: str, **fields) -> None:
    cols = ", ".join(f"{k} = %s" for k in fields)
    with get_conn() as conn:
        conn.execute(f"UPDATE documents SET {cols} WHERE id = %s", [*fields.values(), doc_id])


def ingest_document(doc_id: str, filename: str) -> None:
    with _ingest_lock:
        t0 = time.perf_counter()
        try:
            _set(doc_id, status="extracting")
            pdf = load_pdf(doc_id)
            if pdf is None:
                raise FileNotFoundError("The uploaded file is missing; re-upload it.")
            pages = extract_pages(pdf)
            _set(doc_id, page_count=len(pages))

            chunks = chunk_pages(pages, settings.chunk_size, settings.chunk_overlap)
            if not chunks:
                raise ValueError(
                    "No extractable text found. This looks like a scanned/image-only PDF, "
                    "and OCR isn't supported yet."
                )

            _set(doc_id, status="embedding")
            vectors = embed_passages([c.text for c in chunks])

            with get_conn() as conn, conn.transaction():
                conn.execute("DELETE FROM chunks WHERE document_id = %s", [doc_id])
                with conn.cursor() as cur:
                    cur.executemany(
                        "INSERT INTO chunks (document_id, page, chunk_index, text, embedding) "
                        "VALUES (%s, %s, %s, %s, %s)",
                        [(doc_id, c.page, i, c.text, v) for i, (c, v) in enumerate(zip(chunks, vectors))],
                    )
            _set(doc_id, status="ready", chunk_count=len(chunks), error=None)
            log.info(
                "ingested %s: %d pages, %d chunks in %.1fs",
                filename, len(pages), len(chunks), time.perf_counter() - t0,
            )
        except Exception as e:
            log.exception("ingestion failed for %s", filename)
            _set(doc_id, status="failed", error=str(e)[:500])
            return

    # Outside the lock: a Claude call shouldn't hold up the next upload.
    if llm.is_configured():
        sample = "\n\n".join(c.text for c in chunks[:8])[:8000]
        result = llm.summarize_document(filename, sample)
        if result:
            summary, questions = result
            _set(doc_id, summary=summary, suggested_questions=Jsonb(questions))
