import type { SelectHTMLAttributes } from "react";
import { Select } from "./controls";

/** 24-hour time picker in fixed steps – independent of browser locale (no AM/PM). */
export function timeOptions(stepMinutes = 15, from = "05:00", to = "23:45"): string[] {
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const out: string[] = [];
  for (let m = toMin(from); m <= toMin(to); m += stepMinutes) {
    out.push(`${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
  }
  return out;
}

export function TimeSelect({
  value,
  defaultValue,
  step = 15,
  className,
  ...props
}: Omit<SelectHTMLAttributes<HTMLSelectElement>, "children"> & { step?: number }) {
  const options = timeOptions(step);
  const current = String(value ?? defaultValue ?? "");
  if (current && !options.includes(current)) {
    options.push(current);
    options.sort();
  }
  return (
    <Select value={value} defaultValue={defaultValue} className={className ?? "w-28 tabular-nums"} {...props}>
      {options.map((t) => (
        <option key={t} value={t}>{t}</option>
      ))}
    </Select>
  );
}
