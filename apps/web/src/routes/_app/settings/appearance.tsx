import { createFileRoute } from "@tanstack/react-router";
import { Monitor, Moon, Sun } from "lucide-react";
import type { ReactNode } from "react";
import { msg } from "@lingui/core/macro";
import type { MessageDescriptor } from "@lingui/core";
import { Trans, useLingui } from "@lingui/react/macro";
import { useTheme, type ThemeChoice } from "@/lib/theme";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/settings/appearance")({ component: AppearanceSettings });

const THEMES: [ThemeChoice, MessageDescriptor, ReactNode][] = [
  ["system", msg`Match system`, <Monitor key="s" className="size-4" />],
  ["light", msg`Light`, <Sun key="l" className="size-4" />],
  ["dark", msg`Dark`, <Moon key="d" className="size-4" />],
];

/** Appearance: light, dark or the system's. Kept per browser, same switch as the account menu. */
function AppearanceSettings() {
  const { t } = useLingui();
  const [theme, setTheme] = useTheme();
  return (
    <section className="space-y-4">
      <h2 className="text-h2 font-semibold">
        <Trans>Appearance</Trans>
      </h2>
      <div role="radiogroup" aria-label={t`Theme`} className="grid max-w-md grid-cols-3 gap-2">
        {THEMES.map(([value, label, icon]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={theme === value}
            onClick={() => setTheme(value)}
            className={cn("flex min-h-14 flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2 text-center text-sm text-muted-foreground hover:bg-muted", theme === value && "border-accent-foreground/30 bg-accent font-semibold text-accent-foreground")}
          >
            {icon}
            {t(label)}
          </button>
        ))}
      </div>
      <p className="text-meta text-muted-foreground">
        <Trans>Appearance is saved only in this browser on this device.</Trans>
      </p>
    </section>
  );
}
