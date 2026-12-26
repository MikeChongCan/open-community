import { createFileRoute, Link, Outlet } from "@tanstack/react-router";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Bell, MessageSquareLock, Palette, Receipt, UserRound, UserX } from "lucide-react";
import { useCommerceEnabled } from "@/lib/commerce";
import { cn } from "@/lib/utils";
import { currentLinkClass } from "@/components/ui/selected";

export const Route = createFileRoute("/_app/settings")({ component: SettingsLayout });

const SECTIONS = [
  { to: "/settings/profile", label: msg`Edit profile`, icon: UserRound },
  { to: "/settings/notifications", label: msg`Notifications`, icon: Bell },
  { to: "/settings/messages", label: msg`Privacy and messages`, icon: MessageSquareLock },
  { to: "/settings/appearance", label: msg`Appearance`, icon: Palette },
  { to: "/settings/purchases", label: msg`Subscriptions and purchases`, icon: Receipt },
  { to: "/settings/delete-account", label: msg`Delete account`, icon: UserX },
] as const;

/** Settings: one place for my profile, notifications, privacy and appearance. Side list on desktop, scrolling tabs on phones. */
function SettingsLayout() {
  const { t } = useLingui();
  const commerceEnabled = useCommerceEnabled();
  const sections = SECTIONS.filter((s) => s.to !== "/settings/purchases" || commerceEnabled);
  return (
    <div className="space-y-4 md:grid md:grid-cols-[220px_minmax(0,1fr)] md:gap-8 md:space-y-0">
      <aside className="space-y-3 md:space-y-2">
        <h1 className="font-sans font-semibold text-title">
          <Trans>Settings</Trans>
        </h1>
        <nav aria-label={t`Settings`} className="-mx-4 flex gap-1 overflow-x-auto px-4 md:mx-0 md:flex-col md:overflow-visible md:px-0">
          {sections.map(({ to, label, icon: Icon }) => (
            <Link
              key={to}
              to={to}
              className={cn("flex min-h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-sm md:whitespace-normal text-muted-foreground hover:bg-muted", currentLinkClass)}
            >
              <Icon className="size-4 shrink-0" />
              {t(label)}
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
