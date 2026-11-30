import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, Check, Copy, Download, Loader2, Play, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { toast } from "sonner";
import { PdfViewer } from "@/components/PdfViewer";
import { ActivityPanel, NotesPanel, PlanPanel, ProgressStepper, SourcesPanel, StatusPill } from "@/components/research/Panels";
import { CitedSources, ReportContent } from "@/components/research/Report";
import { emptyRun, reduceRun, type RunView } from "@/components/research/runState";
import { Button } from "@/components/ui/button";
import { researchKeys, useCancelResearch, useResearchRun, useResumeResearch } from "@/hooks/useResearch";
import { streamResearch } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useUiStore } from "@/store";

type Tab = "activity" | "plan" | "sources" | "notes";

export default function ResearchRunRoute() {
  const { runId = "" } = useParams();
  return <ResearchRunPage key={runId} runId={runId} />;
}

function ResearchRunPage({ runId }: { runId: string }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: run, isError } = useResearchRun(runId);
  const cancel = useCancelResearch();
  const resume = useResumeResearch();
  const viewer = useUiStore((s) => s.viewer);
  const closeViewer = useUiStore((s) => s.closeViewer);

  const [view, setView] = useState<RunView>(emptyRun);
  const viewRef = useRef<RunView>(view);
  const [connection, setConnection] = useState(0); // bump to reconnect (after resume)
  const [streamEnded, setStreamEnded] = useState(false);
  const [pickedTab, setTab] = useState<Tab | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (isError) navigate("/research", { replace: true });
  }, [isError, navigate]);

  useEffect(() => () => closeViewer(), [closeViewer]);

  // Follow the run's event stream; reconnect from the last seq if it drops.
  useEffect(() => {
    const ac = new AbortController();
    (async () => {
      for (let attempt = 0; !ac.signal.aborted; attempt++) {
        let ended = false;
        try {
          await streamResearch(
            runId,
            viewRef.current.lastSeq,
            (ev) => {
              if (ev.type === "end") {
                ended = true;
                return;
              }
              viewRef.current = reduceRun(viewRef.current, ev);
              setView(viewRef.current);
            },
            ac.signal,
          );
        } catch {
          if (ac.signal.aborted) return;
        }
        if (ended) {
          setStreamEnded(true);
          qc.invalidateQueries({ queryKey: researchKeys.all });
          return;
        }
        await new Promise((r) => setTimeout(r, Math.min(5000, 1000 * (attempt + 1))));
      }
    })();
    return () => ac.abort();
  }, [runId, connection, qc]);

  // While streaming, the events are the truth; once the stream ends, the stored run is.
  const status = streamEnded ? (run?.status ?? view.status) : (view.status ?? run?.status ?? null);
  const active = status === "queued" || status === "running";
  const error = view.error ?? (status === "failed" || status === "interrupted" ? run?.error : null);
  const hasReport = view.blocks.some((b) => b.text.trim());
  const writing = view.stage === "writing" && !view.reportFinal;

  const citedIndex = new Map<string, number>();
  for (const b of view.blocks)
    for (const c of b.citations) {
      const s = view.reportSources[c.source_index];
      if (s && !citedIndex.has(s.id)) citedIndex.set(s.id, c.source_index + 1);
    }

  async function onResume() {
    try {
      await resume.mutateAsync(runId);
      viewRef.current = { ...viewRef.current, error: null, status: "queued" };
      setView(viewRef.current);
      setStreamEnded(false);
      setConnection((c) => c + 1);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  function download() {
    if (!run?.report) return;
    const blob = new Blob([run.report], { type: "text/markdown" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    const name = (run.report_title || run.topic).replace(/[^\w\- ]+/g, "").trim().slice(0, 80) || "research";
    a.download = `${name}.md`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // Finished runs open on their sources, live ones on the activity feed.
  const tab: Tab = pickedTab ?? (run?.status === "completed" ? "sources" : "activity");

  const panelTabs: { id: Tab; label: string; count?: number }[] = [
    { id: "activity", label: "Activity" },
    { id: "plan", label: "Plan" },
    { id: "sources", label: "Sources", count: Object.keys(view.sources).length },
    { id: "notes", label: "Notes", count: view.notes.length },
  ];
  const panel = (
    <div className="flex min-h-0 flex-1 flex-col rounded-2xl border bg-card shadow-soft">
      <div className="flex shrink-0 gap-1 border-b p-1.5">
        {panelTabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={cn(
              "flex-1 rounded-lg px-2 py-1.5 text-[0.8rem] transition",
              tab === t.id ? "bg-accent font-medium text-accent-foreground" : "text-muted-foreground hover:bg-muted",
            )}
          >
            {t.label}
            {!!t.count && <span className="ml-1 text-muted-foreground tabular-nums">{t.count}</span>}
          </button>
        ))}
      </div>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto p-3">
        {tab === "activity" && <ActivityPanel view={view} />}
        {tab === "plan" && <PlanPanel view={view} />}
        {tab === "sources" && <SourcesPanel view={view} citedIndex={citedIndex} />}
        {tab === "notes" && <NotesPanel view={view} />}
      </div>
    </div>
  );

  return (
    <div className="flex h-full">
      <div className="flex min-w-0 flex-1 flex-col bg-canvas/40">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b bg-background/80 px-4 backdrop-blur">
          <Link to="/research" className="rounded-md p-1.5 text-muted-foreground hover:bg-muted" aria-label="All research">
            <ArrowLeft className="size-4" />
          </Link>
          <h1 className="min-w-0 truncate text-sm font-medium" title={run?.topic}>
            {run?.report_title || run?.topic || " "}
          </h1>
          {status && <StatusPill status={status} />}
          {run && <span className="hidden text-xs text-muted-foreground capitalize sm:inline">{run.depth}</span>}
          <div className="ml-auto flex items-center gap-1.5">
            {active && (
              <Button size="sm" variant="outline" onClick={() => cancel.mutate(runId)} disabled={cancel.isPending}>
                <Square className="size-3 fill-current" /> Stop
              </Button>
            )}
            {(status === "failed" || status === "cancelled" || status === "interrupted") && (
              <Button size="sm" onClick={onResume} disabled={resume.isPending}>
                <Play className="size-3.5" /> Resume
              </Button>
            )}
            {status === "completed" && run?.report && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    navigator.clipboard.writeText(run.report ?? "");
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }}
                >
                  {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} Copy
                </Button>
                <Button size="sm" variant="outline" onClick={download}>
                  <Download className="size-3.5" /> Markdown
                </Button>
              </>
            )}
          </div>
        </header>

        <div className="min-h-0 flex-1">
          <div className="mx-auto flex h-full max-w-[1260px] gap-5 px-5">
            <div className="scrollbar-thin min-w-0 flex-1 space-y-4 overflow-y-auto py-5">
              <ProgressStepper view={view} />

              {error && (
                <div className="flex items-start gap-2 rounded-2xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-800">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                  <div className="flex-1">{error}</div>
                </div>
              )}
              {status === "cancelled" && !error && (
                <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-900">
                  Stopped. Resume to continue from the last completed step; nothing done so far is lost.
                </div>
              )}

              <article className="rounded-2xl border bg-card px-6 py-5 shadow-soft">
                {hasReport ? (
                  <>
                    <ReportContent blocks={view.blocks} sources={view.reportSources} streaming={writing} />
                    {!writing && <CitedSources blocks={view.blocks} sources={view.reportSources} />}
                  </>
                ) : (
                  <div className="flex flex-col items-center gap-2 py-14 text-center">
                    {active ? (
                      <>
                        <Loader2 className="size-5 animate-spin text-primary" />
                        <div className="font-medium">
                          {view.stage === "writing" ? "Writing the report…" : status === "queued" ? "Waiting to start…" : "Researching…"}
                        </div>
                        <p className="max-w-sm text-sm text-muted-foreground">
                          The report appears here once the agent has gathered and vetted its sources. Follow its
                          progress in the activity feed.
                        </p>
                      </>
                    ) : (
                      <p className="text-sm text-muted-foreground">
                        {status === "completed" ? "No report was produced." : "No report yet."}
                      </p>
                    )}
                  </div>
                )}
              </article>

              <div className="flex h-[640px] flex-col lg:hidden">{panel}</div>
            </div>

            <aside className={cn("w-[370px] shrink-0 flex-col py-5", viewer ? "hidden 2xl:flex" : "hidden lg:flex")}>
              {panel}
            </aside>
          </div>
        </div>
      </div>

      {viewer && <PdfViewer className="w-[42%] max-w-[700px] min-w-[400px]" />}
    </div>
  );
}
