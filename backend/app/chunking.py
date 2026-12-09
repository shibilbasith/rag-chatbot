"""PDF text extraction and chunking.

Chunks never span two pages, so every chunk (and every citation) maps to
exactly one page in the viewer. Inside a page we pack whole paragraphs, and
fall back to whole sentences for long paragraphs, so chunks don't cut
mid-sentence. Consecutive chunks overlap by a few sentences so that a fact
sitting on a chunk boundary is still retrievable.
"""

import re
from dataclasses import dataclass

import pymupdf as fitz

SENTENCE_SPLIT = re.compile(r"(?<=[.!?])\s+(?=[A-Z0-9\"'(\[])")


@dataclass
class Chunk:
    page: int  # 1-based
    text: str


def extract_pages(pdf: bytes) -> list[str]:
    """Return the cleaned text of each page, paragraphs separated by blank lines."""
    pages: list[str] = []
    with fitz.open(stream=pdf, filetype="pdf") as doc:
        for page in doc:
            paragraphs = []
            # "blocks" groups lines into layout paragraphs: (x0, y0, x1, y1, text, block_no, block_type)
            for block in page.get_text("blocks", sort=True):
                if block[6] != 0:  # skip image blocks
                    continue
                text = block[4]
                text = re.sub(r"(\w)-\n(\w)", r"\1\2", text)  # re-join hyphenated line breaks
                text = re.sub(r"\s*\n\s*", " ", text)  # lines -> one paragraph
                text = re.sub(r"[ \t ]+", " ", text).strip()
                if text:
                    paragraphs.append(text)
            pages.append("\n\n".join(paragraphs))
    return pages


def split_sentences(text: str) -> list[str]:
    return [s.strip() for s in SENTENCE_SPLIT.split(text) if s.strip()]


def _units(page_text: str, chunk_size: int) -> list[str]:
    """Paragraphs, with oversized paragraphs broken into sentences (and oversized
    sentences hard-wrapped as a last resort)."""
    units: list[str] = []
    for para in page_text.split("\n\n"):
        if len(para) <= chunk_size:
            units.append(para)
            continue
        for sent in split_sentences(para):
            while len(sent) > chunk_size:
                cut = sent.rfind(" ", 0, chunk_size)
                cut = cut if cut > chunk_size // 2 else chunk_size
                units.append(sent[:cut].strip())
                sent = sent[cut:].strip()
            if sent:
                units.append(sent)
    return units


def chunk_pages(pages: list[str], chunk_size: int, overlap: int) -> list[Chunk]:
    chunks: list[Chunk] = []
    for page_no, page_text in enumerate(pages, start=1):
        if not page_text.strip():
            continue
        current: list[str] = []
        length = 0
        for unit in _units(page_text, chunk_size):
            if current and length + len(unit) + 1 > chunk_size:
                chunks.append(Chunk(page_no, "\n".join(current)))
                # carry trailing sentences (up to `overlap` chars) into the next chunk
                tail_sents = split_sentences(" ".join(current))
                carry: list[str] = []
                carry_len = 0
                for s in reversed(tail_sents):
                    if carry_len + len(s) > overlap:
                        break
                    carry.insert(0, s)
                    carry_len += len(s) + 1
                current, length = (([" ".join(carry)], carry_len) if carry else ([], 0))
            current.append(unit)
            length += len(unit) + 1
        if current:
            chunks.append(Chunk(page_no, "\n".join(current)))
    return chunks
