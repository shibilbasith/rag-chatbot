import type {
  AnswerBlock,
  Coverage,
  ResearchEvent,
  ResearchMemory,
  ResearchNote,
  ResearchPlan,
  ResearchSource,
  ResearchStage,
  ResearchStats,
  ResearchStatus,
  SourceEvaluation,
} from "@/lib/api";

export type Activity =
  | { kind: "stage"; key: string; stage: ResearchStage; round?: number }
  | { kind: "thought"; key: string; text: string; thinking: boolean }
  | {
      kind: "tool";
      key: string;
      name: string;
      input: Record<string, unknown>;
      done: boolean;
      ok: boolean;
      summary: string;
      sourceIds: string[];
    }
  | { kind: "round"; key: string; round: number; gaps: string[] }
  | { kind: "notice"; key: string; message: string }
  | { kind: "error"; key: string; message: string };

/** Everything the run page shows, rebuilt from the event stream. */
export interface RunView {
  status: ResearchStatus | null;
  stage: ResearchStage | null;
  round: number;
  plan: ResearchPlan | null;
  memories: ResearchMemory[];
  sources: Record<string, ResearchSource>;
  evaluations: Record<string, SourceEvaluation>;
  coverage: Coverage | null;
  notes: ResearchNote[];
  activity: Activity[];
  /** Sources handed to the writer; citation `source_index` points into this list. */
  reportSources: ResearchSource[];
  blocks: AnswerBlock[];
  reportFinal: boolean;
  error: string | null;
  stats: ResearchStats | null;
  lastSeq: number;
}

export const emptyRun = (): RunView => ({
  status: null,
  stage: null,
  round: 1,
  plan: null,
  memories: [],
  sources: {},
  evaluations: {},
  coverage: null,
  notes: [],
  activity: [],
  reportSources: [],
  blocks: [],
  reportFinal: false,
  error: null,
  stats: null,
  lastSeq: -1,
});

export function reduceRun(v: RunView, ev: ResearchEvent): RunView {
  if (ev.type === "end") return v;
  if (ev.seq <= v.lastSeq) return v; // replayed after a reconnect
  const next: RunView = { ...v, lastSeq: ev.seq };
  const key = String(ev.seq);

  switch (ev.type) {
    case "run_status":
      next.status = ev.status;
      if (ev.status === "queued" || ev.status === "running") next.error = null;
      if (ev.status === "cancelled") next.stage = null;
      return next;
    case "status":
      next.status = "running";
      next.stage = ev.stage;
      if (ev.round) next.round = ev.round;
      if (ev.stage === "writing") next.blocks = [];
      next.activity = [...v.activity, { kind: "stage", key, stage: ev.stage, round: ev.round }];
      return next;
    case "memory":
      next.memories = ev.items;
      return next;
    case "plan":
      next.plan = ev.plan;
      return next;
    case "thought":
      next.activity = [...v.activity, { kind: "thought", key, text: ev.text, thinking: ev.kind === "thinking" }];
      return next;
    case "tool_call":
      next.activity = [
        ...v.activity,
        { kind: "tool", key: ev.id, name: ev.name, input: ev.input, done: false, ok: true, summary: "", sourceIds: [] },
      ];
      return next;
    case "tool_result":
      next.activity = v.activity.map((a) =>
        a.kind === "tool" && a.key === ev.id
          ? { ...a, done: true, ok: ev.ok, summary: ev.summary, sourceIds: ev.source_ids }
          : a,
      );
      return next;
    case "source":
      next.sources = { ...v.sources, [ev.source.id]: ev.source };
      return next;
    case "note":
      next.notes = [...v.notes, ev.note];
      return next;
    case "evaluation":
      next.evaluations = Object.fromEntries(ev.evaluations.map((e) => [e.source_id, e]));
      next.coverage = ev.coverage;
      return next;
    case "round":
      next.round = ev.round;
      next.activity = [...v.activity, { kind: "round", key, round: ev.round, gaps: ev.gaps }];
      return next;
    case "notice":
      next.activity = [...v.activity, { kind: "notice", key, message: ev.message }];
      return next;
    case "report_start":
      next.reportSources = ev.sources;
      next.blocks = [];
      next.reportFinal = false;
      return next;
    case "report_block":
      next.blocks = [...v.blocks, { text: "", citations: [] }];
      return next;
    case "report_text":
    case "report_citation": {
      const blocks = v.blocks.slice();
      const b = blocks[ev.index] ?? { text: "", citations: [] };
      blocks[ev.index] =
        ev.type === "report_text" ? { ...b, text: b.text + ev.text } : { ...b, citations: [...b.citations, ev.citation] };
      next.blocks = blocks;
      return next;
    }
    case "report":
      next.blocks = ev.blocks;
      next.reportFinal = true;
      return next;
    case "done":
      next.status = "completed";
      next.stage = null;
      next.stats = ev.stats;
      return next;
    case "error":
      next.status = "failed";
      next.stage = null;
      next.error = ev.message;
      next.activity = [...v.activity, { kind: "error", key, message: ev.message }];
      return next;
    default:
      return next;
  }
}

export function fmtDuration(s: number | undefined) {
  if (!s) return "–";
  return s < 60 ? `${Math.round(s)}s` : `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;
}
