"""Web access for the research agent: a search API and a page reader.

Search uses Tavily when TAVILY_API_KEY is set, otherwise DuckDuckGo (no key).
The page reader fetches HTML or PDF and extracts the main text.

Claude chooses which URLs get fetched, and a search result can point
anywhere, so `fetch_page` refuses anything that resolves to a private, loopback
or link-local address (no reaching the database, cloud metadata endpoints,
or other services on the server's network). Every redirect hop is checked.
"""

import ipaddress
import logging
import re
import socket
import threading
import time
from dataclasses import dataclass
from urllib.parse import urljoin, urlparse

import httpx
import pymupdf as fitz
import trafilatura

from ..config import settings

log = logging.getLogger(__name__)

USER_AGENT = "Mozilla/5.0 (compatible; DocChatResearch/1.0)"
MAX_DOWNLOAD_BYTES = 5 * 1024 * 1024
MAX_REDIRECTS = 5


@dataclass
class SearchHit:
    title: str
    url: str
    snippet: str
    published: str | None = None


@dataclass
class Page:
    url: str
    title: str
    text: str
    published: str | None = None
    truncated: bool = False


class FetchError(Exception):
    pass


# ---------------------------------------------------------------- search


def search_provider() -> str:
    return "tavily" if settings.tavily_api_key else "duckduckgo"


def web_search(query: str, max_results: int = 6) -> list[SearchHit]:
    if settings.tavily_api_key:
        return _tavily(query, max_results)
    return _duckduckgo(query, max_results)


def _tavily(query: str, max_results: int) -> list[SearchHit]:
    resp = httpx.post(
        "https://api.tavily.com/search",
        headers={"Authorization": f"Bearer {settings.tavily_api_key}"},
        json={"query": query, "max_results": max_results, "search_depth": "basic"},
        timeout=30,
    )
    resp.raise_for_status()
    return [
        SearchHit(
            title=r.get("title") or r.get("url", ""),
            url=r["url"],
            snippet=(r.get("content") or "")[:600],
            published=r.get("published_date"),
        )
        for r in resp.json().get("results", [])
        if r.get("url")
    ]


# DuckDuckGo throttles concurrent queries from one client, and Claude often
# searches in parallel: run them one at a time, retrying briefly when throttled.
_ddg_lock = threading.Lock()


def _duckduckgo(query: str, max_results: int) -> list[SearchHit]:
    from ddgs import DDGS  # imported lazily: it is only needed without a Tavily key
    from ddgs.exceptions import DDGSException

    with _ddg_lock:
        for attempt in range(3):
            try:
                results = DDGS(timeout=20).text(query, max_results=max_results) or []
                break
            except DDGSException as e:
                # When throttled, DuckDuckGo often answers "No results found." even for
                # ordinary queries, so that is retried too before being believed.
                if attempt == 2:
                    if "no results" in str(e).lower():
                        return []
                    raise RuntimeError(f"web search is unavailable right now ({e})") from e
                time.sleep(2.0 * (attempt + 1))
    return [
        SearchHit(title=r.get("title") or r["href"], url=r["href"], snippet=(r.get("body") or "")[:600])
        for r in results
        if r.get("href")
    ]


# ---------------------------------------------------------------- fetch


def _check_public_url(url: str) -> None:
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise FetchError("Only http(s) URLs can be fetched.")
    host = parsed.hostname
    try:
        infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80))
    except socket.gaierror as e:
        raise FetchError(f"Could not resolve {host}.") from e
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if not ip.is_global:
            raise FetchError(f"{host} resolves to a non-public address; refusing to fetch it.")


def _download(url: str) -> tuple[str, str, bytes]:
    """GET with manual redirects so every hop passes the public-address check.
    Returns (final_url, content_type, body)."""
    with httpx.Client(timeout=20, headers={"User-Agent": USER_AGENT}, follow_redirects=False) as client:
        for _ in range(MAX_REDIRECTS + 1):
            _check_public_url(url)
            with client.stream("GET", url) as resp:
                if resp.is_redirect:
                    url = urljoin(url, resp.headers.get("location", ""))
                    continue
                if resp.status_code >= 400:
                    raise FetchError(f"HTTP {resp.status_code} from {urlparse(url).hostname}.")
                ctype = resp.headers.get("content-type", "").split(";")[0].strip().lower()
                body = bytearray()
                for part in resp.iter_bytes():
                    body.extend(part)
                    if len(body) > MAX_DOWNLOAD_BYTES:
                        break
                return url, ctype, bytes(body)
    raise FetchError("Too many redirects.")


def _clean(text: str) -> str:
    text = re.sub(r"[ \t ]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def fetch_page(url: str) -> Page:
    final_url, ctype, body = _download(url)
    limit = settings.research_page_chars

    if ctype == "application/pdf" or body.startswith(b"%PDF"):
        with fitz.open(stream=body, filetype="pdf") as doc:
            title = (doc.metadata or {}).get("title") or final_url.rsplit("/", 1)[-1]
            text = _clean("\n\n".join(page.get_text() for page in doc))
        published = None
    elif ctype in ("text/html", "application/xhtml+xml", "") or body.lstrip()[:15].lower().startswith((b"<!doctype", b"<html")):
        html = body.decode("utf-8", errors="replace")
        doc = trafilatura.bare_extraction(html, url=final_url, with_metadata=True, include_tables=True, favor_recall=True)
        if doc is None or not (doc.text or "").strip():
            raise FetchError("No readable article text on that page.")
        title, text, published = doc.title or final_url, _clean(doc.text), doc.date
    elif ctype.startswith("text/") or ctype in ("application/json", "application/xml"):
        title, text, published = final_url, _clean(body.decode("utf-8", errors="replace")), None
    else:
        raise FetchError(f"Unsupported content type {ctype or 'unknown'}.")

    if not text:
        raise FetchError("The page has no extractable text.")
    return Page(
        url=final_url,
        title=title.strip()[:300],
        text=text[:limit],
        published=published,
        truncated=len(text) > limit,
    )
