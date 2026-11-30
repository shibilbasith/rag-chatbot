import { FileText, Globe } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { toMarkdown } from "@/components/chat/Answer";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { AnswerBlock, ResearchSource } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useOpenSource } from "./useOpenSource";

export function SourceKindIcon({ kind, className }: { kind: ResearchSource["kind"]; className?: string }) {
  const Icon = kind === "document" ? FileText : Globe;
  return <Icon className={cn("size-3.5 shrink-0", kind === "document" ? "text-red-500" : "text-sky-600", className)} />;
}

function Chip({ n, source, citedText }: { n: number; source: ResearchSource | undefined; citedText: string }) {
  const open = useOpenSource();
  if (!source) return <sup className="text-muted-foreground">[{n}]</sup>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={() => open(source, citedText)}
          className="mx-0.5 inline-flex size-[18px] -translate-y-px items-center justify-center rounded-full bg-primary/90 align-middle text-[10px] leading-none font-semibold text-primary-foreground no-underline transition hover:scale-110 hover:bg-primary"
          aria-label={`Source ${n}: ${source.title}`}
        >
          {n}
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-sm">
        <div className="mb-1 flex items-center gap-1.5 font-medium">
          <SourceKindIcon kind={source.kind} className="text-current" />
          <span className="line-clamp-1">{source.title}</span>
        </div>
        <div className="mb-1 opacity-70">{source.domain}</div>
        {citedText && <div className="line-clamp-4 opacity-80">“{citedText}”</div>}
      </TooltipContent>
    </Tooltip>
  );
}

export function ReportContent({
  blocks,
  sources,
  streaming,
}: {
  blocks: AnswerBlock[];
  sources: ResearchSource[];
  streaming?: boolean;
}) {
  return (
    <div className={cn("prose-answer prose-report text-[0.95rem] leading-relaxed", streaming && "streaming-caret")}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => {
            const m = href?.match(/^#cite-(\d+)-(\d+)-(\d+)$/);
            if (m) {
              const [s, b, c] = m.slice(1).map(Number);
              return <Chip n={s + 1} source={sources[s]} citedText={blocks[b]?.citations[c]?.cited_text ?? ""} />;
            }
            return (
              <a href={href} target="_blank" rel="noreferrer" className="text-primary underline">
                {children}
              </a>
            );
          },
        }}
      >
        {toMarkdown(blocks)}
      </ReactMarkdown>
    </div>
  );
}

/** The numbered sources the report cites, in citation order. */
export function CitedSources({ blocks, sources }: { blocks: AnswerBlock[]; sources: ResearchSource[] }) {
  const open = useOpenSource();
  const cited = new Set(blocks.flatMap((b) => b.citations.map((c) => c.source_index)));
  const list = [...cited].sort((a, b) => a - b).filter((i) => sources[i]);
  if (!list.length) return null;
  return (
    <div className="mt-6 border-t pt-4">
      <h3 className="mb-2 text-sm font-semibold">Sources cited</h3>
      <ol className="space-y-1.5">
        {list.map((i) => {
          const s = sources[i];
          return (
            <li key={s.id}>
              <button
                type="button"
                onClick={() => open(s)}
                className="flex w-full items-start gap-2 rounded-lg px-1.5 py-1 text-left text-sm transition hover:bg-accent"
              >
                <span className="mt-0.5 flex size-[18px] shrink-0 items-center justify-center rounded-full bg-primary/90 text-[10px] font-semibold text-primary-foreground">
                  {i + 1}
                </span>
                <span className="min-w-0">
                  <span className="line-clamp-1 font-medium">{s.title}</span>
                  <span className="flex items-center gap-1 text-xs text-muted-foreground">
                    <SourceKindIcon kind={s.kind} />
                    {s.kind === "document" ? `${s.filename}, page ${s.page}` : s.domain}
                    {s.published && <span>· {s.published}</span>}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
