"""Cooperative cancellation: graph nodes call `check(run_id)` between steps
and while streaming from Claude."""

import threading

_cancelled: set[str] = set()
_lock = threading.Lock()


class Cancelled(Exception):
    pass


def cancel(run_id: str) -> None:
    with _lock:
        _cancelled.add(run_id)


def clear(run_id: str) -> None:
    with _lock:
        _cancelled.discard(run_id)


def is_cancelled(run_id: str) -> bool:
    return run_id in _cancelled


def check(run_id: str) -> None:
    if run_id in _cancelled:
        raise Cancelled()
