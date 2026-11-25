"use client";
import { useState, useTransition } from "react";
import { Copy, Loader2, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormMessage } from "@/components/ui/form";
import { TimeSelect } from "@/components/ui/time-select";
import { copyDay, validateWeek, WEEKDAY_NAMES, type DaySchedule } from "@/lib/schedule/week";
import { cn } from "@/lib/utils/cn";
import { saveWorkingHours } from "../actions";

export function ScheduleEditor({ initial, disabled }: { initial: DaySchedule[]; disabled: boolean }) {
  const [week, setWeek] = useState<DaySchedule[]>(initial);
  const [dayErrors, setDayErrors] = useState<Record<number, string>>({});
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [pending, startTransition] = useTransition();

  function update(next: DaySchedule[]) {
    setWeek(next);
    setDirty(true);
    setResult(null);
    if (Object.keys(dayErrors).length) setDayErrors(validateWeek(next));
  }
  const setDay = (weekday: number, fn: (d: DaySchedule) => DaySchedule) =>
    update(week.map((d) => (d.weekday === weekday ? fn(d) : d)));

  function save() {
    const errors = validateWeek(week);
    setDayErrors(errors);
    if (Object.keys(errors).length) {
      setResult({ ok: false, message: "Popravite označene dneve." });
      return;
    }
    startTransition(async () => {
      const res = await saveWorkingHours(week);
      setResult(res);
      if (res.dayErrors) setDayErrors(res.dayErrors);
      if (res.ok) setDirty(false);
    });
  }

  return (
    <div className="space-y-3">
      {week.map((day) => {
        const error = dayErrors[day.weekday];
        const name = WEEKDAY_NAMES[day.weekday - 1];
        return (
          <section
            key={day.weekday}
            aria-label={name}
            className={cn("rounded-[var(--radius-card)] border bg-surface p-4 sm:p-5", error ? "border-danger" : "border-line")}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex min-h-11 cursor-pointer items-center gap-3">
                <input
                  type="checkbox"
                  checked={day.open}
                  disabled={disabled}
                  onChange={(e) => setDay(day.weekday, (d) => ({ ...d, open: e.target.checked }))}
                  className="size-5 accent-[var(--color-accent)]"
                />
                <span className="w-28 font-semibold">{name}</span>
                <span className={cn("text-sm", day.open ? "text-accent" : "text-ink-muted")}>{day.open ? "Odprto" : "Zaprto"}</span>
              </label>
              {!disabled ? (
                <div className="flex flex-wrap gap-1">
                  {day.weekday < 7 ? (
                    <Button variant="ghost" size="sm" onClick={() => update(copyDay(week, day.weekday, [day.weekday + 1]))}>
                      <Copy aria-hidden /> Na naslednji dan
                    </Button>
                  ) : null}
                  <Button variant="ghost" size="sm" onClick={() => update(copyDay(week, day.weekday, [1, 2, 3, 4, 5]))}>
                    <Copy aria-hidden /> Na pon–pet
                  </Button>
                </div>
              ) : null}
            </div>

            {day.open ? (
              <div className="mt-3 space-y-2 sm:pl-8">
                {day.intervals.map((interval, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <TimeSelect
                      step={5}
                      aria-label={`${name}, začetek ${idx + 1}`}
                      value={interval.start}
                      disabled={disabled}
                      onChange={(e) => setDay(day.weekday, (d) => ({
                        ...d, intervals: d.intervals.map((r, i) => (i === idx ? { ...r, start: e.target.value } : r)),
                      }))}
                    />
                    <span className="text-ink-muted">–</span>
                    <TimeSelect
                      step={5}
                      aria-label={`${name}, konec ${idx + 1}`}
                      value={interval.end}
                      disabled={disabled}
                      onChange={(e) => setDay(day.weekday, (d) => ({
                        ...d, intervals: d.intervals.map((r, i) => (i === idx ? { ...r, end: e.target.value } : r)),
                      }))}
                    />
                    {!disabled && day.intervals.length > 1 ? (
                      <Button variant="ghost" size="sm" aria-label="Odstrani interval"
                        onClick={() => setDay(day.weekday, (d) => ({ ...d, intervals: d.intervals.filter((_, i) => i !== idx) }))}>
                        <X aria-hidden />
                      </Button>
                    ) : null}
                  </div>
                ))}
                {!disabled && day.intervals.length < 6 ? (
                  <Button variant="ghost" size="sm" onClick={() => setDay(day.weekday, (d) => {
                    const last = d.intervals.at(-1);
                    const start = last ? last.end : "08:00";
                    return { ...d, intervals: [...d.intervals, { start, end: start < "17:00" ? "17:00" : "20:00" }] };
                  })}>
                    <Plus aria-hidden /> Dodaj interval (npr. po kosilu)
                  </Button>
                ) : null}
              </div>
            ) : null}
            {error ? <p className="mt-2 text-sm text-danger" role="alert">{error}</p> : null}
          </section>
        );
      })}

      {!disabled ? (
        <div className="sticky bottom-20 z-10 flex flex-wrap items-center gap-3 rounded-[var(--radius-card)] border border-line bg-surface/95 p-4 backdrop-blur lg:bottom-4">
          <Button size="lg" onClick={save} disabled={pending || !dirty}>
            {pending ? <><Loader2 className="animate-spin" aria-hidden /> Shranjujem …</> : "Shrani delovni čas"}
          </Button>
          {dirty && !pending ? <span className="text-sm text-ink-muted">Imate neshranjene spremembe.</span> : null}
          <div className="w-full sm:w-auto sm:flex-1">
            <FormMessage tone={result?.ok ? "info" : "error"}>{result?.message}</FormMessage>
          </div>
        </div>
      ) : null}
    </div>
  );
}
