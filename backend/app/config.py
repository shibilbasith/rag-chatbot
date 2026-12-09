from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=BACKEND_DIR / ".env", extra="ignore")

    database_url: str = "postgresql://docchat:docchat@localhost:5433/docchat"
    storage_dir: Path = BACKEND_DIR / "storage"  # legacy: PDFs now live in Postgres (document_files)
    frontend_dist: Path = BACKEND_DIR.parent / "frontend" / "dist"  # served at / when it exists
    db_pool_max: int = 10
    cors_origins: list[str] = ["http://localhost:5173", "http://127.0.0.1:5173"]

    # LLM. Provider: "anthropic", "gemini" or "openrouter"; empty = the first one
    # with an API key set (in that order). Keys may be comma-separated lists.
    llm_provider: str = ""
    llm_model: str = ""  # empty = the provider's default (claude_model for anthropic)
    llm_fast_model: str = ""  # cheaper model for small jobs; empty = provider default
    anthropic_api_key: str = ""  # from backend/.env or the environment
    gemini_api_key: str = ""  # free key: https://aistudio.google.com/apikey
    openrouter_api_key: str = ""  # free key: https://openrouter.ai/keys
    claude_model: str = "claude-opus-5-5"
    claude_effort: str = "low"  # chat answers grounded in sources don't need deep reasoning

    # Embeddings (local, via fastembed / ONNX). Changing the model changes the
    # vector size, so the chunks table must be rebuilt (re-upload documents).
    embedding_model: str = "BAAI/bge-small-en-v1.5"
    embedding_dim: int = 384
    embedding_cache_dir: Path = BACKEND_DIR / ".cache" / "fastembed"
    embedding_threads: int | None = None  # ONNX Runtime threads; None = all cores
    embedding_batch_size: int = 32  # lower it to save memory on small hosts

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
