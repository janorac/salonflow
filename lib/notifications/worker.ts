import { errorMessage, logEvent, maskRecipient } from "./redact";
import { renderForRow, smsParts } from "./templates";
import { ProviderError, type EmailMessage, type NotificationChannel, type OutboxRow, type Providers, type SmsMessage } from "./types";

/** Database side of the outbox (service_role RPCs). Kept as an interface for tests. */
export interface OutboxStore {
  claim(limit: number, channels: NotificationChannel[], lockSeconds: number): Promise<OutboxRow[]>;
  markSent(id: string, claimToken: string, providerMessageId: string): Promise<boolean>;
  markFailed(id: string, claimToken: string, error: string, retryable: boolean, retryAfterSeconds?: number): Promise<"retry" | "failed" | "lost">;
  /** Reserve the SMS parts from the salon's monthly quota (once per row). false = over quota / SMS off: the row is cancelled, do not send. */
  reserveSms(id: string, claimToken: string, parts: number): Promise<boolean>;
}

/** Minimal shape of the supabase client used here (avoids importing server-only code into tests). */
interface RpcClient {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

export function supabaseOutboxStore(client: RpcClient): OutboxStore {
  const call = async <T>(fn: string, args: Record<string, unknown>): Promise<T> => {
    const { data, error } = await client.rpc(fn, args);
    if (error) throw new Error(`${fn}: ${error.message}`);
    return data as T;
  };
  return {
    claim: (limit, channels, lockSeconds) =>
      call<OutboxRow[]>("claim_notifications", { p_limit: limit, p_channels: channels, p_lock_seconds: lockSeconds }).then((r) => r ?? []),
    markSent: (id, claimToken, providerMessageId) =>
      call<boolean>("mark_notification_sent", { p_id: id, p_claim_token: claimToken, p_provider_message_id: providerMessageId }),
    reserveSms: (id, claimToken, parts) =>
      call<boolean>("reserve_sms_units", { p_id: id, p_claim_token: claimToken, p_units: parts }),
    markFailed: (id, claimToken, error, retryable, retryAfterSeconds) =>
      call<"retry" | "failed" | "lost">("mark_notification_failed", {
        p_id: id, p_claim_token: claimToken, p_error: error, p_retryable: retryable, p_retry_after_seconds: retryAfterSeconds ?? null,
      }),
  };
}

export interface WorkerOptions {
  store: OutboxStore;
  providers: Providers;
  siteUrl?: string;
  smsUnicode?: boolean;
  /** Rows per claim (max 100). */
  batchSize?: number;
  /** Stop claiming new rows after this many ms (must stay well below the function timeout). */
  timeBudgetMs?: number;
  /** A row held longer than this is considered abandoned and may be claimed again. Must exceed the function timeout. */
  lockSeconds?: number;
  /** Parallel sends within a batch. */
  concurrency?: number;
  now?: () => number;
}

export interface WorkerSummary {
  claimed: number;
  sent: number;
  alreadyAccepted: number;
  retry: number;
  failed: number;
  lost: number;
  /** SMS not sent because the monthly limit was reached or SMS was switched off */
  quota: number;
  channels: NotificationChannel[];
  stoppedBy: "empty" | "time_budget" | "no_providers";
}

export async function processOutbox(opts: WorkerOptions): Promise<WorkerSummary> {
  const now = opts.now ?? Date.now;
  const started = now();
  const budget = opts.timeBudgetMs ?? 40_000;
  const batchSize = Math.min(100, Math.max(1, opts.batchSize ?? 20));
  const lockSeconds = opts.lockSeconds ?? 300;
  const concurrency = Math.max(1, opts.concurrency ?? 4);
  const channels = (["sms", "email"] as const).filter((c) => opts.providers[c]);
  const summary: WorkerSummary = { claimed: 0, sent: 0, alreadyAccepted: 0, retry: 0, failed: 0, lost: 0, quota: 0, channels: [...channels], stoppedBy: "empty" };

  if (channels.length === 0) {
    summary.stoppedBy = "no_providers";
    return summary;
  }

  while (true) {
    if (now() - started > budget) {
      summary.stoppedBy = "time_budget";
      break;
    }
    const rows = await opts.store.claim(batchSize, [...channels], lockSeconds);
    if (rows.length === 0) break;
    summary.claimed += rows.length;

    for (let i = 0; i < rows.length; i += concurrency) {
      await Promise.all(rows.slice(i, i + concurrency).map((row) => processRow(row, opts, summary)));
    }
    if (rows.length < batchSize) break;
  }

  logEvent("info", "outbox_run", { ...summary, channels: summary.channels.join(","), ms: now() - started });
  return summary;
}

async function processRow(row: OutboxRow, opts: WorkerOptions, summary: WorkerSummary) {
  const log = { id: row.id, channel: row.channel, template: row.template_key, attempt: row.attempts, to: maskRecipient(row.recipient) };

  let message: SmsMessage | EmailMessage;
  try {
    message = renderForRow(row, { siteUrl: opts.siteUrl, smsUnicode: opts.smsUnicode });
  } catch (err) {
    await fail(row, opts, summary, log, `predloga: ${errorMessage(err)}`, false);
    return;
  }

  if (row.channel === "sms") {
    // hard monthly limit, counted in billing parts, checked right before the provider call
    const parts = smsParts((message as SmsMessage).text);
    let reserved: boolean;
    try {
      reserved = await opts.store.reserveSms(row.id, row.claim_token, parts);
    } catch (err) {
      await fail(row, opts, summary, log, `sms_quota: ${errorMessage(err)}`, true);
      return;
    }
    if (!reserved) {
      summary.quota++;
      logEvent("warn", "outbox_sms_quota", { ...log, parts });
      return;
    }
  }

  const ctx = { idempotencyKey: row.id, attempt: row.attempts };
  try {
    const result =
      row.channel === "sms"
        ? await opts.providers.sms!.send(message as SmsMessage, ctx)
        : await opts.providers.email!.send(message as EmailMessage, ctx);
    const ok = await opts.store.markSent(row.id, row.claim_token, result.providerMessageId);
    if (!ok) {
      // Another worker took the row over (our lock expired). It will detect the duplicate
      // via the idempotency key / message id lookup.
      summary.lost++;
      logEvent("warn", "outbox_claim_lost_after_send", log);
      return;
    }
    if (result.alreadyAccepted) summary.alreadyAccepted++;
    summary.sent++;
    logEvent("info", result.alreadyAccepted ? "outbox_already_accepted" : "outbox_sent", { ...log, provider: result.providerMessageId });
  } catch (err) {
    const retryable = err instanceof ProviderError ? err.retryable : true;
    const retryAfter = err instanceof ProviderError ? err.retryAfterSeconds : undefined;
    await fail(row, opts, summary, log, errorMessage(err), retryable, retryAfter);
  }
}

async function fail(
  row: OutboxRow, opts: WorkerOptions, summary: WorkerSummary, log: Record<string, string | number>,
  error: string, retryable: boolean, retryAfter?: number,
) {
  try {
    const state = await opts.store.markFailed(row.id, row.claim_token, error, retryable, retryAfter);
    summary[state]++;
    logEvent(state === "failed" ? "error" : "warn", `outbox_${state}`, { ...log, error });
  } catch (err) {
    // The row stays 'processing' and is retried after the lock expires.
    summary.lost++;
    logEvent("error", "outbox_mark_failed_error", { ...log, error: errorMessage(err) });
  }
}
