"use client";
import { Check } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { DEFAULT_THEME, THEME_COOKIE, THEMES, isThemeId, type ThemeId } from "@/lib/design/themes";
import { cn } from "@/lib/utils/cn";

const subscribe = () => () => {};
function currentTheme(): ThemeId {
  const value = document.documentElement.getAttribute("data-theme");
  return isThemeId(value) ? value : DEFAULT_THEME;
}

function saveTheme(id: ThemeId) {
  const maxAge = 60 * 60 * 24 * 400; // ~13 months, the browser maximum
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${THEME_COOKIE}=${id}; Path=/; Max-Age=${maxAge}; SameSite=Lax${secure}`;
  if (id === DEFAULT_THEME) document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", id);
}

export function ThemePicker() {
  const initial = useSyncExternalStore(subscribe, currentTheme, () => null);
  const [chosen, setChosen] = useState<ThemeId | null>(null);
  const [saved, setSaved] = useState(false);
  const selected = chosen ?? initial;

  return (
    <fieldset>
      <legend className="sr-only">Barva aplikacije</legend>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {THEMES.map((t) => {
          const active = selected === t.id;
          return (
            <label
              key={t.id}
              className={cn(
                "group relative cursor-pointer rounded-card border bg-surface p-2 transition-shadow has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent/40",
                active ? "border-accent shadow-card ring-2 ring-accent" : "border-line hover:shadow-card",
              )}
            >
              <input
                type="radio"
                name="theme"
                value={t.id}
                checked={active}
                onChange={() => {
                  saveTheme(t.id);
                  setChosen(t.id);
                  setSaved(true);
                }}
                className="sr-only"
              />
              {/* miniature of the app in this theme */}
              <span aria-hidden className="flex h-20 overflow-hidden rounded-control border border-line/70 bg-canvas">
                <span className="w-1/3" style={{ backgroundImage: `linear-gradient(180deg, ${t.sidebarFrom}, ${t.sidebarTo})` }} />
                <span className="flex flex-1 flex-col justify-center gap-1.5 px-2">
                  <span className="h-2 w-3/4 rounded-full bg-line-strong" />
                  <span className="h-3.5 w-12 rounded-md" style={{ backgroundImage: `linear-gradient(180deg, ${t.scale["500"]}, ${t.scale["700"]})` }} />
                  <span className="h-3 w-4/5 rounded border-l-2" style={{ background: t.scale["50"], borderColor: t.scale["600"] }} />
                </span>
              </span>
              <span className="mt-2 flex items-center justify-between gap-2 px-1 pb-0.5">
                <span className="font-medium">{t.label}</span>
                <span
                  aria-hidden
                  className={cn(
                    "flex size-6 items-center justify-center rounded-full border",
                    active ? "border-transparent text-white" : "border-line-strong",
                  )}
                  style={active ? { background: t.scale["600"] } : undefined}
                >
                  {active && <Check className="size-4" strokeWidth={3} />}
                </span>
              </span>
            </label>
          );
        })}
      </div>
      <p aria-live="polite" className="mt-4 min-h-6 text-sm text-ink-muted">
        {saved ? "Shranjeno na tej napravi." : ""}
      </p>
    </fieldset>
  );
}
