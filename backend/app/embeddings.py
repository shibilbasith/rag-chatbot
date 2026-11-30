"""Local embedding model (fastembed runs BGE through ONNX Runtime on the CPU).

BGE is asymmetric: passages are embedded as-is, while queries get an
instruction prefix. fastembed handles that through `embed` vs `query_embed`.
"""

import threading

import numpy as np
from fastembed import TextEmbedding

from .config import BACKEND_DIR, settings

_model: TextEmbedding | None = None
_lock = threading.Lock()


def get_model() -> TextEmbedding:
    global _model
    if _model is None:
        with _lock:
            if _model is None:
                # First call downloads the model (~65 MB) into backend/.cache/fastembed.
                _model = TextEmbedding(
                    model_name=settings.embedding_model,
                    cache_dir=str(BACKEND_DIR / ".cache" / "fastembed"),
                )
    return _model


def embed_passages(texts: list[str], batch_size: int = 32) -> list[np.ndarray]:
    return list(get_model().embed(texts, batch_size=batch_size))


def embed_query(text: str) -> np.ndarray:
    return next(iter(get_model().query_embed(text)))
