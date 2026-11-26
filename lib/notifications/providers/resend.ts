import "server-only";
import { ProviderError, type EmailMessage, type EmailProvider, type SendContext, type SendResult } from "../types";
import { httpError, providerFetch, safeDetail } from "./http";

/**
 * Resend e-mail API (POST /emails). Docs: https://resend.com/docs/api-reference/emails/send-email
 * Duplicate protection: `Idempotency-Key` header (= outbox row id). Resend keeps keys for
 * 24 hours, so a retry within 24 h never sends a second e-mail.
 */
export interface ResendConfig {
  apiKey: string;
  from: string; // "Salon <obvestila@vasa-domena.si>" – the domain must be verified in Resend
  replyTo?: string;
  baseUrl?: string;
}

export class ResendEmailProvider implements EmailProvider {
  readonly name = "resend";
  constructor(private readonly cfg: ResendConfig) {}

  async send(message: EmailMessage, ctx: SendContext): Promise<SendResult> {
    const res = await providerFetch(this.name, `${(this.cfg.baseUrl ?? "https://api.resend.com").replace(/\/+$/, "")}/emails`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.cfg.apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `salonflow-outbox/${ctx.idempotencyKey}`,
      },
      body: JSON.stringify({
        from: this.cfg.from,
        to: [message.to],
        subject: message.subject,
        html: message.html,
        text: message.text,
        ...(this.cfg.replyTo ? { reply_to: this.cfg.replyTo } : {}),
      }),
    });
    if (!res.ok) throw httpError(this.name, res, await safeDetail(res));
    const body = (await res.json()) as { id?: string };
    if (!body.id) throw new ProviderError("resend: odgovor brez id (izid neznan)", true);
    return { providerMessageId: body.id };
  }
}
