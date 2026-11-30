import { ChevronDown, FileSearch } from "lucide-react";
import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { AnswerBlock, Source } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useUiStore } from "@/store";

/**
 * Claude returns the answer as a list of text blocks; blocks backed by a
 * source carry `citations`. We stitch the blocks into one markdown string and
 * drop a link token `[n](#cite-s-b-c)` after each cited block, then render
 * those links as clickable citation chips.
 */
export function toMarkdown(blocks: AnswerBlock[]) {
  return blocks
    .map((b, bi) => {
      if (!b.citations.length) return b.text;
      const seen = new Set<number>();
      const marks = b.citations
        .map((c, ci) => {
          if (seen.has(c.source_index)) return "";
          seen.add(c.source_index);
          return `[${c.source_index + 1}](#cite-${c.source_index}-${bi}-${ci})`;
        })
        .filter(Boolean)
        .join(" ");
      // put the chip before any trailing whitespace/newlines of the block
      return b.text.replace(/(\s*)$/, ` ${marks}$1`);
    })
    .join("");
}

function CitationChip({
  n,
  source,
  citedText,
}: {
  n: number;
  source: Source | undefined;
  citedText: string;
}) {
  const openViewer = useUiStore((s) => s.openViewer);
  if (!source) return <sup className="text-muted-foreground">[{n}]</sup>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={() =>
            openViewer({
              documentId: source.document_id,
              filename: source.filename,
              page: source.page,
              highlight: citedText || source.text,
            })
          }
          className="mx-0.5 inline-flex size-[18px] -translate-y-px items-center justify-center rounded-full bg-primary/90 align-middle text-[10px] leading-none font-semibold text-primary-foreground no-underline transition hover:scale-110 hover:bg-primary"
          aria-label={`Source ${n}: ${source.filename}, page ${source.page}`}
        >
          {n}
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-sm">
        <div className="mb-1 font-medium">
          {source.filename} · page {source.page}
        </div>
        <div className="line-clamp-4 opacity-80">“{citedText || source.text}”</div>
      </TooltipContent>
    </Tooltip>
  );
}

export function AnswerContent({
  blocks,
  sources,
  streaming,
}: {
  blocks: AnswerBlock[];
  sources: Source[];
  streaming?: boolean;
}) {
  const md = toMarkdown(blocks);
  return (
    <div className={cn("prose-answer text-[0.95rem] leading-relaxed", streaming && "streaming-caret")}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => {
            const m = href?.match(/^#cite-(\d+)-(\d+)-(\d+)$/);
            if (m) {
              const [s, b, c] = m.slice(1).map(Number);
              return <CitationChip n={s + 1} source={sources[s]} citedText={blocks[b]?.citations[c]?.cited_text ?? ""} />;
            }
            return (
              <a href={href} target="_blank" rel="noreferrer" className="text-primary underline">
                {children}
              </a>
            );
          },
        }}
      >
        {md}
      </ReactMarkdown>
    </div>
  );
}

/** Cited documents as footnotes, plus an expandable view of everything retrieval returned. */
export function SourcesFooter({ blocks, sources }: { blocks: AnswerBlock[]; sources: Source[] }) {
  const [open, setOpen] = useState(false);
  const openViewer = useUiStore((s) => s.openViewer);
  if (!sources.length) return null;

  const cited = new Map<number, string>();
  for (const b of blocks) for (const c of b.citations) if (!cited.has(c.source_index)) cited.set(c.source_index, c.cited_text);
  const citedList = [...cited.entries()].sort((a, b) => a[0] - b[0]);

  const show = (s: Source, text?: string) =>
    openViewer({ documentId: s.document_id, filename: s.filename, page: s.page, highlight: text || s.text });

  return (
    <div className="mt-3 space-y-2">
      {citedList.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {citedList.map(([i, text]) => {
            const s = sources[i];
            if (!s) return null;
            return (
              <button
                key={i}
                type="button"
                onClick={() => show(s, text)}
                className="flex max-w-[260px] items-center gap-1.5 rounded-full border bg-background py-0.5 pr-2.5 pl-0.5 text-xs text-foreground/80 transition hover:border-primary/40 hover:bg-accent"
              >
                <span className="flex size-[18px] shrink-0 items-center justify-center rounded-full bg-primary/90 text-[10px] font-semibold text-primary-foreground">
                  {i + 1}
                </span>
                <span className="truncate">{s.filename}</span>
                <span className="shrink-0 text-muted-foreground">p.{s.page}</span>
              </button>
            );
          })}
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
      >
        <FileSearch className="size-3.5" />
        {sources.length} passages retrieved
        <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <ol className="space-y-1.5">
          {sources.map((s, i) => (
            <li key={s.chunk_id}>
              <button
                type="button"
                onClick={() => show(s)}
                className={cn(
                  "w-full rounded-xl border bg-background p-2.5 text-left text-xs transition hover:border-primary/40",
                  cited.has(i) && "border-primary/30 bg-accent/40",
                )}
              >
                <div className="mb-1 flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold text-foreground">[{i + 1}]</span>
                  <span className="truncate font-medium text-foreground">{s.filename}</span>
                  <span className="text-muted-foreground">p.{s.page}</span>
                  <span className="ml-auto flex gap-1">
                    {s.matched_by.map((m) => (
                      <span
                        key={m}
                        className={cn(
                          "rounded-full px-1.5 py-px text-[10px] font-medium",
                          m === "semantic" ? "bg-violet-50 text-violet-700" : "bg-sky-50 text-sky-700",
                        )}
                      >
                        {m}
                      </span>
                    ))}
                    {s.similarity != null && (
                      <span className="rounded-full bg-muted px-1.5 py-px text-[10px] text-muted-foreground tabular-nums">
                        sim {s.similarity.toFixed(2)}
                      </span>
                    )}
                  </span>
                </div>
                <p className="line-clamp-3 text-muted-foreground">{s.text}</p>
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
