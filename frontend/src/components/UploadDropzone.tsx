import { CloudUpload, Loader2 } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { useUploadDocuments } from "@/hooks/useDocuments";
import { cn } from "@/lib/utils";

export function UploadDropzone({ className, compact }: { className?: string; compact?: boolean }) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const upload = useUploadDocuments();

  function handle(list: FileList | null) {
    const files = Array.from(list ?? []).filter(
      (f) => f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf"),
    );
    if (!files.length) {
      toast.error("Only PDF files are supported.");
      return;
    }
    upload.mutate(files, {
      onSuccess: (docs) =>
        toast.success(`${docs.length} file${docs.length > 1 ? "s" : ""} uploaded`, {
          description: "Extracting text and building embeddings…",
        }),
      onError: (e) => toast.error(e.message),
    });
  }

  return (
    <button
      type="button"
      onClick={() => input.current?.click()}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        handle(e.dataTransfer.files);
      }}
      className={cn(
        "group flex w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-border bg-card/60 text-center transition-colors hover:border-primary/50 hover:bg-accent/40",
        compact ? "px-4 py-5" : "px-6 py-10",
        over && "border-primary bg-accent/60",
        className,
      )}
    >
      <input
        ref={input}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        hidden
        onChange={(e) => {
          handle(e.target.files);
          e.target.value = "";
        }}
      />
      <span className="flex size-11 items-center justify-center rounded-full bg-accent text-accent-foreground transition-transform group-hover:-translate-y-0.5">
        {upload.isPending ? <Loader2 className="size-5 animate-spin" /> : <CloudUpload className="size-5" />}
      </span>
      <span className="text-sm font-medium">
        {upload.isPending ? "Uploading…" : "Drop PDFs here or click to browse"}
      </span>
      {!compact && (
        <span className="text-xs text-muted-foreground">
          Text is extracted, split into chunks and embedded locally. Max 50 MB per file.
        </span>
      )}
    </button>
  );
}
