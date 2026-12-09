import json
import logging
import uuid
from collections.abc import Iterator
from contextlib import asynccontextmanager

from fastapi import BackgroundTasks, FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field

from . import llm
from .config import settings
from .db import get_conn, init_db, load_pdf, pool
from .embeddings import get_model
from .ingest import ingest_document
from .research import runner as research_runner
from .research.api import router as research_router
from .retrieval import hybrid_search

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)
log = logging.getLogger("docchat")


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    # Re-queue documents interrupted by a restart.
    with get_conn() as conn:
        conn.execute(
            "UPDATE documents SET status='failed', error='Interrupted by a server restart; re-upload the file.' "
            "WHERE status IN ('queued','extracting','embedding')"
        )
    research_runner.init()  # LangGraph checkpoint tables + compiled research graph
    get_model()  # warm the embedding model (downloads on first run)
    yield
    pool.close()


app = FastAPI(title="DocChat API", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(research_router)

DOC_COLUMNS = (
    "id::text AS id, filename, size_bytes, page_count, chunk_count, status, error, "
    "summary, suggested_questions, created_at"
)


# ---------------------------------------------------------------- health / stats


@app.get("/api/health")
def health():
    return {"ok": True, "llm_configured": llm.is_configured(), "provider": llm.provider(), "model": llm.model()}


@app.get("/api/stats")
def stats():
    with get_conn() as conn:
        row = conn.execute(
            """SELECT
                 (SELECT count(*) FROM documents) AS documents,
                 (SELECT coalesce(sum(page_count),0) FROM documents WHERE status='ready') AS pages,
                 (SELECT count(*) FROM chunks) AS chunks,
                 (SELECT coalesce(sum(size_bytes),0) FROM documents) AS storage_bytes,
                 (SELECT count(*) FROM messages WHERE role='user') AS queries"""
        ).fetchone()
    return row


# ---------------------------------------------------------------- documents


@app.get("/api/documents")
def list_documents():
    with get_conn() as conn:
        return conn.execute(f"SELECT {DOC_COLUMNS} FROM documents ORDER BY created_at DESC").fetchall()


@app.get("/api/documents/{doc_id}")
def get_document(doc_id: uuid.UUID):
    with get_conn() as conn:
        doc = conn.execute(f"SELECT {DOC_COLUMNS} FROM documents WHERE id=%s", [doc_id]).fetchone()
    if not doc:
        raise HTTPException(404, "Document not found")
    return doc


@app.post("/api/documents", status_code=201)
async def upload_documents(background: BackgroundTasks, files: list[UploadFile] = File(...)):
    created = []
    max_bytes = settings.max_upload_mb * 1024 * 1024
    for f in files:
        name = f.filename or "document.pdf"
        data = await f.read()
        if not name.lower().endswith(".pdf") or not data.startswith(b"%PDF"):
            raise HTTPException(400, f"{name} is not a PDF file")
        if len(data) > max_bytes:
            raise HTTPException(413, f"{name} is larger than {settings.max_upload_mb} MB")

        doc_id = str(uuid.uuid4())
        with get_conn() as conn, conn.transaction():
            doc = conn.execute(
                f"INSERT INTO documents (id, filename, size_bytes) VALUES (%s,%s,%s) RETURNING {DOC_COLUMNS}",
                [doc_id, name, len(data)],
            ).fetchone()
            conn.execute("INSERT INTO document_files (document_id, data) VALUES (%s,%s)", [doc_id, data])
        created.append(doc)
        background.add_task(ingest_document, doc_id, name)
    return created


@app.delete("/api/documents/{doc_id}", status_code=204)
def delete_document(doc_id: uuid.UUID):
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM documents WHERE id=%s", [doc_id])
    if cur.rowcount == 0:
        raise HTTPException(404, "Document not found")
    (settings.storage_dir / f"{doc_id}.pdf").unlink(missing_ok=True)


@app.get("/api/documents/{doc_id}/file")
def document_file(doc_id: uuid.UUID):
    data = load_pdf(doc_id)
    if data is None:
        raise HTTPException(404, "File not found")
    return Response(data, media_type="application/pdf", headers={"Cache-Control": "private, max-age=3600"})


# ---------------------------------------------------------------- retrieval debug


class SearchRequest(BaseModel):
    query: str = Field(min_length=1)
    document_ids: list[str] | None = None
    top_k: int | None = Field(default=None, ge=1, le=50)


@app.post("/api/search")
def search(req: SearchRequest):
    """Retrieval only, no LLM. Handy for inspecting what the chatbot would see."""
    return [c.to_dict() for c in hybrid_search(req.query, req.document_ids, req.top_k)]


# ---------------------------------------------------------------- chats


class ChatCreate(BaseModel):
    title: str = "New chat"


class ChatUpdate(BaseModel):
    title: str = Field(min_length=1, max_length=200)


@app.get("/api/chats")
def list_chats():
    with get_conn() as conn:
        return conn.execute(
            "SELECT id::text AS id, title, created_at, updated_at FROM chats ORDER BY updated_at DESC LIMIT 100"
        ).fetchall()


@app.post("/api/chats", status_code=201)
def create_chat(body: ChatCreate):
    with get_conn() as conn:
        return conn.execute(
            "INSERT INTO chats (id, title) VALUES (%s,%s) RETURNING id::text AS id, title, created_at, updated_at",
            [str(uuid.uuid4()), body.title[:200]],
        ).fetchone()


@app.get("/api/chats/{chat_id}")
def get_chat(chat_id: uuid.UUID):
    with get_conn() as conn:
        chat = conn.execute(
            "SELECT id::text AS id, title, created_at, updated_at FROM chats WHERE id=%s", [chat_id]
        ).fetchone()
        if not chat:
            raise HTTPException(404, "Chat not found")
        chat["messages"] = conn.execute(
            "SELECT id::text AS id, role, content, blocks, sources, feedback, created_at "
            "FROM messages WHERE chat_id=%s ORDER BY created_at",
            [chat_id],
        ).fetchall()
    return chat


@app.patch("/api/chats/{chat_id}")
def rename_chat(chat_id: uuid.UUID, body: ChatUpdate):
    with get_conn() as conn:
        row = conn.execute(
            "UPDATE chats SET title=%s WHERE id=%s RETURNING id::text AS id, title, created_at, updated_at",
            [body.title, chat_id],
        ).fetchone()
    if not row:
        raise HTTPException(404, "Chat not found")
    return row


@app.delete("/api/chats/{chat_id}", status_code=204)
def delete_chat(chat_id: uuid.UUID):
    with get_conn() as conn:
        conn.execute("DELETE FROM chats WHERE id=%s", [chat_id])


class Feedback(BaseModel):
    feedback: int | None = Field(default=None, ge=-1, le=1)


@app.patch("/api/messages/{message_id}")
def message_feedback(message_id: uuid.UUID, body: Feedback):
    with get_conn() as conn:
        conn.execute("UPDATE messages SET feedback=%s WHERE id=%s", [body.feedback, message_id])
    return {"ok": True}


class AskRequest(BaseModel):
    content: str = Field(default="", max_length=4000)
    document_ids: list[str] | None = None  # None/empty = search all documents
    regenerate: bool = False  # re-answer the last question instead of asking a new one


def _sse(event: dict) -> str:
    return f"data: {json.dumps(event, default=str)}\n\n"


@app.post("/api/chats/{chat_id}/messages")
def ask(chat_id: uuid.UUID, req: AskRequest):
    """The RAG loop, streamed as Server-Sent Events:
    rewrite -> retrieve -> generate (with citations) -> persist."""
    if not llm.is_configured():
        raise HTTPException(503, llm.missing_key_message())
    with get_conn() as conn:
        chat = conn.execute("SELECT id, title FROM chats WHERE id=%s", [chat_id]).fetchone()
        if not chat:
            raise HTTPException(404, "Chat not found")
        history = conn.execute(
            "SELECT id::text AS id, role, content FROM messages WHERE chat_id=%s ORDER BY created_at",
            [chat_id],
        ).fetchall()

    if req.regenerate:
        if history and history[-1]["role"] == "assistant":
            with get_conn() as conn:
                conn.execute("DELETE FROM messages WHERE id=%s", [history[-1]["id"]])
            history = history[:-1]
        if not history or history[-1]["role"] != "user":
            raise HTTPException(400, "Nothing to regenerate")
        question = history[-1]["content"]
        history = history[:-1]
        user_msg_id = None
    else:
        question = req.content.strip()
        if not question:
            raise HTTPException(400, "Question is empty")
        user_msg_id = str(uuid.uuid4())
        with get_conn() as conn:
            conn.execute(
                "INSERT INTO messages (id, chat_id, role, content) VALUES (%s,%s,'user',%s)",
                [user_msg_id, chat_id, question],
            )
            if chat["title"] == "New chat" and not history:
                conn.execute(
                    "UPDATE chats SET title=%s WHERE id=%s", [question[:80], chat_id]
                )

    def run() -> Iterator[str]:
        if user_msg_id:
            yield _sse({"type": "user_message", "id": user_msg_id})
        try:
            yield _sse({"type": "status", "stage": "searching"})
            search_query = llm.rewrite_query(question, history)
            chunks = hybrid_search(search_query, req.document_ids or None)
            sources = [{"index": i, **c.to_dict()} for i, c in enumerate(chunks)]
            yield _sse({"type": "sources", "query": search_query, "sources": sources})

            yield _sse({"type": "status", "stage": "generating"})
            blocks: list[dict] = []
            stop: dict = {}
            for ev in llm.stream_answer(question, chunks, history):
                if ev["type"] == "block":
                    blocks.append({"text": "", "citations": []})
                elif ev["type"] == "text":
                    blocks[ev["index"]]["text"] += ev["text"]
                elif ev["type"] == "citation":
                    blocks[ev["index"]]["citations"].append(ev["citation"])
                elif ev["type"] == "stop":
                    stop = ev
                    continue
                yield _sse(ev)

            content = "".join(b["text"] for b in blocks).strip()
            if stop.get("stop_reason") == "refusal" and not content:
                content = "I can't help with that request."
                blocks = [{"text": content, "citations": []}]

            msg_id = str(uuid.uuid4())
            with get_conn() as conn:
                conn.execute(
                    "INSERT INTO messages (id, chat_id, role, content, blocks, sources) "
                    "VALUES (%s,%s,'assistant',%s,%s,%s)",
                    [msg_id, chat_id, content, Jsonb(blocks), Jsonb(sources)],
                )
                conn.execute("UPDATE chats SET updated_at=now() WHERE id=%s", [chat_id])
            yield _sse({**stop, "type": "done", "message_id": msg_id})
        except Exception as e:
            log.exception("chat failed")
            yield _sse({"type": "error", "message": llm.friendly_error(e) or "Something went wrong while answering."})

    return StreamingResponse(
        run(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# ---------------------------------------------------------------- frontend
# In production the built React app (frontend/dist) is served by this same
# server, so the UI and /api share one origin. In dev, Vite serves it instead.

if settings.frontend_dist.is_dir():
    _dist = settings.frontend_dist.resolve()

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        if path.startswith("api/"):
            raise HTTPException(404, "Not found")
        file = (_dist / path).resolve()
        if path and file.is_file() and file.is_relative_to(_dist):
            # Vite fingerprints everything under assets/, so it can be cached forever.
            cache = "public, max-age=31536000, immutable" if path.startswith("assets/") else "no-cache"
            return FileResponse(file, headers={"Cache-Control": cache})
        return FileResponse(_dist / "index.html", headers={"Cache-Control": "no-cache"})
