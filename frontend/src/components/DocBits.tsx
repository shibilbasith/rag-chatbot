import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import type { DocStatus } from "@/lib/api";
import { cn } from "@/lib/utils";

export function PdfIcon({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "relative inline-flex h-7 w-6 shrink-0 items-end justify-center rounded-[5px] border border-red-200 bg-white pb-0.5 text-[7px] font-bold tracking-tight text-white",
        className,
      )}
      aria-hidden
    >
      <span className="absolute top-0 right-0 size-1.5 rounded-bl-sm border-b border-l border-red-200 bg-red-50" />
      <span className="rounded-[3px] bg-red-500 px-[3px] leading-[11px]">PDF</span>
    </span>
  );
}

const STATUS: Record<DocStatus, { label: string; cls: string }> = {
  queued: { label: "Queued", cls: "bg-slate-100 text-slate-600" },
  extracting: { label: "Extracting text", cls: "bg-sky-50 text-sky-700" },
  embedding: { label: "Embedding", cls: "bg-violet-50 text-violet-700" },
  ready: { label: "Ready", cls: "bg-emerald-50 text-emerald-700" },
  failed: { label: "Failed", cls: "bg-red-50 text-red-700" },
};

export function StatusBadge({ status, className }: { status: DocStatus; className?: string }) {
  const s = STATUS[status];
  const Icon = status === "ready" ? CheckCircle2 : status === "failed" ? AlertCircle : Loader2;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[0.72rem] font-medium whitespace-nowrap",
        s.cls,
        className,
      )}
    >
      <Icon className={cn("size-3", !["ready", "failed"].includes(status) && "animate-spin")} />
      {s.label}
    </span>
  );
}
