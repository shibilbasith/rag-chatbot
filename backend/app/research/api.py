"""HTTP API for the research agent (mounted at /api/research)."""

import json
import uuid
from collections.abc import Iterator
from typing import Literal

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from .. import llm
from ..db import get_conn
from . import runner, store, web

router = APIRouter(prefix="/api/research", tags=["research"])


class ResearchCreate(BaseModel):
    topic: str = Field(min_length=3, max_length=2000)
    depth: Literal["quick", "standard", "deep"] = "standard"
    use_documents: bool = True
    document_ids: list[str] | None = None  # None/empty = all ready documents


def _require_llm() -> None:
    if not llm.is_configured():
        raise HTTPException(503, "ANTHROPIC_API_KEY is not set on the server (backend/.env).")


def _run_or_404(run_id: uuid.UUID) -> dict:
    run = store.get_run(str(run_id))
    if not run:
        raise HTTPException(404, "Research run not found")
    return run


@router.get("/config")
def research_config():
    return {"search_provider": web.search_provider()}


@router.get("")
def list_research():
    return store.list_runs()


@router.post("", status_code=201)
def create_research(body: ResearchCreate):
    _require_llm()
    use_docs = body.use_documents
    if use_docs:
        with get_conn() as conn:
            ready = conn.execute("SELECT count(*) AS n FROM documents WHERE status='ready'").fetchone()["n"]
        use_docs = ready > 0
    run = store.create_run(str(uuid.uuid4()), body.topic.strip(), body.depth, use_docs, body.document_ids or None)
    runner.start(run)
    return run


@router.get("/{run_id}")
def get_research(run_id: uuid.UUID):
    return _run_or_404(run_id)


@router.post("/{run_id}/cancel")
def cancel_research(run_id: uuid.UUID):
    _run_or_404(run_id)
    if not runner.is_active(str(run_id)):
        raise HTTPException(409, "This run is not in progress.")
    runner.cancel(str(run_id))
    return {"ok": True}


@router.post("/{run_id}/resume")
def resume_research(run_id: uuid.UUID):
    _require_llm()
    run = _run_or_404(run_id)
    if runner.is_active(run["id"]):
        raise HTTPException(409, "This run is already in progress.")
    if run["status"] not in ("failed", "cancelled", "interrupted"):
        raise HTTPException(409, f"A {run['status']} run cannot be resumed.")
    runner.resume(run)
    return {"ok": True}


@router.delete("/{run_id}", status_code=204)
def delete_research(run_id: uuid.UUID):
    rid = str(run_id)
    if runner.is_active(rid):
        runner.cancel(rid)
    if not store.delete_run(rid):  # cascades to events and long-term memories
        raise HTTPException(404, "Research run not found")
    runner.delete_checkpoints(rid)


def _sse(event: dict) -> str:
    return f"data: {json.dumps(event, default=str)}\n\n"


@router.get("/{run_id}/events")
def research_events(run_id: uuid.UUID, after: int = -1):
    """The run's timeline as Server-Sent Events: stored events first, then
    live ones while the run executes. Reconnect with `after` = last seq seen."""
    rid = str(_run_or_404(run_id)["id"])

    def gen() -> Iterator[str]:
        last = after
        bus = runner.get_bus(rid)
        # Stored events older than the live bus (earlier executions, or all of them).
        for ev in store.list_events(rid, after=last, before=bus.first_seq if bus else None):
            last = ev["seq"]
            yield _sse(ev)
        if bus:
            while True:
                events, closed = bus.wait(last, timeout=15)
                for ev in events:
                    last = ev["seq"]
                    yield _sse(ev)
                if closed and not events:
                    break
                if not events:
                    yield ": keepalive\n\n"
        yield _sse({"type": "end"})

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
