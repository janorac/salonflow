"use client";
import { useState, useTransition } from "react";
import { CalendarCheck, Copy, Loader2, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormMessage } from "@/components/ui/form";
import { TimeSelect } from "@/components/ui/time-select";
import type { WeekPlanDto } from "@/lib/admin/schedule";
import { copyWeek, effectiveIntervals, formatHours, planToPayload, validatePlan, type PlanDay, type PlanMode } from "@/lib/schedule/plan";
import { WEEKDAY_NAMES } from "@/lib/schedule/week";
import { cn } from "@/lib/utils/cn";
import { saveDayPlan } from "../actions";

const MODES: { value: PlanMode; label: string }[] = [
  { value: "regular", label: "Redni urnik" },
  { value: "custom", label: "Po meri" },
  { value: "closed", label: "Ne delam" },
];

function dayLabel(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  return new Intl.DateTimeFormat("sl-SI", { day: "numeric", month: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, d)));
}

export function DayPlanEditor({ plan, disabled }: { plan: WeekPlanDto; disabled: boolean }) {
  const [days, setDays] = useState<PlanDay[]>(plan.days);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [pending, startTransition] = useTransition();

  function update(next: PlanDay[]) {
    setDays(next);
    setDirty(true);
    setResult(null);
    if (Object.keys(errors).length) setErrors(validatePlan(next));
  }
  const setDay = (date: string, fn: (d: PlanDay) => PlanDay) => update(days.map((d) => (d.date === date ? fn(d) : d)));

  function setMode(day: PlanDay, mode: PlanMode) {
    setDay(day.date, (d) => ({
      ...d,
      mode,
      // "Po meri" starts from what the day has now, so only the difference must be changed
      intervals: mode === "custom" && d.intervals.length === 0
        ? (effectiveIntervals(d, plan.regular).length ? effectiveIntervals(d, plan.regular).map((r) => ({ ...r })) : [{ start: "08:00", end: "16:00" }])
        : d.intervals,
    }));
  }

  function save() {
    const e = validatePlan(days);
    setErrors(e);
    if (Object.keys(e).length) {
      setResult({ ok: false, message: "Popravite označene dneve." });
      return;
    }
    startTransition(async () => {
      const res = await saveDayPlan(planToPayload(days, plan.today));
      setResult(res);
      if (res.dayErrors) setErrors(res.dayErrors);
      if (res.ok) setDirty(false);
    });
  }

  const weekTotal = formatHours(days.flatMap((d) => effectiveIntervals(d, plan.regular)));

  return (
    <div className="space-y-3">
      {!disabled ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={() => update(copyWeek(plan.previous, days).map((d, i) => (d.date < plan.today ? days[i] : d)))}>
            <Copy aria-hidden /> Kopiraj prejšnji teden
          </Button>
          <Button variant="ghost" size="sm" onClick={() => update(days.map((d) => (d.date < plan.today ? d : { ...d, mode: "regular", intervals: [], reason: null })))}>
            <CalendarCheck aria-hidden /> Ves teden po rednem urniku
          </Button>
        </div>
      ) : null}

      {days.map((day, i) => {
        const past = day.date < plan.today;
        const locked = disabled || past;
        const name = WEEKDAY_NAMES[i];
        const error = errors[day.date];
        const intervals = effectiveIntervals(day, plan.regular);
        return (
          <section
            key={day.date}
            aria-label={`${name} ${dayLabel(day.date)}`}
            data-testid="plan-day"
            className={cn(
              "rounded-[var(--radius-card)] border bg-surface p-4 sm:p-5",
              error ? "border-danger" : "border-line",
              past && "opacity-60",
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-36">
                <p className="font-semibold">{name}</p>
                <p className="text-sm text-ink-muted">
                  {dayLabel(day.date)} · {intervals.length ? formatHours(intervals) : "zaprto"}
                </p>
              </div>
              <div role="radiogroup" aria-label={`${name}: način`} className="grid grid-cols-3 rounded-xl bg-canvas p-1">
                {MODES.map((m) => (
                  <button
                    key={m.value}
                    type="button"
                    role="radio"
                    aria-checked={day.mode === m.value}
                    disabled={locked}
                    onClick={() => setMode(day, m.value)}
                    className={cn(
                      "h-11 rounded-lg px-3 text-sm font-medium transition-colors disabled:cursor-not-allowed",
                      day.mode === m.value ? "bg-surface text-ink shadow-sm" : "text-ink-muted hover:text-ink",
                    )}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            {day.mode === "regular" ? (
              <p className="mt-3 text-sm text-ink-muted sm:pl-1">
                {intervals.length ? intervals.map((r) => `${r.start}–${r.end}`).join(", ") : "Po rednem urniku zaprto."}
              </p>
            ) : null}

            {day.mode === "custom" ? (
              <div className="mt-3 space-y-2">
                {day.intervals.map((interval, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <TimeSelect step={5} aria-label={`${name}, začetek ${idx + 1}`} value={interval.start} disabled={locked}
                      onChange={(e) => setDay(day.date, (d) => ({ ...d, intervals: d.intervals.map((r, j) => (j === idx ? { ...r, start: e.target.value } : r)) }))} />
                    <span className="text-ink-muted">–</span>
                    <TimeSelect step={5} aria-label={`${name}, konec ${idx + 1}`} value={interval.end} disabled={locked}
                      onChange={(e) => setDay(day.date, (d) => ({ ...d, intervals: d.intervals.map((r, j) => (j === idx ? { ...r, end: e.target.value } : r)) }))} />
                    {!locked && day.intervals.length > 1 ? (
                      <Button variant="ghost" size="sm" aria-label="Odstrani interval"
                        onClick={() => setDay(day.date, (d) => ({ ...d, intervals: d.intervals.filter((_, j) => j !== idx) }))}>
                        <X aria-hidden />
                      </Button>
                    ) : null}
                  </div>
                ))}
                {!locked && day.intervals.length < 6 ? (
                  <Button variant="ghost" size="sm" onClick={() => setDay(day.date, (d) => {
                    const last = d.intervals.at(-1);
                    const start = last ? last.end : "08:00";
                    return { ...d, intervals: [...d.intervals, { start, end: start < "17:00" ? "17:00" : "20:00" }] };
                  })}>
                    <Plus aria-hidden /> Dodaj interval
                  </Button>
                ) : null}
              </div>
            ) : null}

            {day.mode !== "regular" ? (
              <input
                type="text"
                maxLength={200}
                disabled={locked}
                aria-label={`${name}: opomba`}
                placeholder={day.mode === "closed" ? "Razlog (neobvezno), npr. dopust" : "Opomba (neobvezno)"}
                value={day.reason ?? ""}
                onChange={(e) => setDay(day.date, (d) => ({ ...d, reason: e.target.value }))}
                className="mt-3 h-11 w-full rounded-xl border border-line bg-surface px-4 text-sm focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
              />
            ) : null}

            {!locked && i < 6 ? (
              <Button variant="ghost" size="sm" className="mt-2" onClick={() => {
                const next = days[i + 1];
                if (next) setDay(next.date, (d) => ({ ...d, mode: day.mode, intervals: day.intervals.map((r) => ({ ...r })), reason: day.reason }));
              }}>
                <Copy aria-hidden /> Enako tudi naslednji dan
              </Button>
            ) : null}
            {error ? <p className="mt-2 text-sm text-danger" role="alert">{error}</p> : null}
          </section>
        );
      })}

      <div className="sticky bottom-20 z-10 flex flex-wrap items-center gap-3 rounded-[var(--radius-card)] border border-line bg-surface/95 p-4 backdrop-blur lg:bottom-4">
        <span className="text-sm text-ink-muted" data-testid="plan-total">Skupaj ta teden: <strong className="text-ink">{weekTotal}</strong></span>
        {!disabled ? (
          <>
            <Button size="lg" onClick={save} disabled={pending || !dirty}>
              {pending ? <><Loader2 className="animate-spin" aria-hidden /> Shranjujem …</> : "Shrani urnik tedna"}
            </Button>
            {dirty && !pending ? <span className="text-sm text-ink-muted">Imate neshranjene spremembe.</span> : null}
          </>
        ) : null}
        <div className="w-full">
          <FormMessage tone={result?.ok ? "info" : "error"}>{result?.message}</FormMessage>
        </div>
      </div>
    </div>
  );
}
