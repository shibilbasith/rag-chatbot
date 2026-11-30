import { Eye, Layers, MessageSquare, Search, Trash2 } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { PdfIcon, StatusBadge } from "@/components/DocBits";
import { PdfViewer } from "@/components/PdfViewer";
import { UploadDropzone } from "@/components/UploadDropzone";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useCreateChat } from "@/hooks/useChats";
import { useDeleteDocument, useDocuments, useStats } from "@/hooks/useDocuments";
import type { DocumentItem } from "@/lib/api";
import { cn, formatBytes } from "@/lib/utils";
import { useUiStore } from "@/store";

const FILTERS = [
  { key: "all", label: "All" },
  { key: "ready", label: "Ready" },
  { key: "processing", label: "Processing" },
  { key: "failed", label: "Failed" },
] as const;
type FilterKey = (typeof FILTERS)[number]["key"];

function matches(d: DocumentItem, f: FilterKey) {
  if (f === "all") return true;
  if (f === "processing") return !["ready", "failed"].includes(d.status);
  return d.status === f;
}

export default function Library() {
  const { data: docs, isLoading } = useDocuments();
  const { data: stats } = useStats();
  const del = useDeleteDocument();
  const createChat = useCreateChat();
  const onlyDoc = useUiStore((s) => s.onlyDoc);
  const viewer = useUiStore((s) => s.viewer);
  const openViewer = useUiStore((s) => s.openViewer);
  const closeViewer = useUiStore((s) => s.closeViewer);
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterKey>("all");

  const list = (docs ?? []).filter(
    (d) => matches(d, filter) && d.filename.toLowerCase().includes(query.toLowerCase()),
  );

  async function chatAbout(d: DocumentItem) {
    const chat = await createChat.mutateAsync();
    onlyDoc(d.id, (docs ?? []).map((x) => x.id));
    navigate(`/chat/${chat.id}`);
  }

  async function remove(d: DocumentItem) {
    if (!confirm(`Delete "${d.filename}" and its embeddings?`)) return;
    await del.mutateAsync(d.id);
    if (viewer?.documentId === d.id) closeViewer();
    toast.success("Document deleted");
  }

  return (
    <div className="flex h-full">
      <div className="scrollbar-thin min-w-0 flex-1 overflow-y-auto bg-canvas/50">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className="mx-auto max-w-[980px] px-6 py-8"
        >
          <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight">Library</h1>
              <p className="text-sm text-muted-foreground">
                Every PDF here is chunked, embedded and searchable by the chatbot.
              </p>
            </div>
            <div className="flex gap-2 text-center">
              {[
                ["Documents", stats?.documents ?? 0],
                ["Pages", stats?.pages ?? 0],
                ["Chunks", stats?.chunks ?? 0],
                ["Storage", formatBytes(stats?.storage_bytes ?? 0)],
              ].map(([label, value]) => (
                <div key={label} className="min-w-[84px] rounded-xl border bg-card px-3 py-2 shadow-soft">
                  <div className="text-lg leading-tight font-semibold tabular-nums">{value}</div>
                  <div className="text-[0.7rem] text-muted-foreground">{label}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="mb-5 rounded-2xl border bg-card p-5 shadow-soft">
            <label className="mb-4 flex items-center gap-3 border-b pb-3">
              <Search className="size-5 text-muted-foreground" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search your documents…"
                className="flex-1 bg-transparent text-lg outline-none placeholder:text-muted-foreground/70"
              />
            </label>
            <div className="mb-4 flex flex-wrap gap-2">
              {FILTERS.map((f) => {
                const count = (docs ?? []).filter((d) => matches(d, f.key)).length;
                return (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setFilter(f.key)}
                    className={cn(
                      "flex h-8 items-center gap-1.5 rounded-full border px-3.5 text-sm transition",
                      filter === f.key
                        ? "border-foreground bg-foreground text-background"
                        : "bg-background text-foreground/80 hover:bg-muted",
                    )}
                  >
                    {f.label}
                    <span className="text-xs opacity-60">{count}</span>
                  </button>
                );
              })}
            </div>
            <UploadDropzone compact />
          </div>

          {isLoading ? (
            <div className="space-y-3">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-20 rounded-2xl" />
              ))}
            </div>
          ) : (
            <ul className="space-y-3">
              <AnimatePresence initial={false}>
                {list.map((d) => (
                  <motion.li
                    key={d.id}
                    layout
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.98 }}
                    className={cn(
                      "flex items-start gap-4 rounded-2xl border bg-card p-4 shadow-soft",
                      viewer?.documentId === d.id && "border-primary/50",
                    )}
                  >
                    <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-red-50">
                      <PdfIcon />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate font-medium">{d.filename}</span>
                        <StatusBadge status={d.status} />
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
                        <span>{formatBytes(d.size_bytes)}</span>
                        <span>{d.page_count || "–"} pages</span>
                        <span className="flex items-center gap-1">
                          <Layers className="size-3" /> {d.chunk_count} chunks
                        </span>
                        <span>{new Date(d.created_at).toLocaleString()}</span>
                      </div>
                      {d.status === "failed" && d.error && <p className="mt-1.5 text-xs text-destructive">{d.error}</p>}
                      {d.summary && <p className="mt-1.5 text-sm text-muted-foreground">{d.summary}</p>}
                    </div>
                    <div className="flex shrink-0 gap-1">
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            disabled={d.status === "failed"}
                            onClick={() => openViewer({ documentId: d.id, filename: d.filename, page: 1, highlight: null })}
                          >
                            <Eye />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>Preview</TooltipContent>
                      </Tooltip>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button variant="ghost" size="icon" disabled={d.status !== "ready"} onClick={() => chatAbout(d)}>
                            <MessageSquare />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>Chat with this document</TooltipContent>
                      </Tooltip>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="hover:text-destructive"
                            onClick={() => remove(d)}
                          >
                            <Trash2 />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>Delete</TooltipContent>
                      </Tooltip>
                    </div>
                  </motion.li>
                ))}
              </AnimatePresence>
              {!list.length && (
                <li className="rounded-2xl border border-dashed p-8 text-center text-sm text-muted-foreground">
                  {docs?.length ? "No documents match this filter." : "No documents yet. Upload a PDF above."}
                </li>
              )}
            </ul>
          )}
        </motion.div>
      </div>
      {viewer && <PdfViewer className="w-[46%] max-w-[760px] min-w-[420px]" />}
    </div>
  );
}
