export type NotificationChannel = "sms" | "email";
export type TemplateKey = "booking_confirmed" | "booking_rescheduled" | "booking_cancelled" | "reminder";

/** A row as returned by `claim_notifications` (service_role only). */
export interface OutboxRow {
  id: string;
  salon_id: string;
  appointment_id: string;
  channel: NotificationChannel;
  recipient: string;
  template_key: TemplateKey;
  payload: NotificationPayload;
  attempts: number;
  max_attempts: number;
  claim_token: string;
}

/** Built in SQL by `_enqueue_notifications`. `cancelToken` only on confirmations/changes. */
export interface NotificationPayload {
  customerFirstName?: string | null;
  salonName?: string | null;
  salonPhone?: string | null;
  salonSlug?: string | null;
  serviceName?: string | null;
  startAt?: string | null;
  durationMinutes?: number | null;
  timezone?: string | null;
  cancelToken?: string | null;
}

export interface SmsMessage {
  to: string; // E.164, e.g. +38641123456
  text: string;
}

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface SendContext {
  /** Stable per outbox row: the same value on every retry. */
  idempotencyKey: string;
  /** 1-based attempt number from the outbox. */
  attempt: number;
}

export interface SendResult {
  providerMessageId: string;
  /** true when a previous attempt had already been accepted by the provider. */
  alreadyAccepted?: boolean;
}

export interface SmsProvider {
  readonly name: string;
  send(message: SmsMessage, ctx: SendContext): Promise<SendResult>;
}

export interface EmailProvider {
  readonly name: string;
  send(message: EmailMessage, ctx: SendContext): Promise<SendResult>;
}

export interface Providers {
  sms?: SmsProvider;
  email?: EmailProvider;
}

/**
 * Provider failure. `retryable=false` means the same request will never succeed
 * (invalid number, rejected content); the outbox then stops retrying.
 * `message` must never contain personal data or secrets – it is stored and logged.
 */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}
