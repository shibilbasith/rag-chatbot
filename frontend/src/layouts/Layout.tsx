import { Outlet } from "react-router";
import { AppSidebar } from "@/components/AppSidebar";

export default function Layout() {
  return (
    <div className="flex h-full overflow-hidden bg-background">
      <AppSidebar />
      <main className="relative min-w-0 flex-1 overflow-hidden">
        <Outlet />
      </main>
    </div>
  );
}
