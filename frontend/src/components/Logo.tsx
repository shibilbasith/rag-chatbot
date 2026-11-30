export function Logo() {
  return (
    <div className="flex items-center gap-2">
      <svg viewBox="0 0 32 32" className="size-7" aria-hidden>
        <rect width="32" height="32" rx="9" className="fill-primary" />
        <path d="M10 8h8l5 5v11a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z" fill="#fff" />
        <path d="M12 17h8M12 21h5" className="stroke-primary" strokeWidth="2" strokeLinecap="round" />
      </svg>
      <span className="text-[1.05rem] font-semibold tracking-tight">DocChat</span>
    </div>
  );
}
