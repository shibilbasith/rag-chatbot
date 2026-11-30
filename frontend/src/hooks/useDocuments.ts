import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type DocumentItem } from "@/lib/api";

export const documentKeys = {
  all: ["documents"] as const,
  list: () => [...documentKeys.all, "list"] as const,
  stats: () => ["stats"] as const,
  health: () => ["health"] as const,
};

const isProcessing = (d: DocumentItem) => !["ready", "failed"].includes(d.status);

export function useDocuments() {
  return useQuery({
    queryKey: documentKeys.list(),
    queryFn: api.documents,
    staleTime: 5_000,
    // Poll while anything is being ingested; the summary arrives a few seconds
    // after "ready", so keep polling briefly for documents that lack one.
    refetchInterval: (q) => {
      const docs = q.state.data ?? [];
      const recent = (d: DocumentItem) =>
        d.status === "ready" && !d.summary && Date.now() - new Date(d.created_at).getTime() < 90_000;
      return docs.some((d) => isProcessing(d) || recent(d)) ? 1500 : false;
    },
  });
}

export function useStats() {
  return useQuery({ queryKey: documentKeys.stats(), queryFn: api.stats, staleTime: 10_000 });
}

export function useHealth() {
  return useQuery({ queryKey: documentKeys.health(), queryFn: api.health, staleTime: 60_000 });
}

export function useUploadDocuments() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (files: File[]) => api.uploadDocuments(files),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: documentKeys.all });
      qc.invalidateQueries({ queryKey: documentKeys.stats() });
    },
  });
}

export function useDeleteDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteDocument(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: documentKeys.all });
      qc.invalidateQueries({ queryKey: documentKeys.stats() });
    },
  });
}
