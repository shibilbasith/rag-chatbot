import { FileText, Globe, Scale, Search, Telescope, Trash2 } from "lucide-react";
import { motion } from "motion/react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { toast } from "sonner";
import { Composer } from "@/components/Composer";
import { StatusPill } from "@/components/research/Panels";
import { fmtDuration } from "@/components/research/runState";
import { Skeleton } from "@/components/ui/skeleton";
import { useDocuments, useHealth } from "@/hooks/useDocuments";
import { useCreateResearch, useDeleteResearch, useResearchConfig, useResearchRuns } from "@/hooks/useResearch";
import type { ResearchDepth } from "@/lib/api";
import { cn } from "@/lib/utils";

const DEPTHS: { value: ResearchDepth; label: string; hint: string }[] = [
  { value: "quick", label: "Quick", hint: "1 round · ~5 pages" },
  { value: "standard", label: "Standard", hint: "Up to 2 rounds · ~10 pages" },
  { value: "deep", label: "Deep", hint: "Up to 3 rounds · ~18 pages" },
];

const EXAMPLES = [
  "Current state of solid-state batteries for electric cars: timelines, players and obstacles",
  "Evidence on a 4-day work week: productivity and wellbeing results from trials",
  "pgvector vs dedicated vector databases for RAG at 10M+ embeddings",
];

const card = "rounded-2xl border bg-card shadow-soft";

export default function ResearchHome() {
  const navigate = useNavigate();
  const { data: runs, isLoading } = useResearchRuns();
  const { data: docs = [] } = useDocuments();
  const { data: health } = useHealth();
  const { data: config } = useResearchConfig();
  const create = useCreateResearch();
  const remove = useDeleteResearch();
  const [depth, setDepth] = useState<ResearchDepth>("standard");
  const [useDocs, setUseDocs] = useState(true);
  const readyDocs = docs.filter((d) => d.status === "ready").length;
  const llmMissing = health && !health.llm_configured;

  async function start(topic: string) {
    try {
      const run = await create.mutateAsync({ topic, depth, use_documents: useDocs && readyDocs > 0 });
      navigate(`/research/${run.id}`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <div className="scrollbar-thin h-full overflow-y-auto bg-gradient-to-b from-background to-canvas/70">
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25 }}
        className="mx-auto w-full max-w-[820px] px-6 pt-14 pb-12"
      >
        <h1 className="mb-1 text-[2.4rem] leading-tight font-semibold tracking-tight">
          <span className="rounded-xl bg-violet-100/80 px-2 text-violet-900 box-decoration-clone">Deep research</span>
        </h1>
        <p className="mb-8 max-w-[640px] text-[1.15rem] leading-snug text-muted-foreground">
          Give the agent a topic. It plans the questions, searches the web
          {readyDocs > 0 ? " and your documents" : ""}, reads and vets the sources, then writes a report with citations.
        </p>

        <div className="mb-3 flex flex-wrap items-center gap-3">
          <div className="inline-flex rounded-xl border bg-card p-1 shadow-soft" role="radiogroup" aria-label="Research depth">
            {DEPTHS.map((d) => (
              <button
                key={d.value}
                type="button"
                role="radio"
                aria-checked={depth === d.value}
                onClick={() => setDepth(d.value)}
                className={cn(
                  "rounded-lg px-3 py-1.5 text-left text-sm transition",
                  depth === d.value ? "bg-primary text-primary-foreground shadow-sm" : "text-foreground/80 hover:bg-muted",
                )}
              >
                <div className="font-medium">{d.label}</div>
                <div className={cn("text-[0.7rem]", depth === d.value ? "text-primary-foreground/80" : "text-muted-foreground")}>
                  {d.hint}
                </div>
              </button>
            ))}
          </div>
          <label
            className={cn(
              "flex cursor-pointer items-center gap-2 rounded-xl border bg-card px-3 py-2.5 text-sm shadow-soft",
              !readyDocs && "cursor-not-allowed opacity-60",
            )}
            title={readyDocs ? undefined : "Upload a PDF to include your documents"}
          >
            <input
              type="checkbox"
              className="size-4 accent-[var(--color-primary)]"
              checked={useDocs && readyDocs > 0}
              disabled={!readyDocs}
              onChange={(e) => setUseDocs(e.target.checked)}
            />
            <FileText className="size-4 text-red-500" />
            Include my documents
            <span className="text-muted-foreground">({readyDocs})</span>
          </label>
        </div>

        <Composer
          onSubmit={start}
          busy={create.isPending}
          disabled={!!llmMissing}
          autoFocus
          placeholder={llmMissing ? "Set ANTHROPIC_API_KEY on the server to run research" : "What should the agent research?"}
          footer={
            <span className="text-xs text-muted-foreground">
              Web search: {config?.search_provider === "tavily" ? "Tavily" : "DuckDuckGo"}
            </span>
          }
        />

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          {[
            { icon: Search, title: "Plans & searches", text: "Breaks the topic into sub-questions, then searches in parallel." },
            { icon: Scale, title: "Vets sources", text: "Scores relevance, credibility and recency; drops weak sources." },
            { icon: Globe, title: "Cites everything", text: "Every claim links to the page or PDF passage it came from." },
          ].map((f) => (
            <div key={f.title} className={cn(card, "p-4")}>
              <f.icon className="mb-2 size-4 text-violet-500" />
              <div className="text-sm font-medium">{f.title}</div>
              <p className="text-xs text-muted-foreground">{f.text}</p>
            </div>
          ))}
        </div>

        <div className={cn(card, "mt-6 p-4")}>
          <h2 className="mb-3 flex items-center gap-2 font-semibold">
            <Telescope className="size-4 text-muted-foreground" /> Past research
            {!!runs?.length && <span className="text-sm font-normal text-muted-foreground">{runs.length}</span>}
          </h2>
          {isLoading ? (
            <div className="space-y-2">
              <Skeleton className="h-12 rounded-xl" />
              <Skeleton className="h-12 rounded-xl" />
            </div>
          ) : !runs?.length ? (
            <div>
              <p className="mb-3 text-sm text-muted-foreground">No research yet. Try one of these:</p>
              <div className="flex flex-col gap-2">
                {EXAMPLES.map((t) => (
                  <button
                    key={t}
                    type="button"
                    disabled={!!llmMissing || create.isPending}
                    onClick={() => start(t)}
                    className="rounded-xl border bg-background px-3.5 py-2 text-left text-sm transition hover:border-primary/40 hover:bg-accent disabled:opacity-60"
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <ul className="divide-y divide-border/60">
              {runs.map((r) => (
                <li key={r.id} className="group flex items-center gap-3 py-2.5">
                  <Link to={`/research/${r.id}`} className="min-w-0 flex-1">
                    <div className="truncate text-[0.92rem] font-medium group-hover:underline">{r.report_title || r.topic}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                      <span className="capitalize">{r.depth}</span>
                      <span>· {r.source_count} sources</span>
                      {r.stats?.elapsed_s ? <span>· {fmtDuration(r.stats.elapsed_s)}</span> : null}
                      <span>· {new Date(r.created_at).toLocaleString()}</span>
                    </div>
                  </Link>
                  <StatusPill status={r.status} />
                  <button
                    type="button"
                    onClick={() =>
                      remove.mutate(r.id, {
                        onSuccess: () => toast.success("Research deleted"),
                        onError: (e) => toast.error(e.message),
                      })
                    }
                    className="rounded-md p-1.5 text-muted-foreground opacity-0 transition group-hover:opacity-100 hover:bg-muted hover:text-destructive"
                    aria-label="Delete research"
                  >
                    <Trash2 className="size-4" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </motion.div>
    </div>
  );
}
