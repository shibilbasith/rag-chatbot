import { FileText, MessageCircleQuestion, MoreHorizontal, Search, Sparkles, Upload } from "lucide-react";
import { motion } from "motion/react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { Composer } from "@/components/Composer";
import { PdfIcon, StatusBadge } from "@/components/DocBits";
import { UploadDropzone } from "@/components/UploadDropzone";
import { Skeleton } from "@/components/ui/skeleton";
import { useCreateChat } from "@/hooks/useChats";
import { useDocuments } from "@/hooks/useDocuments";
import type { DocumentItem } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useUiStore } from "@/store";

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

const card = "rounded-2xl border bg-card p-5 shadow-soft";

export default function Home() {
  const navigate = useNavigate();
  const { data: docs, isLoading } = useDocuments();
  const createChat = useCreateChat();
  const setPending = useUiStore((s) => s.setPendingQuestion);
  const onlyDoc = useUiStore((s) => s.onlyDoc);
  const setExcluded = useUiStore((s) => s.setExcluded);
  const [filter, setFilter] = useState("");

  const ready = (docs ?? []).filter((d) => d.status === "ready");
  const latest = ready[0];
  const suggestions = ready
    .flatMap((d) => d.suggested_questions.map((q) => ({ q, doc: d })))
    .slice(0, 2);
  const listed = (docs ?? []).filter((d) => d.filename.toLowerCase().includes(filter.toLowerCase()));

  async function ask(question: string, doc?: DocumentItem) {
    try {
      const chat = await createChat.mutateAsync();
      if (doc) onlyDoc(doc.id, (docs ?? []).map((d) => d.id));
      else setExcluded([]);
      setPending({ chatId: chat.id, question });
      navigate(`/chat/${chat.id}`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <div className="flex h-full flex-col bg-gradient-to-b from-background to-canvas/70">
      <div className="scrollbar-thin flex-1 overflow-y-auto">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25 }}
          className="mx-auto w-full max-w-[780px] px-6 pt-16 pb-10"
        >
          <h1 className="mb-1 text-[2.4rem] leading-tight font-semibold tracking-tight">
            <span className="rounded-xl bg-sky-100/80 px-2 text-sky-900 box-decoration-clone">{greeting()}! 👋</span>
          </h1>
          <p className="mb-10 text-[2.1rem] leading-tight font-medium tracking-tight text-muted-foreground/70">
            What do you want to know from your documents?
          </p>

          {isLoading ? (
            <div className="grid grid-cols-2 gap-4">
              <Skeleton className="h-36 rounded-2xl" />
              <Skeleton className="h-36 rounded-2xl" />
            </div>
          ) : !docs?.length ? (
            <div className={cn(card, "p-6")}>
              <h2 className="mb-1 font-semibold">Start by uploading a PDF</h2>
              <p className="mb-5 text-sm text-muted-foreground">
                DocChat reads your PDFs, indexes them for search, and answers questions with citations back to the
                exact page.
              </p>
              <UploadDropzone />
            </div>
          ) : (
            <>
              <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                {/* Recently added */}
                <div className="relative z-10 -rotate-2 rounded-2xl border border-amber-200 bg-amber-50 p-5 shadow-[0_10px_30px_-10px_oklch(0.6_0.12_80/0.35)] transition-transform hover:rotate-0">
                  <div className="mb-3 flex items-center justify-between text-amber-900">
                    <span className="flex items-center gap-2 font-medium">
                      <FileText className="size-4" /> Recently added
                    </span>
                    <MoreHorizontal className="size-4 opacity-60" />
                  </div>
                  <ul className="space-y-2">
                    {ready.slice(0, 3).map((d) => (
                      <li key={d.id}>
                        <button
                          type="button"
                          onClick={() => ask(`Give me an overview of ${d.filename}`, d)}
                          className="flex w-full items-center gap-2.5 text-left text-[0.9rem] text-amber-950 hover:underline"
                        >
                          <PdfIcon className="scale-90" />
                          <span className="truncate">{d.filename}</span>
                        </button>
                      </li>
                    ))}
                    {!ready.length && <li className="text-sm text-amber-900/70">Processing your first upload…</li>}
                  </ul>
                </div>

                {/* Summarize latest */}
                <button
                  type="button"
                  disabled={!latest}
                  onClick={() => latest && ask(`Summarize ${latest.filename} and list its key points.`, latest)}
                  className={cn(card, "text-left transition hover:-translate-y-0.5 hover:shadow-md disabled:opacity-60")}
                >
                  <div className="mb-4 flex items-center gap-2 text-sm text-muted-foreground">
                    <Sparkles className="size-4" /> Summarize your latest document
                  </div>
                  {latest ? (
                    <div className="flex items-start gap-3">
                      <span className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-red-50">
                        <PdfIcon />
                      </span>
                      <div className="min-w-0">
                        <div className="truncate font-medium">{latest.filename}</div>
                        <div className="text-xs text-muted-foreground">
                          {latest.page_count} pages · {new Date(latest.created_at).toLocaleDateString()}
                        </div>
                        {latest.summary && (
                          <p className="mt-1.5 line-clamp-2 text-xs text-muted-foreground">{latest.summary}</p>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="text-sm text-muted-foreground">Waiting for a document to finish indexing…</div>
                  )}
                </button>

                {suggestions.map(({ q, doc }) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => ask(q, doc)}
                    className={cn(card, "text-left transition hover:-translate-y-0.5 hover:shadow-md")}
                  >
                    <div className="mb-2 flex items-center gap-2 text-sm text-muted-foreground">
                      <MessageCircleQuestion className="size-4" /> Suggested question
                    </div>
                    <div className="font-medium">{q}</div>
                    <div className="mt-1 truncate text-xs text-muted-foreground">from {doc.filename}</div>
                  </button>
                ))}
              </div>

              {/* Library list */}
              <div className={cn(card, "p-4")}>
                <div className="mb-3 flex flex-wrap items-center gap-3">
                  <h2 className="flex items-center gap-2 font-semibold">
                    <FileText className="size-4 text-muted-foreground" /> My documents
                    <span className="text-sm font-normal text-muted-foreground">{docs.length}</span>
                  </h2>
                  <label className="flex h-8 items-center gap-2 rounded-full border bg-background px-3 text-sm">
                    <Search className="size-3.5 text-muted-foreground" />
                    <input
                      value={filter}
                      onChange={(e) => setFilter(e.target.value)}
                      placeholder="Search by name…"
                      className="w-40 bg-transparent outline-none placeholder:text-muted-foreground"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => navigate("/library")}
                    className="ml-auto flex h-8 items-center gap-1.5 rounded-full border-[1.5px] border-violet-300 bg-gradient-to-r from-violet-50 to-sky-50 px-3.5 text-sm font-medium text-violet-700 transition hover:from-violet-100 hover:to-sky-100"
                  >
                    <Upload className="size-3.5" /> Manage library
                  </button>
                </div>
                <ul className="divide-y divide-border/60">
                  {listed.slice(0, 6).map((d) => (
                    <li key={d.id} className="flex items-center gap-3 py-2 text-[0.9rem]">
                      <span
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          d.status === "ready" ? "bg-emerald-500" : d.status === "failed" ? "bg-red-500" : "bg-sky-500",
                        )}
                      />
                      <button
                        type="button"
                        disabled={d.status !== "ready"}
                        onClick={() => ask(`What is ${d.filename} about?`, d)}
                        className="min-w-0 flex-1 truncate text-left hover:underline disabled:no-underline"
                      >
                        {d.filename}
                      </button>
                      <span className="rounded-full border px-2 py-0.5 text-[0.72rem] text-muted-foreground">
                        {d.page_count || "–"} pages
                      </span>
                      <StatusBadge status={d.status} />
                    </li>
                  ))}
                  {!listed.length && <li className="py-3 text-sm text-muted-foreground">No matching documents.</li>}
                </ul>
              </div>
            </>
          )}
        </motion.div>
      </div>

      <div className="mx-auto w-full max-w-[780px] px-6 pb-6">
        <Composer
          onSubmit={(q) => ask(q)}
          disabled={!ready.length || createChat.isPending}
          placeholder={ready.length ? "Ask anything across all your documents…" : "Upload a PDF to start asking questions"}
        />
      </div>
    </div>
  );
}
