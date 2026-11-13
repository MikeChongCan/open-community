import { createFileRoute } from "@tanstack/react-router";
import { Monitor, Moon, Sun } from "lucide-react";
import type { ReactNode } from "react";
import { useTheme, type ThemeChoice } from "@/lib/theme";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/settings/appearance")({ component: AppearanceSettings });

const THEMES: [ThemeChoice, string, ReactNode][] = [
  ["system", "跟随系统", <Monitor key="s" className="size-4" />],
  ["light", "浅色", <Sun key="l" className="size-4" />],
  ["dark", "深色", <Moon key="d" className="size-4" />],
];

/** 外观: light, dark or the system's. Kept per browser, same switch as the account menu. */
function AppearanceSettings() {
  const [theme, setTheme] = useTheme();
  return (
    <section className="space-y-4">
      <h2 className="text-h2 font-semibold">外观</h2>
      <div role="radiogroup" aria-label="主题" className="grid max-w-md grid-cols-3 gap-2">
        {THEMES.map(([value, label, icon]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={theme === value}
            onClick={() => setTheme(value)}
            className={cn("flex h-14 flex-col items-center justify-center gap-1 rounded-xl border text-sm text-muted-foreground hover:bg-muted", theme === value && "border-accent-foreground/30 bg-accent font-semibold text-accent-foreground")}
          >
            {icon}
            {label}
          </button>
        ))}
      </div>
      <p className="text-meta text-muted-foreground">外观只保存在这台设备的浏览器里。</p>
    </section>
  );
}
