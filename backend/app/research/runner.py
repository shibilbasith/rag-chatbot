"""Runs research graphs in background threads and relays their progress.

Each run gets an in-memory event bus while it executes. Durable events
(plan, tool calls, sources, evaluations, the final report, ...) are also
written to `research_events`, so a page reload or a second viewer can replay
the timeline. Token-level report deltas are only kept in memory.
"""

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import anthropic
from langgraph.checkpoint.postgres import PostgresSaver

from ..config import settings
from ..db import pool
from . import control, store
from .graph import build_graph

log = logging.getLogger(__name__)

BUS_LINGER_S = 120  # keep a finished run's bus around so connected viewers can drain it
RECURSION_LIMIT = 400  # graph steps per execution (deep runs take ~150)


class Bus:
    def __init__(self, run_id: str, first_seq: int):
        self.run_id = run_id
        self.first_seq = first_seq
        self.events: list[dict] = []
        self.closed = False
        self._cond = threading.Condition()

    def emit(self, event: dict, persist: bool = True) -> None:
        with self._cond:
            ev = {"seq": self.first_seq + len(self.events), **event}
            self.events.append(ev)
            self._cond.notify_all()
        if persist:
            try:
                store.add_event(self.run_id, ev["seq"], ev)
            except Exception:
                log.exception("could not persist research event")

    def wait(self, after: int, timeout: float) -> tuple[list[dict], bool]:
        """Events with seq > after (blocking up to `timeout`), and whether the bus is closed."""
        with self._cond:
            self._cond.wait_for(lambda: self.closed or (self.events and self.events[-1]["seq"] > after), timeout)
            start = max(0, after + 1 - self.first_seq)
            return self.events[start:], self.closed

    def close(self) -> None:
        with self._cond:
            self.closed = True
            self._cond.notify_all()


_executor = ThreadPoolExecutor(max_workers=settings.research_max_concurrent, thread_name_prefix="research")
_buses: dict[str, Bus] = {}
_buses_lock = threading.Lock()
_saver: PostgresSaver | None = None
_graph = None


def init() -> None:
    """Create LangGraph's checkpoint tables and compile the graph (call after init_db)."""
    global _saver, _graph
    _saver = PostgresSaver(pool)
    _saver.setup()
    _graph = build_graph(_saver)
    store.mark_interrupted_runs()


def get_bus(run_id: str) -> Bus | None:
    return _buses.get(run_id)


def is_active(run_id: str) -> bool:
    bus = _buses.get(run_id)
    return bool(bus and not bus.closed)


def _new_bus(run_id: str) -> Bus:
    with _buses_lock:
        if run_id in _buses and not _buses[run_id].closed:
            raise RuntimeError("This run is already in progress.")
        control.clear(run_id)  # a stale cancel must not abort this execution
        bus = Bus(run_id, store.max_event_seq(run_id) + 1)
        _buses[run_id] = bus
        return bus


def _drop_bus_later(run_id: str, bus: Bus) -> None:
    def drop():
        with _buses_lock:
            if _buses.get(run_id) is bus:
                del _buses[run_id]

    t = threading.Timer(BUS_LINGER_S, drop)
    t.daemon = True
    t.start()


def _initial_state(run: dict) -> dict:
    return {
        "run_id": run["id"],
        "topic": run["topic"],
        "depth": run["depth"],
        "use_documents": run["use_documents"],
        "document_ids": run["document_ids"],
    }


def start(run: dict) -> None:
    bus = _new_bus(run["id"])
    bus.emit({"type": "run_status", "status": "queued"})
    _executor.submit(_execute, run["id"], _initial_state(run), bus)


def resume(run: dict) -> None:
    """Continue from the last checkpoint: LangGraph re-runs the step that was
    interrupted and carries on. A run that never reached its first checkpoint
    starts over."""
    config = {"configurable": {"thread_id": run["id"]}}
    has_checkpoint = bool(_graph.get_state(config).values)
    bus = _new_bus(run["id"])
    store.update_run(run["id"], status="queued", error=None)
    bus.emit({"type": "run_status", "status": "queued", "resumed": has_checkpoint})
    _executor.submit(_execute, run["id"], None if has_checkpoint else _initial_state(run), bus)


def cancel(run_id: str) -> None:
    control.cancel(run_id)


def delete_checkpoints(run_id: str) -> None:
    if _saver is not None:
        _saver.delete_thread(run_id)


def _error_message(e: Exception) -> str:
    if isinstance(e, anthropic.AuthenticationError):
        return "The Anthropic API key was rejected."
    if isinstance(e, anthropic.RateLimitError):
        return "Rate limited by the Claude API. Resume the run in a moment."
    if isinstance(e, anthropic.APIStatusError):
        return f"Claude API error ({e.status_code}). Resume the run to retry from the last completed step."
    if isinstance(e, anthropic.APIConnectionError):
        return "Could not reach the Claude API. Resume the run to retry."
    return f"Research failed: {type(e).__name__}. Resume the run to retry from the last completed step."


def _execute(run_id: str, initial_state: dict | None, bus: Bus) -> None:
    config = {"configurable": {"thread_id": run_id}, "recursion_limit": RECURSION_LIMIT}
    t0 = time.monotonic()
    try:
        control.check(run_id)  # cancelled while queued
        store.update_run(run_id, status="running", error=None)
        bus.emit({"type": "run_status", "status": "running"})
        for event in _graph.stream(initial_state, config, stream_mode="custom"):
            persist = event.pop("_persist", True)
            bus.emit(event, persist)

        values = _graph.get_state(config).values
        prev = (store.get_run(run_id) or {}).get("stats") or {}
        usage = values.get("usage", {})
        stats = {
            "sources": len(values.get("sources", {})),
            "pages_read": values.get("fetches", 0),
            "notes": len(values.get("notes", [])),
            "rounds": values.get("round", 1),
            "tool_turns": values.get("total_turns", 0),
            "cited_sources": len(values.get("report", {}).get("source_ids", [])),
            "input_tokens": usage.get("input_tokens", 0),
            "output_tokens": usage.get("output_tokens", 0),
            "cache_read_tokens": usage.get("cache_read_input_tokens", 0),
            "llm_calls": usage.get("calls", 0),
            "elapsed_s": round(prev.get("elapsed_s", 0) + time.monotonic() - t0, 1),
        }
        store.update_run(run_id, status="completed", stage=None, stats=stats, error=None)
        bus.emit({"type": "done", "stats": stats})
    except control.Cancelled:
        store.update_run(run_id, status="cancelled", stage=None, error=None)
        bus.emit({"type": "run_status", "status": "cancelled"})
    except Exception as e:
        log.exception("research run %s failed", run_id)
        msg = _error_message(e)
        store.update_run(run_id, status="failed", stage=None, error=msg)
        bus.emit({"type": "error", "message": msg})
    finally:
        control.clear(run_id)
        bus.close()
        _drop_bus_later(run_id, bus)
