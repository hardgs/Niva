import { TopBar } from "./TopBar";
import { SideNav } from "./SideNav";
import { BottomNav } from "./BottomNav";
import { Toast } from "./Toast";

export function Shell({ children }: { children: any }) {
  return (
    <div class="min-h-screen">
      <a href="#main" class="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:btn focus:btn-primary">Skip to content</a>
      <TopBar />
      <SideNav />
      <main id="main" class="main">{children}</main>
      <BottomNav />
      <Toast />
    </div>
  );
}