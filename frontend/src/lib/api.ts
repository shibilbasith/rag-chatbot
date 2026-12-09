// Typed client for the DocChat FastAPI backend (proxied at /api by Vite).

export type DocStatus = "queued" | "extracting" | "embedding" | "ready" | "failed";

export interface DocumentItem {
  id: string;
  filename: string;
  size_bytes: number;
  page_count: number;
  chunk_count: number;
  status: DocStatus;
  error: string | null;
  summary: string | null;
  suggested_questions: string[];
  created_at: string;
}

export interface Stats {
  documents: number;
  pages: number;
  chunks: number;
  storage_bytes: number;
  queries: number;
}

export interface Source {
  index: number;
  chunk_id: number;
  document_id: string;
  filename: string;
  page: number;
  chunk_index: number;
  text: string;
  score: number;
  similarity: number | null;
  vector_rank: number | null;
  keyword_rank: number | null;
  matched_by: string[];
}

export interface Citation {
  source_index: number;
  cited_text: string;
  title: string | null;
}

export interface AnswerBlock {
  text: string;
  citations: Citation[];
}

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  blocks: AnswerBlock[];
  sources: Source[];
  feedback: number | null;
  created_at: string;
}

export interface Chat {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface ChatDetail extends Chat {
  messages: Message[];
}

export interface Health {
  ok: boolean;
  llm_configured: boolean;
  provider: "anthropic" | "gemini" | "openrouter";
  model: string;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, init);
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = await res.json();
      detail = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail);
    } catch {
      /* keep statusText */
    }
    throw new Error(detail || `Request failed (${res.status})`);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

const json = (body: unknown): RequestInit => ({
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export const api = {
  health: () => request<Health>("/health"),
  stats: () => request<Stats>("/stats"),

  documents: () => request<DocumentItem[]>("/documents"),
  uploadDocuments: (files: File[]) => {
    const form = new FormData();
    files.forEach((f) => form.append("files", f));
    return request<DocumentItem[]>("/documents", { method: "POST", body: form });
  },
  deleteDocument: (id: string) => request<void>(`/documents/${id}`, { method: "DELETE" }),
  documentFileUrl: (id: string) => `/api/documents/${id}/file`,

  chats: () => request<Chat[]>("/chats"),
  chat: (id: string) => request<ChatDetail>(`/chats/${id}`),
  createChat: () => request<Chat>("/chats", { method: "POST", ...json({}) }),
  renameChat: (id: string, title: string) =>
    request<Chat>(`/chats/${id}`, { method: "PATCH", ...json({ title }) }),
  deleteChat: (id: string) => request<void>(`/chats/${id}`, { method: "DELETE" }),
  setFeedback: (messageId: string, feedback: number | null) =>
    request(`/messages/${messageId}`, { method: "PATCH", ...json({ feedback }) }),
};

// ---------------------------------------------------------------- streaming

export type StreamEvent =
  | { type: "user_message"; id: string }
  | { type: "status"; stage: "searching" | "generating" }
  | { type: "sources"; query: string; sources: Source[] }
  | { type: "block"; index: number }
  | { type: "text"; index: number; text: string }
  | { type: "citation"; index: number; citation: Citation }
  | { type: "done"; message_id: string; stop_reason?: string }
  | { type: "error"; message: string };

/** POST a question and read the Server-Sent Events stream it returns. */
export async function streamAnswer(
  chatId: string,
  body: { content?: string; document_ids?: string[] | null; regenerate?: boolean },
  onEvent: (e: StreamEvent) => void,
  signal?: AbortSignal,
) {
  const res = await fetch(`/api/chats/${chatId}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    let detail = res.statusText;
    try {
      detail = (await res.json()).detail ?? detail;
    } catch {
      /* ignore */
    }
    throw new Error(detail || "Request failed");
  }

  await readSse<StreamEvent>(res.body, onEvent);
}

/** Read a Server-Sent Events body, calling `onEvent` with each parsed `data:` payload. */
async function readSse<T>(body: NonNullable<Response["body"]>, onEvent: (e: T) => void) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let sep: number;
    while ((sep = buffer.indexOf("\n\n")) !== -1) {
      const raw = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      const data = raw
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      if (data) onEvent(JSON.parse(data) as T);
    }
  }
}

// ---------------------------------------------------------------- research agent

export type ResearchStatus = "queued" | "running" | "completed" | "failed" | "cancelled" | "interrupted";
export type ResearchDepth = "quick" | "standard" | "deep";
export type ResearchStage = "recalling" | "planning" | "researching" | "evaluating" | "writing" | "saving";

export interface ResearchSource {
  id: string;
  kind: "web" | "document";
  title: string;
  url: string | null;
  domain: string;
  snippet: string;
  excerpt: string;
  published: string | null;
  fetched: boolean;
  truncated?: boolean;
  content_chars: number;
  query: string | null;
  document_id?: string;
  filename?: string;
  page?: number;
  chunk_id?: number;
}

export interface SourceEvaluation {
  source_id: string;
  relevance: number;
  credibility: number;
  recency: number;
  include: boolean;
  rationale: string;
  score: number;
}

export interface ResearchPlan {
  objective: string;
  sub_questions: { id: string; question: string; rationale: string }[];
  search_queries: string[];
  outline: string[];
}

export interface Coverage {
  items: { sub_question_id: string; status: "answered" | "partial" | "missing"; summary: string }[];
  gaps: string[];
  ready_to_write: boolean;
  round: number;
}

export interface ResearchNote {
  id: string;
  finding: string;
  source_ids: string[];
  sub_question_id: string;
}

export interface ResearchMemory {
  content: string;
  topic: string;
  source_title: string | null;
  source_url: string | null;
  created_at: string;
  similarity: number;
  run_id: string;
}

export interface ResearchStats {
  sources: number;
  pages_read: number;
  notes: number;
  rounds: number;
  tool_turns: number;
  cited_sources: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  llm_calls: number;
  elapsed_s: number;
}

export interface ResearchRunSummary {
  id: string;
  topic: string;
  depth: ResearchDepth;
  status: ResearchStatus;
  stage: ResearchStage | null;
  report_title: string | null;
  error: string | null;
  source_count: number;
  stats: Partial<ResearchStats>;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface ResearchRun extends ResearchRunSummary {
  use_documents: boolean;
  document_ids: string[] | null;
  plan: ResearchPlan | null;
  sources: ResearchSource[];
  notes: ResearchNote[];
  coverage: Coverage | null;
  report: string | null;
  report_blocks: AnswerBlock[];
  report_sources: string[];
}

export type ResearchEvent =
  | { type: "end" }
  | ({ seq: number } & (
      | { type: "run_status"; status: ResearchStatus; resumed?: boolean }
      | { type: "status"; stage: ResearchStage; round?: number }
      | { type: "memory"; items: ResearchMemory[] }
      | { type: "plan"; plan: ResearchPlan }
      | { type: "thought"; kind: "thinking" | "text"; text: string }
      | { type: "tool_call"; id: string; name: string; input: Record<string, unknown> }
      | { type: "tool_result"; id: string; name: string; ok: boolean; summary: string; source_ids: string[] }
      | { type: "source"; source: ResearchSource }
      | { type: "note"; note: ResearchNote }
      | { type: "evaluation"; evaluations: SourceEvaluation[]; coverage: Coverage }
      | { type: "round"; round: number; gaps: string[] }
      | { type: "notice"; level: "info" | "warning"; message: string }
      | { type: "report_start"; source_ids: string[]; sources: ResearchSource[] }
      | { type: "report_block"; index: number }
      | { type: "report_text"; index: number; text: string }
      | { type: "report_citation"; index: number; citation: Citation }
      | { type: "report"; title: string; blocks: AnswerBlock[]; source_ids: string[] }
      | { type: "memory_saved"; count: number }
      | { type: "done"; stats: ResearchStats }
      | { type: "error"; message: string }
    ));

export const researchApi = {
  config: () => request<{ search_provider: string }>("/research/config"),
  list: () => request<ResearchRunSummary[]>("/research"),
  get: (id: string) => request<ResearchRun>(`/research/${id}`),
  create: (body: { topic: string; depth: ResearchDepth; use_documents: boolean; document_ids?: string[] | null }) =>
    request<ResearchRun>("/research", { method: "POST", ...json(body) }),
  cancel: (id: string) => request(`/research/${id}/cancel`, { method: "POST" }),
  resume: (id: string) => request(`/research/${id}/resume`, { method: "POST" }),
  remove: (id: string) => request<void>(`/research/${id}`, { method: "DELETE" }),
};

/** Follow a research run's timeline: stored events, then live ones until the run ends. */
export async function streamResearch(
  runId: string,
  after: number,
  onEvent: (e: ResearchEvent) => void,
  signal?: AbortSignal,
) {
  const res = await fetch(`/api/research/${runId}/events?after=${after}`, { signal });
  if (!res.ok || !res.body) throw new Error(res.statusText || "Could not open the event stream");
  await readSse<ResearchEvent>(res.body, onEvent);
}
