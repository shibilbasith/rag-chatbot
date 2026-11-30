import type { ResearchSource } from "@/lib/api";
import { useUiStore } from "@/store";

/** Open a source: web pages in a new tab, the user's PDFs in the side viewer at the cited page. */
export function useOpenSource() {
  const openViewer = useUiStore((s) => s.openViewer);
  return (s: ResearchSource, highlight?: string) => {
    if (s.kind === "document" && s.document_id) {
      openViewer({
        documentId: s.document_id,
        filename: s.filename ?? s.title,
        page: s.page ?? 1,
        highlight: highlight || s.excerpt || null,
      });
    } else if (s.url) {
      window.open(s.url, "_blank", "noopener,noreferrer");
    }
  };
}
