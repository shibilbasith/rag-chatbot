import { create } from "zustand";
import { persist } from "zustand/middleware";

export interface ViewerState {
  documentId: string;
  filename: string;
  page: number;
  /** Text to highlight on the page (the cited passage). */
  highlight: string | null;
  /** Bumped on every open so re-clicking the same citation re-scrolls. */
  nonce: number;
}

interface UiState {
  sidebarCollapsed: boolean;
  knowledgePanelOpen: boolean;
  /** Documents the user unticked. Stored as exclusions so new uploads are searched by default. */
  excludedDocIds: string[];
  /** A question typed on Home, sent by the chat page once it mounts. */
  pendingQuestion: { chatId: string; question: string } | null;
  viewer: ViewerState | null;

  toggleSidebar: () => void;
  toggleKnowledgePanel: () => void;
  toggleDoc: (id: string) => void;
  setExcluded: (ids: string[]) => void;
  onlyDoc: (id: string, allIds: string[]) => void;
  setPendingQuestion: (p: UiState["pendingQuestion"]) => void;
  openViewer: (v: Omit<ViewerState, "nonce">) => void;
  setViewerPage: (page: number) => void;
  closeViewer: () => void;
}

export const useUiStore = create<UiState>()(
  persist(
    (set, get) => ({
      sidebarCollapsed: false,
      knowledgePanelOpen: true,
      excludedDocIds: [],
      pendingQuestion: null,
      viewer: null,

      toggleSidebar: () => set({ sidebarCollapsed: !get().sidebarCollapsed }),
      toggleKnowledgePanel: () => set({ knowledgePanelOpen: !get().knowledgePanelOpen }),
      toggleDoc: (id) => {
        const ex = get().excludedDocIds;
        set({ excludedDocIds: ex.includes(id) ? ex.filter((x) => x !== id) : [...ex, id] });
      },
      setExcluded: (ids) => set({ excludedDocIds: ids }),
      onlyDoc: (id, allIds) => set({ excludedDocIds: allIds.filter((x) => x !== id) }),
      setPendingQuestion: (pendingQuestion) => set({ pendingQuestion }),
      openViewer: (v) => set({ viewer: { ...v, nonce: Date.now() } }),
      setViewerPage: (page) => {
        const v = get().viewer;
        if (v) set({ viewer: { ...v, page, highlight: null } });
      },
      closeViewer: () => set({ viewer: null }),
    }),
    {
      name: "docchat_ui",
      partialize: (s) => ({
        sidebarCollapsed: s.sidebarCollapsed,
        knowledgePanelOpen: s.knowledgePanelOpen,
        excludedDocIds: s.excludedDocIds,
      }),
    },
  ),
);
