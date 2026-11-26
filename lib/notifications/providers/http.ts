import { ProviderError } from "../types";

export const PROVIDER_TIMEOUT_MS = 10_000;

/**
 * fetch with a hard timeout. A timeout or network error is *ambiguous*: the provider may
 * already have accepted the message. It is reported as retryable; the retry uses the same
 * idempotency key / message id so the provider (or our lookup) can detect the duplicate.
 */
export async function providerFetch(name: string, url: string, init: RequestInit, timeoutMs = PROVIDER_TIMEOUT_MS): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
  } catch (err) {
    const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    throw new ProviderError(`${name}: ${timeout ? "časovna omejitev" : "omrežna napaka"} (izid neznan)`, true);
  }
}

export function retryAfterSeconds(res: Response): number | undefined {
  const v = res.headers.get("retry-after");
  if (!v) return undefined;
  const n = Number(v);
  if (Number.isFinite(n) && n >= 0) return Math.min(3600, Math.ceil(n));
  const date = Date.parse(v);
  return Number.isNaN(date) ? undefined : Math.min(3600, Math.max(0, Math.ceil((date - Date.now()) / 1000)));
}

/** HTTP status -> ProviderError. Auth/config errors are retryable (they can be fixed without losing messages). */
export function httpError(name: string, res: Response, detail?: string): ProviderError {
  const s = res.status;
  const suffix = detail ? `: ${detail}` : "";
  if (s === 401 || s === 403) return new ProviderError(`${name}: zavrnjena avtentikacija (${s}) – preverite API ključ${suffix}`, true, 900);
  if (s === 408 || s === 409 || s === 425 || s === 429) return new ProviderError(`${name}: začasno zavrnjeno (${s})${suffix}`, true, retryAfterSeconds(res));
  if (s >= 500) return new ProviderError(`${name}: napaka ponudnika (${s})${suffix}`, true, retryAfterSeconds(res));
  return new ProviderError(`${name}: zavrnjeno (${s})${suffix}`, false);
}

/** Short, non-personal error detail from a provider JSON body. */
export async function safeDetail(res: Response): Promise<string | undefined> {
  try {
    const body = (await res.json()) as Record<string, unknown>;
    const candidates = [
      (body?.requestError as { serviceException?: { messageId?: string } })?.serviceException?.messageId,
      body?.name,
      body?.errorCode,
      body?.code,
    ];
    const d = candidates.find((c) => typeof c === "string" && c.length > 0) as string | undefined;
    return d ? d.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 60) : undefined;
  } catch {
    return undefined;
  }
}
