from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=BACKEND_DIR / ".env", extra="ignore")

    database_url: str = "postgresql://docchat:docchat@localhost:5433/docchat"
    storage_dir: Path = BACKEND_DIR / "storage"
    cors_origins: list[str] = ["http://localhost:5173", "http://127.0.0.1:5173"]

    # LLM
    anthropic_api_key: str = ""  # from backend/.env or the environment
    claude_model: str = "claude-opus-5-5"
    claude_effort: str = "low"  # chat answers grounded in sources don't need deep reasoning

    # Embeddings (local, via fastembed / ONNX). Changing the model changes the
    # vector size, so the chunks table must be rebuilt (re-upload documents).
    embedding_model: str = "BAAI/bge-small-en-v1.5"
    embedding_dim: int = 384

    # Chunking
    chunk_size: int = 1000  # characters (~250 tokens)
    chunk_overlap: int = 150

    # Retrieval
    retrieval_candidates: int = 20  # per method (vector / keyword) before fusion
    retrieval_top_k: int = 8  # chunks handed to Claude
    rrf_k: int = 60  # Reciprocal Rank Fusion constant

    max_upload_mb: int = 50

    # Research agent
    tavily_api_key: str = ""  # optional: Tavily search API. Without it, DuckDuckGo is used (no key).
    research_effort: str = "medium"  # effort for the research loop and the report writer
    research_max_concurrent: int = 2  # research runs executing at once; the rest queue
    research_page_chars: int = 12000  # max characters kept from each fetched web page
    research_memory_min_similarity: float = 0.72  # long-term memory recall threshold (cosine)


settings = Settings()
settings.storage_dir.mkdir(parents=True, exist_ok=True)
