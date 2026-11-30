import { createBrowserRouter } from "react-router";
import { RouteError } from "@/components/RouteError";

export const router = createBrowserRouter([
  {
    path: "/",
    lazy: () => import("@/layouts/Layout").then((m) => ({ Component: m.default })),
    HydrateFallback: () => null,
    ErrorBoundary: RouteError,
    children: [
      {
        ErrorBoundary: RouteError,
        children: [
          { index: true, lazy: () => import("@/pages/home/Home").then((m) => ({ Component: m.default })) },
          { path: "library", lazy: () => import("@/pages/library/Library").then((m) => ({ Component: m.default })) },
          { path: "chat/:chatId", lazy: () => import("@/pages/chat/Chat").then((m) => ({ Component: m.default })) },
          { path: "research", lazy: () => import("@/pages/research/Research").then((m) => ({ Component: m.default })) },
          {
            path: "research/:runId",
            lazy: () => import("@/pages/research/ResearchRun").then((m) => ({ Component: m.default })),
          },
        ],
      },
    ],
  },
]);
