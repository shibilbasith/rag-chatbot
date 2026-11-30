import {
  AlertTriangle,
  Brain,
  Check,
  ChevronDown,
  CircleDashed,
  FileSearch,
  Globe,
  History,
  ListTree,
  Loader2,
  NotebookPen,
  PenLine,
  RefreshCw,
  Scale,
  Search,
  X,
} from "lucide-react";
import { useState } from "react";
import type { ResearchSource, ResearchStage, ResearchStatus, SourceEvaluation } from "@/lib/api";
import { cn } from "@/lib/utils";
import { SourceKindIcon } from "./Report";
import { fmtDuration, type Activity, type RunView } from "./runState";
import { useOpenSource } from "./useOpenSource";

// ---------------------------------------------------------------- status

const STATUS_STYLE: Record<ResearchStatus, string> = {
  queued: "bg-slate-100 text-slate-700",
  running: "bg-sky-50 text-sky-700",
  completed: "bg-emerald-50 text-emerald-700",
  failed: "bg-red-50 text-red-700",
  cancelled: "bg-amber-50 text-amber-800",
  interrupted: "bg-amber-50 text-amber-800",
};

export function StatusPill({ status, className }: { status: ResearchStatus; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[0.72rem] font-medium capitalize",
        STATUS_STYLE[status],
        className,
      )}
    >
      {status === "running" && <Loader2 className="size-3 animate-spin" />}
      {status}
    </span>
  );
}

// ---------------------------------------------------------------- stepper

const STEPS: { stage: ResearchStage; label: string; icon: typeof Brain }[] = [
  { stage: "recalling", label: "Recall", icon: History },
  { stage: "planning", label: "Plan", icon: ListTree },
  { stage: "researching", label: "Research", icon: Search },
  { stage: "evaluating", label: "Evaluate", icon: Scale },
  { stage: "writing", label: "Write", icon: PenLine },
];
const ORDER: ResearchStage[] = ["recalling", "planning", "researching", "evaluating", "writing", "saving"];

export function ProgressStepper({ view }: { view: RunView }) {
  const current = view.stage ? ORDER.indexOf(view.stage) : view.status === "completed" ? ORDER.length : -1;
  const reached = Math.max(current, ...view.activity.filter((a) => a.kind === "stage").map((a) => ORDER.indexOf(a.stage)));
  const pages = Object.values(view.sources).filter((s) => s.fetched && s.kind === "web").length;
  const docs = Object.values(view.sources).filter((s) => s.kind === "document").length;

  return (
    <div className="rounded-2xl border bg-card p-4 shadow-soft">
      <ol className="flex items-center">
        {STEPS.map((s, i) => {
          const idx = ORDER.indexOf(s.stage);
          const active = view.stage === s.stage || (s.stage === "writing" && view.stage === "saving");
          const done = !active && (reached > idx || view.status === "completed");
          const Icon = s.icon;
          return (
            <li key={s.stage} className="flex flex-1 items-center last:flex-none">
              <div className="flex flex-col items-center gap-1">
                <span
                  className={cn(
                    "flex size-8 items-center justify-center rounded-full border transition-colors",
                    done && "border-emerald-200 bg-emerald-50 text-emerald-600",
                    active && "border-primary/40 bg-accent text-primary",
                    !done && !active && "text-muted-foreground/60",
                  )}
                >
                  {done ? <Check className="size-4" /> : active ? <Icon className="size-4 animate-pulse" /> : <Icon className="size-4" />}
                </span>
                <span className={cn("text-[0.72rem]", active ? "font-medium text-foreground" : "text-muted-foreground")}>
                  {s.label}
                  {s.stage === "researching" && view.round > 1 && ` · round ${view.round}`}
                </span>
              </div>
              {i < STEPS.length - 1 && (
                <span className={cn("mx-2 mb-5 h-px flex-1", reached > idx ? "bg-emerald-200" : "bg-border")} />
              )}
            </li>
          );
        })}
      </ol>
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t pt-3 text-xs text-muted-foreground">
        <span>
          <b className="font-semibold text-foreground tabular-nums">{Object.keys(view.sources).length}</b> sources found
        </span>
        <span>
          <b className="font-semibold text-foreground tabular-nums">{pages}</b> page{pages === 1 ? "" : "s"} read
        </span>
        {docs > 0 && (
          <span>
            <b className="font-semibold text-foreground tabular-nums">{docs}</b> document passages
          </span>
        )}
        <span>
          <b className="font-semibold text-foreground tabular-nums">{view.notes.length}</b> notes
        </span>
        {view.stats && (
          <span className="ml-auto">
            {fmtDuration(view.stats.elapsed_s)} · {view.stats.llm_calls} Claude calls ·{" "}
            {Math.round((view.stats.input_tokens + view.stats.output_tokens) / 1000)}k tokens
          </span>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- plan

const COVERAGE_STYLE = {
  answered: { dot: "bg-emerald-500", label: "Answered" },
  partial: { dot: "bg-amber-400", label: "Partial" },
  missing: { dot: "bg-red-400", label: "Missing" },
};

export function PlanPanel({ view }: { view: RunView }) {
  if (!view.plan)
    return <Empty icon={ListTree} text={view.status === "failed" ? "No plan was made." : "Planning the research…"} />;
  const cov = Object.fromEntries((view.coverage?.items ?? []).map((c) => [c.sub_question_id, c]));
  return (
    <div className="space-y-4">
      <div>
        <Label>Objective</Label>
        <p className="text-sm">{view.plan.objective}</p>
      </div>
      <div>
        <Label>Sub-questions</Label>
        <ol className="space-y-2">
          {view.plan.sub_questions.map((q) => {
            const c = cov[q.id];
            const style = c ? COVERAGE_STYLE[c.status] : null;
            return (
              <li key={q.id} className="rounded-xl border bg-background p-2.5">
                <div className="flex items-start gap-2 text-sm">
                  <span className="mt-0.5 shrink-0 rounded-md bg-muted px-1.5 text-[0.7rem] font-semibold text-muted-foreground">
                    {q.id}
                  </span>
                  <span className="min-w-0 flex-1 font-medium">{q.question}</span>
                </div>
                {c && style ? (
                  <div className="mt-1.5 flex items-start gap-1.5 pl-1 text-xs text-muted-foreground">
                    <span className={cn("mt-1 size-2 shrink-0 rounded-full", style.dot)} />
                    <span>
                      <b className="font-medium text-foreground/80">{style.label}.</b> {c.summary}
                    </span>
                  </div>
                ) : (
                  <p className="mt-1 pl-1 text-xs text-muted-foreground">{q.rationale}</p>
                )}
              </li>
            );
          })}
        </ol>
      </div>
      {view.coverage && view.coverage.gaps.length > 0 && (
        <div>
          <Label>Open gaps (round {view.coverage.round})</Label>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            {view.coverage.gaps.map((g) => (
              <li key={g}>{g}</li>
            ))}
          </ul>
        </div>
      )}
      {view.memories.length > 0 && (
        <div>
          <Label>Recalled from earlier research</Label>
          <ul className="space-y-1.5">
            {view.memories.map((m, i) => (
              <li key={i} className="rounded-xl bg-violet-50/70 p-2.5 text-xs text-violet-950">
                {m.content}
                <div className="mt-1 text-violet-900/60">
                  “{m.topic}” · {m.created_at}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- activity

const TOOL_META: Record<string, { icon: typeof Search; verb: string }> = {
  web_search: { icon: Search, verb: "Searched the web" },
  fetch_page: { icon: Globe, verb: "Read" },
  search_documents: { icon: FileSearch, verb: "Searched your documents" },
  save_note: { icon: NotebookPen, verb: "Noted" },
};

const STAGE_LABEL: Record<ResearchStage, string> = {
  recalling: "Checking long-term memory",
  planning: "Planning",
  researching: "Researching",
  evaluating: "Evaluating sources and coverage",
  writing: "Writing the report",
  saving: "Saving findings to memory",
};

function toolDetail(a: Extract<Activity, { kind: "tool" }>, sources: Record<string, ResearchSource>) {
  const input = a.input as Record<string, string>;
  if (a.name === "fetch_page") {
    const ref = String(input.url ?? "");
    const s = sources[ref.toUpperCase()] ?? Object.values(sources).find((x) => x.url === ref);
    return s?.title ?? ref;
  }
  if (a.name === "save_note") return String(input.finding ?? "");
  return `“${String(input.query ?? "")}”`;
}

function ThoughtItem({ text, thinking }: { text: string; thinking: boolean }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 180;
  return (
    <li className="flex gap-2.5">
      <Brain className="mt-0.5 size-3.5 shrink-0 text-violet-500" />
      <button
        type="button"
        onClick={() => long && setOpen((o) => !o)}
        className={cn("min-w-0 text-left text-xs whitespace-pre-wrap text-muted-foreground", !open && "line-clamp-3", long && "cursor-pointer")}
        title={thinking ? "Reasoning summary" : undefined}
      >
        {text}
      </button>
    </li>
  );
}

export function ActivityPanel({ view }: { view: RunView }) {
  if (!view.activity.length) return <Empty icon={CircleDashed} text="Waiting to start…" />;
  return (
    <ol className="space-y-2.5">
      {view.activity.map((a) => {
        if (a.kind === "stage")
          return (
            <li key={a.key} className="flex items-center gap-2 pt-1 text-[0.72rem] font-semibold tracking-wide text-muted-foreground uppercase">
              <span className="h-px w-3 bg-border" />
              {STAGE_LABEL[a.stage]}
              {a.stage === "researching" && a.round && a.round > 1 ? ` (round ${a.round})` : ""}
              <span className="h-px flex-1 bg-border" />
            </li>
          );
        if (a.kind === "thought") return <ThoughtItem key={a.key} text={a.text} thinking={a.thinking} />;
        if (a.kind === "round")
          return (
            <li key={a.key} className="flex gap-2.5 rounded-xl bg-amber-50 p-2.5 text-xs text-amber-900">
              <RefreshCw className="mt-0.5 size-3.5 shrink-0" />
              <div>
                <b className="font-medium">Follow-up round {a.round}</b> to close gaps:
                <ul className="mt-1 list-disc pl-4">
                  {a.gaps.map((g) => (
                    <li key={g}>{g}</li>
                  ))}
                </ul>
              </div>
            </li>
          );
        if (a.kind === "notice" || a.kind === "error")
          return (
            <li key={a.key} className="flex gap-2.5 text-xs text-destructive">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              {a.message}
            </li>
          );
        const meta = TOOL_META[a.name] ?? { icon: Search, verb: a.name };
        const Icon = meta.icon;
        return (
          <li key={a.key} className="flex gap-2.5">
            <span
              className={cn(
                "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md",
                !a.done ? "bg-sky-50 text-sky-600" : a.ok ? "bg-muted text-foreground/70" : "bg-red-50 text-red-600",
              )}
            >
              {!a.done ? <Loader2 className="size-3 animate-spin" /> : a.ok ? <Icon className="size-3" /> : <X className="size-3" />}
            </span>
            <div className="min-w-0 text-xs">
              <div className="line-clamp-2">
                <span className="font-medium">{meta.verb}</span>{" "}
                <span className="text-foreground/80">{toolDetail(a, view.sources)}</span>
              </div>
              {a.done && a.name !== "save_note" && (
                <div className={cn("text-muted-foreground", !a.ok && "text-red-600")}>{a.summary}</div>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

// ---------------------------------------------------------------- sources

function ScoreBar({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-center gap-1.5" title={`${label}: ${value}/5`}>
      <span className="w-[4.5rem] text-muted-foreground">{label}</span>
      <span className="flex gap-0.5">
        {[1, 2, 3, 4, 5].map((i) => (
          <span key={i} className={cn("h-1.5 w-3 rounded-full", i <= value ? "bg-primary/70" : "bg-muted")} />
        ))}
      </span>
    </div>
  );
}

function SourceCard({
  s,
  ev,
  citedAs,
}: {
  s: ResearchSource;
  ev: SourceEvaluation | undefined;
  citedAs: number | undefined;
}) {
  const [open, setOpen] = useState(false);
  const openSource = useOpenSource();
  return (
    <li className={cn("rounded-xl border bg-background p-2.5 text-xs", ev && !ev.include && "opacity-60")}>
      <div className="flex items-start gap-2">
        <span className="mt-px shrink-0 rounded-md bg-muted px-1 text-[0.68rem] font-semibold text-muted-foreground">{s.id}</span>
        <button type="button" onClick={() => openSource(s)} className="min-w-0 flex-1 text-left">
          <div className="line-clamp-2 font-medium text-foreground hover:underline">{s.title}</div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1 text-muted-foreground">
            <SourceKindIcon kind={s.kind} />
            {s.kind === "document" ? `${s.filename}, p.${s.page}` : s.domain}
            {s.published && <span>· {s.published}</span>}
            {s.kind === "web" && <span>· {s.fetched ? "read" : "snippet"}</span>}
          </div>
        </button>
        <div className="flex shrink-0 flex-col items-end gap-1">
          {ev && (
            <span
              className={cn(
                "rounded-full px-1.5 py-px text-[0.68rem] font-semibold tabular-nums",
                !ev.include ? "bg-muted text-muted-foreground" : ev.score >= 75 ? "bg-emerald-50 text-emerald-700" : ev.score >= 55 ? "bg-sky-50 text-sky-700" : "bg-amber-50 text-amber-800",
              )}
              title="Overall source score"
            >
              {ev.include ? ev.score : "excluded"}
            </span>
          )}
          {citedAs !== undefined && (
            <span className="rounded-full bg-primary/90 px-1.5 py-px text-[0.68rem] font-semibold text-primary-foreground">
              cited [{citedAs}]
            </span>
          )}
        </div>
      </div>
      {ev && (
        <button type="button" onClick={() => setOpen((o) => !o)} className="mt-1.5 flex items-center gap-1 text-muted-foreground hover:text-foreground">
          Evaluation <ChevronDown className={cn("size-3 transition-transform", open && "rotate-180")} />
        </button>
      )}
      {open && ev && (
        <div className="mt-1.5 space-y-1 border-t pt-1.5">
          <ScoreBar label="Relevance" value={ev.relevance} />
          <ScoreBar label="Credibility" value={ev.credibility} />
          <ScoreBar label="Recency" value={ev.recency} />
          <p className="pt-0.5 text-muted-foreground">{ev.rationale}</p>
        </div>
      )}
    </li>
  );
}

export function SourcesPanel({ view, citedIndex }: { view: RunView; citedIndex: Map<string, number> }) {
  const list = Object.values(view.sources);
  if (!list.length) return <Empty icon={Globe} text="No sources yet." />;
  const ev = view.evaluations;
  const rank = (s: ResearchSource) => {
    const e = ev[s.id];
    if (!e) return 50; // not yet evaluated: middle of the list
    return e.include ? 100 + e.score : e.score - 100;
  };
  list.sort((a, b) => rank(b) - rank(a));
  const excluded = list.filter((s) => ev[s.id] && !ev[s.id].include).length;
  return (
    <div>
      {Object.keys(ev).length > 0 && (
        <p className="mb-2 text-xs text-muted-foreground">
          Scored on relevance, credibility and recency. {excluded > 0 && `${excluded} excluded from the report.`}
        </p>
      )}
      <ul className="space-y-1.5">
        {list.map((s) => (
          <SourceCard key={s.id} s={s} ev={ev[s.id]} citedAs={citedIndex.get(s.id)} />
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- notes

export function NotesPanel({ view }: { view: RunView }) {
  if (!view.notes.length) return <Empty icon={NotebookPen} text="The agent's notes appear here as it researches." />;
  return (
    <ul className="space-y-1.5">
      {view.notes.map((n) => (
        <li key={n.id} className="rounded-xl border bg-background p-2.5 text-xs">
          <p className="text-[0.8rem] text-foreground">{n.finding}</p>
          <div className="mt-1 flex flex-wrap gap-1 text-muted-foreground">
            {n.sub_question_id && <span className="rounded-md bg-muted px-1 font-semibold">{n.sub_question_id}</span>}
            {n.source_ids.map((id) => (
              <span key={id} className="rounded-md border px-1" title={view.sources[id]?.title}>
                {id}
              </span>
            ))}
          </div>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- bits

function Label({ children }: { children: React.ReactNode }) {
  return <div className="mb-1.5 text-[0.72rem] font-semibold tracking-wide text-muted-foreground uppercase">{children}</div>;
}

function Empty({ icon: Icon, text }: { icon: typeof Search; text: string }) {
  return (
    <div className="flex flex-col items-center gap-2 py-10 text-center text-sm text-muted-foreground">
      <Icon className="size-5 opacity-60" />
      {text}
    </div>
  );
}
