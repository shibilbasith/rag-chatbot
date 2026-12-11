# DocChat: a RAG chatbot for your PDFs

**▶ Live demo:** [docchat-ecly.onrender.com](https://docchat-ecly.onrender.com/)

Upload PDFs, ask questions, and get answers that cite the exact page they came
from. Click a citation and the PDF opens beside the chat with the passage
highlighted.

| Layer | Tech |
|---|---|
| Frontend | Vite + React 19 + TypeScript, Tailwind v4, shadcn/ui, TanStack Query, Zustand, react-pdf |
| API | FastAPI (Python 3.10+) |
| PDF parsing | PyMuPDF |
| Embeddings | `BAAI/bge-small-en-v1.5` (384-dim), run locally on the CPU by fastembed (ONNX), free with no API key |
| Vector store | Postgres 16 + pgvector (HNSW index) + Postgres full-text search |
| LLM | Claude (Anthropic SDK, native citations), or free: Google Gemini / OpenRouter (OpenAI-compatible API, `[n]` citations parsed into the same format) |

---

## Quick start

```bash
# 1. Postgres + pgvector
docker compose up -d                      # listens on localhost:5433

# 2. Backend
cd backend
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
cp .env.example .env                      # then set GEMINI_API_KEY, OPENROUTER_API_KEY or ANTHROPIC_API_KEY
.venv/bin/uvicorn app.main:app --port 8010 --reload

# 3. Frontend (new terminal)
cd frontend
npm install
npm run dev                               # http://localhost:5173 (proxies /api -> :8010)
```

After the first install, `./dev.sh` starts all three. On first start the backend downloads the embedding
model (~65 MB) into `backend/.cache/fastembed`.

A sample document is in `samples/employee_handbook.pdf`. Try asking *"How many paid
vacation days do I get in my first year?"*

---

## How it works

```
 INGEST (once per PDF, background task)        ASK (every question, streamed over SSE)
 ──────────────────────────────────────        ───────────────────────────────────────
 upload ─► extract text per page (PyMuPDF)      question (+ chat history)
        ─► chunk (~1000 chars, 150 overlap)        │ 1. rewrite follow-ups into a standalone query (Claude)
        ─► embed each chunk (bge-small)            │ 2. embed the query (same model)
        ─► INSERT into chunks                      │ 3. hybrid search ─ vector top-20  ┐
             (text, page, vector, tsvector)        │                └ keyword top-20 ┴► RRF ─► top 8
        ─► summary + suggested questions           │ 4. Claude answers from the 8 chunks, passed as
             (Claude, optional)                    │    `search_result` blocks with citations on
                                                   │ 5. stream text + citations ─► UI chips ─► PDF viewer
                                                   ▼ 6. save the message, its citations and sources
```

### 1. Extraction & chunking ([backend/app/chunking.py](backend/app/chunking.py))
- PyMuPDF reads each page as layout **blocks** (paragraphs). Line breaks inside a paragraph are
  joined, and words hyphenated across lines are re-joined.
- Chunks **never span two pages**, so every citation maps to exactly one page in the viewer.
- Inside a page, whole paragraphs are packed into ~1000-character chunks. Long paragraphs fall back
  to whole sentences, so chunks don't cut mid-sentence.
- Consecutive chunks **overlap** by up to 150 characters of whole sentences. A fact sitting on a
  boundary therefore appears complete in at least one chunk.

### 2. Embeddings ([backend/app/embeddings.py](backend/app/embeddings.py))
- An embedding maps text to a vector, so texts with similar *meaning* get nearby vectors.
- BGE is *asymmetric*: passages are embedded as-is, while queries get a retrieval instruction prefix.
  fastembed handles this through `embed()` vs `query_embed()`.
- The model runs locally, so documents never leave your machine for indexing. Only the retrieved
  chunks are sent to Claude.

### 3. Storage ([backend/app/db.py](backend/app/db.py))
- `chunks.embedding vector(384)` with an **HNSW** index (`vector_cosine_ops`) gives fast approximate
  nearest-neighbour search with the `<=>` cosine-distance operator.
- `chunks.tsv` is a generated `tsvector` column with a GIN index, for keyword search.

### 4. Retrieval ([backend/app/retrieval.py](backend/app/retrieval.py))
- **Semantic search:** `ORDER BY embedding <=> query_vector LIMIT 20`. This finds paraphrases
  ("time off" → "vacation").
- **Keyword search:** Postgres full-text search with the query words OR-ed together, ranked by
  `ts_rank_cd`. This catches exact tokens embeddings blur, such as IDs ("RW-204"), names and acronyms.
- **Reciprocal Rank Fusion:** `score = Σ 1 / (60 + rank)` across both lists. Chunks found by both
  methods rise to the top, and the two methods' scores never have to be compared.
- Results are limited to the documents ticked in the Knowledge-base panel.
- `POST /api/search` runs retrieval alone (no LLM), so you can inspect what the model will see.
  The UI also shows this under **"N passages retrieved"** on each answer.

### 5. Generation ([backend/app/llm.py](backend/app/llm.py))
- Each retrieved chunk is sent to Claude as a [`search_result`](https://platform.claude.com/docs/en/build-with-claude/search-results)
  content block with `citations: {enabled: true}`. Each block's text is split into sentences, so
  citations point at the exact sentences used rather than the whole chunk.
- Claude returns text blocks carrying `search_result_location` citations (which result, plus the
  cited text). These stream as `citations_delta` events, and the UI turns them into numbered chips.
- The system prompt requires answering **only** from the search results and saying so when the
  answer isn't there, to keep hallucination low.
- Follow-up questions are rewritten into standalone queries first. For example, "and in year
  three?" becomes "vacation days in the third year of employment". Without this, the follow-up
  can't be embedded meaningfully.
- Streaming uses `client.beta.messages.stream(...)` at effort `low` (chat-style answers), with
  server-side refusal fallbacks enabled (`fallbacks="default"`).

### 6. The viewer ([frontend/src/components/PdfViewer.tsx](frontend/src/components/PdfViewer.tsx))
- Clicking a citation opens the PDF at the chunk's page. The cited text is aligned against the pdf.js
  text layer using overlapping 8-word windows, and the matching lines are highlighted and scrolled
  into view.

---

## Research agent

Open **Research** in the sidebar, give it a topic, pick a depth, and the agent produces a cited report. It
plans the topic, searches the web (and optionally your documents), reads and vets the sources, and fills gaps
in follow-up rounds. It is a LangGraph state machine in [backend/app/research/](backend/app/research/):

```
START → recall → plan → research ⇄ tools ──→ evaluate ──→ write → remember → END
                          ▲                      │
                          └────── reflect ◄──────┘   (coverage gaps and rounds left)
```

| Node | What it does |
|---|---|
| `recall` | **Long-term memory:** vector search over findings saved by earlier runs (`research_memories`, same BGE embeddings) |
| `plan` | Claude (structured output) writes the objective, sub-questions Q1..Qn, seed queries and report outline |
| `research` | One Claude turn with **tool calling**. It thinks, then calls tools (several in parallel) |
| `tools` | Runs the calls concurrently and registers every result as a source `S1, S2, …` |
| `evaluate` | Claude scores each new source for relevance, credibility and recency (1-5), drops weak ones, checks each sub-question's coverage and lists gaps |
| `reflect` | Hands the gaps back to the research loop for another round (up to 1/2/3 rounds for quick/standard/deep) |
| `write` | Streams the report. Vetted sources go in as `search_result` blocks, so every citation points at real source text, like chat answers do |
| `remember` | Saves the run's findings (those backed by a source that passed evaluation) to long-term memory |

**Tools** ([tools.py](backend/app/research/tools.py)): `web_search`, `fetch_page` (HTML via trafilatura, or
PDF), `search_documents` (the chatbot's hybrid retrieval over your PDFs), and `save_note` (working memory). Tool
inputs are validated with pydantic. Page reads are budgeted per run.

**State and persistence:** the graph state is checkpointed to Postgres after every step by LangGraph's
`PostgresSaver` (thread id = run id). A run that fails (API error), is stopped, or is cut off by a server
restart can be **resumed** from its last completed step. The run's timeline (plan, tool calls, sources,
evaluations, report) is stored in `research_events` and streamed to the UI over SSE. Reloading the page
replays it.

**Safety:** pages are fetched only from public addresses. Private, loopback and link-local IPs are refused at
every redirect hop, so a URL in a search result can't reach the database or cloud metadata endpoints. Fetched
content is treated as data, not instructions.

**Search API:** set `TAVILY_API_KEY` to use [Tavily](https://tavily.com). Without it the agent uses DuckDuckGo
through the `ddgs` package (no key). DuckDuckGo throttles bursts, so searches run one at a time with retries,
and results can be thin. Use Tavily for dependable results.

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/research` | Start: `{topic, depth: quick\|standard\|deep, use_documents, document_ids?}` |
| `GET` | `/api/research` / `/api/research/{id}` | List runs / one run (plan, sources, notes, coverage, report) |
| `GET` | `/api/research/{id}/events?after=N` | SSE timeline: stored events, then live ones |
| `POST` | `/api/research/{id}/cancel` / `/resume` | Stop a run / resume it from its last checkpoint |
| `DELETE` | `/api/research/{id}` | Delete the run, its events, memories and checkpoints |

Research config (`backend/.env`): `TAVILY_API_KEY` (optional), `RESEARCH_EFFORT` (`medium`; used by the
research loop, planner and writer), `RESEARCH_MAX_CONCURRENT` (`2`; further runs queue),
`RESEARCH_PAGE_CHARS` (`12000`), `RESEARCH_MEMORY_MIN_SIMILARITY` (`0.72`).

---

## API

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/documents` | Upload one or more PDFs (multipart `files`) and start ingestion |
| `GET` | `/api/documents` | List documents with status (`queued → extracting → embedding → ready / failed`) |
| `DELETE` | `/api/documents/{id}` | Delete a document and its chunks |
| `GET` | `/api/documents/{id}/file` | Stream the PDF |
| `POST` | `/api/search` | Retrieval only: `{query, document_ids?, top_k?}` |
| `POST` | `/api/chats` / `GET /api/chats` | Create / list chats |
| `GET` | `/api/chats/{id}` | Chat with messages, citations and sources |
| `POST` | `/api/chats/{id}/messages` | Ask: `{content, document_ids?, regenerate?}` → SSE stream |
| `PATCH` | `/api/messages/{id}` | Thumbs up/down `{feedback: 1 \| -1 \| null}` |
| `GET` | `/api/stats`, `/api/health` | Usage numbers; whether an API key is configured |

SSE events: `user_message`, `status`, `sources`, `block`, `text`, `citation`, `done`, `error`.

## Configuration (`backend/.env`)

| Variable | Default | Notes |
|---|---|---|
| `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` / `OPENROUTER_API_KEY` | (none) | At least one is needed for answers (upload and search work without). Comma-separate several keys to rotate on rate limits. |
| `LLM_PROVIDER` | first key found | `anthropic`, `gemini` or `openrouter` |
| `LLM_MODEL` | `claude-opus-5-5` / `gemini-flash-latest` / `openrouter/free` | Main model (answers, research, reports) |
| `LLM_FAST_MODEL` | `LLM_MODEL` / `gemini-flash-lite-latest` / `openrouter/free` | Cheaper model for query rewriting, document summaries and source scoring |
| `CLAUDE_MODEL` | `claude-opus-5-5` | Same as `LLM_MODEL`, Anthropic only (kept for compatibility) |
| `CLAUDE_EFFORT` | `low` | `low`/`medium`/`high`: deeper reasoning costs more tokens and time |
| `EMBEDDING_MODEL` / `EMBEDDING_DIM` | `BAAI/bge-small-en-v1.5` / `384` | Changing these requires dropping the `chunks` table and re-uploading |
| `CHUNK_SIZE` / `CHUNK_OVERLAP` | `1000` / `150` | Characters |
| `RETRIEVAL_TOP_K` | `8` | Chunks sent to the model |
| `MAX_UPLOAD_MB` | `50` | |
| `EMBEDDING_THREADS` / `EMBEDDING_BATCH_SIZE` / `DB_POOL_MAX` / `RESEARCH_MAX_CONCURRENT` | all cores / `32` / `10` / `2` | Lower them on small hosts (the Docker image does) |

**Providers.** Claude gets the retrieved passages as `search_result` blocks and returns
citations natively. Gemini and OpenRouter models get numbered passages and are told to cite
them as `[n]`; the backend parses those markers out of the stream into the same citation
events, quoting the best-matching sentence of the cited passage. Native citations are more
precise. Free models are slower and rate limited, and a quick research run can take ~10 minutes.

## Deploy for free (Render + Neon)

The `Dockerfile` builds the frontend and serves it from FastAPI, so the app is one service on
one URL. Uploaded PDFs are stored in Postgres (`document_files`), because free hosts wipe
their disks on restart.

1. **Database:** create a free project at [neon.tech](https://neon.tech) (pgvector is
   included). Copy the connection string, using the **direct** host, not the `-pooler` one.
2. **LLM key:** a free key from [Google AI Studio](https://aistudio.google.com/apikey) or
   [OpenRouter](https://openrouter.ai/keys).
3. **Render:** push this repo to GitHub, then in [Render](https://render.com) choose
   **New > Blueprint**, pick the repo, and fill in `DATABASE_URL` and your LLM key.
   `render.yaml` sets up a free Docker web service with health checks on `/api/health`.

Free-tier limits: 512 MB RAM (the image is tuned for it: ~400-450 MB in use), the service
sleeps after 15 idle minutes (the first request after that takes about a minute), uploads are
capped at 10 MB, and Neon's free database holds 0.5 GB. The site is public: anyone with the
link can upload PDFs and spend your LLM quota.

Locally, the same image runs with
`docker build -t docchat . && docker run -p 10000:10000 -e DATABASE_URL=... -e GEMINI_API_KEY=... docchat`.

## Limitations / next steps
- **Scanned PDFs:** image-only PDFs have no text layer and are marked *failed*. Adding OCR
  (e.g. PyMuPDF + Tesseract) would fix that.
- **Single user, no auth:** everything is shared. Add users and a `user_id` column on documents
  and chats for multi-user.
- **Reranking:** a cross-encoder reranker over the top 20 fused results would further improve
  precision on large libraries.
- **Ingestion runs in-process** (FastAPI background tasks, one document at a time). For heavy
  use, move it to a job queue (RQ/Celery/Arq).
- **License note:** PyMuPDF is AGPL. For closed-source distribution, use its commercial license
  or switch to `pypdf`.
