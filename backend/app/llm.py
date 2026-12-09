"""Everything that talks to the language model.

Providers (LLM_PROVIDER, or auto-detected from whichever API key is set):
  * anthropic  - Claude through the Anthropic SDK: native `search_result`
                 citations, adaptive thinking, server-side refusal fallback
  * gemini     - Google Gemini through its OpenAI-compatible endpoint (free tier)
  * openrouter - any OpenRouter model, e.g. `openrouter/free` (free models)

The OpenAI-compatible providers have no native citations, so they are asked to
cite sources as [n] markers, which are parsed into the same citation events
Claude produces. The rest of the app only sees provider-neutral functions:

  * rewrite_query      - a follow-up ("and in year 2?") -> standalone search query
  * stream_answer      - answer from retrieved chunks, streamed with citations
  * summarize_document - one-line summary + suggested questions per PDF
  * parse              - structured output (a pydantic model)
  * stream_cited       - any answer grounded in sources, streamed with citations
  * agent_turn         - one tool-calling turn (the research agent)
"""

import json
import logging
import math
import os
import re
import threading
import uuid
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from types import SimpleNamespace

import anthropic
import openai
from pydantic import BaseModel, ValidationError

from .chunking import split_sentences
from .config import settings
from .retrieval import RetrievedChunk

log = logging.getLogger(__name__)

# Server-side refusal fallback (Anthropic): if the model declines (safety
# classifier), the API re-runs the request on a suitable fallback model.
FALLBACK_BETA = "server-side-fallback-2026-07-01"

PROVIDERS = {
    "anthropic": {"label": "Claude", "model": None, "fast": None},  # model: settings.claude_model
    "gemini": {
        "label": "Gemini",
        "base_url": "https://generativelanguage.googleapis.com/v1beta/openai/",
        "model": "gemini-flash-latest",
        "fast": "gemini-flash-lite-latest",
    },
    "openrouter": {
        "label": "OpenRouter",
        "base_url": "https://openrouter.ai/api/v1",
        "model": "openrouter/free",  # routes to a free model that supports the request
        "fast": "openrouter/free",
    },
}
_AUTO_ORDER = ("anthropic", "gemini", "openrouter")


# ---------------------------------------------------------------- configuration


def _keys(name: str) -> list[str]:
    """API keys for a provider. Several may be given, comma-separated: on a rate
    limit the next one is tried (handy with free tiers)."""
    raw = {
        "anthropic": settings.anthropic_api_key or os.environ.get("ANTHROPIC_API_KEY", ""),
        "gemini": settings.gemini_api_key,
        "openrouter": settings.openrouter_api_key,
    }[name]
    return [k.strip() for k in raw.split(",") if k.strip()]


def provider() -> str:
    chosen = settings.llm_provider.strip().lower()
    if chosen:
        if chosen not in PROVIDERS:
            raise ValueError(f"Unknown LLM_PROVIDER {chosen!r}; use one of {', '.join(PROVIDERS)}")
        return chosen
    return next((p for p in _AUTO_ORDER if _keys(p)), "anthropic")


def model(fast: bool = False) -> str:
    """The model id. `fast` = the cheaper model used for small jobs (query
    rewriting, document summaries, source scoring)."""
    p = provider()
    if fast and settings.llm_fast_model:
        return settings.llm_fast_model
    if settings.llm_model:
        return settings.llm_model
    if p == "anthropic":
        return settings.claude_model
    return PROVIDERS[p]["fast" if fast else "model"]


def label() -> str:
    return PROVIDERS[provider()]["label"]


def is_configured() -> bool:
    return bool(_keys(provider()))


def missing_key_message() -> str:
    return (
        "No LLM API key is set on the server. Set one of ANTHROPIC_API_KEY, GEMINI_API_KEY "
        "or OPENROUTER_API_KEY (backend/.env or the environment)."
    )


# ---------------------------------------------------------------- clients

_client: anthropic.Anthropic | None = None
_oa_clients: dict[str, list[openai.OpenAI]] = {}
_oa_next: dict[str, int] = {}
_oa_lock = threading.Lock()


def client() -> anthropic.Anthropic:
    global _client
    if _client is None:
        keys = _keys("anthropic")
        _client = anthropic.Anthropic(api_key=keys[0]) if keys else anthropic.Anthropic()
    return _client


def _oa_call(fn: Callable[[openai.OpenAI], object]):
    """Call an OpenAI-compatible provider, moving on to the next API key when
    one is rate limited."""
    p = provider()
    with _oa_lock:
        if p not in _oa_clients:
            headers = {"X-Title": "DocChat"} if p == "openrouter" else None
            _oa_clients[p] = [
                openai.OpenAI(
                    api_key=k, base_url=PROVIDERS[p]["base_url"], default_headers=headers,
                    max_retries=3, timeout=180,
                )
                for k in _keys(p)
            ]
            _oa_next[p] = 0
        clients = _oa_clients[p]
        start = _oa_next[p]
    if not clients:
        raise openai.AuthenticationError(
            missing_key_message(), response=_fake_response(401), body=None
        )
    for attempt in range(len(clients)):
        i = (start + attempt) % len(clients)
        try:
            return fn(clients[i])
        except openai.RateLimitError:
            if attempt == len(clients) - 1:
                raise
            log.warning("%s key %d rate limited, trying the next key", p, i + 1)
            with _oa_lock:
                _oa_next[p] = (i + 1) % len(clients)


def _fake_response(status: int):
    import httpx

    return httpx.Response(status, request=httpx.Request("POST", "https://invalid/"))


def friendly_error(e: Exception) -> str | None:
    """A short user-facing message for a provider error, or None if `e` isn't one."""
    name = label()
    if isinstance(e, (anthropic.AuthenticationError, openai.AuthenticationError)):
        return f"The {name} API key was rejected (or is missing)."
    if isinstance(e, (anthropic.RateLimitError, openai.RateLimitError)):
        return f"Rate limited by the {name} API, please retry shortly."
    if isinstance(e, (anthropic.APIStatusError, openai.APIStatusError)):
        return f"{name} API error ({e.status_code})."
    if isinstance(e, (anthropic.APIConnectionError, openai.APIConnectionError)):
        return f"Could not reach the {name} API."
    return None


def _usage(input_tokens: int = 0, output_tokens: int = 0, **extra) -> SimpleNamespace:
    return SimpleNamespace(input_tokens=input_tokens or 0, output_tokens=output_tokens or 0, **extra)


def _oa_usage(u) -> SimpleNamespace:
    if u is None:
        return _usage()
    return _usage(getattr(u, "prompt_tokens", 0), getattr(u, "completion_tokens", 0))


_STOP = {"stop": "end_turn", "tool_calls": "tool_use", "function_call": "tool_use", "length": "max_tokens", "content_filter": "refusal"}


# ---------------------------------------------------------------- structured output


def _extract_json(text: str) -> str:
    text = text.strip()
    fence = re.search(r"```(?:json)?\s*(.*?)```", text, re.S)
    if fence:
        text = fence.group(1).strip()
    start, end = text.find("{"), text.rfind("}")
    return text[start : end + 1] if start != -1 and end > start else text


def parse(model_cls: type[BaseModel], system: str | None, content: str, *, effort: str = "low",
          max_tokens: int = 16000, fast: bool = False) -> SimpleNamespace:
    """Structured output. Returns an object with `.parsed_output` (an instance of
    `model_cls`, or None) and `.usage`."""
    if provider() == "anthropic":
        kwargs = {"system": system} if system else {}
        resp = client().messages.parse(
            model=model(fast),
            max_tokens=max_tokens,
            output_config={"effort": effort},
            messages=[{"role": "user", "content": content}],
            output_format=model_cls,
            **kwargs,
        )
        return SimpleNamespace(parsed_output=resp.parsed_output, usage=resp.usage)

    schema = json.dumps(model_cls.model_json_schema())
    sys_text = (system + "\n\n" if system else "") + (
        "Reply with only a JSON object (no prose, no code fences) that matches this JSON Schema:\n" + schema
    )
    messages = [{"role": "system", "content": sys_text}, {"role": "user", "content": content}]
    usage = _usage()
    json_mode = True
    for attempt in range(3):
        kwargs = {"response_format": {"type": "json_object"}} if json_mode else {}
        try:
            resp = _oa_call(lambda c: c.chat.completions.create(model=model(fast), messages=messages, **kwargs))
        except openai.BadRequestError:
            if not json_mode:
                raise
            json_mode = False  # some models reject response_format; ask in the prompt only
            continue
        u = _oa_usage(resp.usage)
        usage = _usage(usage.input_tokens + u.input_tokens, usage.output_tokens + u.output_tokens)
        text = resp.choices[0].message.content or ""
        try:
            return SimpleNamespace(parsed_output=model_cls.model_validate_json(_extract_json(text)), usage=usage)
        except ValidationError as e:
            log.info("structured output did not validate (attempt %d): %s", attempt + 1, str(e)[:300])
            messages = [
                *messages,
                {"role": "assistant", "content": text},
                {"role": "user", "content": f"That JSON was invalid:\n{str(e)[:1500]}\nReply again with only the corrected JSON object."},
            ]
    return SimpleNamespace(parsed_output=None, usage=usage)


# ---------------------------------------------------------------- answers with citations


@dataclass
class CitableSource:
    title: str
    text: str
    source: str = ""  # an id/URL for the source (Anthropic search_result `source`)


_WORD = re.compile(r"[a-z0-9]+")


def _best_sentence(text: str, claim: str) -> str:
    """The source sentence that best supports `claim` (word overlap), used as the
    citation's quoted text when the model only gave a [n] marker."""
    sentences = split_sentences(text.replace("\n", " ")) or [text]
    want = set(_WORD.findall(claim.lower()))
    best, best_score = sentences[0], -1.0
    for s in sentences:
        words = set(_WORD.findall(s.lower()))
        score = len(want & words) / math.sqrt(len(words) + 1)
        if score > best_score:
            best, best_score = s, score
    return best[:600]


CITE_RULES = """

The search results are numbered. Cite them inline: put the result number in square brackets right after the sentence it supports, e.g. "New employees get 15 vacation days.[1]" or "...[2][4]". Cite only numbers that exist, cite every factual sentence, and do not add a list of sources or references at the end."""

_MARK = re.compile(r"\[((?:S?\d+)(?:\s*[,;]\s*S?\d+)*)\]")
_PARTIAL = re.compile(r"\[[S\d,;\s]{0,40}$")


class _CitationParser:
    """Turns streamed text with [n] markers into block/text/citation events.
    A block is a stretch of text and the citations that follow it."""

    def __init__(self, sources: list[CitableSource], aliases: dict[str, int] | None = None):
        self.sources = sources
        self.aliases = aliases or {}
        self.buf = ""
        self.index = -1
        self.block_text = ""
        self.cited: set[int] = set()
        self.ws = ""  # trailing whitespace held back: dropped if a marker follows ("days [1].")

    def _new_block(self) -> list[dict]:
        self.index += 1
        self.block_text, self.cited = "", set()
        return [{"type": "block", "index": self.index}]

    def _text(self, text: str, final: bool = False) -> list[dict]:
        text = self.ws + text
        stripped = text if final else text.rstrip()
        self.ws = text[len(stripped):]
        text = stripped
        if not text:
            return []
        events: list[dict] = []
        if self.index >= 0 and self.cited:
            # Punctuation straight after a marker ("...days [1].") stays with that block.
            lead = re.match(r"^[.,;:!?)]+", text)
            if lead:
                events.append({"type": "text", "index": self.index, "text": lead.group(0)})
                self.block_text += lead.group(0)
                text = text[lead.end():]
                if not text:
                    return events
            events += self._new_block()
        elif self.index < 0:
            events += self._new_block()
        self.block_text += text
        events.append({"type": "text", "index": self.index, "text": text})
        return events

    def _resolve(self, marker: str) -> list[int] | None:
        """Source indexes for a marker, or None if it isn't a citation (e.g. `a[0]`)."""
        out = []
        for ref in re.split(r"\s*[,;]\s*", marker):
            i = self.aliases.get(ref) if ref.startswith("S") else int(ref) - 1
            if i is None or not (0 <= i < len(self.sources)):
                return None
            out.append(i)
        return out

    def _cite(self, refs: list[int]) -> list[dict]:
        self.ws = ""
        events: list[dict] = []
        if self.index < 0:
            events += self._new_block()
        for i in refs:
            if i in self.cited:
                continue
            self.cited.add(i)
            s = self.sources[i]
            events.append({
                "type": "citation",
                "index": self.index,
                "citation": {"source_index": i, "cited_text": _best_sentence(s.text, self.block_text), "title": s.title},
            })
        return events

    def feed(self, text: str) -> list[dict]:
        self.buf += text
        events: list[dict] = []
        while self.buf:
            i = self.buf.find("[")
            if i == -1:
                events += self._text(self.buf)
                self.buf = ""
                break
            events += self._text(self.buf[:i])
            self.buf = self.buf[i:]
            m = _MARK.match(self.buf)
            refs = self._resolve(m.group(1)) if m else None
            if refs is not None:
                events += self._cite(refs)
                self.buf = self.buf[m.end():]
            elif _PARTIAL.fullmatch(self.buf):
                break  # may still become a marker: wait for more text
            else:
                events += self._text("[", final=True)
                self.buf = self.buf[1:]
        return events

    def flush(self) -> list[dict]:
        events = self._text(self.buf, final=True)
        self.buf = ""
        return events


def stream_cited(system: str, sources: list[CitableSource], prompt: str, *, history: list[dict] | None = None,
                 max_tokens: int = 64000, effort: str | None = None, aliases: dict[str, int] | None = None,
                 check: Callable[[], None] | None = None) -> Iterator[dict]:
    """Answer `prompt` from `sources`, streamed as events:
      {"type": "block", "index": i}                       a new answer segment starts
      {"type": "text", "index": i, "text": "..."}         streamed text
      {"type": "citation", "index": i, "citation": {...}} the segment cites source `source_index`
      {"type": "stop", "stop_reason": "...", "model": "...", "usage": {...}}
    `aliases` maps other ids the model may cite (e.g. "S3") to source indexes.
    `check` is called as events arrive (raise from it to cancel)."""
    history = history or []
    if provider() == "anthropic":
        yield from _stream_cited_anthropic(system, sources, prompt, history, max_tokens, effort or settings.claude_effort, check)
        return

    if sources:
        results = "\n".join(
            f'<result index="{i}" title="{s.title}">\n{s.text}\n</result>' for i, s in enumerate(sources, start=1)
        )
        user = f"<search_results>\n{results}\n</search_results>\n\n{prompt}"
        sys_text = system + CITE_RULES
    else:
        user, sys_text = prompt, system
    messages = [{"role": "system", "content": sys_text}, *history, {"role": "user", "content": user}]

    parser = _CitationParser(sources, aliases)
    finish, usage, model_used = None, _usage(), model()
    def start(c: openai.OpenAI):
        try:
            return c.chat.completions.create(model=model(), messages=messages, stream=True, stream_options={"include_usage": True})
        except openai.BadRequestError:
            return c.chat.completions.create(model=model(), messages=messages, stream=True)

    stream = _oa_call(start)
    try:
        for chunk in stream:
            if check:
                check()
            if chunk.usage:
                usage = _oa_usage(chunk.usage)
            model_used = chunk.model or model_used
            if not chunk.choices:
                continue
            choice = chunk.choices[0]
            if choice.delta and choice.delta.content:
                yield from parser.feed(choice.delta.content)
            finish = choice.finish_reason or finish
    finally:
        stream.close()
    yield from parser.flush()
    yield {
        "type": "stop",
        "stop_reason": _STOP.get(finish or "stop", finish),
        "model": model_used,
        "usage": {"input_tokens": usage.input_tokens, "output_tokens": usage.output_tokens},
    }


def _stream_cited_anthropic(system, sources, prompt, history, max_tokens, effort, check) -> Iterator[dict]:
    blocks = []
    for s in sources:
        sentences = split_sentences(s.text.replace("\n", " ")) or [s.text]
        blocks.append({
            "type": "search_result",
            "source": s.source or s.title,
            "title": s.title[:500],
            # Sentence-level text blocks make citations point at the exact sentences used.
            "content": [{"type": "text", "text": t} for t in sentences],
            "citations": {"enabled": True},
        })
    messages = [*history, {"role": "user", "content": [*blocks, {"type": "text", "text": prompt}]}]

    # Claude numbers its content blocks (thinking, text, ...). Only text blocks
    # are surfaced, renumbered 0..n.
    text_index: dict[int, int] = {}
    with client().beta.messages.stream(
        model=model(),
        max_tokens=max_tokens,
        system=system,
        messages=messages,
        output_config={"effort": effort},
        betas=[FALLBACK_BETA],
        fallbacks="default",
    ) as stream:
        for event in stream:
            if check:
                check()
            if event.type == "content_block_start" and event.content_block.type == "text":
                text_index[event.index] = len(text_index)
                yield {"type": "block", "index": text_index[event.index]}
            elif event.type == "content_block_delta" and event.index in text_index:
                i = text_index[event.index]
                if event.delta.type == "text_delta":
                    yield {"type": "text", "index": i, "text": event.delta.text}
                elif event.delta.type == "citations_delta" and event.delta.citation.type == "search_result_location":
                    cit = event.delta.citation
                    yield {
                        "type": "citation",
                        "index": i,
                        "citation": {"source_index": cit.search_result_index, "cited_text": cit.cited_text, "title": cit.title},
                    }
        final = stream.get_final_message()
    yield {
        "type": "stop",
        "stop_reason": final.stop_reason,
        "model": final.model,
        "usage": {"input_tokens": final.usage.input_tokens, "output_tokens": final.usage.output_tokens},
    }


# ---------------------------------------------------------------- tool-calling agent turn


@dataclass
class Turn:
    content: list[dict]  # assistant content blocks, Anthropic param format (text / tool_use / thinking)
    stop_reason: str | None
    usage: object
    thoughts: list[str] = field(default_factory=list)  # reasoning to show in the UI


def agent_turn(system: str, messages: list[dict], tools: list[dict], *, max_tokens: int = 32000,
               effort: str = "medium", check: Callable[[], None] | None = None) -> Turn:
    """One model turn with tools. `messages` and `tools` use the Anthropic
    format (the research agent's checkpointed state); they are translated for
    OpenAI-compatible providers, and the reply is translated back."""
    if provider() == "anthropic":
        return _agent_turn_anthropic(system, messages, tools, max_tokens, effort, check)

    oa_tools = [
        {"type": "function", "function": {"name": t["name"], "description": t.get("description", ""), "parameters": t["input_schema"]}}
        for t in tools
    ]
    oa_messages = [{"role": "system", "content": system}, *_to_openai_messages(messages)]
    if check:
        check()
    resp = _oa_call(lambda c: c.chat.completions.create(model=model(), messages=oa_messages, tools=oa_tools))
    if check:
        check()
    choice = resp.choices[0]
    msg = choice.message
    content: list[dict] = []
    if msg.content and msg.content.strip():
        content.append({"type": "text", "text": msg.content})
    for tc in msg.tool_calls or []:
        try:
            args = json.loads(tc.function.arguments or "{}")
            if not isinstance(args, dict):
                args = {"value": args}
        except json.JSONDecodeError:
            args = {"_unparseable_arguments": tc.function.arguments}
        block = {"type": "tool_use", "id": tc.id or f"call_{uuid.uuid4().hex[:12]}", "name": tc.function.name, "input": args}
        # Gemini returns a thought signature with each call that must be sent back.
        extra = (tc.model_extra or {}).get("extra_content")
        if extra:
            block["extra_content"] = extra
        content.append(block)
    reasoning = (msg.model_extra or {}).get("reasoning") or getattr(msg, "reasoning_content", None)
    stop = "tool_use" if msg.tool_calls else _STOP.get(choice.finish_reason or "stop", choice.finish_reason)
    return Turn(content, stop, _oa_usage(resp.usage), [reasoning.strip()] if isinstance(reasoning, str) and reasoning.strip() else [])


def _block_text(content) -> str:
    if isinstance(content, str):
        return content
    return "\n".join(b.get("text", "") for b in content if b.get("type") == "text")


def _to_openai_messages(messages: list[dict]) -> list[dict]:
    out: list[dict] = []
    for m in messages:
        c = m["content"]
        if isinstance(c, str):
            out.append({"role": m["role"], "content": c})
        elif m["role"] == "user":
            texts = []
            for b in c:
                if b["type"] == "tool_result":
                    body = _block_text(b.get("content", ""))
                    out.append({"role": "tool", "tool_call_id": b["tool_use_id"], "content": ("Error: " if b.get("is_error") else "") + body})
                elif b["type"] == "text":
                    texts.append(b["text"])
            if texts:
                out.append({"role": "user", "content": "\n\n".join(texts)})
        else:  # assistant
            msg: dict = {"role": "assistant", "content": _block_text(c) or None}
            calls = []
            for b in c:
                if b["type"] == "tool_use":
                    call = {"id": b["id"], "type": "function", "function": {"name": b["name"], "arguments": json.dumps(b["input"])}}
                    if b.get("extra_content"):
                        call["extra_content"] = b["extra_content"]
                    calls.append(call)
            if calls:
                msg["tool_calls"] = calls
            if msg["content"] or calls:
                out.append(msg)
    return out


def _to_param(block) -> dict:
    """A response content block as a request param, so the next turn replays
    exactly what the model produced (thinking blocks keep their signature)."""
    t = block.type
    if t == "thinking":
        return {"type": "thinking", "thinking": block.thinking, "signature": block.signature}
    if t == "redacted_thinking":
        return {"type": "redacted_thinking", "data": block.data}
    if t == "text":
        return {"type": "text", "text": block.text}
    if t == "tool_use":
        return {"type": "tool_use", "id": block.id, "name": block.name, "input": block.input}
    return block.model_dump(mode="json", exclude_none=True)


def _anthropic_messages(messages: list[dict]) -> list[dict]:
    """Drop fields only other providers use (in case the provider changed mid-run)."""
    out = []
    for m in messages:
        c = m["content"]
        if isinstance(c, list):
            c = [{k: v for k, v in b.items() if k != "extra_content"} for b in c]
        out.append({**m, "content": c})
    return out


def _agent_turn_anthropic(system, messages, tools, max_tokens, effort, check) -> Turn:
    """Streamed (long outputs, no HTTP timeouts). With eager input streaming the
    SDK raises ValueError for tool input JSON it cannot parse; that one case is
    retried once."""
    for attempt in range(2):
        try:
            with client().beta.messages.stream(
                model=model(),
                betas=[FALLBACK_BETA],
                fallbacks="default",
                max_tokens=max_tokens,
                system=system,
                tools=tools,
                messages=_anthropic_messages(messages),
                thinking={"type": "adaptive", "display": "summarized"},
                output_config={"effort": effort},
                cache_control={"type": "ephemeral"},  # the conversation grows each turn; reuse the prefix
            ) as stream:
                for _ in stream:
                    if check:
                        check()
                final = stream.get_final_message()
            thoughts = [b.thinking.strip() for b in final.content if b.type == "thinking" and b.thinking.strip()]
            return Turn([_to_param(b) for b in final.content], final.stop_reason, final.usage, thoughts)
        except ValueError:
            if attempt:
                raise
            log.warning("unparseable tool input from the model, retrying the turn")
    raise AssertionError("unreachable")


# ---------------------------------------------------------------- chat (DocChat)

ANSWER_SYSTEM = """You are DocChat, an assistant that answers questions about the user's uploaded documents.

You are given search results retrieved from those documents for the current question. Rules:
- Answer only from the search results. Do not use outside knowledge to fill gaps.
- If the search results do not contain the answer, say so plainly (for example "I couldn't find that in your documents") and, if useful, mention what the documents do cover. Do not guess.
- When documents disagree or a detail is conditional (exceptions, waiting periods, eligibility), point that out.
- Be concise: lead with the direct answer, then the supporting detail. Use short paragraphs or bullet lists; bold the key figures.
- Earlier turns of the conversation are context only; facts must come from the current search results."""


def _history_messages(history: list[dict]) -> list[dict]:
    """Prior turns as plain text, with consecutive same-role turns merged so the
    conversation strictly alternates user/assistant."""
    msgs: list[dict] = []
    for m in history:
        if not m["content"].strip():
            continue
        if msgs and msgs[-1]["role"] == m["role"]:
            msgs[-1]["content"] += "\n\n" + m["content"]
        else:
            msgs.append({"role": m["role"], "content": m["content"]})
    while msgs and msgs[0]["role"] != "user":
        msgs.pop(0)
    if msgs and msgs[-1]["role"] == "user":  # the new question is appended by the caller
        msgs.pop()
    return msgs


class _Rewrite(BaseModel):
    query: str


def rewrite_query(question: str, history: list[dict]) -> str:
    """Make a follow-up question self-contained so it can be embedded and searched."""
    if not history:
        return question
    transcript = "\n".join(f"{m['role'].upper()}: {m['content'][:1500]}" for m in history[-6:])
    try:
        resp = parse(
            _Rewrite,
            "Rewrite the user's latest question into a standalone search query for a document "
            "search engine, resolving pronouns and references using the conversation. Keep the "
            "user's key terms. If it is already standalone, return it unchanged.",
            f"<conversation>\n{transcript}\n</conversation>\n\n<latest_question>{question}</latest_question>",
            max_tokens=2048,
            fast=True,
        )
        if resp.parsed_output and resp.parsed_output.query.strip():
            return resp.parsed_output.query.strip()
    except Exception as e:
        log.warning("query rewrite failed, using original question: %s", e)
    return question


def stream_answer(question: str, chunks: list[RetrievedChunk], history: list[dict]) -> Iterator[dict]:
    """The chat answer, streamed as stream_cited events."""
    sources = [
        CitableSource(
            title=f"{c.filename} (page {c.page})",
            text=c.text,
            source=f"doc:{c.document_id}#page={c.page}&chunk={c.chunk_id}",
        )
        for c in chunks
    ]
    prompt = question if chunks else f"(No matching passages were found in the selected documents.)\n\n{question}"
    yield from stream_cited(ANSWER_SYSTEM, sources, prompt, history=_history_messages(history))


class _DocOverview(BaseModel):
    summary: str
    questions: list[str]


def summarize_document(filename: str, sample_text: str) -> tuple[str, list[str]] | None:
    try:
        resp = parse(
            _DocOverview,
            None,
            f"Here is the beginning of a document named {filename!r}.\n\n"
            f"<document>\n{sample_text}\n</document>\n\n"
            "Write a one-sentence summary of what the document is, and 3 short, specific "
            "questions a reader could ask that this document answers (each under 80 characters).",
            max_tokens=4096,
            fast=True,
        )
        out = resp.parsed_output
        if out:
            return out.summary.strip(), [q.strip() for q in out.questions if q.strip()][:3]
    except Exception as e:  # summary is a nice-to-have; never fail ingestion over it
        log.warning("document summary failed for %s: %s", filename, e)
    return None
