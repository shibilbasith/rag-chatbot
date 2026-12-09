"""Postgres + pgvector access: a connection pool and the schema."""

from contextlib import contextmanager

from pgvector.psycopg import register_vector
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from .config import settings

SCHEMA = f"""
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS documents (
    id            UUID PRIMARY KEY,
    filename      TEXT NOT NULL,
    size_bytes    BIGINT NOT NULL,
    page_count    INT NOT NULL DEFAULT 0,
    chunk_count   INT NOT NULL DEFAULT 0,
    status        TEXT NOT NULL DEFAULT 'queued',   -- queued | extracting | embedding | ready | failed
    error         TEXT,
    summary       TEXT,
    suggested_questions JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per chunk. `embedding` drives semantic search, `tsv` drives keyword search.
-- The uploaded PDF itself, kept in the database so it survives hosts with ephemeral disks.
CREATE TABLE IF NOT EXISTS document_files (
    document_id  UUID PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    data         BYTEA NOT NULL
);

CREATE TABLE IF NOT EXISTS chunks (
    id           BIGSERIAL PRIMARY KEY,
    document_id  UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page         INT NOT NULL,          -- 1-based PDF page number
    chunk_index  INT NOT NULL,          -- order within the document
    text         TEXT NOT NULL,
    embedding    vector({settings.embedding_dim}) NOT NULL,
    tsv          tsvector GENERATED ALWAYS AS (to_tsvector('english', text)) STORED
);

-- HNSW = approximate nearest-neighbour index for cosine distance (<=>)
CREATE INDEX IF NOT EXISTS chunks_embedding_hnsw
    ON chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS chunks_tsv_gin ON chunks USING gin (tsv);
CREATE INDEX IF NOT EXISTS chunks_document_id ON chunks (document_id);

CREATE TABLE IF NOT EXISTS chats (
    id          UUID PRIMARY KEY,
    title       TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS messages (
    id          UUID PRIMARY KEY,
    chat_id     UUID NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    role        TEXT NOT NULL,                       -- user | assistant
    content     TEXT NOT NULL,                       -- plain text (used as history for the LLM)
    blocks      JSONB NOT NULL DEFAULT '[]'::jsonb,  -- assistant: [{{text, citations:[...]}}]
    sources     JSONB NOT NULL DEFAULT '[]'::jsonb,  -- assistant: retrieved chunks shown to Claude
    feedback    SMALLINT,                            -- 1 = thumbs up, -1 = thumbs down
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messages_chat_id ON messages (chat_id, created_at);

-- Research agent. The LangGraph state itself is checkpointed by PostgresSaver in
-- its own tables (checkpoints, checkpoint_blobs, ...), keyed by thread_id = run id.
CREATE TABLE IF NOT EXISTS research_runs (
    id             UUID PRIMARY KEY,
    topic          TEXT NOT NULL,
    depth          TEXT NOT NULL DEFAULT 'standard',      -- quick | standard | deep
    use_documents  BOOLEAN NOT NULL DEFAULT true,
    document_ids   JSONB,                                 -- null = all ready documents
    status         TEXT NOT NULL DEFAULT 'queued',        -- queued | running | completed | failed | cancelled | interrupted
    stage          TEXT,                                  -- recalling | planning | researching | evaluating | writing | saving
    plan           JSONB,
    sources        JSONB NOT NULL DEFAULT '[]'::jsonb,    -- light view of every source found
    notes          JSONB NOT NULL DEFAULT '[]'::jsonb,
    coverage       JSONB,
    report_title   TEXT,
    report         TEXT,                                  -- markdown, citations as [n]
    report_blocks  JSONB NOT NULL DEFAULT '[]'::jsonb,    -- [{{text, citations:[...]}}]
    report_sources JSONB NOT NULL DEFAULT '[]'::jsonb,    -- source ids, index = citation source_index
    stats          JSONB NOT NULL DEFAULT '{{}}'::jsonb,
    error          TEXT,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at   TIMESTAMPTZ
);

-- Durable timeline of a run (streamed to the UI, replayed on reload).
CREATE TABLE IF NOT EXISTS research_events (
    id          BIGSERIAL PRIMARY KEY,
    run_id      UUID NOT NULL REFERENCES research_runs(id) ON DELETE CASCADE,
    seq         INT NOT NULL,
    type        TEXT NOT NULL,
    data        JSONB NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS research_events_run ON research_events (run_id, seq);

-- Long-term memory: findings from finished runs, recalled by similarity in later runs.
CREATE TABLE IF NOT EXISTS research_memories (
    id            BIGSERIAL PRIMARY KEY,
    run_id        UUID NOT NULL REFERENCES research_runs(id) ON DELETE CASCADE,
    topic         TEXT NOT NULL,
    content       TEXT NOT NULL,
    source_title  TEXT,
    source_url    TEXT,
    embedding     vector({settings.embedding_dim}) NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS research_memories_hnsw
    ON research_memories USING hnsw (embedding vector_cosine_ops);
"""


def _configure(conn):
    register_vector(conn)


pool = ConnectionPool(
    settings.database_url,
    min_size=1,
    max_size=settings.db_pool_max,
    open=False,
    configure=_configure,
    kwargs={"row_factory": dict_row, "autocommit": True},
)


def init_db() -> None:
    # The vector extension must exist before register_vector() runs on a pooled
    # connection, so apply the schema on a plain connection first, then open the pool.
    import psycopg

    with psycopg.connect(settings.database_url, autocommit=True) as conn:
        conn.execute(SCHEMA)
    pool.open(wait=True, timeout=30)


@contextmanager
def get_conn():
    with pool.connection() as conn:
        yield conn


def load_pdf(doc_id) -> bytes | None:
    """The PDF's bytes: from Postgres, or from the legacy storage folder for older uploads."""
    with get_conn() as conn:
        row = conn.execute("SELECT data FROM document_files WHERE document_id=%s", [doc_id]).fetchone()
    if row:
        return bytes(row["data"])
    path = settings.storage_dir / f"{doc_id}.pdf"
    return path.read_bytes() if path.exists() else None
