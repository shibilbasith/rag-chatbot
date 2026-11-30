"""The research agent's tools: definitions sent to Claude and their executors.

Every piece of evidence a tool returns is registered as a *source* with a
stable id (S1, S2, ...). Claude refers to sources by id in its notes, the
evaluator scores them by id, and the writer receives them as citable
`search_result` blocks.
"""

import threading
from dataclasses import dataclass, field
from urllib.parse import urlparse, urlunparse

from pydantic import BaseModel, Field, ValidationError

from ..retrieval import hybrid_search
from . import web

# ---------------------------------------------------------------- definitions

_WEB_SEARCH = {
    "name": "web_search",
    "description": (
        "Search the web. Returns up to `max_results` results (title, URL, snippet), each registered as a "
        "source with an id like S4. Snippets are short and can be stale or out of context; fetch the page "
        "before relying on a specific claim. Use focused queries, and vary the wording or add terms such as "
        "a year, 'official', 'study', 'report' or a site name to reach primary sources."
    ),
    "input_schema": {
        "type": "object",
        "properties": {
            "query": {"type": "string", "description": "The search query."},
            "max_results": {"type": "integer", "description": "1-10, default 6."},
        },
        "required": ["query"],
        "additionalProperties": False,
    },
}

_FETCH_PAGE = {
    "name": "fetch_page",
    "description": (
        "Read a web page or online PDF and return its main text (truncated for long pages). Pass a URL, or "
        "the id of a source from web_search (e.g. 'S4'). Use it on the most promising, authoritative results: "
        "official sites, papers, primary data, reputable outlets. Reading is limited per run."
    ),
    "input_schema": {
        "type": "object",
        "properties": {"url": {"type": "string", "description": "A URL or a source id such as 'S4'."}},
        "required": ["url"],
        "additionalProperties": False,
    },
}

_SEARCH_DOCUMENTS = {
    "name": "search_documents",
    "description": (
        "Search the user's own uploaded documents (their private knowledge base) with hybrid semantic + "
        "keyword search. Returns the best-matching passages with filename and page, each registered as a "
        "source. Use it whenever the topic could relate to the user's documents, and to compare them with "
        "what the web says."
    ),
    "input_schema": {
        "type": "object",
        "properties": {"query": {"type": "string", "description": "What to look for."}},
        "required": ["query"],
        "additionalProperties": False,
    },
}

_SAVE_NOTE = {
    "name": "save_note",
    "description": (
        "Record one key finding in your research notes (working memory). The report is written from these "
        "notes and the sources, so save every fact, figure, date, definition or disagreement you will want in "
        "the report, as you find it. One specific finding per note, with the ids of the sources that support it."
    ),
    "input_schema": {
        "type": "object",
        "properties": {
            "finding": {"type": "string", "description": "The finding, stated specifically (numbers, dates, names)."},
            "source_ids": {
                "type": "array",
                "items": {"type": "string"},
                "description": "Ids of the supporting sources, e.g. ['S3', 'S7'].",
            },
            "sub_question_id": {"type": "string", "description": "The plan sub-question it answers, e.g. 'Q2'."},
        },
        "required": ["finding", "source_ids", "sub_question_id"],
        "additionalProperties": False,
    },
}


def tool_definitions(use_documents: bool) -> list[dict]:
    tools = [_WEB_SEARCH, _FETCH_PAGE]
    if use_documents:
        tools.append(_SEARCH_DOCUMENTS)
    tools.append(_SAVE_NOTE)
    # Streamed requests with client tools: stream tool inputs as generated.
    # The API then skips input validation, so every input is validated below.
    return [{**t, "eager_input_streaming": True} for t in tools]


class _WebSearchIn(BaseModel):
    query: str = Field(min_length=1, max_length=400)
    max_results: int = 6


class _FetchIn(BaseModel):
    url: str = Field(min_length=2, max_length=2000)


class _DocSearchIn(BaseModel):
    query: str = Field(min_length=1, max_length=400)


class _NoteIn(BaseModel):
    finding: str = Field(min_length=3, max_length=2000)
    source_ids: list[str]
    sub_question_id: str = ""


_INPUT_MODELS = {
    "web_search": _WebSearchIn,
    "fetch_page": _FetchIn,
    "search_documents": _DocSearchIn,
    "save_note": _NoteIn,
}

# ---------------------------------------------------------------- source registry


def normalize_url(url: str) -> str:
    p = urlparse(url.strip())
    path = p.path.rstrip("/") or "/"
    return urlunparse((p.scheme.lower(), (p.hostname or "").lower(), path, "", p.query, ""))


def _domain(url: str) -> str:
    host = (urlparse(url).hostname or "").lower()
    return host[4:] if host.startswith("www.") else host


class Registry:
    """The run's sources and notes, shared by tool calls that run in parallel."""

    def __init__(self, sources: dict[str, dict], notes: list[dict], fetches: int):
        self.sources = {k: dict(v) for k, v in sources.items()}
        self.notes = list(notes)
        self.fetches = fetches
        self._lock = threading.Lock()
        self._by_url = {normalize_url(s["url"]): s["id"] for s in self.sources.values() if s.get("url")}
        self._by_chunk = {s["chunk_id"]: s["id"] for s in self.sources.values() if s.get("chunk_id") is not None}

    def _new_id(self) -> str:
        return f"S{len(self.sources) + 1}"

    def add_web(self, url: str, title: str, snippet: str, published: str | None, query: str | None) -> str:
        with self._lock:
            key = normalize_url(url)
            if key in self._by_url:
                return self._by_url[key]
            sid = self._new_id()
            self.sources[sid] = {
                "id": sid,
                "kind": "web",
                "title": title,
                "url": url,
                "domain": _domain(url),
                "snippet": snippet,
                "content": None,
                "published": published,
                "query": query,
                "fetched": False,
            }
            self._by_url[key] = sid
            return sid

    def set_page(self, sid: str, page: web.Page) -> None:
        with self._lock:
            s = self.sources[sid]
            s.update(content=page.text, fetched=True, truncated=page.truncated)
            if page.title and (not s.get("title") or s["title"] == s["url"]):
                s["title"] = page.title
            if page.published and not s.get("published"):
                s["published"] = page.published

    def add_chunk(self, c, query: str) -> str:
        with self._lock:
            if c.chunk_id in self._by_chunk:
                return self._by_chunk[c.chunk_id]
            sid = self._new_id()
            self.sources[sid] = {
                "id": sid,
                "kind": "document",
                "title": f"{c.filename} (page {c.page})",
                "url": None,
                "domain": "Your documents",
                "snippet": c.text[:300],
                "content": c.text,
                "published": None,
                "query": query,
                "fetched": True,
                "document_id": c.document_id,
                "filename": c.filename,
                "page": c.page,
                "chunk_id": c.chunk_id,
            }
            self._by_chunk[c.chunk_id] = sid
            return sid

    def resolve(self, url_or_id: str) -> tuple[str | None, str]:
        """-> (existing source id or None, url)"""
        ref = url_or_id.strip()
        if ref.upper() in self.sources:
            s = self.sources[ref.upper()]
            return s["id"], s.get("url") or ""
        return self._by_url.get(normalize_url(ref)), ref

    def add_note(self, finding: str, source_ids: list[str], sub_question_id: str) -> dict:
        with self._lock:
            note = {
                "id": f"N{len(self.notes) + 1}",
                "finding": finding.strip(),
                "source_ids": source_ids,
                "sub_question_id": sub_question_id,
            }
            self.notes.append(note)
            return note

    def claim_fetch(self, limit: int) -> bool:
        with self._lock:
            if self.fetches >= limit:
                return False
            self.fetches += 1
            return True

    def release_fetch(self) -> None:
        """A fetch that failed doesn't count against the budget."""
        with self._lock:
            self.fetches -= 1


def light_source(s: dict) -> dict:
    """What the UI and the events carry: everything but the full page text."""
    out = {k: v for k, v in s.items() if k != "content"}
    out["excerpt"] = (s.get("content") or s.get("snippet") or "")[:500]
    out["content_chars"] = len(s.get("content") or "")
    return out


# ---------------------------------------------------------------- execution


@dataclass
class Outcome:
    content: str
    is_error: bool = False
    summary: str = ""  # one line for the activity timeline
    source_ids: list[str] = field(default_factory=list)
    note: dict | None = None


@dataclass
class ToolEnv:
    registry: Registry
    use_documents: bool
    document_ids: list[str] | None
    max_fetches: int


def run_tool(name: str, raw_input: object, env: ToolEnv) -> Outcome:
    model = _INPUT_MODELS.get(name)
    if model is None:
        return Outcome(f"Unknown tool {name!r}.", is_error=True, summary="unknown tool")
    try:
        args = model.model_validate(raw_input)
    except ValidationError as e:
        return Outcome(f"Invalid input for {name}: {e.errors(include_url=False)}", is_error=True, summary="invalid input")

    try:
        if name == "web_search":
            return _web_search(args, env)
        if name == "fetch_page":
            return _fetch(args, env)
        if name == "search_documents":
            return _search_documents(args, env)
        return _save_note(args, env)
    except web.FetchError as e:
        return Outcome(f"Could not read the page: {e}", is_error=True, summary=str(e))
    except Exception as e:  # network errors, search API errors, ...
        return Outcome(f"{name} failed: {type(e).__name__}: {e}"[:500], is_error=True, summary=f"{type(e).__name__}")


def _web_search(args: _WebSearchIn, env: ToolEnv) -> Outcome:
    hits = web.web_search(args.query, max(1, min(args.max_results, 10)))
    if not hits:
        return Outcome(f"No results for {args.query!r}. Try different wording.", summary="no results")
    lines, ids = [], []
    for h in hits:
        sid = env.registry.add_web(h.url, h.title, h.snippet, h.published, args.query)
        ids.append(sid)
        date = f" ({h.published})" if h.published else ""
        lines.append(f"[{sid}] {h.title}{date}\n{h.url}\n{h.snippet}")
    return Outcome("\n\n".join(lines), summary=f"{len(hits)} results", source_ids=ids)


def _fetch(args: _FetchIn, env: ToolEnv) -> Outcome:
    sid, url = env.registry.resolve(args.url)
    if sid and env.registry.sources[sid].get("fetched"):
        s = env.registry.sources[sid]
        return Outcome(
            f"[{sid}] {s['title']} (already read)\n\n{s.get('content') or s.get('snippet')}",
            summary="already read",
            source_ids=[sid],
        )
    if not url.startswith(("http://", "https://")):
        return Outcome(f"{args.url!r} is neither a URL nor a known source id.", is_error=True, summary="bad reference")
    if not env.registry.claim_fetch(env.max_fetches):
        return Outcome(
            f"Page-reading limit reached ({env.max_fetches} pages for this run). Work with what you have.",
            is_error=True,
            summary="read limit reached",
        )
    try:
        page = web.fetch_page(url)
    except Exception:
        env.registry.release_fetch()
        raise
    if sid is None:
        sid = env.registry.add_web(page.url, page.title, page.text[:300], page.published, None)
    env.registry.set_page(sid, page)
    s = env.registry.sources[sid]
    head = f"[{sid}] {s['title']}\n{page.url}"
    if s.get("published"):
        head += f"\nPublished: {s['published']}"
    if page.truncated:
        head += "\n(Long page: text truncated.)"
    return Outcome(f"{head}\n\n{page.text}", summary=f"read {len(page.text):,} chars", source_ids=[sid])


def _search_documents(args: _DocSearchIn, env: ToolEnv) -> Outcome:
    if not env.use_documents:
        return Outcome("Document search is turned off for this run.", is_error=True, summary="disabled")
    chunks = hybrid_search(args.query, env.document_ids, top_k=6)
    if not chunks:
        return Outcome("No matching passages in the user's documents.", summary="no matches")
    lines, ids = [], []
    for c in chunks:
        sid = env.registry.add_chunk(c, args.query)
        ids.append(sid)
        lines.append(f"[{sid}] {c.filename}, page {c.page}\n{c.text}")
    return Outcome("\n\n".join(lines), summary=f"{len(chunks)} passages", source_ids=ids)


def _save_note(args: _NoteIn, env: ToolEnv) -> Outcome:
    ids = [i.strip().upper() for i in args.source_ids]
    unknown = [i for i in ids if i not in env.registry.sources]
    if unknown:
        return Outcome(
            f"Unknown source ids {unknown}. Cite only ids returned by your tools.", is_error=True, summary="unknown source ids"
        )
    note = env.registry.add_note(args.finding, ids, args.sub_question_id.strip().upper())
    return Outcome(f"Saved as {note['id']}.", summary=note["finding"][:120], source_ids=ids, note=note)
