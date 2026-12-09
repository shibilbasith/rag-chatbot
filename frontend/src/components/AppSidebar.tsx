import {
  ChevronsLeft,
  ChevronsRight,
  FileStack,
  House,
  KeyRound,
  MessageSquarePlus,
  Telescope,
  Trash2,
  Upload,
} from "lucide-react";
import { useRef } from "react";
import { NavLink, useMatch, useNavigate } from "react-router";
import { toast } from "sonner";
import { Logo } from "@/components/Logo";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useChats, useCreateChat, useDeleteChat } from "@/hooks/useChats";
import { useHealth, useStats, useUploadDocuments } from "@/hooks/useDocuments";
import type { Chat } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useUiStore } from "@/store";

function groupChats(chats: Chat[]) {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const day = 86_400_000;
  const groups: { label: string; items: Chat[] }[] = [
    { label: "Today", items: [] },
    { label: "Yesterday", items: [] },
    { label: "Previous 7 days", items: [] },
    { label: "Older", items: [] },
  ];
  for (const c of chats) {
    const t = new Date(c.updated_at).getTime();
    const g = t >= startOfToday.getTime() ? 0 : t >= startOfToday.getTime() - day ? 1 : t >= startOfToday.getTime() - 7 * day ? 2 : 3;
    groups[g].items.push(c);
  }
  return groups.filter((g) => g.items.length);
}

function NavItem({
  to,
  icon: Icon,
  label,
  collapsed,
  onClick,
  end,
}: {
  to?: string;
  icon: typeof House;
  label: string;
  collapsed: boolean;
  onClick?: () => void;
  end?: boolean;
}) {
  const cls = (active: boolean) =>
    cn(
      "flex h-9 w-full items-center gap-3 rounded-xl px-3 text-[0.9rem] text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground",
      active && "bg-sidebar-accent font-medium text-sidebar-foreground shadow-[inset_0_0_0_1px_var(--color-border)]",
      collapsed && "justify-center px-0",
    );
  const inner = (
    <>
      <Icon className="size-[18px] shrink-0" strokeWidth={1.75} />
      {!collapsed && <span className="truncate">{label}</span>}
    </>
  );
  const el = to ? (
    <NavLink to={to} end={end} className={({ isActive }) => cls(isActive)}>
      {inner}
    </NavLink>
  ) : (
    <button type="button" onClick={onClick} className={cls(false)}>
      {inner}
    </button>
  );
  if (!collapsed) return el;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{el}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

export function AppSidebar() {
  const collapsed = useUiStore((s) => s.sidebarCollapsed);
  const toggle = useUiStore((s) => s.toggleSidebar);
  const navigate = useNavigate();
  const activeChat = useMatch("/chat/:chatId")?.params.chatId;
  const { data: chats = [] } = useChats();
  const { data: stats } = useStats();
  const { data: health } = useHealth();
  const createChat = useCreateChat();
  const deleteChat = useDeleteChat();
  const upload = useUploadDocuments();
  const fileInput = useRef<HTMLInputElement>(null);

  async function newChat() {
    const chat = await createChat.mutateAsync();
    navigate(`/chat/${chat.id}`);
  }

  async function removeChat(id: string) {
    await deleteChat.mutateAsync(id);
    if (id === activeChat) navigate("/");
  }

  function onFiles(files: FileList | null) {
    if (!files?.length) return;
    upload.mutate(Array.from(files), {
      onSuccess: (docs) => toast.success(`Uploading ${docs.length} file${docs.length > 1 ? "s" : ""}…`),
      onError: (e) => toast.error(e.message),
    });
  }

  return (
    <aside
      className={cn(
        "flex h-full shrink-0 flex-col border-r bg-sidebar transition-[width] duration-200",
        collapsed ? "w-[68px]" : "w-[248px]",
      )}
    >
      <div className={cn("flex h-14 items-center px-4", collapsed ? "justify-center" : "justify-between")}>
        {!collapsed && <Logo />}
        <Button variant="ghost" size="icon" onClick={toggle} aria-label="Toggle sidebar" className="text-muted-foreground">
          {collapsed ? <ChevronsRight /> : <ChevronsLeft />}
        </Button>
      </div>

      <nav className="flex flex-col gap-1 px-3 pt-2">
        <NavItem to="/" end icon={House} label="Home" collapsed={collapsed} />
        <NavItem icon={MessageSquarePlus} label="New chat" collapsed={collapsed} onClick={newChat} />
        <NavItem to="/research" icon={Telescope} label="Research" collapsed={collapsed} />
        <NavItem to="/library" icon={FileStack} label="Library" collapsed={collapsed} />
      </nav>

      <div className="mx-4 my-4 border-t" />

      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-3">
        {!collapsed &&
          groupChats(chats).map((g) => (
            <div key={g.label} className="mb-4">
              <div className="px-3 pb-1.5 text-xs font-medium text-muted-foreground">{g.label}</div>
              {g.items.map((c) => (
                <div key={c.id} className="group relative">
                  <NavLink
                    to={`/chat/${c.id}`}
                    className={({ isActive }) =>
                      cn(
                        "block truncate rounded-lg py-1.5 pr-8 pl-3 text-[0.85rem] text-sidebar-foreground/85 hover:bg-sidebar-accent",
                        isActive && "bg-sidebar-accent font-medium text-sidebar-foreground",
                      )
                    }
                    title={c.title}
                  >
                    {c.title}
                  </NavLink>
                  <button
                    type="button"
                    onClick={() => removeChat(c.id)}
                    className="absolute top-1/2 right-1.5 hidden -translate-y-1/2 rounded-md p-1 text-muted-foreground group-hover:block hover:bg-background hover:text-destructive"
                    aria-label="Delete chat"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              ))}
            </div>
          ))}
      </div>

      <div className="p-3">
        {health && !health.llm_configured && !collapsed && (
          <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
            <div className="mb-1 flex items-center gap-1.5 font-medium">
              <KeyRound className="size-3.5" /> API key missing
            </div>
            Set <code className="font-mono">GEMINI_API_KEY</code>, <code className="font-mono">OPENROUTER_API_KEY</code> or{" "}
            <code className="font-mono">ANTHROPIC_API_KEY</code> on the server and restart the API to enable answers.
          </div>
        )}
        <input
          ref={fileInput}
          type="file"
          accept="application/pdf,.pdf"
          multiple
          hidden
          onChange={(e) => {
            onFiles(e.target.files);
            e.target.value = "";
          }}
        />
        {collapsed ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button size="icon" className="mx-auto flex size-10 rounded-xl" onClick={() => fileInput.current?.click()}>
                <Upload />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">Upload PDFs</TooltipContent>
          </Tooltip>
        ) : (
          <div className="rounded-2xl border bg-secondary/60 p-3">
            <div className="mb-0.5 flex items-center gap-2 text-sm font-medium">
              <span className="relative flex size-2.5">
                <span className="absolute inline-flex size-full rounded-full bg-emerald-400 opacity-60" />
                <span className="relative inline-flex size-2.5 rounded-full bg-emerald-500" />
              </span>
              {stats?.documents ?? 0} document{stats?.documents === 1 ? "" : "s"} indexed
            </div>
            <p className="mb-3 text-xs text-muted-foreground">
              {stats?.pages ?? 0} pages · {stats?.chunks ?? 0} chunks searchable
            </p>
            <Button
              className="h-9 w-full rounded-xl"
              onClick={() => fileInput.current?.click()}
              disabled={upload.isPending}
            >
              <Upload /> Upload PDFs
            </Button>
          </div>
        )}
      </div>
    </aside>
  );
}
