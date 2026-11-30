import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { researchApi, type ResearchDepth } from "@/lib/api";

export const researchKeys = {
  all: ["research"] as const,
  list: () => [...researchKeys.all, "list"] as const,
  detail: (id: string) => [...researchKeys.all, "detail", id] as const,
  config: () => [...researchKeys.all, "config"] as const,
};

const isActive = (status: string) => status === "queued" || status === "running";

export function useResearchRuns() {
  return useQuery({
    queryKey: researchKeys.list(),
    queryFn: researchApi.list,
    staleTime: 5_000,
    refetchInterval: (q) => ((q.state.data ?? []).some((r) => isActive(r.status)) ? 3000 : false),
  });
}

export function useResearchRun(id: string | undefined) {
  return useQuery({
    queryKey: researchKeys.detail(id ?? ""),
    queryFn: () => researchApi.get(id!),
    enabled: !!id,
    staleTime: 5_000,
  });
}

export function useResearchConfig() {
  return useQuery({ queryKey: researchKeys.config(), queryFn: researchApi.config, staleTime: Infinity });
}

export function useCreateResearch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { topic: string; depth: ResearchDepth; use_documents: boolean; document_ids?: string[] | null }) =>
      researchApi.create(body),
    onSuccess: () => qc.invalidateQueries({ queryKey: researchKeys.list() }),
  });
}

export function useDeleteResearch() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => researchApi.remove(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: researchKeys.all }),
  });
}

export function useCancelResearch() {
  return useMutation({ mutationFn: (id: string) => researchApi.cancel(id) });
}

export function useResumeResearch() {
  return useMutation({ mutationFn: (id: string) => researchApi.resume(id) });
}
