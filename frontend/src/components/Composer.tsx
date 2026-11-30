import { ArrowUp, Sparkles, Square } from "lucide-react";
import { useRef, useState } from "react";
import { cn } from "@/lib/utils";

interface ComposerProps {
  onSubmit: (question: string) => void;
  onStop?: () => void;
  busy?: boolean;
  disabled?: boolean;
  placeholder?: string;
  footer?: React.ReactNode;
  autoFocus?: boolean;
  className?: string;
}

export function Composer({
  onSubmit,
  onStop,
  busy,
  disabled,
  placeholder = "Ask anything about your documents…",
  footer,
  autoFocus,
  className,
}: ComposerProps) {
  const [value, setValue] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);

  function resize() {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }

  function submit() {
    const q = value.trim();
    if (!q || busy || disabled) return;
    onSubmit(q);
    setValue("");
    requestAnimationFrame(resize);
  }

  return (
    <div
      className={cn(
        "rounded-2xl border bg-card p-2 shadow-soft transition-shadow focus-within:border-ring/60 focus-within:shadow-[0_0_0_4px_color-mix(in_oklch,var(--color-ring)_15%,transparent)]",
        className,
      )}
    >
      <div className="flex items-end gap-2">
        <Sparkles className="mb-2.5 ml-2 size-[18px] shrink-0 text-violet-500" strokeWidth={1.75} />
        <textarea
          ref={ref}
          rows={1}
          value={value}
          autoFocus={autoFocus}
          disabled={disabled}
          placeholder={placeholder}
          onChange={(e) => {
            setValue(e.target.value);
            resize();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          className="max-h-[200px] min-h-10 flex-1 resize-none bg-transparent py-2 text-[0.95rem] outline-none placeholder:text-muted-foreground/80 disabled:opacity-60"
        />
        {busy && onStop ? (
          <button
            type="button"
            onClick={onStop}
            aria-label="Stop generating"
            className="mb-0.5 flex size-9 shrink-0 items-center justify-center rounded-full bg-foreground text-background transition hover:opacity-85"
          >
            <Square className="size-3.5 fill-current" />
          </button>
        ) : (
          <button
            type="button"
            onClick={submit}
            disabled={!value.trim() || busy || disabled}
            aria-label="Send"
            className="mb-0.5 flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition hover:opacity-90 disabled:bg-muted disabled:text-muted-foreground"
          >
            <ArrowUp className="size-[18px]" />
          </button>
        )}
      </div>
      {footer && <div className="flex items-center justify-end px-2 pt-1 pb-0.5">{footer}</div>}
    </div>
  );
}
