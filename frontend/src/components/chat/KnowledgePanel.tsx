import { PanelLeftClose, Plus } from "lucide-react";
import { Link } from "react-router";
import { PdfIcon } from "@/components/DocBits";
import { Checkbox } from "@/components/ui/checkbox";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useDocuments, useStats } from "@/hooks/useDocuments";
import { cn, formatBytes } from "@/lib/utils";
import { useUiStore } from "@/store";

export function KnowledgePanel() {
  const { data: docs = [] } = useDocuments();
  const { data: stats } = useStats();
  const excluded = useUiStore((s) => s.excludedDocIds);
  const toggleDoc = useUiStore((s) => s.toggleDoc);
  const setExcluded = useUiStore((s) => s.setExcluded);
  const togglePanel = useUiStore((s) => s.toggleKnowledgePanel);

  const ready = docs.filter((d) => d.status === "ready");
  const selected = ready.filter((d) => !excluded.includes(d.id));
  const allSelected = ready.length > 0 && selected.length === ready.length;

  return (
    <aside className="flex h-full w-[264px] shrink-0 flex-col border-r bg-sidebar/60">
      <div className="flex h-12 items-center gap-1 border-b px-3">
        <span className="mr-auto text-sm font-medium">Knowledge base</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <Link to="/library" className="rounded-md p-1.5 text-muted-foreground hover:bg-muted">
              <Plus className="size-4" />
            </Link>
          </TooltipTrigger>
          <TooltipContent>Add documents</TooltipContent>
        </Tooltip>
        <button
          type="button"
          onClick={togglePanel}
          className="rounded-md p-1.5 text-muted-foreground hover:bg-muted"
          aria-label="Hide knowledge base"
        >
          <PanelLeftClose className="size-4" />
        </button>
      </div>

      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto p-2">
        {ready.length > 0 && (
          <label className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-sm text-muted-foreground hover:bg-muted/60">
            <Checkbox
              checked={allSelected ? true : selected.length ? "indeterminate" : false}
              onCheckedChange={() => setExcluded(allSelected ? ready.map((d) => d.id) : [])}
            />
            {allSelected ? "Deselect all" : "Select all"}
          </label>
        )}
        <ul className="space-y-1">
          {docs.map((d) => {
            const isReady = d.status === "ready";
            const checked = isReady && !excluded.includes(d.id);
            return (
              <li key={d.id}>
                <label
                  className={cn(
                    "flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-sm transition-colors",
                    checked ? "bg-accent/70" : "hover:bg-muted/60",
                    !isReady && "cursor-default opacity-60",
                  )}
                  title={d.filename}
                >
                  <Checkbox checked={checked} disabled={!isReady} onCheckedChange={() => toggleDoc(d.id)} />
                  <PdfIcon className="scale-[0.8]" />
                  <span className="min-w-0 flex-1 truncate">{d.filename}</span>
                  {!isReady && <span className="text-[10px] text-muted-foreground">{d.status}</span>}
                </label>
              </li>
            );
          })}
        </ul>
        {!docs.length && (
          <div className="p-4 text-center text-sm text-muted-foreground">
            No documents yet.{" "}
            <Link to="/library" className="text-primary underline">
              Upload a PDF
            </Link>
          </div>
        )}
      </div>

      <div className="border-t p-3">
        <div className="mb-2 text-xs font-medium">Usage</div>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
          {[
            ["Storage", formatBytes(stats?.storage_bytes ?? 0)],
            ["Pages", stats?.pages ?? 0],
            ["Chunks", stats?.chunks ?? 0],
            ["Queries", stats?.queries ?? 0],
          ].map(([k, v]) => (
            <div key={k} className="flex justify-between gap-2">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="font-medium tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </aside>
  );
}
