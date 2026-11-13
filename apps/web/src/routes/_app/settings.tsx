import { createFileRoute, Link, Outlet } from "@tanstack/react-router";
import { Bell, MessageSquareLock, Palette, UserRound } from "lucide-react";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/settings")({ component: SettingsLayout });

const SECTIONS = [
  { to: "/settings/profile", label: "编辑资料", icon: UserRound },
  { to: "/settings/notifications", label: "通知", icon: Bell },
  { to: "/settings/messages", label: "隐私与私信", icon: MessageSquareLock },
  { to: "/settings/appearance", label: "外观", icon: Palette },
] as const;

/** 设置: one place for my profile, notifications, privacy and appearance. Side list on desktop, scrolling tabs on phones. */
function SettingsLayout() {
  return (
    <div className="space-y-4 md:grid md:grid-cols-[200px_minmax(0,1fr)] md:gap-8 md:space-y-0">
      <aside className="space-y-3 md:space-y-2">
        <h1 className="font-heading text-title">设置</h1>
        <nav aria-label="设置" className="-mx-4 flex gap-1 overflow-x-auto px-4 md:mx-0 md:flex-col md:overflow-visible md:px-0">
          {SECTIONS.map(({ to, label, icon: Icon }) => (
            <Link
              key={to}
              to={to}
              activeProps={{ className: "bg-accent font-semibold text-accent-foreground", "aria-current": "page" }}
              className={cn("flex h-10 shrink-0 items-center gap-2 rounded-lg px-3 text-sm text-muted-foreground hover:bg-muted")}
            >
              <Icon className="size-4" />
              {label}
            </Link>
          ))}
        </nav>
      </aside>
      <div className="min-w-0">
        <Outlet />
      </div>
    </div>
  );
}
