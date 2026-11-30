import { ChevronLeft, ChevronRight, Minus, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Document, Page, pdfjs } from "react-pdf";
import type { TextContent } from "react-pdf";
import "react-pdf/dist/Page/AnnotationLayer.css";
import "react-pdf/dist/Page/TextLayer.css";
import { PdfIcon } from "@/components/DocBits";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useUiStore } from "@/store";

pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url).toString();

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * Find which text-layer items make up the cited passage.
 * pdf.js splits a page into many small text items (roughly one per line/run),
 * and its text differs slightly from what PyMuPDF extracted (hyphenation,
 * spacing). So we normalise both sides to plain words, then look up the
 * passage in overlapping 8-word windows and mark every item each hit touches.
 */
function findHighlightItems(content: TextContent, passage: string): Set<number> {
  const ranges: { start: number; end: number; index: number }[] = [];
  let page = "";
  content.items.forEach((item, index) => {
    if (!("str" in item)) return;
    const n = norm(item.str);
    if (!n) return;
    if (page) page += " ";
    ranges.push({ start: page.length, end: page.length + n.length, index });
    page += n;
  });

  const hits = new Set<number>();
  const words = norm(passage).split(" ").filter(Boolean);
  if (!words.length) return hits;
  const size = Math.min(8, words.length);
  const mark = (from: number, to: number) => {
    for (const r of ranges) if (r.start < to && r.end > from) hits.add(r.index);
  };

  const whole = words.join(" ");
  const at = page.indexOf(whole);
  if (at !== -1) {
    mark(at, at + whole.length);
    return hits;
  }
  for (let i = 0; i + size <= words.length; i += Math.max(1, Math.floor(size / 2))) {
    const win = words.slice(i, i + size).join(" ");
    let from = page.indexOf(win);
    while (from !== -1) {
      mark(from, from + win.length);
      from = page.indexOf(win, from + 1);
    }
  }
  return hits;
}

export function PdfViewer({ className }: { className?: string }) {
  const viewer = useUiStore((s) => s.viewer)!;
  const setPage = useUiStore((s) => s.setViewerPage);
  const close = useUiStore((s) => s.closeViewer);
  const scroller = useRef<HTMLDivElement>(null);
  const [numPages, setNumPages] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [width, setWidth] = useState(560);
  const [pageInput, setPageInput] = useState(String(viewer.page));
  const [hits, setHits] = useState<Set<number>>(new Set());
  const [notFound, setNotFound] = useState(false);

  useEffect(() => setPageInput(String(viewer.page)), [viewer.page]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(280, entry.contentRect.width - 48)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  function onText(content: TextContent) {
    if (!viewer.highlight) {
      setHits(new Set());
      setNotFound(false);
      return;
    }
    const found = findHighlightItems(content, viewer.highlight);
    setHits(found);
    setNotFound(found.size === 0);
  }

  function scrollToHighlight() {
    requestAnimationFrame(() => {
      const mark = scroller.current?.querySelector("mark.cite-hl");
      if (mark) mark.scrollIntoView({ block: "center", behavior: "smooth" });
      else scroller.current?.scrollTo({ top: 0 });
    });
  }

  function go(page: number) {
    if (numPages && (page < 1 || page > numPages)) return;
    setPage(page);
  }

  return (
    <section className={cn("flex h-full flex-col border-l bg-background", className)}>
      <header className="flex h-12 shrink-0 items-center gap-1 border-b px-3 text-sm">
        <PdfIcon className="mr-1 scale-90" />
        <span className="mr-auto min-w-0 truncate font-medium" title={viewer.filename}>
          {viewer.filename}
        </span>
        <button
          type="button"
          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted"
          onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.1).toFixed(2)))}
          aria-label="Zoom out"
        >
          <Minus className="size-4" />
        </button>
        <span className="w-11 text-center text-xs tabular-nums">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted"
          onClick={() => setZoom((z) => Math.min(2.5, +(z + 0.1).toFixed(2)))}
          aria-label="Zoom in"
        >
          <Plus className="size-4" />
        </button>
        <div className="mx-2 h-5 w-px bg-border" />
        <button
          type="button"
          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted disabled:opacity-40"
          disabled={viewer.page <= 1}
          onClick={() => go(viewer.page - 1)}
          aria-label="Previous page"
        >
          <ChevronLeft className="size-4" />
        </button>
        <input
          value={pageInput}
          onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ""))}
          onKeyDown={(e) => e.key === "Enter" && go(Number(pageInput))}
          onBlur={() => setPageInput(String(viewer.page))}
          className="h-7 w-10 rounded-md border text-center text-xs tabular-nums outline-none focus:border-ring"
          aria-label="Page number"
        />
        <span className="px-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums">/ {numPages || "…"}</span>
        <button
          type="button"
          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted disabled:opacity-40"
          disabled={!!numPages && viewer.page >= numPages}
          onClick={() => go(viewer.page + 1)}
          aria-label="Next page"
        >
          <ChevronRight className="size-4" />
        </button>
        <div className="mx-1 h-5 w-px bg-border" />
        <button
          type="button"
          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted"
          onClick={close}
          aria-label="Close viewer"
        >
          <X className="size-4" />
        </button>
      </header>

      {viewer.highlight && notFound && (
        <div className="border-b bg-amber-50 px-4 py-1.5 text-xs text-amber-900">
          Showing page {viewer.page}; the exact passage couldn't be matched in the PDF's text layer.
        </div>
      )}

      <div ref={scroller} className="scrollbar-thin flex-1 overflow-auto bg-muted/60 p-6">
        <Document
          key={viewer.documentId}
          file={api.documentFileUrl(viewer.documentId)}
          onLoadSuccess={({ numPages }) => setNumPages(numPages)}
          loading={<Skeleton className="mx-auto aspect-[1/1.3] w-full max-w-[600px] rounded-md" />}
          error={<div className="p-6 text-center text-sm text-destructive">Could not load this PDF.</div>}
          className="flex justify-center"
        >
          <Page
            key={`${viewer.page}-${viewer.nonce}`}
            pageNumber={viewer.page}
            width={width * zoom}
            renderAnnotationLayer={false}
            onGetTextSuccess={onText}
            customTextRenderer={({ str, itemIndex }) =>
              hits.has(itemIndex) ? `<mark class="cite-hl">${escapeHtml(str)}</mark>` : escapeHtml(str)
            }
            onRenderTextLayerSuccess={scrollToHighlight}
            className="overflow-hidden rounded-sm shadow-[0_2px_12px_rgb(0_0_0/0.12)]"
            loading={<Skeleton className="aspect-[1/1.3] rounded-sm" style={{ width: width * zoom }} />}
          />
        </Document>
      </div>
    </section>
  );
}
