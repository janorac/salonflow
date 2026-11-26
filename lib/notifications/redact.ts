/** Helpers that keep personal data and secrets out of logs and stored error messages. */

const TOKEN_RE = /\b[0-9a-f]{32,128}\b/gi;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_RE = /\+?\d[\d\s/-]{6,}\d/g;
const BEARER_RE = /(bearer|app|key)\s+[A-Za-z0-9._~+/=-]{8,}/gi;

export function redact(text: string): string {
  return text
    .replace(BEARER_RE, "$1 [skrito]")
    .replace(TOKEN_RE, "[žeton]")
    .replace(EMAIL_RE, "[e-pošta]")
    .replace(PHONE_RE, "[telefon]")
    .slice(0, 300);
}

/** +38641123456 -> +386…456, ana@example.com -> a…@example.com */
export function maskRecipient(recipient: string): string {
  const at = recipient.indexOf("@");
  if (at > 0) return `${recipient[0]}…${recipient.slice(at)}`;
  if (recipient.length <= 6) return "…";
  return `${recipient.slice(0, 4)}…${recipient.slice(-3)}`;
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return redact(err.message);
  return redact(String(err));
}

/** Structured, redacted log line (no payloads, no tokens). */
export function logEvent(level: "info" | "warn" | "error", event: string, fields: Record<string, string | number | boolean | undefined>) {
  const safe: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    safe[k] = typeof v === "string" ? redact(v) : v;
  }
  const line = JSON.stringify({ scope: "notifications", event, ...safe });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
}
