"""Everything that talks to Claude.

  * rewrite_query    - turns a follow-up ("and in year 2?") into a standalone
                       search query using the chat history
  * stream_answer    - answers from retrieved chunks, passed as `search_result`
                       blocks with citations enabled, streamed back as events
  * summarize_document - one-line summary + suggested questions per PDF
"""

import logging
import os
from collections.abc import Iterator

import anthropic
from pydantic import BaseModel

from .chunking import split_sentences
from .config import settings
from .retrieval import RetrievedChunk

log = logging.getLogger(__name__)

_client: anthropic.Anthropic | None = None

# Server-side refusal fallback: if the model declines (safety classifier),
# the API re-runs the request on a suitable fallback model in the same call.
FALLBACK_BETA = "server-side-fallback-2026-07-01"


def client() -> anthropic.Anthropic:
    global _client
    if _client is None:
        # Key from backend/.env if present, otherwise the SDK's own resolution
        # (ANTHROPIC_API_KEY env var).
        key = settings.anthropic_api_key or None
        _client = anthropic.Anthropic(api_key=key) if key else anthropic.Anthropic()
    return _client


def is_configured() -> bool:
    return bool(settings.anthropic_api_key or os.environ.get("ANTHROPIC_API_KEY"))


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
        resp = client().messages.parse(
            model=settings.claude_model,
            max_tokens=2048,
            output_config={"effort": "low"},
            system=(
                "Rewrite the user's latest question into a standalone search query for a document "
                "search engine, resolving pronouns and references using the conversation. Keep the "
                "user's key terms. If it is already standalone, return it unchanged."
            ),
            messages=[
                {
                    "role": "user",
                    "content": f"<conversation>\n{transcript}\n</conversation>\n\n"
                    f"<latest_question>{question}</latest_question>",
                }
            ],
            output_format=_Rewrite,
        )
        if resp.parsed_output and resp.parsed_output.query.strip():
            return resp.parsed_output.query.strip()
    except anthropic.APIError as e:
        log.warning("query rewrite failed, using original question: %s", e)
    return question


def _search_result_blocks(chunks: list[RetrievedChunk]) -> list[dict]:
    """Each retrieved chunk becomes a `search_result` block. Splitting the chunk
    into sentence-level text blocks makes citations point at the exact
    sentences used, instead of the whole chunk."""
    blocks = []
    for c in chunks:
        sentences = split_sentences(c.text.replace("\n", " ")) or [c.text]
        blocks.append(
            {
                "type": "search_result",
                "source": f"doc:{c.document_id}#page={c.page}&chunk={c.chunk_id}",
                "title": f"{c.filename} (page {c.page})",
                "content": [{"type": "text", "text": s} for s in sentences],
                "citations": {"enabled": True},
            }
        )
    return blocks


def stream_answer(
    question: str, chunks: list[RetrievedChunk], history: list[dict]
) -> Iterator[dict]:
    """Yields events:
      {"type": "block", "index": i}                       a new answer paragraph/segment starts
      {"type": "text", "index": i, "text": "..."}         streamed text
      {"type": "citation", "index": i, "citation": {...}} the segment cites a source
      {"type": "stop", "stop_reason": "...", "usage": {...}}
    """
    if chunks:
        user_content = [
            *_search_result_blocks(chunks),
            {"type": "text", "text": question},
        ]
    else:
        user_content = [
            {
                "type": "text",
                "text": f"(No matching passages were found in the selected documents.)\n\n{question}",
            }
        ]

    messages = [*_history_messages(history), {"role": "user", "content": user_content}]

    # Claude numbers its content blocks (thinking, text, ...). We only surface
    # text blocks, renumbered 0..n for the UI.
    text_index: dict[int, int] = {}

    with client().beta.messages.stream(
        model=settings.claude_model,
        max_tokens=64000,
        system=ANSWER_SYSTEM,
        messages=messages,
        output_config={"effort": settings.claude_effort},
        betas=[FALLBACK_BETA],
        fallbacks="default",
    ) as stream:
        for event in stream:
            if event.type == "content_block_start" and event.content_block.type == "text":
                text_index[event.index] = len(text_index)
                yield {"type": "block", "index": text_index[event.index]}
            elif event.type == "content_block_delta" and event.index in text_index:
                i = text_index[event.index]
                if event.delta.type == "text_delta":
                    yield {"type": "text", "index": i, "text": event.delta.text}
                elif event.delta.type == "citations_delta":
                    cit = event.delta.citation
                    if cit.type == "search_result_location":
                        yield {
                            "type": "citation",
                            "index": i,
                            "citation": {
                                "source_index": cit.search_result_index,
                                "cited_text": cit.cited_text,
                                "title": cit.title,
                            },
                        }
        final = stream.get_final_message()

    yield {
        "type": "stop",
        "stop_reason": final.stop_reason,
        "model": final.model,
        "usage": {
            "input_tokens": final.usage.input_tokens,
            "output_tokens": final.usage.output_tokens,
        },
    }


class _DocOverview(BaseModel):
    summary: str
    questions: list[str]


def summarize_document(filename: str, sample_text: str) -> tuple[str, list[str]] | None:
    try:
        resp = client().messages.parse(
            model=settings.claude_model,
            max_tokens=4096,
            output_config={"effort": "low"},
            messages=[
                {
                    "role": "user",
                    "content": (
                        f"Here is the beginning of a document named {filename!r}.\n\n"
                        f"<document>\n{sample_text}\n</document>\n\n"
                        "Write a one-sentence summary of what the document is, and 3 short, specific "
                        "questions a reader could ask that this document answers (each under 80 characters)."
                    ),
                }
            ],
            output_format=_DocOverview,
        )
        out = resp.parsed_output
        if out:
            return out.summary.strip(), [q.strip() for q in out.questions if q.strip()][:3]
    except Exception as e:  # summary is a nice-to-have; never fail ingestion over it
        log.warning("document summary failed for %s: %s", filename, e)
    return None
