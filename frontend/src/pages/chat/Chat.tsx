import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowDown,
  Check,
  Copy,
  Loader2,
  PanelLeftOpen,
  RotateCcw,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { AnswerContent, SourcesFooter } from "@/components/chat/Answer";
import { KnowledgePanel } from "@/components/chat/KnowledgePanel";
import { Composer } from "@/components/Composer";
import { PdfViewer } from "@/components/PdfViewer";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { chatKeys, useChat, useFeedback } from "@/hooks/useChats";
import { documentKeys, useDocuments } from "@/hooks/useDocuments";
import { streamAnswer, type AnswerBlock, type ChatDetail, type Message, type Source, type StreamEvent } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useUiStore } from "@/store";

interface Live {
  question: string;
  regenerate: boolean;
  userMessageId: string | null;
  stage: "searching" | "generating";
  searchQuery: string | null;
  sources: Source[];
  blocks: AnswerBlock[];
  error: string | null;
  stopped: boolean;
}

function reduce(live: Live, ev: StreamEvent): Live {
  switch (ev.type) {
    case "user_message":
      return { ...live, userMessageId: ev.id };
    case "status":
      return { ...live, stage: ev.stage };
    case "sources":
      return { ...live, sources: ev.sources, searchQuery: ev.query };
    case "block":
      return { ...live, blocks: [...live.blocks, { text: "", citations: [] }] };
    case "text":
    case "citation": {
      const blocks = live.blocks.slice();
      const b = blocks[ev.index] ?? { text: "", citations: [] };
      blocks[ev.index] =
        ev.type === "text" ? { ...b, text: b.text + ev.text } : { ...b, citations: [...b.citations, ev.citation] };
      return { ...live, blocks };
    }
    case "error":
      return { ...live, error: ev.message };
    default:
      return live;
  }
}

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] rounded-2xl rounded-br-md bg-primary px-4 py-2.5 text-[0.95rem] whitespace-pre-wrap text-primary-foreground shadow-soft">
        {text}
      </div>
    </div>
  );
}

function IconAction({
  label,
  onClick,
  active,
  children,
}: {
  label: string;
  onClick: () => void;
  active?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onClick}
          aria-label={label}
          className={cn(
            "rounded-md p-1.5 text-muted-foreground transition hover:bg-muted hover:text-foreground",
            active && "text-primary",
          )}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function AssistantMessage({
  message,
  chatId,
  isLast,
  onRegenerate,
}: {
  message: Message;
  chatId: string;
  isLast: boolean;
  onRegenerate: () => void;
}) {
  const feedback = useFeedback(chatId);
  const [copied, setCopied] = useState(false);
  const blocks = message.blocks.length ? message.blocks : [{ text: message.content, citations: [] }];

  return (
    <div className="group max-w-[92%]">
      <div className="rounded-2xl rounded-bl-md border bg-card px-4 py-3 shadow-soft">
        <AnswerContent blocks={blocks} sources={message.sources} />
        <SourcesFooter blocks={blocks} sources={message.sources} />
      </div>
      <div className="mt-1 flex items-center gap-0.5 pl-1 opacity-70 transition-opacity group-hover:opacity-100">
        <IconAction
          label={copied ? "Copied" : "Copy"}
          onClick={() => {
            navigator.clipboard.writeText(message.content);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
        </IconAction>
        <IconAction
          label="Good answer"
          active={message.feedback === 1}
          onClick={() => feedback.mutate({ messageId: message.id, feedback: message.feedback === 1 ? null : 1 })}
        >
          <ThumbsUp className="size-4" />
        </IconAction>
        <IconAction
          label="Bad answer"
          active={message.feedback === -1}
          onClick={() => feedback.mutate({ messageId: message.id, feedback: message.feedback === -1 ? null : -1 })}
        >
          <ThumbsDown className="size-4" />
        </IconAction>
        {isLast && (
          <IconAction label="Regenerate" onClick={onRegenerate}>
            <RotateCcw className="size-4" />
          </IconAction>
        )}
      </div>
    </div>
  );
}

function LiveAnswer({ live, onRetry }: { live: Live; onRetry: () => void }) {
  const hasText = live.blocks.some((b) => b.text);
  return (
    <div className="max-w-[92%]">
      <div className="rounded-2xl rounded-bl-md border bg-card px-4 py-3 shadow-soft">
        {!hasText && !live.error && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {live.stage === "searching"
              ? "Searching your documents…"
              : `Reading ${live.sources.length} relevant passage${live.sources.length === 1 ? "" : "s"}…`}
          </div>
        )}
        {hasText && <AnswerContent blocks={live.blocks} sources={live.sources} streaming={!live.error && !live.stopped} />}
        {live.stopped && <div className="mt-2 text-xs text-muted-foreground italic">Stopped.</div>}
        {live.error && (
          <div className={cn("flex items-start gap-2 text-sm text-destructive", hasText && "mt-3")}>
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <div>
              {live.error}{" "}
              <button type="button" onClick={onRetry} className="font-medium underline">
                Retry
              </button>
            </div>
          </div>
        )}
        {hasText && <SourcesFooter blocks={live.blocks} sources={live.sources} />}
      </div>
      {live.searchQuery && live.searchQuery !== live.question && (
        <div className="mt-1 pl-1 text-xs text-muted-foreground">Searched for: “{live.searchQuery}”</div>
      )}
    </div>
  );
}

export default function ChatPage() {
  const { chatId = "" } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: chat, isLoading, isError } = useChat(chatId);
  const { data: docs = [] } = useDocuments();
  const excluded = useUiStore((s) => s.excludedDocIds);
  const panelOpen = useUiStore((s) => s.knowledgePanelOpen);
  const togglePanel = useUiStore((s) => s.toggleKnowledgePanel);
  const viewer = useUiStore((s) => s.viewer);
  const closeViewer = useUiStore((s) => s.closeViewer);

  const [live, setLive] = useState<Live | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const [showJump, setShowJump] = useState(false);

  const ready = docs.filter((d) => d.status === "ready");
  const selected = ready.filter((d) => !excluded.includes(d.id));
  const scopeIds = selected.length === ready.length ? null : selected.map((d) => d.id);
  const busy = !!live && !live.error && !live.stopped;

  useEffect(() => {
    if (isError) navigate("/", { replace: true });
  }, [isError, navigate]);

  // Switching chats: drop the live view and close the viewer. An answer still
  // streaming for the previous chat keeps going (it is saved server-side), but
  // its updates are ignored here thanks to `activeChat`.
  const activeChat = useRef(chatId);
  useEffect(() => {
    if (activeChat.current !== chatId) {
      activeChat.current = chatId;
      setLive(null);
    }
    return () => closeViewer();
  }, [chatId, closeViewer]);

  async function send(question: string, regenerate = false) {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    stickToBottom.current = true;

    let state: Live = {
      question,
      regenerate,
      userMessageId: null,
      stage: "searching",
      searchQuery: null,
      sources: [],
      blocks: [],
      error: null,
      stopped: false,
    };
    setLive(state);

    let doneId: string | null = null;
    try {
      await streamAnswer(
        chatId,
        { content: question, document_ids: scopeIds, regenerate },
        (ev) => {
          if (ev.type === "done") doneId = ev.message_id;
          state = reduce(state, ev);
          if (activeChat.current === chatId) setLive(state);
        },
        ac.signal,
      );
      if (!doneId && !state.error) state = { ...state, error: "The connection closed before the answer finished." };
    } catch (e) {
      if (ac.signal.aborted) state = { ...state, stopped: true };
      else state = { ...state, error: (e as Error).message };
    }

    if (doneId) {
      // Swap the live answer for the persisted messages without a flash.
      const final = state;
      qc.setQueryData<ChatDetail>(chatKeys.detail(chatId), (old) => {
        if (!old) return old;
        let messages = old.messages;
        if (final.regenerate && messages.at(-1)?.role === "assistant") messages = messages.slice(0, -1);
        const now = new Date().toISOString();
        if (!final.regenerate && final.userMessageId) {
          messages = [
            ...messages,
            { id: final.userMessageId, role: "user", content: question, blocks: [], sources: [], feedback: null, created_at: now },
          ];
        }
        const content = final.blocks.map((b) => b.text).join("");
        return {
          ...old,
          messages: [
            ...messages,
            { id: doneId!, role: "assistant", content, blocks: final.blocks, sources: final.sources, feedback: null, created_at: now },
          ],
        };
      });
      if (activeChat.current === chatId) setLive(null);
    } else if (activeChat.current === chatId) {
      setLive(state);
    }
    qc.invalidateQueries({ queryKey: chatKeys.all });
    qc.invalidateQueries({ queryKey: documentKeys.stats() });
  }

  // A question typed on the Home page is handed over through the store.
  useEffect(() => {
    const pending = useUiStore.getState().pendingQuestion;
    if (pending && pending.chatId === chatId) {
      useUiStore.getState().setPendingQuestion(null);
      send(pending.question);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId]);

  // Follow the stream unless the user scrolled up.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [live, chat?.messages.length]);

  function onScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    stickToBottom.current = nearBottom;
    setShowJump(!nearBottom);
  }

  function retry() {
    if (!live) return;
    // If the server already stored the question, re-answer it instead of asking twice.
    if (live.userMessageId || live.regenerate) send(live.question, true);
    else send(live.question);
  }

  let messages = chat?.messages ?? [];
  if (live?.regenerate && messages.at(-1)?.role === "assistant") messages = messages.slice(0, -1);
  if (live?.regenerate && messages.at(-1)?.role === "user") messages = messages.slice(0, -1);
  const lastAssistantId = [...messages].reverse().find((m) => m.role === "assistant")?.id;
  const isEmpty = !messages.length && !live;
  const suggestions = selected.flatMap((d) => d.suggested_questions).slice(0, 4);

  return (
    <div className="flex h-full">
      {panelOpen && <KnowledgePanel />}

      <div className="relative flex min-w-0 flex-1 flex-col bg-canvas/40">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b bg-background/80 px-4 backdrop-blur">
          {!panelOpen && (
            <button
              type="button"
              onClick={togglePanel}
              className="rounded-md p-1.5 text-muted-foreground hover:bg-muted"
              aria-label="Show knowledge base"
            >
              <PanelLeftOpen className="size-4" />
            </button>
          )}
          <h1 className="truncate text-sm font-medium">{chat?.title ?? " "}</h1>
        </header>

        <div ref={scrollRef} onScroll={onScroll} className="scrollbar-thin flex-1 overflow-y-auto">
          <div className="mx-auto flex max-w-[760px] flex-col gap-5 px-5 py-6">
            {isLoading && (
              <>
                <Skeleton className="ml-auto h-10 w-1/2 rounded-2xl" />
                <Skeleton className="h-28 w-4/5 rounded-2xl" />
              </>
            )}

            {isEmpty && !isLoading && (
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="pt-16 text-center">
                <div className="mx-auto mb-4 inline-block rounded-2xl bg-card px-4 py-2.5 text-[0.95rem] shadow-soft">
                  Hello! What would you like to know?
                </div>
                <p className="mb-6 text-sm text-muted-foreground">
                  Searching {selected.length === ready.length ? "all" : selected.length} of {ready.length} document
                  {ready.length === 1 ? "" : "s"}. Answers cite the exact page they came from.
                </p>
                {suggestions.length > 0 && (
                  <div className="mx-auto flex max-w-[560px] flex-wrap justify-center gap-2">
                    {suggestions.map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => send(q)}
                        className="rounded-full border bg-card px-3.5 py-1.5 text-sm shadow-soft transition hover:border-primary/40 hover:bg-accent"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                )}
              </motion.div>
            )}

            {messages.map((m) =>
              m.role === "user" ? (
                <UserBubble key={m.id} text={m.content} />
              ) : (
                <AssistantMessage
                  key={m.id}
                  message={m}
                  chatId={chatId}
                  isLast={m.id === lastAssistantId && !live && m === messages.at(-1)}
                  onRegenerate={() => {
                    const q = [...messages].reverse().find((x) => x.role === "user")?.content ?? "";
                    send(q, true);
                  }}
                />
              ),
            )}

            {live && (
              <>
                {(!live.regenerate || messages.at(-1)?.role !== "user") && <UserBubble text={live.question} />}
                <LiveAnswer live={live} onRetry={retry} />
              </>
            )}
          </div>
        </div>

        <AnimatePresence>
          {showJump && (
            <motion.button
              type="button"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 6 }}
              onClick={() => {
                stickToBottom.current = true;
                scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
              }}
              className="absolute bottom-28 left-1/2 flex size-9 -translate-x-1/2 items-center justify-center rounded-full border bg-card shadow-soft hover:bg-muted"
              aria-label="Scroll to bottom"
            >
              <ArrowDown className="size-4" />
            </motion.button>
          )}
        </AnimatePresence>

        <div className="mx-auto w-full max-w-[760px] px-5 pb-5">
          <Composer
            onSubmit={(q) => send(q)}
            onStop={() => abortRef.current?.abort()}
            busy={busy}
            disabled={!selected.length}
            autoFocus
            placeholder={selected.length ? "Type your question here…" : "Select at least one document in the knowledge base"}
            footer={
              <span className="text-xs text-muted-foreground">
                {selected.length === ready.length ? "All sources" : `${selected.length} of ${ready.length} sources`}
              </span>
            }
          />
        </div>
      </div>

      {viewer && <PdfViewer className="w-[44%] max-w-[720px] min-w-[400px]" />}
    </div>
  );
}
