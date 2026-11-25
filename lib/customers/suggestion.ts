/**
 * Duration suggestion for "Posebne nastavitve stranke".
 * Shown only with at least 3 recorded visits and a difference of 5+ minutes.
 * Never applied automatically – the hairdresser must click to accept.
 */
export function durationSuggestion(p: {
  visitCount: number;
  avgActual: number | null;
  customDuration: number | null;
  defaultDuration: number;
}): number | null {
  if (p.visitCount < 3 || p.avgActual === null) return null;
  const effective = p.customDuration ?? p.defaultDuration;
  const rounded = Math.max(5, Math.round(p.avgActual / 5) * 5);
  return Math.abs(rounded - effective) >= 5 ? rounded : null;
}
